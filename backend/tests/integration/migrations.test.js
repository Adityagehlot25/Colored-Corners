const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Sequelize } = require('sequelize');

const {
  getMigrationFiles,
  runMigrations,
  getMigrationStatus,
  assertNoPendingMigrations,
} = require('../../src/migrations/migrator');

const ADMIN_URL = 'postgres://sidchauhan@127.0.0.1:5432/postgres';
const FRESH_DB = 'colored_corners_mig_fresh_test';
const LEGACY_DB = 'colored_corners_mig_legacy_test';
const PHASE3_DB = 'colored_corners_mig_phase3_test';
const ALLOWED_MIGRATION_TEST_DBS = new Set([FRESH_DB, LEGACY_DB, PHASE3_DB]);

function assertSafeMigrationDbName(dbName) {
  if (!ALLOWED_MIGRATION_TEST_DBS.has(dbName)) {
    throw new Error(`SAFETY ABORT: Refusing to drop/recreate non-allowlisted test DB "${dbName}".`);
  }
}

async function recreateTestDb(adminSeq, dbName) {
  assertSafeMigrationDbName(dbName);
  const [[meta]] = await adminSeq.query('SELECT current_database() AS db;');
  assert.equal(meta.db, 'postgres');
  await adminSeq.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE);`);
  await adminSeq.query(`CREATE DATABASE "${dbName}";`);
}

async function dropTestDb(adminSeq, dbName) {
  assertSafeMigrationDbName(dbName);
  await adminSeq.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE);`);
}

describe('Migration Verification Tests (Isolated Fresh, Legacy & Phase 3 Databases)', () => {
  let adminSeq;
  const expectedMigrationFiles = getMigrationFiles();

  before(async () => {
    adminSeq = new Sequelize(ADMIN_URL, { dialect: 'postgres', logging: false });
    await adminSeq.authenticate();
  });

  after(async () => {
    await dropTestDb(adminSeq, FRESH_DB);
    await dropTestDb(adminSeq, LEGACY_DB);
    await dropTestDb(adminSeq, PHASE3_DB);
    await adminSeq.close();
  });

  it('initializes a fresh isolated database cleanly and is idempotent on repeat runs', async () => {
    assert.equal(expectedMigrationFiles.length, 9);
    assert.equal(
      expectedMigrationFiles[3],
      '202612040004_phase4a_variant_commerce_foundation.js'
    );
    assert.equal(
      expectedMigrationFiles[4],
      '202612050005_phase4b_cart_identity_uniqueness.js'
    );
    assert.equal(
      expectedMigrationFiles[5],
      '202612050006_phase4c_checkout_payments_lifecycle.js'
    );
    assert.equal(
      expectedMigrationFiles[6],
      '202612050007_phase4d_refund_accounting_and_cancellation.js'
    );
    assert.equal(
      expectedMigrationFiles[7],
      '202612240008_phase5b1b_user_session_version.js'
    );

    await recreateTestDb(adminSeq, FRESH_DB);
    const freshSeq = new Sequelize(`postgres://sidchauhan@127.0.0.1:5432/${FRESH_DB}`, {
      dialect: 'postgres',
      logging: false,
    });

    try {
      const beforeStatus = await getMigrationStatus(freshSeq);
      assert.equal(beforeStatus.applied.length, 0);
      assert.equal(beforeStatus.pending.length, expectedMigrationFiles.length);

      // Production safety guard must refuse boot when pending migrations exist
      await assert.rejects(() => assertNoPendingMigrations(freshSeq), /Pending database migrations detected/);

      const firstRun = await runMigrations(freshSeq);
      assert.equal(firstRun.executed.length, expectedMigrationFiles.length);

      // Repeat invocation must be safe no-op
      const secondRun = await runMigrations(freshSeq);
      assert.equal(secondRun.executed.length, 0);
      assert.equal(secondRun.alreadyApplied.length, expectedMigrationFiles.length);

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
        'payment_attempts',
        'webhook_events',
        'payment_resolutions',
        'inventory_reservations',
        'carts',
        'cart_items',
        'reviews',
      ]) {
        assert.equal(tableNames.includes(expected), true, `Missing table ${expected}`);
      }

      // Clean DB validates strict carts_owner_exclusive_chk XOR constraint and blocks ownerless/dual-owner inserts
      const [[chkRow]] = await freshSeq.query(
        `SELECT convalidated FROM pg_constraint WHERE conname = 'carts_owner_exclusive_chk';`
      );
      assert.equal(chkRow?.convalidated, true);
      await assert.rejects(
        () =>
          freshSeq.query(
            `INSERT INTO carts (id, "userId", "guestId", "createdAt", "updatedAt")
             VALUES (:id, NULL, NULL, NOW(), NOW());`,
            { replacements: { id: crypto.randomUUID() } }
          ),
        (err) => err.parent?.constraint === 'carts_owner_exclusive_chk'
      );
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
        CREATE UNIQUE INDEX "legacy_custom_cart_prod_uidx" ON "cart_items" ("cartId", "productId");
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
      assert.equal(run1.executed.length, expectedMigrationFiles.length);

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

      const [orders] = await legacySeq.query(`SELECT * FROM orders WHERE id = :oid;`, {
        replacements: { oid: legacyOrderId },
      });
      assert.equal(orders[0].amount, '1299.50');
      assert.equal(orders[0].shippingAmount, null);

      const [orderItemRows] = await legacySeq.query(`SELECT * FROM order_items WHERE "productId" = :pid;`, {
        replacements: { pid: legacyProductId },
      });
      const [cartItemRows] = await legacySeq.query(`SELECT * FROM cart_items WHERE "productId" = :pid;`, {
        replacements: { pid: legacyProductId },
      });
      const [reviewRows] = await legacySeq.query(`SELECT count(*)::int AS cnt FROM reviews WHERE "productId" = :pid;`, {
        replacements: { pid: legacyProductId },
      });
      assert.equal(orderItemRows.length, 1);
      assert.equal(orderItemRows[0].variantId, null);
      assert.equal(orderItemRows[0].productNameAtPurchase, null);
      assert.equal(cartItemRows.length, 1);
      assert.equal(cartItemRows[0].variantId, null);
      assert.equal(reviewRows[0].cnt, 1);

      // Verify legacy custom-named cart index dropped & partial unique indexes created
      const [cartIndexes] = await legacySeq.query(`
        SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'cart_items';
      `);
      const cartIndexNames = cartIndexes.map((r) => r.indexname);
      assert.equal(cartIndexNames.includes('legacy_custom_cart_prod_uidx'), false);
      assert.equal(cartIndexNames.includes('cart_items_cart_product_legacy_uidx'), true);
      assert.equal(cartIndexNames.includes('cart_items_cart_variant_uidx'), true);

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

  it('upgrades a populated Phase 3 database (001-003) cleanly to Phase 4A without altering historical records', async () => {
    await recreateTestDb(adminSeq, PHASE3_DB);
    const phase3Seq = new Sequelize(`postgres://sidchauhan@127.0.0.1:5432/${PHASE3_DB}`, {
      dialect: 'postgres',
      logging: false,
    });

    try {
      const pre4Run = await runMigrations(phase3Seq, {
        onlyFiles: expectedMigrationFiles.slice(0, 3),
      });
      assert.equal(pre4Run.executed.length, 3);

      // Populate Phase 3 data across users, legacy + variant products, variants, images, carts, orders
      const sellerId = crypto.randomUUID();
      const customerId = crypto.randomUUID();
      const legacyProdId = crypto.randomUUID();
      const variantProdId = crypto.randomUUID();
      const variantId = crypto.randomUUID();
      const imageId = crypto.randomUUID();
      const cartId = crypto.randomUUID();
      const orderId = crypto.randomUUID();
      const orderItemId = crypto.randomUUID();

      await phase3Seq.query(
        `INSERT INTO users (id, email, role, "emailStatus", "isApprovedSeller", "createdAt", "updatedAt")
         VALUES (:sellerId, 'p3_seller@test.local', 'SELLER', 'VERIFIED', true, NOW(), NOW()),
                (:custId, 'p3_cust@test.local', 'CUSTOMER', 'VERIFIED', false, NOW(), NOW());`,
        { replacements: { sellerId, custId: customerId } }
      );
      await phase3Seq.query(
        `INSERT INTO products (id, "sellerId", sku, name, price, "pStock", status, category, "isPre", "inventoryMode", "imageMode", imgs, "createdAt", "updatedAt")
         VALUES (:legId, :sellerId, 'LEG-P3-01', 'Phase 3 Legacy Mug', 350.00, 5, 'ACTIVE', 'Tableware', false, 'LEGACY', 'LEGACY', ARRAY['https://example.com/mug.jpg'], NOW(), NOW()),
                (:varProdId, :sellerId, 'PRD-BD-P30001', 'Phase 3 Draft Quilt', 1999.00, 8, 'DRAFT', 'Beddings', false, 'VARIANT', 'MANAGED', ARRAY['https://res.cloudinary.com/demo/image/upload/v1/coloured-corners/test/products/p3.png'], NOW(), NOW());`,
        { replacements: { legId: legacyProdId, varProdId: variantProdId, sellerId } }
      );
      await phase3Seq.query(
        `INSERT INTO product_variants (id, "productId", sku, attributes, "combinationKey", price, stock, "isActive", "createdAt", "updatedAt")
         VALUES (:vid, :varProdId, 'BD-P3-SAG', '{"color":"Sage"}'::jsonb, '[["color","sage"]]', 1999.00, 8, true, NOW(), NOW());`,
        { replacements: { vid: variantId, varProdId: variantProdId } }
      );
      await phase3Seq.query(
        `INSERT INTO product_images (id, "uploadedBy", "productId", "sortOrder", "assetId", "publicId", "secureUrl", state, "createdAt", "updatedAt")
         VALUES (:imgId, :sellerId, :varProdId, 0, 'p3-asset-1', 'coloured-corners/test/products/p3', 'https://res.cloudinary.com/demo/image/upload/v1/coloured-corners/test/products/p3.png', 'ATTACHED', NOW(), NOW());`,
        { replacements: { imgId: imageId, sellerId, varProdId: variantProdId } }
      );
      await phase3Seq.query(
        `INSERT INTO carts (id, "userId", "createdAt", "updatedAt") VALUES (:cid, :custId, NOW(), NOW());`,
        { replacements: { cid: cartId, custId: customerId } }
      );
      await phase3Seq.query(
        `INSERT INTO cart_items (id, "cartId", "productId", quantity, "createdAt", "updatedAt") VALUES (:id, :cid, :legId, 2, NOW(), NOW());`,
        { replacements: { id: crypto.randomUUID(), cid: cartId, legId: legacyProdId } }
      );
      await phase3Seq.query(
        `INSERT INTO orders (id, "userId", amount, subtotal, "taxAmount", "discountAmount", status, "createdAt", "updatedAt")
         VALUES (:oid, :custId, 700.00, 0, 0, 0, 'PAID', NOW(), NOW());`,
        { replacements: { oid: orderId, custId: customerId } }
      );
      await phase3Seq.query(
        `INSERT INTO order_items (id, "orderId", "productId", quantity, "priceAtPurchase", "createdAt", "updatedAt")
         VALUES (:oiId, :oid, :legId, 2, 350.00, NOW(), NOW());`,
        { replacements: { oiId: orderItemId, oid: orderId, legId: legacyProdId } }
      );

      // Apply migration 004
      const upgradeRun = await runMigrations(phase3Seq, {
        onlyFiles: [expectedMigrationFiles[3]],
      });
      assert.deepEqual(upgradeRun.executed, [
        '202612040004_phase4a_variant_commerce_foundation.js',
      ]);

      // Verify all records preserved intact without fabricated shipping/variant/snapshot data
      const [[orderRow]] = await phase3Seq.query(`SELECT * FROM orders WHERE id = :oid;`, {
        replacements: { oid: orderId },
      });
      assert.equal(orderRow.amount, '700.00');
      assert.equal(orderRow.shippingAmount, null);

      const [[oiRow]] = await phase3Seq.query(`SELECT * FROM order_items WHERE id = :oiId;`, {
        replacements: { oiId: orderItemId },
      });
      assert.equal(oiRow.variantId, null);
      assert.equal(oiRow.priceAtPurchase, '350.00');
      assert.equal(oiRow.productNameAtPurchase, null);

      const [[ciRow]] = await phase3Seq.query(`SELECT * FROM cart_items WHERE "cartId" = :cid;`, {
        replacements: { cid: cartId },
      });
      assert.equal(ciRow.variantId, null);
      assert.equal(ciRow.quantity, 2);

      const [[imgRow]] = await phase3Seq.query(`SELECT * FROM product_images WHERE id = :imgId;`, {
        replacements: { imgId: imageId },
      });
      assert.equal(imgRow.state, 'ATTACHED');
    } finally {
      await phase3Seq.close();
    }
  });

  it('rolls back schema changes and SequelizeMeta cleanly when a migration fails mid-transaction', async () => {
    await recreateTestDb(adminSeq, FRESH_DB);
    const rollbackSeq = new Sequelize(`postgres://sidchauhan@127.0.0.1:5432/${FRESH_DB}`, {
      dialect: 'postgres',
      logging: false,
    });

    const tmpFailDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-fail-mig-'));
    try {
      await runMigrations(rollbackSeq);

      fs.writeFileSync(
        path.join(tmpFailDir, '999999999999_failing_probe.js'),
        `module.exports = {
          async up({ queryInterface, transaction }) {
            await queryInterface.sequelize.query(
              'CREATE TABLE "public"."mig_rollback_probe" ("id" UUID PRIMARY KEY);',
              { transaction }
            );
            throw new Error('Simulated mid-migration failure');
          },
        };`
      );

      await assert.rejects(
        () => runMigrations(rollbackSeq, { stepsDir: tmpFailDir }),
        /Simulated mid-migration failure/
      );

      const [[probeCheck]] = await rollbackSeq.query(
        `SELECT to_regclass('public."mig_rollback_probe"') AS reg;`
      );
      assert.equal(probeCheck.reg, null);

      const [metaRows] = await rollbackSeq.query(
        `SELECT "name" FROM "SequelizeMeta" WHERE "name" = '999999999999_failing_probe.js';`
      );
      assert.equal(metaRows.length, 0);
    } finally {
      fs.rmSync(tmpFailDir, { recursive: true, force: true });
      await rollbackSeq.close();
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
      assert.equal(totalExecuted, expectedMigrationFiles.length, 'Exactly one runner should execute each migration');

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

  it('consolidates duplicate historical carts non-destructively when applying Phase 4B migration 005', async () => {
    await recreateTestDb(adminSeq, PHASE3_DB);
    const seq = new Sequelize(`postgres://sidchauhan@127.0.0.1:5432/${PHASE3_DB}`, {
      dialect: 'postgres',
      logging: false,
    });

    try {
      await runMigrations(seq, {
        onlyFiles: [
          '202612030001_initial_legacy_schema_baseline.js',
          '202612030002_phase1_product_variants_and_seller_approval.js',
          '202612030003_phase2_product_images.js',
          '202612040004_phase4a_variant_commerce_foundation.js',
        ],
      });

      const userId = crypto.randomUUID();
      const sellerId = crypto.randomUUID();
      const prodId = crypto.randomUUID();
      const varAId = crypto.randomUUID();
      const varBId = crypto.randomUUID();
      const cartOldId = crypto.randomUUID();
      const cartNewId = crypto.randomUUID();
      const guestId = `guest_${crypto.randomUUID()}`;
      const guestOldId = crypto.randomUUID();
      const guestNewId = crypto.randomUUID();

      await seq.query(
        `INSERT INTO users (id, email, role, "authProvider", "emailStatus", "isApprovedSeller", "createdAt", "updatedAt")
         VALUES
           (:userId, 'dup_cust@test.local', 'CUSTOMER', 'local', 'VERIFIED', false, NOW(), NOW()),
           (:sellerId, 'dup_seller@test.local', 'SELLER', 'local', 'VERIFIED', true, NOW(), NOW());`,
        { replacements: { userId, sellerId } }
      );

      await seq.query(
        `INSERT INTO products (id, "sellerId", sku, name, price, "pStock", status, category, "inventoryMode", "imageMode", imgs, facets, "createdAt", "updatedAt")
         VALUES (:prodId, :sellerId, 'PRD-TW-DUP1', 'Duplicate Merge Mug', 450.00, 10, 'ACTIVE', 'Tableware', 'VARIANT', 'LEGACY', ARRAY[]::varchar[], '{}'::jsonb, NOW(), NOW());`,
        { replacements: { prodId, sellerId } }
      );

      await seq.query(
        `INSERT INTO product_variants (id, "productId", sku, attributes, "combinationKey", price, stock, "isActive", "createdAt", "updatedAt")
         VALUES
           (:varAId, :prodId, 'TW-DUP-A', '{"color":"Sage"}'::jsonb, '[["color","sage"]]', 450.00, 5, true, NOW(), NOW()),
           (:varBId, :prodId, 'TW-DUP-B', '{"color":"Oat"}'::jsonb, '[["color","oat"]]', 500.00, 5, true, NOW(), NOW());`,
        { replacements: { varAId, varBId, prodId } }
      );

      await seq.query(
        `INSERT INTO carts (id, "userId", "guestId", "expiresAt", "createdAt", "updatedAt")
         VALUES
           (:cartOldId, :userId, NULL, NULL, NOW() - interval '2 days', NOW() - interval '2 days'),
           (:cartNewId, :userId, NULL, NULL, NOW() - interval '1 day', NOW() - interval '1 day'),
           (:guestOldId, NULL, :guestId, NOW() + interval '5 days', NOW() - interval '2 days', NOW() - interval '2 days'),
           (:guestNewId, NULL, :guestId, NOW() + interval '6 days', NOW() - interval '1 day', NOW() - interval '1 day');`,
        { replacements: { cartOldId, cartNewId, guestOldId, guestNewId, userId, guestId } }
      );

      await seq.query(
        `INSERT INTO cart_items (id, "cartId", "productId", "variantId", quantity, "createdAt", "updatedAt")
         VALUES
           (:i1, :cartOldId, :prodId, :varAId, 2, NOW(), NOW()),
           (:i2, :cartOldId, :prodId, :varBId, 1, NOW(), NOW()),
           (:i3, :cartNewId, :prodId, :varAId, 3, NOW(), NOW()),
           (:i4, :guestOldId, :prodId, :varBId, 4, NOW(), NOW());`,
        {
          replacements: {
            i1: crypto.randomUUID(),
            i2: crypto.randomUUID(),
            i3: crypto.randomUUID(),
            i4: crypto.randomUUID(),
            cartOldId,
            cartNewId,
            guestOldId,
            prodId,
            varAId,
            varBId,
          },
        }
      );

      const migRes = await runMigrations(seq, {
        onlyFiles: ['202612050006_phase4c_checkout_payments_lifecycle.js', '202612050005_phase4b_cart_identity_uniqueness.js'].filter(
          (f) => f === '202612050005_phase4b_cart_identity_uniqueness.js'
        ),
      });
      assert.deepEqual(migRes.executed, ['202612050005_phase4b_cart_identity_uniqueness.js']);

      const [userCarts] = await seq.query(`SELECT id FROM carts WHERE "userId" = :userId;`, {
        replacements: { userId },
      });
      assert.equal(userCarts.length, 1);
      assert.equal(userCarts[0].id, cartNewId);

      const [userItems] = await seq.query(
        `SELECT "variantId", quantity FROM cart_items WHERE "cartId" = :cid ORDER BY "variantId" ASC;`,
        { replacements: { cid: cartNewId } }
      );
      assert.equal(userItems.length, 2);
      assert.equal(userItems.find((i) => i.variantId === varAId).quantity, 5);
      assert.equal(userItems.find((i) => i.variantId === varBId).quantity, 1);

      const [guestCarts] = await seq.query(`SELECT id FROM carts WHERE "guestId" = :guestId;`, {
        replacements: { guestId },
      });
      assert.equal(guestCarts.length, 1);
      assert.equal(guestCarts[0].id, guestNewId);

      const [guestItems] = await seq.query(
        `SELECT "variantId", quantity FROM cart_items WHERE "cartId" = :cid;`,
        { replacements: { cid: guestNewId } }
      );
      assert.equal(guestItems.length, 1);
      assert.equal(guestItems[0].variantId, varBId);
      assert.equal(guestItems[0].quantity, 4);

      // Unique indexes reject duplicate userId / guestId carts
      await assert.rejects(
        () =>
          seq.query(
            `INSERT INTO carts (id, "userId", "guestId", "createdAt", "updatedAt")
             VALUES (:id, :userId, NULL, NOW(), NOW());`,
            { replacements: { id: crypto.randomUUID(), userId } }
          ),
        (err) => err.parent?.constraint === 'carts_user_id_uidx'
      );
    } finally {
      await seq.close();
    }
  });

  it('upgrades a Phase 4B database with historical orders & ownerless carts cleanly via Migration 006 and enforces snapshot immutability', async () => {
    await recreateTestDb(adminSeq, PHASE3_DB);
    const seq = new Sequelize(`postgres://sidchauhan@127.0.0.1:5432/${PHASE3_DB}`, {
      dialect: 'postgres',
      logging: false,
    });

    try {
      await runMigrations(seq, {
        onlyFiles: [
          '202612030001_initial_legacy_schema_baseline.js',
          '202612030002_phase1_product_variants_and_seller_approval.js',
          '202612030003_phase2_product_images.js',
          '202612040004_phase4a_variant_commerce_foundation.js',
          '202612050005_phase4b_cart_identity_uniqueness.js',
        ],
      });

      const userId = crypto.randomUUID();
      const sellerId = crypto.randomUUID();
      const prodId = crypto.randomUUID();
      const orderId = crypto.randomUUID();
      const orderItemId = crypto.randomUUID();
      const ownerlessCartId = crypto.randomUUID();

      await seq.query(
        `INSERT INTO users (id, email, role, "authProvider", "emailStatus", "isApprovedSeller", "createdAt", "updatedAt")
         VALUES
           (:userId, 'hist_cust@test.local', 'CUSTOMER', 'local', 'VERIFIED', false, NOW(), NOW()),
           (:sellerId, 'hist_seller@test.local', 'SELLER', 'local', 'VERIFIED', true, NOW(), NOW());`,
        { replacements: { userId, sellerId } }
      );

      await seq.query(
        `INSERT INTO products (id, "sellerId", sku, name, price, "pStock", status, category, "inventoryMode", "imageMode", imgs, facets, "createdAt", "updatedAt")
         VALUES (:prodId, :sellerId, 'PRD-HIST-01', 'Historical Ceramic', 550.00, 3, 'ACTIVE', 'Tableware', 'LEGACY', 'LEGACY', ARRAY[]::varchar[], '{}'::jsonb, NOW(), NOW());`,
        { replacements: { prodId, sellerId } }
      );

      await seq.query(
        `INSERT INTO orders (id, "userId", amount, subtotal, status, "shippingAddress", "createdAt", "updatedAt")
         VALUES (:orderId, :userId, 550.00, 550.00, 'PAID', '{"city":"Mumbai"}'::jsonb, NOW(), NOW());`,
        { replacements: { orderId, userId } }
      );

      await seq.query(
        `INSERT INTO order_items (id, "orderId", "productId", quantity, "priceAtPurchase", "productNameAtPurchase", "createdAt", "updatedAt")
         VALUES (:orderItemId, :orderId, :prodId, 1, 550.00, 'Historical Ceramic', NOW(), NOW());`,
        { replacements: { orderItemId, orderId, prodId } }
      );

      // Historical ownerless cart row that existed under Migration 005
      await seq.query(
        `INSERT INTO carts (id, "userId", "guestId", "createdAt", "updatedAt")
         VALUES (:ownerlessCartId, NULL, NULL, NOW(), NOW());`,
        { replacements: { ownerlessCartId } }
      );

      const migRes = await runMigrations(seq);
      assert.deepEqual(migRes.executed, [
        '202612050006_phase4c_checkout_payments_lifecycle.js',
        '202612050007_phase4d_refund_accounting_and_cancellation.js',
        '202612240008_phase5b1b_user_session_version.js',
        '202612240009_batch02_saved_addresses.js',
      ]);

      // Historical rows remain intact
      const [[histOrder]] = await seq.query(
        `SELECT status, "paymentState", "shippingAmount" FROM orders WHERE id = :orderId;`,
        { replacements: { orderId } }
      );
      assert.equal(histOrder.status, 'PAID');
      assert.equal(histOrder.paymentState, null);
      assert.equal(histOrder.shippingAmount, null);

      const [[histCart]] = await seq.query(`SELECT id FROM carts WHERE id = :ownerlessCartId;`, {
        replacements: { ownerlessCartId },
      });
      assert.equal(histCart.id, ownerlessCartId);

      // Constraint remains active for new writes even when historical ownerless row was preserved
      await assert.rejects(
        () =>
          seq.query(
            `INSERT INTO carts (id, "userId", "guestId", "createdAt", "updatedAt")
             VALUES (:id, NULL, NULL, NOW(), NOW());`,
            { replacements: { id: crypto.randomUUID() } }
          ),
        (err) => err.parent?.constraint === 'carts_owner_exclusive_chk'
      );

      // order_items_immutable_snapshot_trg prevents tampering with financial snapshot columns
      await assert.rejects(
        () =>
          seq.query(
            `UPDATE order_items SET "priceAtPurchase" = 1.00 WHERE id = :orderItemId;`,
            { replacements: { orderItemId } }
          ),
        /immutable/i
      );

      const [[fkRow]] = await seq.query(
        `SELECT confdeltype FROM pg_constraint WHERE conname = 'carts_userId_fkey';`
      );
      assert.equal(fkRow?.confdeltype, 'c');
    } finally {
      await seq.close();
    }
  });

  it('upgrades a Phase 4C database via Migration 007 idempotently and enforces Phase 4D constraints', async () => {
    await recreateTestDb(adminSeq, PHASE3_DB);
    const seq = new Sequelize(`postgres://sidchauhan@127.0.0.1:5432/${PHASE3_DB}`, {
      dialect: 'postgres',
      logging: false,
    });

    try {
      await runMigrations(seq, {
        onlyFiles: [
          '202612030001_initial_legacy_schema_baseline.js',
          '202612030002_phase1_product_variants_and_seller_approval.js',
          '202612030003_phase2_product_images.js',
          '202612040004_phase4a_variant_commerce_foundation.js',
          '202612050005_phase4b_cart_identity_uniqueness.js',
          '202612050006_phase4c_checkout_payments_lifecycle.js',
        ],
      });

      const userId = crypto.randomUUID();
      const orderId = crypto.randomUUID();
      const resId = crypto.randomUUID();

      await seq.query(
        `INSERT INTO users (id, email, role, "authProvider", "emailStatus", "isApprovedSeller", "createdAt", "updatedAt")
         VALUES (:userId, 'm7_cust@test.local', 'CUSTOMER', 'local', 'VERIFIED', false, NOW(), NOW());`,
        { replacements: { userId } }
      );
      await seq.query(
        `INSERT INTO orders (id, "userId", amount, subtotal, "shippingAmount", status, "paymentState", "createdAt", "updatedAt")
         VALUES (:orderId, :userId, 550.00, 500.00, 50.00, 'PAID', 'FINALIZED', NOW(), NOW());`,
        { replacements: { orderId, userId } }
      );
      await seq.query(
        `INSERT INTO payment_resolutions (id, "orderId", "rzpPaymentId", "amountPaise", currency, environment, reason, status, "createdAt", "updatedAt")
         VALUES (:resId, :orderId, 'pay_m7_existing', 55000, 'INR', 'TEST', 'LATE_PAYMENT_OUT_OF_STOCK', 'OPEN', NOW(), NOW());`,
        { replacements: { resId, orderId } }
      );

      const migRes = await runMigrations(seq);
      assert.deepEqual(migRes.executed, [
        '202612050007_phase4d_refund_accounting_and_cancellation.js',
        '202612240008_phase5b1b_user_session_version.js',
        '202612240009_batch02_saved_addresses.js',
      ]);

      // Re-running migration step on upgraded DB is a clean no-op
      const migAgain = await runMigrations(seq);
      assert.equal(migAgain.executed.length, 0);

      // Existing PaymentResolution row gets default empty object refundRecords
      const [[resRow]] = await seq.query(
        `SELECT status, "refundRecords" FROM payment_resolutions WHERE id = :resId;`,
        { replacements: { resId } }
      );
      assert.equal(resRow.status, 'OPEN');
      assert.deepEqual(resRow.refundRecords, {});

      // PARTIALLY_REFUNDED status is allowed; non-object refundRecords & bad status rejected
      await seq.query(
        `UPDATE payment_resolutions SET status = 'PARTIALLY_REFUNDED', "refundRecords" = '{"rfnd_1":{"amountPaise":10000}}'::jsonb WHERE id = :resId;`,
        { replacements: { resId } }
      );
      await assert.rejects(
        () =>
          seq.query(
            `UPDATE payment_resolutions SET "refundRecords" = '[]'::jsonb WHERE id = :resId;`,
            { replacements: { resId } }
          ),
        (err) => err.parent?.constraint === 'payment_resolutions_refund_records_obj_chk'
      );
      await assert.rejects(
        () =>
          seq.query(
            `UPDATE payment_resolutions SET status = 'BOGUS_STATUS' WHERE id = :resId;`,
            { replacements: { resId } }
          ),
        (err) => err.parent?.constraint === 'payment_resolutions_status_chk'
      );
      await assert.rejects(
        () =>
          seq.query(
            `INSERT INTO payment_attempts (id, "orderId", "userId", "rzpOrderId", "rzpPaymentId", "amountPaise", currency, environment, status, source, "refundRecords", "createdAt", "updatedAt")
             VALUES (:id, :orderId, :userId, 'order_bad', 'pay_bad_mig7', 55000, 'INR', 'TEST', 'CAPTURED', 'WEBHOOK', '[]'::jsonb, NOW(), NOW());`,
            { replacements: { id: crypto.randomUUID(), orderId, userId } }
          ),
        (err) => err.parent?.constraint === 'payment_attempts_refund_records_obj_chk'
      );

      // orders cancellation and restoration columns exist cleanly
      const [[orderCols]] = await seq.query(
        `SELECT "cancelledAt", "cancelledBy", "cancellationReason", "inventoryRestoredAt", "inventoryRestoredBy", "inventoryRestorationSummary" FROM orders WHERE id = :orderId;`,
        { replacements: { orderId } }
      );
      assert.equal(orderCols.cancelledAt, null);
      assert.equal(orderCols.inventoryRestoredAt, null);
    } finally {
      await seq.close();
    }
  });

  it('upgrades a Phase 4D database cleanly with Migration 008 sessionVersion defaults and constraint', async () => {
    const mig8Db = 'colored_corners_mig_phase3_test';
    await recreateTestDb(adminSeq, mig8Db);
    const seq = new Sequelize(`postgres://sidchauhan@127.0.0.1:5432/${mig8Db}`, {
      dialect: 'postgres',
      logging: false,
    });

    try {
      await runMigrations(seq, {
        onlyFiles: [
          '202612030001_initial_legacy_schema_baseline.js',
          '202612030002_phase1_product_variants_and_seller_approval.js',
          '202612030003_phase2_product_images.js',
          '202612040004_phase4a_variant_commerce_foundation.js',
          '202612050005_phase4b_cart_identity_uniqueness.js',
          '202612050006_phase4c_checkout_payments_lifecycle.js',
          '202612050007_phase4d_refund_accounting_and_cancellation.js',
        ],
      });

      const userId = crypto.randomUUID();
      await seq.query(
        `INSERT INTO users (id, email, role, "authProvider", "emailStatus", "isApprovedSeller", "createdAt", "updatedAt")
         VALUES (:userId, 'm8_existing@test.local', 'CUSTOMER', 'local', 'VERIFIED', false, NOW(), NOW());`,
        { replacements: { userId } }
      );

      const migRes = await runMigrations(seq);
      assert.deepEqual(migRes.executed, [
        '202612240008_phase5b1b_user_session_version.js',
        '202612240009_batch02_saved_addresses.js',
      ]);

      // Re-run is a safe no-op
      const migAgain = await runMigrations(seq);
      assert.equal(migAgain.executed.length, 0);

      // Existing user defaulted to sessionVersion = 0
      const [[existing]] = await seq.query(
        `SELECT "sessionVersion" FROM users WHERE id = :userId;`,
        { replacements: { userId } }
      );
      assert.equal(existing.sessionVersion, 0);

      // Newly inserted user without explicit sessionVersion defaults to 0
      const newUserId = crypto.randomUUID();
      await seq.query(
        `INSERT INTO users (id, email, role, "authProvider", "emailStatus", "isApprovedSeller", "createdAt", "updatedAt")
         VALUES (:newUserId, 'm8_new@test.local', 'CUSTOMER', 'local', 'VERIFIED', false, NOW(), NOW());`,
        { replacements: { newUserId } }
      );
      const [[newUser]] = await seq.query(
        `SELECT "sessionVersion" FROM users WHERE id = :newUserId;`,
        { replacements: { newUserId } }
      );
      assert.equal(newUser.sessionVersion, 0);

      // Non-null and non-negative constraints enforced at PostgreSQL layer
      await assert.rejects(
        () =>
          seq.query(`UPDATE users SET "sessionVersion" = -1 WHERE id = :userId;`, {
            replacements: { userId },
          }),
        (err) => err.parent?.constraint === 'users_session_version_non_negative_chk'
      );
      await assert.rejects(
        () =>
          seq.query(`UPDATE users SET "sessionVersion" = NULL WHERE id = :userId;`, {
            replacements: { userId },
          })
      );
    } finally {
      await seq.close();
    }
  });

  it('upgrades a Phase 5B.1B (008) database cleanly with Migration 009 saved_addresses constraints and preserves existing orders', async () => {
    const mig9Db = 'colored_corners_mig_phase3_test';
    await recreateTestDb(adminSeq, mig9Db);
    const seq = new Sequelize(`postgres://sidchauhan@127.0.0.1:5432/${mig9Db}`, {
      dialect: 'postgres',
      logging: false,
    });

    try {
      await runMigrations(seq, {
        onlyFiles: [
          '202612030001_initial_legacy_schema_baseline.js',
          '202612030002_phase1_product_variants_and_seller_approval.js',
          '202612030003_phase2_product_images.js',
          '202612040004_phase4a_variant_commerce_foundation.js',
          '202612050005_phase4b_cart_identity_uniqueness.js',
          '202612050006_phase4c_checkout_payments_lifecycle.js',
          '202612050007_phase4d_refund_accounting_and_cancellation.js',
          '202612240008_phase5b1b_user_session_version.js',
        ],
      });

      const userId = crypto.randomUUID();
      const otherUserId = crypto.randomUUID();
      const orderId = crypto.randomUUID();
      const historicAddress = {
        recipientName: 'Historic Customer',
        phone: '9876500001',
        flat: '3A',
        building: 'Old Lane',
        line2: '',
        pin: '400001',
        city: 'Mumbai',
        state: 'Maharashtra',
        country: 'India',
      };

      await seq.query(
        `INSERT INTO users (id, email, role, "authProvider", "emailStatus", "isApprovedSeller", "sessionVersion", "createdAt", "updatedAt")
         VALUES (:userId, 'm9_u1@test.local', 'CUSTOMER', 'local', 'VERIFIED', false, 0, NOW(), NOW()),
                (:otherUserId, 'm9_u2@test.local', 'CUSTOMER', 'local', 'VERIFIED', false, 0, NOW(), NOW());`,
        { replacements: { userId, otherUserId } }
      );
      await seq.query(
        `INSERT INTO orders (id, "userId", amount, subtotal, "shippingAmount", "shippingAddress", status, "createdAt", "updatedAt")
         VALUES (:orderId, :userId, 550.00, 500.00, 50.00, :shippingAddress::json, 'PAID', NOW(), NOW());`,
        { replacements: { orderId, userId, shippingAddress: JSON.stringify(historicAddress) } }
      );

      const migRes = await runMigrations(seq);
      assert.deepEqual(migRes.executed, ['202612240009_batch02_saved_addresses.js']);

      // Re-run is a safe no-op
      const migAgain = await runMigrations(seq);
      assert.equal(migAgain.executed.length, 0);

      // Existing order shippingAddress unchanged and no rows auto-imported
      const [[orderRow]] = await seq.query(
        `SELECT "shippingAddress" FROM orders WHERE id = :orderId;`,
        { replacements: { orderId } }
      );
      assert.deepEqual(orderRow.shippingAddress, historicAddress);
      const [[addrCount]] = await seq.query(`SELECT COUNT(*)::int AS cnt FROM saved_addresses;`);
      assert.equal(addrCount.cnt, 0);

      // Valid insert succeeds
      const a1 = crypto.randomUUID();
      const a2 = crypto.randomUUID();
      const aOther = crypto.randomUUID();
      await seq.query(
        `INSERT INTO saved_addresses (id, "userId", "labelType", "customLabel", "recipientName", phone, flat, building, line2, pin, city, state, country, "isDefault", version, "createdAt", "updatedAt")
         VALUES (:a1, :userId, 'HOME', NULL, 'Priya Rao', '9876543210', '10B', 'Lotus Enclave', '', '400050', 'Mumbai', 'Maharashtra', 'India', true, 1, NOW(), NOW()),
                (:aOther, :otherUserId, 'OTHER', 'Studio', 'Kiran Shah', '9876543211', '2C', 'Hill Road', '', '400050', 'Mumbai', 'Maharashtra', 'India', true, 1, NOW(), NOW());`,
        { replacements: { a1, aOther, userId, otherUserId } }
      );

      // Partial unique index enforces at most 1 default per user
      await assert.rejects(
        () =>
          seq.query(
            `INSERT INTO saved_addresses (id, "userId", "labelType", "customLabel", "recipientName", phone, flat, building, line2, pin, city, state, country, "isDefault", version, "createdAt", "updatedAt")
             VALUES (:a2, :userId, 'WORK', NULL, 'Priya Rao', '9876543210', '12C', 'Work Tower', '', '400051', 'Mumbai', 'Maharashtra', 'India', true, 1, NOW(), NOW());`,
            { replacements: { a2, userId } }
          ),
        (err) => err.parent?.constraint === 'saved_addresses_user_default_uidx'
      );

      // Check constraints reject bad custom label, phone, pin, state, country, and version
      await assert.rejects(
        () =>
          seq.query(
            `INSERT INTO saved_addresses (id, "userId", "labelType", "customLabel", "recipientName", phone, flat, building, line2, pin, city, state, country, "isDefault", version, "createdAt", "updatedAt")
             VALUES (:id, :userId, 'HOME', 'Bad', 'Priya Rao', '9876543210', '12C', 'Tower', '', '400051', 'Mumbai', 'Maharashtra', 'India', false, 1, NOW(), NOW());`,
            { replacements: { id: crypto.randomUUID(), userId } }
          ),
        (err) => err.parent?.constraint === 'saved_addresses_label_custom_chk'
      );
      await assert.rejects(
        () =>
          seq.query(
            `UPDATE saved_addresses SET pin = '012345' WHERE id = :a1;`,
            { replacements: { a1 } }
          ),
        (err) => err.parent?.constraint === 'saved_addresses_pin_chk'
      );
      await assert.rejects(
        () =>
          seq.query(
            `UPDATE saved_addresses SET state = 'Atlantis' WHERE id = :a1;`,
            { replacements: { a1 } }
          ),
        (err) => err.parent?.constraint === 'saved_addresses_state_chk'
      );
      await assert.rejects(
        () =>
          seq.query(
            `UPDATE saved_addresses SET version = 0 WHERE id = :a1;`,
            { replacements: { a1 } }
          ),
        (err) => err.parent?.constraint === 'saved_addresses_version_chk'
      );

      // Deleting user cascades cleanup of only that user's saved addresses
      await seq.query(`DELETE FROM orders WHERE id = :orderId;`, { replacements: { orderId } });
      await seq.query(`DELETE FROM users WHERE id = :userId;`, { replacements: { userId } });
      const [[rem1]] = await seq.query(
        `SELECT COUNT(*)::int AS cnt FROM saved_addresses WHERE "userId" = :userId;`,
        { replacements: { userId } }
      );
      const [[rem2]] = await seq.query(
        `SELECT COUNT(*)::int AS cnt FROM saved_addresses WHERE "userId" = :otherUserId;`,
        { replacements: { otherUserId } }
      );
      assert.equal(rem1.cnt, 0);
      assert.equal(rem2.cnt, 1);
    } finally {
      await seq.close();
    }
  });
});
