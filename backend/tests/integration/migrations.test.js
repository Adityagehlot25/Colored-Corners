const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { Sequelize } = require('sequelize');

const { runMigrations, getMigrationStatus, assertNoPendingMigrations } = require('../../src/migrations/migrator');

const ADMIN_URL = 'postgres://sidchauhan@127.0.0.1:5432/postgres';
const FRESH_DB = 'colored_corners_mig_fresh_test';
const LEGACY_DB = 'colored_corners_mig_legacy_test';

async function recreateTestDb(adminSeq, dbName) {
  await adminSeq.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE);`);
  await adminSeq.query(`CREATE DATABASE "${dbName}";`);
}

async function dropTestDb(adminSeq, dbName) {
  await adminSeq.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE);`);
}

describe('Migration Verification Tests (Isolated Fresh & Legacy Databases)', () => {
  let adminSeq;

  before(async () => {
    adminSeq = new Sequelize(ADMIN_URL, { dialect: 'postgres', logging: false });
    await adminSeq.authenticate();
  });

  after(async () => {
    await dropTestDb(adminSeq, FRESH_DB);
    await dropTestDb(adminSeq, LEGACY_DB);
    await adminSeq.close();
  });

  it('initializes a fresh isolated database cleanly and is idempotent on repeat runs', async () => {
    await recreateTestDb(adminSeq, FRESH_DB);
    const freshSeq = new Sequelize(`postgres://sidchauhan@127.0.0.1:5432/${FRESH_DB}`, {
      dialect: 'postgres',
      logging: false,
    });

    try {
      const beforeStatus = await getMigrationStatus(freshSeq);
      assert.equal(beforeStatus.applied.length, 0);
      assert.equal(beforeStatus.pending.length, 3);

      // Production safety guard must refuse boot when pending migrations exist
      await assert.rejects(() => assertNoPendingMigrations(freshSeq), /Pending database migrations detected/);

      const firstRun = await runMigrations(freshSeq);
      assert.equal(firstRun.executed.length, 3);

      // Repeat invocation must be safe no-op
      const secondRun = await runMigrations(freshSeq);
      assert.equal(secondRun.executed.length, 0);
      assert.equal(secondRun.alreadyApplied.length, 3);

      await assertNoPendingMigrations(freshSeq);

      const [tables] = await freshSeq.query(`
        SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename;
      `);
      const tableNames = tables.map((t) => t.tablename);
      for (const expected of [
        'SequelizeMeta',
        'users',
        'products',
        'product_variants',
        'product_images',
        'orders',
        'order_items',
        'carts',
        'cart_items',
        'reviews',
      ]) {
        assert.equal(tableNames.includes(expected), true, `Missing table ${expected}`);
      }
    } finally {
      await freshSeq.close();
    }
  });

  it('migrates a pre-Phase-1 legacy database non-destructively while preserving all data and upgrading FKs', async () => {
    await recreateTestDb(adminSeq, LEGACY_DB);
    const legacySeq = new Sequelize(`postgres://sidchauhan@127.0.0.1:5432/${LEGACY_DB}`, {
      dialect: 'postgres',
      logging: false,
    });

    try {
      // Build pre-Phase-1 schema (no inventoryMode, no isApprovedSeller, no product_variants, CASCADE FKs)
      await legacySeq.query(`
        CREATE TYPE "enum_products_status" AS ENUM ('DRAFT', 'ACTIVE', 'OUT_OF_STOCK');
        CREATE TYPE "enum_orders_status" AS ENUM ('PENDING', 'PAID', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED');
        CREATE TABLE "users" (
          "id" UUID PRIMARY KEY,
          "email" VARCHAR(255) NOT NULL UNIQUE,
          "passwordHash" VARCHAR(255),
          "firstName" VARCHAR(255),
          "lastName" VARCHAR(255),
          "role" VARCHAR(255) NOT NULL DEFAULT 'CUSTOMER',
          "authProvider" VARCHAR(255) NOT NULL DEFAULT 'local',
          "oauthId" VARCHAR(255) UNIQUE,
          "emailStatus" VARCHAR(255) NOT NULL DEFAULT 'UNVERIFIED',
          "verificationToken" VARCHAR(255),
          "verificationTokenExpires" TIMESTAMPTZ,
          "resetPasswordToken" VARCHAR(255),
          "resetPasswordExpires" TIMESTAMPTZ,
          "isSuspended" BOOLEAN DEFAULT false,
          "createdAt" TIMESTAMPTZ NOT NULL,
          "updatedAt" TIMESTAMPTZ NOT NULL
        );
        CREATE TABLE "products" (
          "id" UUID PRIMARY KEY,
          "sellerId" UUID NOT NULL,
          "sku" VARCHAR(255) NOT NULL UNIQUE,
          "name" VARCHAR(255) NOT NULL,
          "desc" TEXT,
          "price" NUMERIC(10,2) NOT NULL,
          "pStock" INTEGER NOT NULL DEFAULT 0,
          "status" "enum_products_status" DEFAULT 'DRAFT',
          "isFinalSale" BOOLEAN DEFAULT false,
          "category" VARCHAR(255) NOT NULL,
          "isPre" BOOLEAN DEFAULT false,
          "imgs" VARCHAR(255)[] DEFAULT ARRAY[]::VARCHAR(255)[],
          "facets" JSONB DEFAULT '{}'::jsonb,
          "averageRating" NUMERIC(3,1) DEFAULT 0,
          "totalReviews" INTEGER DEFAULT 0,
          "average_rating" NUMERIC(3,1) DEFAULT 0,
          "review_count" INTEGER DEFAULT 0,
          "createdAt" TIMESTAMPTZ NOT NULL,
          "updatedAt" TIMESTAMPTZ NOT NULL
        );
        CREATE TABLE "orders" (
          "id" UUID PRIMARY KEY,
          "userId" UUID NOT NULL REFERENCES "users"("id") ON UPDATE CASCADE ON DELETE CASCADE,
          "amount" NUMERIC(10,2) NOT NULL,
          "subtotal" NUMERIC(10,2) NOT NULL DEFAULT 0,
          "taxAmount" NUMERIC(10,2) NOT NULL DEFAULT 0,
          "discountAmount" NUMERIC(10,2) NOT NULL DEFAULT 0,
          "couponCode" VARCHAR(255),
          "shippingAddress" JSON,
          "status" "enum_orders_status" DEFAULT 'PENDING',
          "carrier" VARCHAR(255),
          "trackingId" VARCHAR(255),
          "rzpOrderId" VARCHAR(255),
          "rzpPaymentId" VARCHAR(255),
          "rzpSignature" VARCHAR(255),
          "createdAt" TIMESTAMPTZ NOT NULL,
          "updatedAt" TIMESTAMPTZ NOT NULL
        );
        CREATE TABLE "order_items" (
          "id" UUID PRIMARY KEY,
          "orderId" UUID NOT NULL REFERENCES "orders"("id") ON UPDATE CASCADE ON DELETE CASCADE,
          "productId" UUID NOT NULL REFERENCES "products"("id") ON UPDATE CASCADE ON DELETE CASCADE,
          "quantity" INTEGER NOT NULL,
          "priceAtPurchase" NUMERIC(10,2) NOT NULL,
          "createdAt" TIMESTAMPTZ NOT NULL,
          "updatedAt" TIMESTAMPTZ NOT NULL
        );
        CREATE TABLE "carts" (
          "id" UUID PRIMARY KEY,
          "userId" UUID REFERENCES "users"("id") ON UPDATE CASCADE ON DELETE SET NULL,
          "guestId" VARCHAR(255),
          "expiresAt" TIMESTAMPTZ,
          "createdAt" TIMESTAMPTZ NOT NULL,
          "updatedAt" TIMESTAMPTZ NOT NULL
        );
        CREATE TABLE "cart_items" (
          "id" UUID PRIMARY KEY,
          "cartId" UUID NOT NULL REFERENCES "carts"("id") ON UPDATE CASCADE ON DELETE CASCADE,
          "productId" UUID NOT NULL REFERENCES "products"("id") ON UPDATE CASCADE ON DELETE CASCADE,
          "quantity" INTEGER NOT NULL DEFAULT 1,
          "createdAt" TIMESTAMPTZ NOT NULL,
          "updatedAt" TIMESTAMPTZ NOT NULL
        );
        CREATE TABLE "reviews" (
          "id" UUID PRIMARY KEY,
          "productId" UUID NOT NULL REFERENCES "products"("id") ON UPDATE CASCADE ON DELETE CASCADE,
          "userId" UUID NOT NULL REFERENCES "users"("id") ON UPDATE CASCADE ON DELETE CASCADE,
          "rating" INTEGER NOT NULL,
          "title" VARCHAR(100),
          "comment" TEXT NOT NULL,
          "is_verified_purchase" BOOLEAN DEFAULT false,
          "createdAt" TIMESTAMPTZ NOT NULL,
          "updatedAt" TIMESTAMPTZ NOT NULL
        );
      `);

      // Seed legacy user, product, order, cart, and review
      const legacySellerId = crypto.randomUUID();
      const legacyCustomerId = crypto.randomUUID();
      const legacyProductId = crypto.randomUUID();
      const legacyOrderId = crypto.randomUUID();
      const legacyCartId = crypto.randomUUID();
      const legacyReviewId = crypto.randomUUID();

      await legacySeq.query(
        `INSERT INTO users (id, email, role, "emailStatus", "createdAt", "updatedAt")
         VALUES (:sellerId, 'old_seller@test.local', 'SELLER', 'VERIFIED', NOW(), NOW()),
                (:custId, 'old_cust@test.local', 'CUSTOMER', 'VERIFIED', NOW(), NOW());`,
        { replacements: { sellerId: legacySellerId, custId: legacyCustomerId } }
      );
      await legacySeq.query(
        `INSERT INTO products (id, "sellerId", sku, name, price, "pStock", status, category, "isPre", "createdAt", "updatedAt")
         VALUES (:pid, :sellerId, 'CLO-LEGACY-01', 'Legacy Jacket', 1299.50, 7, 'ACTIVE', 'Apparel', false, NOW(), NOW());`,
        { replacements: { pid: legacyProductId, sellerId: legacySellerId } }
      );
      await legacySeq.query(
        `INSERT INTO orders (id, "userId", amount, status, "createdAt", "updatedAt")
         VALUES (:oid, :custId, 1299.50, 'PAID', NOW(), NOW());`,
        { replacements: { oid: legacyOrderId, custId: legacyCustomerId } }
      );
      await legacySeq.query(
        `INSERT INTO order_items (id, "orderId", "productId", quantity, "priceAtPurchase", "createdAt", "updatedAt")
         VALUES (:id, :oid, :pid, 1, 1299.50, NOW(), NOW());`,
        { replacements: { id: crypto.randomUUID(), oid: legacyOrderId, pid: legacyProductId } }
      );
      await legacySeq.query(
        `INSERT INTO carts (id, "userId", "createdAt", "updatedAt")
         VALUES (:cid, :custId, NOW(), NOW());`,
        { replacements: { cid: legacyCartId, custId: legacyCustomerId } }
      );
      await legacySeq.query(
        `INSERT INTO cart_items (id, "cartId", "productId", quantity, "createdAt", "updatedAt")
         VALUES (:id, :cid, :pid, 2, NOW(), NOW());`,
        { replacements: { id: crypto.randomUUID(), cid: legacyCartId, pid: legacyProductId } }
      );
      await legacySeq.query(
        `INSERT INTO reviews (id, "productId", "userId", rating, comment, "createdAt", "updatedAt")
         VALUES (:rid, :pid, :custId, 5, 'Legacy review', NOW(), NOW());`,
        { replacements: { rid: legacyReviewId, pid: legacyProductId, custId: legacyCustomerId } }
      );

      // Run migrations on populated legacy database
      const run1 = await runMigrations(legacySeq);
      assert.equal(run1.executed.length, 3);

      // Repeat run must be safe no-op
      const run2 = await runMigrations(legacySeq);
      assert.equal(run2.executed.length, 0);

      // Verify existing data & defaults
      const [products] = await legacySeq.query(`SELECT * FROM products WHERE id = :pid;`, {
        replacements: { pid: legacyProductId },
      });
      assert.equal(products.length, 1);
      assert.equal(products[0].id, legacyProductId);
      assert.equal(products[0].price, '1299.50');
      assert.equal(products[0].pStock, 7);
      assert.equal(products[0].category, 'Apparel');
      assert.equal(products[0].inventoryMode, 'LEGACY');
      assert.equal(products[0].imageMode, 'LEGACY');

      const [sellers] = await legacySeq.query(`SELECT * FROM users WHERE id = :sid;`, {
        replacements: { sid: legacySellerId },
      });
      assert.equal(sellers[0].role, 'SELLER');
      assert.equal(sellers[0].isApprovedSeller, false);

      const [orderItemRows] = await legacySeq.query(`SELECT count(*)::int AS cnt FROM order_items WHERE "productId" = :pid;`, {
        replacements: { pid: legacyProductId },
      });
      const [cartItemRows] = await legacySeq.query(`SELECT count(*)::int AS cnt FROM cart_items WHERE "productId" = :pid;`, {
        replacements: { pid: legacyProductId },
      });
      const [reviewRows] = await legacySeq.query(`SELECT count(*)::int AS cnt FROM reviews WHERE "productId" = :pid;`, {
        replacements: { pid: legacyProductId },
      });
      assert.equal(orderItemRows[0].cnt, 1);
      assert.equal(cartItemRows[0].cnt, 1);
      assert.equal(reviewRows[0].cnt, 1);

      // Verify FK actions upgraded to RESTRICT ('r')
      const [fks] = await legacySeq.query(`
        SELECT conrelid::regclass::text AS tbl, confdeltype
        FROM pg_constraint
        WHERE conname IN ('order_items_productId_fkey', 'cart_items_productId_fkey', 'reviews_productId_fkey');
      `);
      assert.equal(fks.length, 3);
      for (const fk of fks) {
        assert.equal(fk.confdeltype, 'r', `Expected RESTRICT on ${fk.tbl}`);
      }
    } finally {
      await legacySeq.close();
    }
  });

  it('serializes concurrent migration execution with pinned advisory lock and releases lock cleanly', async () => {
    await recreateTestDb(adminSeq, FRESH_DB);
    const seqA = new Sequelize(`postgres://sidchauhan@127.0.0.1:5432/${FRESH_DB}`, {
      dialect: 'postgres',
      logging: false,
      pool: { max: 5, min: 0 },
    });
    const seqB = new Sequelize(`postgres://sidchauhan@127.0.0.1:5432/${FRESH_DB}`, {
      dialect: 'postgres',
      logging: false,
      pool: { max: 5, min: 0 },
    });

    try {
      const [resA, resB] = await Promise.all([
        runMigrations(seqA),
        runMigrations(seqB),
      ]);

      const totalExecuted = resA.executed.length + resB.executed.length;
      assert.equal(totalExecuted, 3, 'Exactly one runner should execute each migration');

      // Verify session advisory lock 63918274 is completely released across all sessions
      const [locks] = await adminSeq.query(`
        SELECT count(*)::int AS cnt
        FROM pg_locks
        WHERE locktype = 'advisory' AND objid = 63918274;
      `);
      assert.equal(locks[0].cnt, 0, 'Advisory lock should not remain held after migration completion');
    } finally {
      await seqA.close();
      await seqB.close();
    }
  });
});
