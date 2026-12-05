/**
 * Migration 007: Phase 4D Partial Refund Accounting & Controlled Cancellation/Restoration Tracking.
 *
 * Non-destructive additive migration:
 * 1. Expands `payment_resolutions.status` CHECK constraint to include `PARTIALLY_REFUNDED`
 *    and adds `refundRecords` JSONB map on `payment_resolutions` and `payment_attempts`
 *    for uniquely identified, idempotent cumulative external refund tracking.
 * 2. Adds nullable cancellation and exactly-once approved inventory restoration tracking
 *    columns on `orders` (`cancelledAt`, `cancelledBy`, `cancellationReason`,
 *    `inventoryRestoredAt`, `inventoryRestoredBy`, `inventoryRestorationSummary`).
 */

const { MANUAL_RESOLUTION_STATUSES } = require('../../constants/commerceConstants');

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

function sqlStringList(values) {
  return values.map((v) => `'${String(v).replace(/'/g, "''")}'`).join(', ');
}

module.exports = {
  async up({ queryInterface, transaction }) {
    const seq = queryInterface.sequelize;

    // 1. Expand payment_resolutions status CHECK and add refundRecords JSONB on payment_resolutions & payment_attempts
    await seq.query(
      `ALTER TABLE "public"."payment_resolutions"
       DROP CONSTRAINT IF EXISTS "payment_resolutions_status_chk";`,
      { transaction }
    );
    await seq.query(
      `ALTER TABLE "public"."payment_resolutions"
       ADD CONSTRAINT "payment_resolutions_status_chk"
       CHECK ("status" IN (${sqlStringList(Object.values(MANUAL_RESOLUTION_STATUSES))}));`,
      { transaction }
    );

    await seq.query(
      `ALTER TABLE "public"."payment_resolutions"
       ADD COLUMN IF NOT EXISTS "refundRecords" JSONB NOT NULL DEFAULT '{}'::jsonb;`,
      { transaction }
    );
    if (!(await constraintExists(seq, 'payment_resolutions', 'payment_resolutions_refund_records_obj_chk', transaction))) {
      await seq.query(
        `ALTER TABLE "public"."payment_resolutions"
         ADD CONSTRAINT "payment_resolutions_refund_records_obj_chk"
         CHECK (jsonb_typeof("refundRecords") = 'object');`,
        { transaction }
      );
    }

    await seq.query(
      `ALTER TABLE "public"."payment_attempts"
       ADD COLUMN IF NOT EXISTS "refundRecords" JSONB NOT NULL DEFAULT '{}'::jsonb;`,
      { transaction }
    );
    if (!(await constraintExists(seq, 'payment_attempts', 'payment_attempts_refund_records_obj_chk', transaction))) {
      await seq.query(
        `ALTER TABLE "public"."payment_attempts"
         ADD CONSTRAINT "payment_attempts_refund_records_obj_chk"
         CHECK (jsonb_typeof("refundRecords") = 'object');`,
        { transaction }
      );
    }

    // 2. Add cancellation and exactly-once inventory restoration tracking columns to orders
    await seq.query(
      `ALTER TABLE "public"."orders"
       ADD COLUMN IF NOT EXISTS "cancelledAt" TIMESTAMPTZ,
       ADD COLUMN IF NOT EXISTS "cancelledBy" UUID,
       ADD COLUMN IF NOT EXISTS "cancellationReason" VARCHAR(500),
       ADD COLUMN IF NOT EXISTS "inventoryRestoredAt" TIMESTAMPTZ,
       ADD COLUMN IF NOT EXISTS "inventoryRestoredBy" UUID,
       ADD COLUMN IF NOT EXISTS "inventoryRestorationSummary" JSONB;`,
      { transaction }
    );

    if (!(await constraintExists(seq, 'orders', 'orders_cancelledBy_fkey', transaction))) {
      await seq.query(
        `ALTER TABLE "public"."orders"
         ADD CONSTRAINT "orders_cancelledBy_fkey"
         FOREIGN KEY ("cancelledBy") REFERENCES "public"."users"("id")
         ON UPDATE CASCADE ON DELETE SET NULL;`,
        { transaction }
      );
    }

    if (!(await constraintExists(seq, 'orders', 'orders_inventoryRestoredBy_fkey', transaction))) {
      await seq.query(
        `ALTER TABLE "public"."orders"
         ADD CONSTRAINT "orders_inventoryRestoredBy_fkey"
         FOREIGN KEY ("inventoryRestoredBy") REFERENCES "public"."users"("id")
         ON UPDATE CASCADE ON DELETE SET NULL;`,
        { transaction }
      );
    }

    if (!(await constraintExists(seq, 'orders', 'orders_inventory_restoration_summary_obj_chk', transaction))) {
      await seq.query(
        `ALTER TABLE "public"."orders"
         ADD CONSTRAINT "orders_inventory_restoration_summary_obj_chk"
         CHECK ("inventoryRestorationSummary" IS NULL OR jsonb_typeof("inventoryRestorationSummary") = 'object');`,
        { transaction }
      );
    }
  },
};
