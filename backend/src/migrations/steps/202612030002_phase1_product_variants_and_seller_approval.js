/**
 * Migration 002: Phase 1 Product Variants, Internal Seller Approval, and FK Delete Protections.
 *
 * Non-destructive additive migration:
 * 1. Adds internal seller approval columns to `users` (all existing accounts default to false).
 * 2. Adds `inventoryMode` ('LEGACY' | 'VARIANT') and seller lookup index to `products`.
 * 3. Creates `product_variants` with DB-enforced PK, FK, NOT NULL, UNIQUE, and CHECK constraints.
 * 4. Tightens `order_items`, `cart_items`, and `reviews` product FKs from ON DELETE CASCADE to ON DELETE RESTRICT
 *    to prevent race-condition data loss during product deletion.
 */

async function ensureRestrictProductForeignKey(sequelize, tableName, targetFkName, transaction) {
  const [fks] = await sequelize.query(
    `SELECT c.conname, c.confdeltype
     FROM pg_constraint c
     JOIN pg_class tbl ON tbl.oid = c.conrelid
     JOIN pg_namespace ns ON ns.oid = tbl.relnamespace
     JOIN pg_attribute att ON att.attrelid = c.conrelid AND att.attnum = ANY(c.conkey)
     WHERE ns.nspname = 'public'
       AND tbl.relname = :tableName
       AND c.contype = 'f'
       AND att.attname = 'productId'
       AND c.confrelid = 'public.products'::regclass;`,
    {
      replacements: { tableName },
      transaction,
    }
  );

  let hasRestrictFk = false;
  for (const fk of fks) {
    if (fk.confdeltype === 'r' && fk.conname === targetFkName) {
      hasRestrictFk = true;
      continue;
    }
    await sequelize.query(
      `ALTER TABLE "public"."${tableName}" DROP CONSTRAINT "${fk.conname}";`,
      { transaction }
    );
  }

  if (!hasRestrictFk) {
    await sequelize.query(
      `ALTER TABLE "public"."${tableName}"
       ADD CONSTRAINT "${targetFkName}"
       FOREIGN KEY ("productId") REFERENCES "public"."products"("id")
       ON UPDATE CASCADE ON DELETE RESTRICT;`,
      { transaction }
    );
  }
}

module.exports = {
  async up({ queryInterface, transaction }) {
    const seq = queryInterface.sequelize;

    // 1. Internal seller approval columns on `users`
    await seq.query(
      `ALTER TABLE "public"."users"
       ADD COLUMN IF NOT EXISTS "isApprovedSeller" BOOLEAN NOT NULL DEFAULT false,
       ADD COLUMN IF NOT EXISTS "sellerApprovedAt" TIMESTAMPTZ,
       ADD COLUMN IF NOT EXISTS "sellerApprovedBy" UUID;`,
      { transaction }
    );

    await seq.query(
      `DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'users_sellerApprovedBy_fkey'
        ) THEN
          ALTER TABLE "public"."users"
          ADD CONSTRAINT "users_sellerApprovedBy_fkey"
          FOREIGN KEY ("sellerApprovedBy") REFERENCES "public"."users"("id")
          ON UPDATE CASCADE ON DELETE SET NULL;
        END IF;
      END
      $$;`,
      { transaction }
    );

    // 2. Explicit compatibility flag on `products` + seller lookup index
    await seq.query(
      `ALTER TABLE "public"."products"
       ADD COLUMN IF NOT EXISTS "inventoryMode" VARCHAR(16) NOT NULL DEFAULT 'LEGACY';`,
      { transaction }
    );

    await seq.query(
      `DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'products_inventory_mode_chk'
        ) THEN
          ALTER TABLE "public"."products"
          ADD CONSTRAINT "products_inventory_mode_chk"
          CHECK ("inventoryMode" IN ('LEGACY', 'VARIANT'));
        END IF;
      END
      $$;`,
      { transaction }
    );

    await seq.query(
      `CREATE INDEX IF NOT EXISTS "products_seller_id_idx" ON "public"."products" ("sellerId");`,
      { transaction }
    );

    // 3. Create `product_variants` table with full database-enforced invariants
    await seq.query(
      `CREATE TABLE IF NOT EXISTS "public"."product_variants" (
        "id" UUID NOT NULL,
        "productId" UUID NOT NULL,
        "sku" VARCHAR(64) NOT NULL,
        "attributes" JSONB NOT NULL DEFAULT '{}'::jsonb,
        "combinationKey" VARCHAR(512) NOT NULL,
        "price" NUMERIC(10, 2) NOT NULL,
        "stock" INTEGER NOT NULL DEFAULT 0,
        "isActive" BOOLEAN NOT NULL DEFAULT true,
        "createdAt" TIMESTAMPTZ NOT NULL,
        "updatedAt" TIMESTAMPTZ NOT NULL,
        CONSTRAINT "product_variants_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "product_variants_productId_fkey" FOREIGN KEY ("productId") REFERENCES "public"."products"("id") ON UPDATE CASCADE ON DELETE RESTRICT,
        CONSTRAINT "product_variants_sku_key" UNIQUE ("sku"),
        CONSTRAINT "product_variants_product_id_combination_key_key" UNIQUE ("productId", "combinationKey"),
        CONSTRAINT "product_variants_price_positive_chk" CHECK ("price" > 0),
        CONSTRAINT "product_variants_stock_non_negative_chk" CHECK ("stock" >= 0),
        CONSTRAINT "product_variants_attributes_object_chk" CHECK (jsonb_typeof("attributes") = 'object')
      );`,
      { transaction }
    );

    // 4. Prevent destructive CASCADE deletes on product dependencies
    await ensureRestrictProductForeignKey(seq, 'order_items', 'order_items_productId_fkey', transaction);
    await ensureRestrictProductForeignKey(seq, 'cart_items', 'cart_items_productId_fkey', transaction);
    await ensureRestrictProductForeignKey(seq, 'reviews', 'reviews_productId_fkey', transaction);
  },
};
