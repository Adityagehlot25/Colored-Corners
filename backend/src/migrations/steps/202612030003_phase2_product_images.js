/**
 * Migration 003: Phase 2 Managed Product Images (Cloudinary Metadata & Lifecycle).
 *
 * Non-destructive additive migration:
 * 1. Adds `imageMode` ('LEGACY' | 'MANAGED') to `products` (all existing products default to 'LEGACY').
 * 2. Creates `product_images` with PostgreSQL PK, FK (SET NULL on product delete to preserve cleanup metadata),
 *    UNIQUE, CHECK, and partial unique gallery-ordering constraints.
 */

module.exports = {
  async up({ queryInterface, transaction }) {
    const seq = queryInterface.sequelize;

    // 1. Add imageMode compatibility column on `products`
    await seq.query(
      `ALTER TABLE "public"."products"
       ADD COLUMN IF NOT EXISTS "imageMode" VARCHAR(16) NOT NULL DEFAULT 'LEGACY';`,
      { transaction }
    );

    await seq.query(
      `DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'products_image_mode_chk'
        ) THEN
          ALTER TABLE "public"."products"
          ADD CONSTRAINT "products_image_mode_chk"
          CHECK ("imageMode" IN ('LEGACY', 'MANAGED'));
        END IF;
      END
      $$;`,
      { transaction }
    );

    // 2. Create `product_images` table with strict lifecycle & ownership invariants
    await seq.query(
      `CREATE TABLE IF NOT EXISTS "public"."product_images" (
        "id" UUID NOT NULL,
        "uploadedBy" UUID NOT NULL,
        "productId" UUID,
        "sortOrder" INTEGER,
        "assetId" VARCHAR(128),
        "publicId" VARCHAR(255) NOT NULL,
        "secureUrl" VARCHAR(512),
        "version" VARCHAR(64),
        "format" VARCHAR(16),
        "width" INTEGER,
        "height" INTEGER,
        "bytes" INTEGER,
        "state" VARCHAR(24) NOT NULL DEFAULT 'UPLOADING',
        "deleteAttempts" INTEGER NOT NULL DEFAULT 0,
        "lastDeleteError" VARCHAR(500),
        "deleteRequestedAt" TIMESTAMPTZ,
        "deletedAt" TIMESTAMPTZ,
        "createdAt" TIMESTAMPTZ NOT NULL,
        "updatedAt" TIMESTAMPTZ NOT NULL,
        CONSTRAINT "product_images_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "product_images_uploadedBy_fkey" FOREIGN KEY ("uploadedBy") REFERENCES "public"."users"("id") ON UPDATE CASCADE ON DELETE RESTRICT,
        CONSTRAINT "product_images_productId_fkey" FOREIGN KEY ("productId") REFERENCES "public"."products"("id") ON UPDATE CASCADE ON DELETE SET NULL,
        CONSTRAINT "product_images_asset_id_key" UNIQUE ("assetId"),
        CONSTRAINT "product_images_public_id_key" UNIQUE ("publicId"),
        CONSTRAINT "product_images_state_chk" CHECK ("state" IN ('UPLOADING', 'READY', 'ATTACHED', 'DELETE_PENDING', 'DELETED')),
        CONSTRAINT "product_images_sort_order_non_negative_chk" CHECK ("sortOrder" IS NULL OR "sortOrder" >= 0),
        CONSTRAINT "product_images_width_positive_chk" CHECK ("width" IS NULL OR "width" > 0),
        CONSTRAINT "product_images_height_positive_chk" CHECK ("height" IS NULL OR "height" > 0),
        CONSTRAINT "product_images_bytes_non_negative_chk" CHECK ("bytes" IS NULL OR "bytes" >= 0),
        CONSTRAINT "product_images_delete_attempts_non_negative_chk" CHECK ("deleteAttempts" >= 0),
        CONSTRAINT "product_images_attached_invariants_chk" CHECK (
          "state" <> 'ATTACHED' OR (
            "productId" IS NOT NULL AND
            "sortOrder" IS NOT NULL AND
            "sortOrder" >= 0 AND
            "assetId" IS NOT NULL AND
            "secureUrl" IS NOT NULL
          )
        ),
        CONSTRAINT "product_images_ready_invariants_chk" CHECK (
          "state" <> 'READY' OR (
            "productId" IS NULL AND
            "sortOrder" IS NULL AND
            "assetId" IS NOT NULL AND
            "secureUrl" IS NOT NULL
          )
        )
      );`,
      { transaction }
    );

    // 3. Indexes for unique gallery ordering, quota checks, and cleanup queries
    await seq.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "product_images_product_sort_order_uidx"
       ON "public"."product_images" ("productId", "sortOrder")
       WHERE "state" = 'ATTACHED' AND "productId" IS NOT NULL;`,
      { transaction }
    );

    await seq.query(
      `CREATE INDEX IF NOT EXISTS "product_images_uploaded_by_state_idx"
       ON "public"."product_images" ("uploadedBy", "state", "createdAt");`,
      { transaction }
    );

    await seq.query(
      `CREATE INDEX IF NOT EXISTS "product_images_cleanup_idx"
       ON "public"."product_images" ("state", "updatedAt");`,
      { transaction }
    );

    await seq.query(
      `CREATE INDEX IF NOT EXISTS "product_images_product_id_idx"
       ON "public"."product_images" ("productId");`,
      { transaction }
    );
  },
};
