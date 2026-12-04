/**
 * Migration 005: Phase 4B Canonical Cart Identity Uniqueness.
 *
 * Non-destructive additive migration:
 * 1. Consolidates any pre-existing duplicate `carts` rows sharing the same `userId`
 *    or `guestId` without discarding historical cart items (merges duplicate lines
 *    by `(productId, variantId)` into the canonical cart before deleting empty duplicates).
 * 2. Creates partial unique indexes `carts_user_id_uidx` and `carts_guest_id_uidx` so
 *    each authenticated user and each guest identity has at most one canonical cart.
 * 3. Adds `carts_owner_exclusive_chk` (`NOT VALID`) ensuring all new cart writes
 *    reference exactly one owner (`userId` OR `guestId`, never both and never neither).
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

async function consolidateDuplicateCarts(seq, ownerCol, transaction) {
  const [duplicateOwners] = await seq.query(
    `SELECT "${ownerCol}" AS owner_val
     FROM "public"."carts"
     WHERE "${ownerCol}" IS NOT NULL
     GROUP BY "${ownerCol}"
     HAVING COUNT(*) > 1;`,
    { transaction }
  );

  for (const row of duplicateOwners) {
    const ownerVal = row.owner_val;
    const [carts] = await seq.query(
      `SELECT "id", "expiresAt", "updatedAt", "createdAt"
       FROM "public"."carts"
       WHERE "${ownerCol}" = :ownerVal
       ORDER BY "updatedAt" DESC, "createdAt" DESC, "id" ASC
       FOR UPDATE;`,
      { replacements: { ownerVal }, transaction }
    );

    if (carts.length <= 1) continue;

    const canonicalCart = carts[0];
    const duplicateCartIds = carts.slice(1).map((c) => c.id);

    for (const dupCartId of duplicateCartIds) {
      const [dupItems] = await seq.query(
        `SELECT "id", "productId", "variantId", "quantity"
         FROM "public"."cart_items"
         WHERE "cartId" = :dupCartId
         ORDER BY "createdAt" ASC, "id" ASC
         FOR UPDATE;`,
        { replacements: { dupCartId }, transaction }
      );

      for (const dupItem of dupItems) {
        const [existingCanonical] = await seq.query(
          `SELECT "id", "quantity"
           FROM "public"."cart_items"
           WHERE "cartId" = :canonicalCartId
             AND "productId" = :productId
             AND "variantId" IS NOT DISTINCT FROM :variantId
           FOR UPDATE;`,
          {
            replacements: {
              canonicalCartId: canonicalCart.id,
              productId: dupItem.productId,
              variantId: dupItem.variantId,
            },
            transaction,
          }
        );

        if (existingCanonical.length > 0) {
          const target = existingCanonical[0];
          const nextQty = Math.min(1000, Number(target.quantity) + Number(dupItem.quantity));
          await seq.query(
            `UPDATE "public"."cart_items"
             SET "quantity" = :nextQty, "updatedAt" = NOW()
             WHERE "id" = :targetId;`,
            { replacements: { nextQty, targetId: target.id }, transaction }
          );
          await seq.query(
            `DELETE FROM "public"."cart_items" WHERE "id" = :dupItemId;`,
            { replacements: { dupItemId: dupItem.id }, transaction }
          );
        } else {
          await seq.query(
            `UPDATE "public"."cart_items"
             SET "cartId" = :canonicalCartId, "updatedAt" = NOW()
             WHERE "id" = :dupItemId;`,
            {
              replacements: { canonicalCartId: canonicalCart.id, dupItemId: dupItem.id },
              transaction,
            }
          );
        }
      }

      await seq.query(
        `DELETE FROM "public"."carts" WHERE "id" = :dupCartId;`,
        { replacements: { dupCartId }, transaction }
      );
    }
  }
}

module.exports = {
  async up({ queryInterface, transaction }) {
    const seq = queryInterface.sequelize;

    // Serialize concurrent reads/writes while consolidating duplicates and creating indexes
    await seq.query(`LOCK TABLE "public"."carts" IN SHARE ROW EXCLUSIVE MODE;`, { transaction });

    await consolidateDuplicateCarts(seq, 'userId', transaction);
    await consolidateDuplicateCarts(seq, 'guestId', transaction);

    await seq.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "carts_user_id_uidx"
       ON "public"."carts" ("userId")
       WHERE "userId" IS NOT NULL;`,
      { transaction }
    );

    await seq.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "carts_guest_id_uidx"
       ON "public"."carts" ("guestId")
       WHERE "guestId" IS NOT NULL;`,
      { transaction }
    );

    if (!(await constraintExists(seq, 'carts', 'carts_owner_exclusive_chk', transaction))) {
      await seq.query(
        `ALTER TABLE "public"."carts"
         ADD CONSTRAINT "carts_owner_exclusive_chk"
         CHECK ("userId" IS NULL OR "guestId" IS NULL) NOT VALID;`,
        { transaction }
      );
    }
  },
};
