const { Sequelize } = require('sequelize');

/**
 * Migration 001: Idempotent baseline of legacy Coloured Corners tables.
 *
 * On an existing database created before versioned migrations, existing tables
 * are preserved untouched. On a fresh database, creates the baseline tables so
 * subsequent migrations can evolve the schema deterministically without sync({ alter: true }).
 */
async function ensureEnumType(queryInterface, enumName, values, transaction) {
  const escapedValues = values.map((v) => `'${v}'`).join(', ');
  await queryInterface.sequelize.query(
    `DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = '${enumName}') THEN
        CREATE TYPE "${enumName}" AS ENUM (${escapedValues});
      END IF;
    END
    $$;`,
    { transaction }
  );
}

async function tableExists(queryInterface, tableName, transaction) {
  const [rows] = await queryInterface.sequelize.query(
    `SELECT to_regclass('public."${tableName}"') AS reg;`,
    { transaction }
  );
  return Boolean(rows[0] && rows[0].reg);
}

module.exports = {
  async up({ queryInterface, transaction }) {
    const seq = queryInterface.sequelize;

    if (!(await tableExists(queryInterface, 'users', transaction))) {
      await seq.query(
        `CREATE TABLE "users" (
          "id" UUID NOT NULL,
          "email" VARCHAR(255) NOT NULL,
          "passwordHash" VARCHAR(255),
          "firstName" VARCHAR(255),
          "lastName" VARCHAR(255),
          "role" VARCHAR(255) NOT NULL DEFAULT 'CUSTOMER',
          "authProvider" VARCHAR(255) NOT NULL DEFAULT 'local',
          "oauthId" VARCHAR(255),
          "emailStatus" VARCHAR(255) NOT NULL DEFAULT 'UNVERIFIED',
          "verificationToken" VARCHAR(255),
          "verificationTokenExpires" TIMESTAMPTZ,
          "resetPasswordToken" VARCHAR(255),
          "resetPasswordExpires" TIMESTAMPTZ,
          "isSuspended" BOOLEAN DEFAULT false,
          "createdAt" TIMESTAMPTZ NOT NULL,
          "updatedAt" TIMESTAMPTZ NOT NULL,
          CONSTRAINT "users_pkey" PRIMARY KEY ("id"),
          CONSTRAINT "users_email_key" UNIQUE ("email"),
          CONSTRAINT "users_oauthId_key" UNIQUE ("oauthId")
        );`,
        { transaction }
      );
    }

    if (!(await tableExists(queryInterface, 'products', transaction))) {
      await ensureEnumType(
        queryInterface,
        'enum_products_status',
        ['DRAFT', 'ACTIVE', 'OUT_OF_STOCK'],
        transaction
      );

      await seq.query(
        `CREATE TABLE "products" (
          "id" UUID NOT NULL,
          "sellerId" UUID NOT NULL,
          "sku" VARCHAR(255) NOT NULL,
          "name" VARCHAR(255) NOT NULL,
          "desc" TEXT,
          "price" NUMERIC(10, 2) NOT NULL,
          "pStock" INTEGER NOT NULL DEFAULT 0,
          "status" "enum_products_status" DEFAULT 'DRAFT'::"enum_products_status",
          "isFinalSale" BOOLEAN DEFAULT false,
          "category" VARCHAR(255) NOT NULL,
          "isPre" BOOLEAN DEFAULT false,
          "imgs" VARCHAR(255)[] DEFAULT ARRAY[]::VARCHAR(255)[],
          "facets" JSONB DEFAULT '{}'::jsonb,
          "averageRating" NUMERIC(3, 1) DEFAULT 0,
          "totalReviews" INTEGER DEFAULT 0,
          "average_rating" NUMERIC(3, 1) DEFAULT 0,
          "review_count" INTEGER DEFAULT 0,
          "createdAt" TIMESTAMPTZ NOT NULL,
          "updatedAt" TIMESTAMPTZ NOT NULL,
          CONSTRAINT "products_pkey" PRIMARY KEY ("id"),
          CONSTRAINT "products_sku_key" UNIQUE ("sku")
        );`,
        { transaction }
      );
    }

    if (!(await tableExists(queryInterface, 'orders', transaction))) {
      await ensureEnumType(
        queryInterface,
        'enum_orders_status',
        ['PENDING', 'PAID', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED'],
        transaction
      );

      await seq.query(
        `CREATE TABLE "orders" (
          "id" UUID NOT NULL,
          "userId" UUID NOT NULL,
          "amount" NUMERIC(10, 2) NOT NULL,
          "subtotal" NUMERIC(10, 2) NOT NULL DEFAULT 0,
          "taxAmount" NUMERIC(10, 2) NOT NULL DEFAULT 0,
          "discountAmount" NUMERIC(10, 2) NOT NULL DEFAULT 0,
          "couponCode" VARCHAR(255),
          "shippingAddress" JSON,
          "status" "enum_orders_status" DEFAULT 'PENDING'::"enum_orders_status",
          "carrier" VARCHAR(255),
          "trackingId" VARCHAR(255),
          "rzpOrderId" VARCHAR(255),
          "rzpPaymentId" VARCHAR(255),
          "rzpSignature" VARCHAR(255),
          "createdAt" TIMESTAMPTZ NOT NULL,
          "updatedAt" TIMESTAMPTZ NOT NULL,
          CONSTRAINT "orders_pkey" PRIMARY KEY ("id"),
          CONSTRAINT "orders_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON UPDATE CASCADE ON DELETE CASCADE
        );`,
        { transaction }
      );
    }

    if (!(await tableExists(queryInterface, 'order_items', transaction))) {
      await seq.query(
        `CREATE TABLE "order_items" (
          "id" UUID NOT NULL,
          "orderId" UUID NOT NULL,
          "productId" UUID NOT NULL,
          "quantity" INTEGER NOT NULL,
          "priceAtPurchase" NUMERIC(10, 2) NOT NULL,
          "createdAt" TIMESTAMPTZ NOT NULL,
          "updatedAt" TIMESTAMPTZ NOT NULL,
          CONSTRAINT "order_items_pkey" PRIMARY KEY ("id"),
          CONSTRAINT "order_items_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON UPDATE CASCADE ON DELETE CASCADE,
          CONSTRAINT "order_items_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON UPDATE CASCADE ON DELETE CASCADE
        );`,
        { transaction }
      );
    }

    if (!(await tableExists(queryInterface, 'carts', transaction))) {
      await seq.query(
        `CREATE TABLE "carts" (
          "id" UUID NOT NULL,
          "userId" UUID,
          "guestId" VARCHAR(255),
          "expiresAt" TIMESTAMPTZ,
          "createdAt" TIMESTAMPTZ NOT NULL,
          "updatedAt" TIMESTAMPTZ NOT NULL,
          CONSTRAINT "carts_pkey" PRIMARY KEY ("id"),
          CONSTRAINT "carts_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON UPDATE CASCADE ON DELETE SET NULL
        );`,
        { transaction }
      );
    }

    if (!(await tableExists(queryInterface, 'cart_items', transaction))) {
      await seq.query(
        `CREATE TABLE "cart_items" (
          "id" UUID NOT NULL,
          "cartId" UUID NOT NULL,
          "productId" UUID NOT NULL,
          "quantity" INTEGER NOT NULL DEFAULT 1,
          "createdAt" TIMESTAMPTZ NOT NULL,
          "updatedAt" TIMESTAMPTZ NOT NULL,
          CONSTRAINT "cart_items_pkey" PRIMARY KEY ("id"),
          CONSTRAINT "cart_items_cartId_fkey" FOREIGN KEY ("cartId") REFERENCES "carts"("id") ON UPDATE CASCADE ON DELETE CASCADE,
          CONSTRAINT "cart_items_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON UPDATE CASCADE ON DELETE CASCADE
        );`,
        { transaction }
      );
      await seq.query(
        `CREATE UNIQUE INDEX IF NOT EXISTS "cart_items_cart_id_product_id" ON "cart_items" ("cartId", "productId");`,
        { transaction }
      );
    }

    if (!(await tableExists(queryInterface, 'reviews', transaction))) {
      await seq.query(
        `CREATE TABLE "reviews" (
          "id" UUID NOT NULL,
          "productId" UUID NOT NULL,
          "userId" UUID NOT NULL,
          "rating" INTEGER NOT NULL,
          "title" VARCHAR(100),
          "comment" TEXT NOT NULL,
          "is_verified_purchase" BOOLEAN DEFAULT false,
          "createdAt" TIMESTAMPTZ NOT NULL,
          "updatedAt" TIMESTAMPTZ NOT NULL,
          CONSTRAINT "reviews_pkey" PRIMARY KEY ("id"),
          CONSTRAINT "reviews_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON UPDATE CASCADE ON DELETE CASCADE,
          CONSTRAINT "reviews_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON UPDATE CASCADE ON DELETE CASCADE
        );`,
        { transaction }
      );
      await seq.query(
        `CREATE UNIQUE INDEX IF NOT EXISTS "unique_product_user_review" ON "reviews" ("productId", "userId");`,
        { transaction }
      );
    }
  },
  Sequelize,
};
