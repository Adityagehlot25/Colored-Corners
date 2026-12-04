/**
 * Migration 004: Phase 4A Variant-Aware Commerce Foundation.
 *
 * Non-destructive additive migration:
 * 1. Adds composite identity uniqueness ("productId", "id") on `product_variants` so downstream
 *    commerce tables can enforce parent/variant ownership consistency via composite FKs.
 * 2. Extends `cart_items` with nullable `variantId`, composite FK to `product_variants`,
 *    partial unique indexes replacing the legacy ("cartId", "productId") uniqueness constraint/index,
 *    and positive-quantity enforcement on new writes (`NOT VALID` preserves historical rows).
 * 3. Extends `orders` with nullable `shippingAmount` (NULL preserves unknown historical charges)
 *    and non-negative monetary constraints (`NOT VALID` preserves historical records).
 * 4. Extends `order_items` with nullable `variantId`, composite FK to `product_variants`,
 *    server-authoritative purchase snapshot columns, consistency key for reservations, and checks.
 * 5. Creates `inventory_reservations` with strict lifecycle, expiry, RESTRICT FKs,
 *    partial inventory accounting indexes, and cross-table variantId consistency trigger.
 */

async function constraintExists(seq, tableName, constraintName, transaction) {
  const [rows] = await seq.query(
    `SELECT 1
     FROM pg_constraint c
     JOIN pg_class tbl ON tbl.oid = c.conrelid
     JOIN pg_namespace ns ON ns.oid = tbl.relnamespace
     WHERE ns.nspname = 'public'
       AND tbl.relname = :tableName
       AND c.conname = :constraintName;`,
    {
      replacements: { tableName, constraintName },
      transaction,
    }
  );
  return rows.length > 0;
}

async function dropLegacyCartItemUniquePair(seq, transaction) {
  const [matches] = await seq.query(
    `SELECT c.conname AS constraint_name,
            i.relname AS index_name
     FROM pg_index idx
     JOIN pg_class t ON t.oid = idx.indrelid
     JOIN pg_namespace ns ON ns.oid = t.relnamespace
     JOIN pg_class i ON i.oid = idx.indexrelid
     LEFT JOIN pg_constraint c ON c.conindid = idx.indexrelid AND c.contype = 'u'
     WHERE ns.nspname = 'public'
       AND t.relname = 'cart_items'
       AND idx.indisunique = true
       AND idx.indisprimary = false
       AND idx.indpred IS NULL
       AND (
         SELECT array_agg(att.attname::text ORDER BY att.attname::text)
         FROM unnest(idx.indkey) AS k(attnum)
         JOIN pg_attribute att ON att.attrelid = t.oid AND att.attnum = k.attnum
       ) = ARRAY['cartId', 'productId'];`,
    { transaction }
  );

  for (const row of matches) {
    if (row.constraint_name) {
      await seq.query(
        `ALTER TABLE "public"."cart_items" DROP CONSTRAINT IF EXISTS "${row.constraint_name}";`,
        { transaction }
      );
    } else if (row.index_name) {
      await seq.query(
        `DROP INDEX IF EXISTS "public"."${row.index_name}";`,
        { transaction }
      );
    }
  }
}

module.exports = {
  async up({ queryInterface, transaction }) {
    const seq = queryInterface.sequelize;

    // 1. Composite identity uniqueness on `product_variants` ("productId", "id")
    if (!(await constraintExists(seq, 'product_variants', 'product_variants_product_id_id_key', transaction))) {
      await seq.query(
        `ALTER TABLE "public"."product_variants"
         ADD CONSTRAINT "product_variants_product_id_id_key"
         UNIQUE ("productId", "id");`,
        { transaction }
      );
    }

    // 2. Variant-aware `cart_items`
    await seq.query(
      `ALTER TABLE "public"."cart_items"
       ADD COLUMN IF NOT EXISTS "variantId" UUID;`,
      { transaction }
    );

    if (!(await constraintExists(seq, 'cart_items', 'cart_items_product_variant_fkey', transaction))) {
      await seq.query(
        `ALTER TABLE "public"."cart_items"
         ADD CONSTRAINT "cart_items_product_variant_fkey"
         FOREIGN KEY ("productId", "variantId")
         REFERENCES "public"."product_variants" ("productId", "id")
         ON UPDATE CASCADE ON DELETE RESTRICT;`,
        { transaction }
      );
    }

    await dropLegacyCartItemUniquePair(seq, transaction);

    await seq.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "cart_items_cart_product_legacy_uidx"
       ON "public"."cart_items" ("cartId", "productId")
       WHERE "variantId" IS NULL;`,
      { transaction }
    );

    await seq.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "cart_items_cart_variant_uidx"
       ON "public"."cart_items" ("cartId", "variantId")
       WHERE "variantId" IS NOT NULL;`,
      { transaction }
    );

    await seq.query(
      `CREATE INDEX IF NOT EXISTS "cart_items_variant_id_idx"
       ON "public"."cart_items" ("variantId")
       WHERE "variantId" IS NOT NULL;`,
      { transaction }
    );

    if (!(await constraintExists(seq, 'cart_items', 'cart_items_quantity_positive_chk', transaction))) {
      await seq.query(
        `ALTER TABLE "public"."cart_items"
         ADD CONSTRAINT "cart_items_quantity_positive_chk"
         CHECK ("quantity" > 0) NOT VALID;`,
        { transaction }
      );
    }

    // 3. `orders` shippingAmount + non-negative monetary checks
    await seq.query(
      `ALTER TABLE "public"."orders"
       ADD COLUMN IF NOT EXISTS "shippingAmount" NUMERIC(10, 2);`,
      { transaction }
    );

    const orderNonNegChecks = [
      ['orders_amount_non_negative_chk', 'CHECK ("amount" >= 0)'],
      ['orders_subtotal_non_negative_chk', 'CHECK ("subtotal" >= 0)'],
      ['orders_tax_amount_non_negative_chk', 'CHECK ("taxAmount" >= 0)'],
      ['orders_discount_amount_non_negative_chk', 'CHECK ("discountAmount" >= 0)'],
      ['orders_shipping_amount_non_negative_chk', 'CHECK ("shippingAmount" IS NULL OR "shippingAmount" >= 0)'],
    ];
    for (const [conName, checkDef] of orderNonNegChecks) {
      if (!(await constraintExists(seq, 'orders', conName, transaction))) {
        await seq.query(
          `ALTER TABLE "public"."orders"
           ADD CONSTRAINT "${conName}" ${checkDef} NOT VALID;`,
          { transaction }
        );
      }
    }

    // 4. Variant-aware `order_items` + historical purchase snapshot
    await seq.query(
      `ALTER TABLE "public"."order_items"
       ADD COLUMN IF NOT EXISTS "variantId" UUID,
       ADD COLUMN IF NOT EXISTS "productNameAtPurchase" VARCHAR(255),
       ADD COLUMN IF NOT EXISTS "variantSkuAtPurchase" VARCHAR(255),
       ADD COLUMN IF NOT EXISTS "variantAttributesAtPurchase" JSONB,
       ADD COLUMN IF NOT EXISTS "categoryAtPurchase" VARCHAR(255),
       ADD COLUMN IF NOT EXISTS "productImageUrlAtPurchase" VARCHAR(512);`,
      { transaction }
    );

    if (!(await constraintExists(seq, 'order_items', 'order_items_product_variant_fkey', transaction))) {
      await seq.query(
        `ALTER TABLE "public"."order_items"
         ADD CONSTRAINT "order_items_product_variant_fkey"
         FOREIGN KEY ("productId", "variantId")
         REFERENCES "public"."product_variants" ("productId", "id")
         ON UPDATE CASCADE ON DELETE RESTRICT;`,
        { transaction }
      );
    }

    if (!(await constraintExists(seq, 'order_items', 'order_items_id_order_product_qty_key', transaction))) {
      await seq.query(
        `ALTER TABLE "public"."order_items"
         ADD CONSTRAINT "order_items_id_order_product_qty_key"
         UNIQUE ("id", "orderId", "productId", "quantity");`,
        { transaction }
      );
    }

    if (!(await constraintExists(seq, 'order_items', 'order_items_quantity_positive_chk', transaction))) {
      await seq.query(
        `ALTER TABLE "public"."order_items"
         ADD CONSTRAINT "order_items_quantity_positive_chk"
         CHECK ("quantity" > 0) NOT VALID;`,
        { transaction }
      );
    }

    if (!(await constraintExists(seq, 'order_items', 'order_items_price_non_negative_chk', transaction))) {
      await seq.query(
        `ALTER TABLE "public"."order_items"
         ADD CONSTRAINT "order_items_price_non_negative_chk"
         CHECK ("priceAtPurchase" >= 0) NOT VALID;`,
        { transaction }
      );
    }

    if (!(await constraintExists(seq, 'order_items', 'order_items_variant_attributes_object_chk', transaction))) {
      await seq.query(
        `ALTER TABLE "public"."order_items"
         ADD CONSTRAINT "order_items_variant_attributes_object_chk"
         CHECK ("variantAttributesAtPurchase" IS NULL OR jsonb_typeof("variantAttributesAtPurchase") = 'object');`,
        { transaction }
      );
    }

    if (!(await constraintExists(seq, 'order_items', 'order_items_variant_snapshot_complete_chk', transaction))) {
      await seq.query(
        `ALTER TABLE "public"."order_items"
         ADD CONSTRAINT "order_items_variant_snapshot_complete_chk"
         CHECK (
           "variantId" IS NULL OR (
             "productNameAtPurchase" IS NOT NULL AND
             "variantSkuAtPurchase" IS NOT NULL AND
             "variantAttributesAtPurchase" IS NOT NULL AND
             "categoryAtPurchase" IS NOT NULL
           )
         );`,
        { transaction }
      );
    }

    await seq.query(
      `CREATE INDEX IF NOT EXISTS "order_items_order_id_idx"
       ON "public"."order_items" ("orderId");`,
      { transaction }
    );

    await seq.query(
      `CREATE INDEX IF NOT EXISTS "order_items_variant_id_idx"
       ON "public"."order_items" ("variantId")
       WHERE "variantId" IS NOT NULL;`,
      { transaction }
    );

    // 5. `inventory_reservations` table with strict lifecycle, RESTRICT FKs, and indexes
    await seq.query(
      `CREATE TABLE IF NOT EXISTS "public"."inventory_reservations" (
        "id" UUID NOT NULL,
        "orderId" UUID NOT NULL,
        "orderItemId" UUID NOT NULL,
        "productId" UUID NOT NULL,
        "variantId" UUID,
        "quantity" INTEGER NOT NULL,
        "state" VARCHAR(16) NOT NULL DEFAULT 'HELD',
        "expiresAt" TIMESTAMPTZ NOT NULL,
        "finalizedAt" TIMESTAMPTZ,
        "createdAt" TIMESTAMPTZ NOT NULL,
        "updatedAt" TIMESTAMPTZ NOT NULL,
        CONSTRAINT "inventory_reservations_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "inventory_reservations_order_item_id_key" UNIQUE ("orderItemId"),
        CONSTRAINT "inventory_reservations_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "public"."orders"("id") ON UPDATE CASCADE ON DELETE RESTRICT,
        CONSTRAINT "inventory_reservations_orderItemId_fkey" FOREIGN KEY ("orderItemId") REFERENCES "public"."order_items"("id") ON UPDATE CASCADE ON DELETE RESTRICT,
        CONSTRAINT "inventory_reservations_order_item_consistency_fkey" FOREIGN KEY ("orderItemId", "orderId", "productId", "quantity") REFERENCES "public"."order_items"("id", "orderId", "productId", "quantity") ON UPDATE RESTRICT ON DELETE RESTRICT,
        CONSTRAINT "inventory_reservations_productId_fkey" FOREIGN KEY ("productId") REFERENCES "public"."products"("id") ON UPDATE CASCADE ON DELETE RESTRICT,
        CONSTRAINT "inventory_reservations_product_variant_fkey" FOREIGN KEY ("productId", "variantId") REFERENCES "public"."product_variants"("productId", "id") ON UPDATE CASCADE ON DELETE RESTRICT,
        CONSTRAINT "inventory_reservations_quantity_positive_chk" CHECK ("quantity" > 0),
        CONSTRAINT "inventory_reservations_state_chk" CHECK ("state" IN ('HELD', 'CONSUMED', 'RELEASED', 'EXPIRED')),
        CONSTRAINT "inventory_reservations_finalized_state_chk" CHECK (
          ("state" = 'HELD' AND "finalizedAt" IS NULL) OR
          ("state" <> 'HELD' AND "finalizedAt" IS NOT NULL)
        )
      );`,
      { transaction }
    );

    await seq.query(
      `CREATE INDEX IF NOT EXISTS "inventory_reservations_order_id_idx"
       ON "public"."inventory_reservations" ("orderId");`,
      { transaction }
    );

    await seq.query(
      `CREATE INDEX IF NOT EXISTS "inventory_reservations_product_id_idx"
       ON "public"."inventory_reservations" ("productId");`,
      { transaction }
    );

    await seq.query(
      `CREATE INDEX IF NOT EXISTS "inventory_reservations_held_variant_idx"
       ON "public"."inventory_reservations" ("variantId")
       WHERE "state" = 'HELD' AND "variantId" IS NOT NULL;`,
      { transaction }
    );

    await seq.query(
      `CREATE INDEX IF NOT EXISTS "inventory_reservations_held_legacy_product_idx"
       ON "public"."inventory_reservations" ("productId")
       WHERE "state" = 'HELD' AND "variantId" IS NULL;`,
      { transaction }
    );

    await seq.query(
      `CREATE INDEX IF NOT EXISTS "inventory_reservations_held_expires_at_idx"
       ON "public"."inventory_reservations" ("expiresAt")
       WHERE "state" = 'HELD';`,
      { transaction }
    );

    // 6. Cross-table trigger ensuring nullable variantId matches between inventory_reservations and order_items
    await seq.query(
      `CREATE OR REPLACE FUNCTION "public"."cc_enforce_reservation_variant_consistency"()
       RETURNS TRIGGER AS $$
       BEGIN
         IF NOT EXISTS (
           SELECT 1
           FROM "public"."order_items" oi
           WHERE oi."id" = NEW."orderItemId"
             AND oi."variantId" IS NOT DISTINCT FROM NEW."variantId"
         ) THEN
           RAISE EXCEPTION 'inventory_reservations.variantId must match referenced order_items.variantId'
             USING ERRCODE = '23514',
                   CONSTRAINT = 'inventory_reservations_variant_consistency_chk';
         END IF;
         RETURN NEW;
       END;
       $$ LANGUAGE plpgsql;`,
      { transaction }
    );

    await seq.query(
      `DROP TRIGGER IF EXISTS "inventory_reservations_variant_consistency_trg" ON "public"."inventory_reservations";
       CREATE TRIGGER "inventory_reservations_variant_consistency_trg"
       BEFORE INSERT OR UPDATE OF "orderItemId", "variantId"
       ON "public"."inventory_reservations"
       FOR EACH ROW
       EXECUTE FUNCTION "public"."cc_enforce_reservation_variant_consistency"();`,
      { transaction }
    );

    await seq.query(
      `CREATE OR REPLACE FUNCTION "public"."cc_prevent_order_item_variant_mutation_with_reservation"()
       RETURNS TRIGGER AS $$
       BEGIN
         IF NEW."variantId" IS DISTINCT FROM OLD."variantId" AND EXISTS (
           SELECT 1
           FROM "public"."inventory_reservations" ir
           WHERE ir."orderItemId" = OLD."id"
         ) THEN
           RAISE EXCEPTION 'Cannot modify order_items.variantId while referenced by inventory_reservations'
             USING ERRCODE = '23503',
                   CONSTRAINT = 'inventory_reservations_orderItemId_fkey';
         END IF;
         RETURN NEW;
       END;
       $$ LANGUAGE plpgsql;`,
      { transaction }
    );

    await seq.query(
      `DROP TRIGGER IF EXISTS "order_items_prevent_variant_mutation_trg" ON "public"."order_items";
       CREATE TRIGGER "order_items_prevent_variant_mutation_trg"
       BEFORE UPDATE OF "variantId"
       ON "public"."order_items"
       FOR EACH ROW
       EXECUTE FUNCTION "public"."cc_prevent_order_item_variant_mutation_with_reservation"();`,
      { transaction }
    );
  },
};
