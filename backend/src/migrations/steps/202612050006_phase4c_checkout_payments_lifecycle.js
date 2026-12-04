/**
 * Migration 006: Phase 4C Secure Checkout, Payments Lifecycle & Cart-Owner Integrity.
 *
 * Non-destructive additive migration:
 * 1. Corrects `carts_owner_exclusive_chk` to enforce exact single ownership
 *    (`userId` XOR `guestId`). Inspects historical ownerless carts first: validates
 *    strictly when 0 ownerless carts exist, or preserves historical rows non-destructively
 *    while still blocking all new/updated ownerless or dual-owner carts.
 * 2. Extends `orders` with nullable Phase 4C financial lifecycle state, Test/Live
 *    environment identification, idempotency scoping, provider receipt, basket snapshot
 *    & reconciliation tracking, confirmation email tracking, and provider uniqueness indexes.
 *    Leaves historical pre-Phase-4C orders intact (`paymentState: NULL`).
 * 3. Adds `order_items_immutable_snapshot_trg` preventing ordinary UPDATE mutations to
 *    newly created purchase snapshot columns (`productNameAtPurchase IS NOT NULL`).
 * 4. Creates `payment_attempts` with database-enforced unique `rzpPaymentId` and RESTRICT FKs.
 * 5. Creates `webhook_events` with partial unique `("provider", "providerEventId")`
 *    deduplication index and sanitized operational summary storage.
 * 6. Creates `payment_resolutions` for durable manual external refund resolution tracking.
 */

const {
  PAYMENT_STATES,
  PAYMENT_ENVIRONMENTS,
  PAYMENT_ATTEMPT_STATUSES,
  PAYMENT_ATTEMPT_SOURCES,
  WEBHOOK_EVENT_STATUSES,
  MANUAL_RESOLUTION_STATUSES,
} = require('../../constants/commerceConstants');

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

    // 1. Correct carts_owner_exclusive_chk (exact XOR: userId IS NOT NULL XOR guestId IS NOT NULL)
    await seq.query(`LOCK TABLE "public"."carts" IN SHARE ROW EXCLUSIVE MODE;`, { transaction });

    const [ownerlessRows] = await seq.query(
      `SELECT COUNT(*)::int AS cnt
       FROM "public"."carts"
       WHERE "userId" IS NULL AND "guestId" IS NULL;`,
      { transaction }
    );
    const ownerlessCount = Number(ownerlessRows?.[0]?.cnt || 0);

    await seq.query(
      `ALTER TABLE "public"."carts" DROP CONSTRAINT IF EXISTS "carts_owner_exclusive_chk";`,
      { transaction }
    );

    await seq.query(
      `ALTER TABLE "public"."carts"
       ADD CONSTRAINT "carts_owner_exclusive_chk"
       CHECK (
         ("userId" IS NOT NULL AND "guestId" IS NULL) OR
         ("userId" IS NULL AND "guestId" IS NOT NULL)
       ) NOT VALID;`,
      { transaction }
    );

    if (ownerlessCount === 0) {
      await seq.query(
        `ALTER TABLE "public"."carts" VALIDATE CONSTRAINT "carts_owner_exclusive_chk";`,
        { transaction }
      );
    } else {
      console.warn(
        `Migration 006 notice: preserved ${ownerlessCount} historical ownerless cart row(s); carts_owner_exclusive_chk remains active for all new writes (NOT VALID for pre-existing rows).`
      );
    }

    // Align carts.userId FK with strict single-owner XOR check (CASCADE deletes ephemeral cart on user delete instead of attempting SET NULL)
    await seq.query(
      `ALTER TABLE "public"."carts" DROP CONSTRAINT IF EXISTS "carts_userId_fkey";`,
      { transaction }
    );
    await seq.query(
      `ALTER TABLE "public"."carts"
       ADD CONSTRAINT "carts_userId_fkey"
       FOREIGN KEY ("userId") REFERENCES "public"."users"("id")
       ON UPDATE CASCADE ON DELETE CASCADE;`,
      { transaction }
    );

    // 2. Extend `orders` with Phase 4C financial lifecycle, idempotency & reconciliation columns
    await seq.query(
      `ALTER TABLE "public"."orders"
       ADD COLUMN IF NOT EXISTS "paymentState" VARCHAR(40),
       ADD COLUMN IF NOT EXISTS "paymentEnvironment" VARCHAR(16),
       ADD COLUMN IF NOT EXISTS "currency" VARCHAR(8) NOT NULL DEFAULT 'INR',
       ADD COLUMN IF NOT EXISTS "idempotencyKey" VARCHAR(128),
       ADD COLUMN IF NOT EXISTS "checkoutRequestHash" VARCHAR(64),
       ADD COLUMN IF NOT EXISTS "providerReceipt" VARCHAR(40),
       ADD COLUMN IF NOT EXISTS "checkoutCartId" UUID,
       ADD COLUMN IF NOT EXISTS "checkoutCartSnapshot" JSONB,
       ADD COLUMN IF NOT EXISTS "cartReconciledAt" TIMESTAMPTZ,
       ADD COLUMN IF NOT EXISTS "confirmationEmailSentAt" TIMESTAMPTZ,
       ADD COLUMN IF NOT EXISTS "reservationExpiresAt" TIMESTAMPTZ,
       ADD COLUMN IF NOT EXISTS "providerOrderLeaseUntil" TIMESTAMPTZ,
       ADD COLUMN IF NOT EXISTS "providerOrderAttempts" INTEGER NOT NULL DEFAULT 0,
       ADD COLUMN IF NOT EXISTS "providerOrderError" VARCHAR(500),
       ADD COLUMN IF NOT EXISTS "paidAt" TIMESTAMPTZ,
       ADD COLUMN IF NOT EXISTS "expiredAt" TIMESTAMPTZ,
       ADD COLUMN IF NOT EXISTS "reconcilePendingCheck" BOOLEAN NOT NULL DEFAULT false,
       ADD COLUMN IF NOT EXISTS "lastReconcileAttemptAt" TIMESTAMPTZ,
       ADD COLUMN IF NOT EXISTS "lastReconcileError" VARCHAR(500);`,
      { transaction }
    );

    if (!(await constraintExists(seq, 'orders', 'orders_checkoutCartId_fkey', transaction))) {
      await seq.query(
        `ALTER TABLE "public"."orders"
         ADD CONSTRAINT "orders_checkoutCartId_fkey"
         FOREIGN KEY ("checkoutCartId") REFERENCES "public"."carts"("id")
         ON UPDATE CASCADE ON DELETE SET NULL;`,
        { transaction }
      );
    }

    const orderChecks = [
      [
        'orders_payment_state_chk',
        `CHECK ("paymentState" IS NULL OR "paymentState" IN (${sqlStringList(Object.values(PAYMENT_STATES))}))`,
      ],
      [
        'orders_payment_environment_chk',
        `CHECK ("paymentEnvironment" IS NULL OR "paymentEnvironment" IN (${sqlStringList(Object.values(PAYMENT_ENVIRONMENTS))}))`,
      ],
      ['orders_currency_chk', `CHECK ("currency" = 'INR')`],
      ['orders_provider_order_attempts_chk', `CHECK ("providerOrderAttempts" >= 0)`],
      [
        'orders_checkout_cart_snapshot_array_chk',
        `CHECK ("checkoutCartSnapshot" IS NULL OR jsonb_typeof("checkoutCartSnapshot") = 'array')`,
      ],
    ];

    for (const [conName, checkDef] of orderChecks) {
      if (!(await constraintExists(seq, 'orders', conName, transaction))) {
        await seq.query(
          `ALTER TABLE "public"."orders"
           ADD CONSTRAINT "${conName}" ${checkDef};`,
          { transaction }
        );
      }
    }

    // Normalize any blank whitespace provider IDs before adding unique partial indexes
    await seq.query(
      `UPDATE "public"."orders"
       SET "rzpOrderId" = NULL
       WHERE "rzpOrderId" IS NOT NULL AND BTRIM("rzpOrderId") = '';`,
      { transaction }
    );
    await seq.query(
      `UPDATE "public"."orders"
       SET "rzpPaymentId" = NULL
       WHERE "rzpPaymentId" IS NOT NULL AND BTRIM("rzpPaymentId") = '';`,
      { transaction }
    );

    await seq.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "orders_user_id_idempotency_key_uidx"
       ON "public"."orders" ("userId", "idempotencyKey")
       WHERE "idempotencyKey" IS NOT NULL;`,
      { transaction }
    );

    await seq.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "orders_provider_receipt_uidx"
       ON "public"."orders" ("providerReceipt")
       WHERE "providerReceipt" IS NOT NULL;`,
      { transaction }
    );

    await seq.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "orders_rzp_order_id_uidx"
       ON "public"."orders" ("rzpOrderId")
       WHERE "rzpOrderId" IS NOT NULL;`,
      { transaction }
    );

    await seq.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "orders_rzp_payment_id_uidx"
       ON "public"."orders" ("rzpPaymentId")
       WHERE "rzpPaymentId" IS NOT NULL;`,
      { transaction }
    );

    await seq.query(
      `CREATE INDEX IF NOT EXISTS "orders_payment_state_idx"
       ON "public"."orders" ("paymentState")
       WHERE "paymentState" IS NOT NULL;`,
      { transaction }
    );

    await seq.query(
      `CREATE INDEX IF NOT EXISTS "orders_user_id_created_at_idx"
       ON "public"."orders" ("userId", "createdAt" DESC);`,
      { transaction }
    );

    // 3. Protect newly created purchase snapshots on `order_items` against mutation
    await seq.query(
      `CREATE OR REPLACE FUNCTION "public"."cc_prevent_order_item_snapshot_mutation"()
       RETURNS TRIGGER AS $$
       BEGIN
         IF OLD."productNameAtPurchase" IS NOT NULL THEN
           IF NEW."orderId" IS DISTINCT FROM OLD."orderId"
             OR NEW."productId" IS DISTINCT FROM OLD."productId"
             OR NEW."variantId" IS DISTINCT FROM OLD."variantId"
             OR NEW."quantity" IS DISTINCT FROM OLD."quantity"
             OR NEW."priceAtPurchase" IS DISTINCT FROM OLD."priceAtPurchase"
             OR NEW."productNameAtPurchase" IS DISTINCT FROM OLD."productNameAtPurchase"
             OR NEW."variantSkuAtPurchase" IS DISTINCT FROM OLD."variantSkuAtPurchase"
             OR NEW."variantAttributesAtPurchase" IS DISTINCT FROM OLD."variantAttributesAtPurchase"
             OR NEW."categoryAtPurchase" IS DISTINCT FROM OLD."categoryAtPurchase"
             OR NEW."productImageUrlAtPurchase" IS DISTINCT FROM OLD."productImageUrlAtPurchase"
           THEN
             RAISE EXCEPTION 'OrderItem purchase snapshots are immutable once recorded'
               USING ERRCODE = '23514',
                     CONSTRAINT = 'order_items_immutable_snapshot_chk';
           END IF;
         END IF;
         RETURN NEW;
       END;
       $$ LANGUAGE plpgsql;`,
      { transaction }
    );

    await seq.query(
      `DROP TRIGGER IF EXISTS "order_items_immutable_snapshot_trg" ON "public"."order_items";
       CREATE TRIGGER "order_items_immutable_snapshot_trg"
       BEFORE UPDATE
       ON "public"."order_items"
       FOR EACH ROW
       EXECUTE FUNCTION "public"."cc_prevent_order_item_snapshot_mutation"();`,
      { transaction }
    );

    // 4. Durable `payment_attempts` table
    await seq.query(
      `CREATE TABLE IF NOT EXISTS "public"."payment_attempts" (
        "id" UUID NOT NULL,
        "orderId" UUID NOT NULL,
        "userId" UUID NOT NULL,
        "rzpOrderId" VARCHAR(255) NOT NULL,
        "rzpPaymentId" VARCHAR(255) NOT NULL,
        "rzpSignature" VARCHAR(255),
        "signatureVerified" BOOLEAN NOT NULL DEFAULT false,
        "providerVerified" BOOLEAN NOT NULL DEFAULT false,
        "environment" VARCHAR(16) NOT NULL,
        "status" VARCHAR(32) NOT NULL,
        "captured" BOOLEAN NOT NULL DEFAULT false,
        "amountPaise" INTEGER NOT NULL,
        "currency" VARCHAR(8) NOT NULL DEFAULT 'INR',
        "method" VARCHAR(64),
        "amountRefundedPaise" INTEGER NOT NULL DEFAULT 0,
        "refundStatus" VARCHAR(32),
        "errorCode" VARCHAR(128),
        "errorDescription" VARCHAR(500),
        "source" VARCHAR(32) NOT NULL,
        "authorizedAt" TIMESTAMPTZ,
        "capturedAt" TIMESTAMPTZ,
        "failedAt" TIMESTAMPTZ,
        "createdAt" TIMESTAMPTZ NOT NULL,
        "updatedAt" TIMESTAMPTZ NOT NULL,
        CONSTRAINT "payment_attempts_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "payment_attempts_rzp_payment_id_key" UNIQUE ("rzpPaymentId"),
        CONSTRAINT "payment_attempts_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "public"."orders"("id") ON UPDATE CASCADE ON DELETE RESTRICT,
        CONSTRAINT "payment_attempts_userId_fkey" FOREIGN KEY ("userId") REFERENCES "public"."users"("id") ON UPDATE CASCADE ON DELETE RESTRICT,
        CONSTRAINT "payment_attempts_environment_chk" CHECK ("environment" IN (${sqlStringList(Object.values(PAYMENT_ENVIRONMENTS))})),
        CONSTRAINT "payment_attempts_status_chk" CHECK ("status" IN (${sqlStringList(Object.values(PAYMENT_ATTEMPT_STATUSES))})),
        CONSTRAINT "payment_attempts_source_chk" CHECK ("source" IN (${sqlStringList(Object.values(PAYMENT_ATTEMPT_SOURCES))})),
        CONSTRAINT "payment_attempts_amount_non_negative_chk" CHECK ("amountPaise" >= 0),
        CONSTRAINT "payment_attempts_refunded_non_negative_chk" CHECK ("amountRefundedPaise" >= 0),
        CONSTRAINT "payment_attempts_currency_chk" CHECK ("currency" = 'INR')
      );`,
      { transaction }
    );

    await seq.query(
      `CREATE INDEX IF NOT EXISTS "payment_attempts_order_id_idx"
       ON "public"."payment_attempts" ("orderId");`,
      { transaction }
    );
    await seq.query(
      `CREATE INDEX IF NOT EXISTS "payment_attempts_rzp_order_id_idx"
       ON "public"."payment_attempts" ("rzpOrderId");`,
      { transaction }
    );
    await seq.query(
      `CREATE INDEX IF NOT EXISTS "payment_attempts_order_status_idx"
       ON "public"."payment_attempts" ("orderId", "status");`,
      { transaction }
    );

    // 5. Durable `webhook_events` table
    await seq.query(
      `CREATE TABLE IF NOT EXISTS "public"."webhook_events" (
        "id" UUID NOT NULL,
        "provider" VARCHAR(32) NOT NULL DEFAULT 'RAZORPAY',
        "providerEventId" VARCHAR(255),
        "eventType" VARCHAR(64) NOT NULL,
        "payloadHash" VARCHAR(64) NOT NULL,
        "rzpOrderId" VARCHAR(255),
        "rzpPaymentId" VARCHAR(255),
        "rzpRefundId" VARCHAR(255),
        "orderId" UUID,
        "status" VARCHAR(32) NOT NULL DEFAULT 'RECEIVED',
        "attempts" INTEGER NOT NULL DEFAULT 0,
        "lastError" VARCHAR(500),
        "sanitizedSummary" JSONB NOT NULL DEFAULT '{}'::jsonb,
        "receivedAt" TIMESTAMPTZ NOT NULL,
        "processedAt" TIMESTAMPTZ,
        "createdAt" TIMESTAMPTZ NOT NULL,
        "updatedAt" TIMESTAMPTZ NOT NULL,
        CONSTRAINT "webhook_events_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "webhook_events_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "public"."orders"("id") ON UPDATE CASCADE ON DELETE SET NULL,
        CONSTRAINT "webhook_events_status_chk" CHECK ("status" IN (${sqlStringList(Object.values(WEBHOOK_EVENT_STATUSES))})),
        CONSTRAINT "webhook_events_attempts_non_negative_chk" CHECK ("attempts" >= 0),
        CONSTRAINT "webhook_events_summary_object_chk" CHECK (jsonb_typeof("sanitizedSummary") = 'object')
      );`,
      { transaction }
    );

    await seq.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "webhook_events_provider_event_id_uidx"
       ON "public"."webhook_events" ("provider", "providerEventId")
       WHERE "providerEventId" IS NOT NULL;`,
      { transaction }
    );
    await seq.query(
      `CREATE INDEX IF NOT EXISTS "webhook_events_status_received_idx"
       ON "public"."webhook_events" ("status", "receivedAt");`,
      { transaction }
    );
    await seq.query(
      `CREATE INDEX IF NOT EXISTS "webhook_events_rzp_order_id_idx"
       ON "public"."webhook_events" ("rzpOrderId")
       WHERE "rzpOrderId" IS NOT NULL;`,
      { transaction }
    );
    await seq.query(
      `CREATE INDEX IF NOT EXISTS "webhook_events_rzp_payment_id_idx"
       ON "public"."webhook_events" ("rzpPaymentId")
       WHERE "rzpPaymentId" IS NOT NULL;`,
      { transaction }
    );

    // 6. Durable `payment_resolutions` table (manual external refund & anomaly tracking)
    await seq.query(
      `CREATE TABLE IF NOT EXISTS "public"."payment_resolutions" (
        "id" UUID NOT NULL,
        "orderId" UUID NOT NULL,
        "paymentAttemptId" UUID,
        "rzpOrderId" VARCHAR(255),
        "rzpPaymentId" VARCHAR(255) NOT NULL,
        "amountPaise" INTEGER NOT NULL,
        "currency" VARCHAR(8) NOT NULL DEFAULT 'INR',
        "environment" VARCHAR(16) NOT NULL,
        "reason" VARCHAR(64) NOT NULL,
        "details" VARCHAR(500),
        "status" VARCHAR(32) NOT NULL DEFAULT 'OPEN',
        "externalRefundId" VARCHAR(255),
        "refundedAmountPaise" INTEGER,
        "verifiedVia" VARCHAR(32),
        "resolvedAt" TIMESTAMPTZ,
        "createdAt" TIMESTAMPTZ NOT NULL,
        "updatedAt" TIMESTAMPTZ NOT NULL,
        CONSTRAINT "payment_resolutions_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "payment_resolutions_rzp_payment_id_key" UNIQUE ("rzpPaymentId"),
        CONSTRAINT "payment_resolutions_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "public"."orders"("id") ON UPDATE CASCADE ON DELETE RESTRICT,
        CONSTRAINT "payment_resolutions_paymentAttemptId_fkey" FOREIGN KEY ("paymentAttemptId") REFERENCES "public"."payment_attempts"("id") ON UPDATE CASCADE ON DELETE RESTRICT,
        CONSTRAINT "payment_resolutions_amount_positive_chk" CHECK ("amountPaise" > 0),
        CONSTRAINT "payment_resolutions_currency_chk" CHECK ("currency" = 'INR'),
        CONSTRAINT "payment_resolutions_environment_chk" CHECK ("environment" IN (${sqlStringList(Object.values(PAYMENT_ENVIRONMENTS))})),
        CONSTRAINT "payment_resolutions_status_chk" CHECK ("status" IN (${sqlStringList(Object.values(MANUAL_RESOLUTION_STATUSES))})),
        CONSTRAINT "payment_resolutions_refunded_non_negative_chk" CHECK ("refundedAmountPaise" IS NULL OR "refundedAmountPaise" >= 0)
      );`,
      { transaction }
    );

    await seq.query(
      `CREATE INDEX IF NOT EXISTS "payment_resolutions_order_id_idx"
       ON "public"."payment_resolutions" ("orderId");`,
      { transaction }
    );
    await seq.query(
      `CREATE INDEX IF NOT EXISTS "payment_resolutions_status_idx"
       ON "public"."payment_resolutions" ("status");`,
      { transaction }
    );
  },
};
