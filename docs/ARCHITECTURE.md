# Architecture — Coloured Corners

> **Scope & Authority:** Documented from verified source code in `backend/` and `frontend/`.

## 1. System Topology

```text
[React 19 SPA (Vite, :5173)]
   ├── HTTP/JSON (Axios + Bearer JWT / x-guest-id) ──▶ [Express 5 API (:8080)]
   ├── Razorpay Checkout JS ──────────────────────────▶ [Razorpay Gateway]
   └── Nominatim Search ──────────────────────────────▶ [OpenStreetMap API]

[Express 5 API (:8080)]
   ├── Sequelize ORM ──▶ [PostgreSQL (DATABASE_URL)]
   ├── Cloudinary SDK ─▶ [Cloudinary Media API & CDN (res.cloudinary.com)]
   ├── OAuth2 REST ────▶ [Google Identity Platform]
   ├── Razorpay SDK ───▶ [Razorpay Orders API]
   └── Nodemailer ─────▶ [SMTP Server (EMAIL_HOST:EMAIL_PORT)]
```

---

## 2. Backend Architecture (`backend/`)

### 2.1 Entry Point & Boot Sequence (`backend/server.js`)
1. Loads environment variables via `dotenv`.
2. Imports `./src/models` to register models and associations.
3. Configures `helmet()`, `cors()`, `express.json({ limit: '100kb' })`, and `express.urlencoded({ extended: true, limit: '100kb' })`.
4. Mounts routers:
   - `/payments` → `paymentRoutes.js`
   - `/orders` → `orderRoutes.js`
   - `/auth` → `authRoutes.js`
   - `/products` → `globalLimiter` + `productRoutes.js`
   - `/media` → `mediaRoutes.js` (`protect` + `requireInternalSeller` + `mediaUploadLimiter` / `globalLimiter`)
   - `/cart` → `globalLimiter` + `cartRoutes.js`
   - `/admin` → `adminRoutes.js`
   - `/reviews` → `reviewRoutes.js`
   - `GET /ping` → health check (`200`)
5. Registers centralized error middleware returning `413` on payload overflow (`entity.too.large`), `400` on malformed JSON syntax errors, and sanitized `500` on unexpected errors.
6. Connects to PostgreSQL (`sequelize.authenticate()`):
   - In non-production (`NODE_ENV !== 'production'`): executes `runMigrations(sequelize)` (additive versioned migrations tracked in `SequelizeMeta`; never `sync({ alter: true })` or `sync({ force: true })`).
   - In production (`NODE_ENV === 'production'`): runs `assertNoPendingMigrations(sequelize)` and refuses to start if unapplied migrations exist.
7. Listens on `Number(process.env.PORT) || 8080` when run directly (`require.main === module`), exporting `{ app, startServer }` for automated test harnesses.

### 2.2 Database Schema & Constraints (`backend/src/models/` & `migrations/`)

Configured in `backend/src/config/database.js` (PostgreSQL dialect, pool `max: 5`, `logging: false`) and `backend/src/models/index.js`:

- **`User` (`users`)**: UUID PK, `email` (unique, lowercased/trimmed), `passwordHash`, `firstName`, `lastName`, `role` (`CUSTOMER` | `SELLER` | `ADMIN`), `authProvider` (`local` | `google`), `oauthId` (unique), `emailStatus` (`UNVERIFIED` | `VERIFIED`), verification/reset token fields, `isSuspended`, plus Phase 1 internal seller columns: `isApprovedSeller` (`BOOLEAN NOT NULL DEFAULT false`), `sellerApprovedAt` (`TIMESTAMPTZ`), `sellerApprovedBy` (`UUID` FK → `users.id ON DELETE SET NULL`).
- **`Product` (`products`)**: UUID PK, `sellerId` (`UUID`, indexed via `products_seller_id_idx`), `sku` (unique), `name`, `desc`, `price` (`DECIMAL(10,2)`), `pStock` (`INTEGER >= 0`), `status` (`DRAFT` | `ACTIVE` | `OUT_OF_STOCK`), `isFinalSale`, `category`, `isPre`, `inventoryMode` (`VARCHAR(16) NOT NULL DEFAULT 'LEGACY'`, `CHECK ("inventoryMode" IN ('LEGACY', 'VARIANT'))`), `imageMode` (`VARCHAR(16) NOT NULL DEFAULT 'LEGACY'`, `CHECK ("imageMode" IN ('LEGACY', 'MANAGED'))`), `imgs` (`VARCHAR(255)[]`), `facets` (`JSONB`), and dual-named rating stats normalized in `Product.prototype.toJSON` (plus `images` serialized via `serializeProductImage` when included on seller routes).
- **`ProductImage` (`product_images`)**:
  - `id` (`UUID PK`), `uploadedBy` (`UUID NOT NULL`, FK → `users.id ON UPDATE CASCADE ON DELETE RESTRICT`), `productId` (`UUID NULL`, FK → `products.id ON UPDATE CASCADE ON DELETE SET NULL` to preserve provider cleanup metadata after product deletion), `sortOrder` (`INTEGER NULL`, `>= 0`), `assetId` (`VARCHAR(128) NULL UNIQUE`), `publicId` (`VARCHAR(255) NOT NULL UNIQUE`), `secureUrl` (`VARCHAR(512) NULL`), `version` (`VARCHAR(64) NULL`), `format` (`VARCHAR(16) NULL`), `width` (`INTEGER NULL > 0`), `height` (`INTEGER NULL > 0`), `bytes` (`INTEGER NULL >= 0`), `state` (`UPLOADING` | `READY` | `ATTACHED` | `DELETE_PENDING` | `DELETED`), `deleteAttempts`, `lastDeleteError`, `deleteRequestedAt`, `deletedAt`, `createdAt`, `updatedAt`.
  - DB constraints: `CHECK` invariants requiring `productId`, `sortOrder`, `assetId`, and `secureUrl` when `ATTACHED`, requiring `productId IS NULL`, `sortOrder IS NULL`, `assetId`, and `secureUrl` when `READY`, and partial unique index `product_images_product_sort_order_uidx` on `("productId", "sortOrder") WHERE "state" = 'ATTACHED' AND "productId" IS NOT NULL`.
- **`ProductVariant` (`product_variants`)**:
  - `id` (`UUID PK`), `productId` (`UUID NOT NULL`, FK → `products.id ON UPDATE CASCADE ON DELETE RESTRICT`), `sku` (`VARCHAR(64) NOT NULL UNIQUE`), `attributes` (`JSONB NOT NULL DEFAULT '{}'::jsonb`, `CHECK (jsonb_typeof(attributes) = 'object')`), `combinationKey` (`VARCHAR(512) NOT NULL`), `price` (`NUMERIC(10,2) NOT NULL`, `CHECK (price > 0)`), `stock` (`INTEGER NOT NULL DEFAULT 0`, `CHECK (stock >= 0)`), `isActive` (`BOOLEAN NOT NULL DEFAULT true`), `createdAt`, `updatedAt`.
  - Unique constraints: `product_variants_sku_key` (`sku`), `product_variants_product_id_combination_key_key` (`"productId", "combinationKey"`), and `product_variants_product_id_id_key` (`"productId", "id"` — added in Migration `004` to support composite parent/variant foreign keys).
  - `ProductVariant.prototype.toJSON` omits internal `combinationKey`.
- **`Order` (`orders`)**: UUID PK, `userId` (FK → `users.id CASCADE`), `amount` (`DECIMAL(10,2)`), `subtotal`, `taxAmount`, `discountAmount`, `shippingAmount` (`DECIMAL(10,2) NULL` — added in Migration `004`; remains `NULL` on historical pre-Phase-4C orders rather than fabricating a historical charge), `couponCode`, `shippingAddress` (`JSON`), `status` (`PENDING` | `PAID` | `PROCESSING` | `SHIPPED` | `DELIVERED` | `CANCELLED`), `carrier`, `trackingId`, `rzpOrderId`, `rzpPaymentId`, `rzpSignature`. Non-negative monetary `CHECK (...) NOT VALID` constraints apply to all new writes.
- **`OrderItem` (`order_items`)**: UUID PK, `orderId` (FK `CASCADE`), `productId` (FK → `products.id ON DELETE RESTRICT`), `variantId` (`UUID NULL`, composite FK `("productId", "variantId")` → `product_variants("productId", "id") ON UPDATE CASCADE ON DELETE RESTRICT`), `quantity` (`CHECK (quantity > 0) NOT VALID`), `priceAtPurchase` (`DECIMAL(10,2)`, `CHECK ("priceAtPurchase" >= 0) NOT VALID`), plus immutable server-derived purchase snapshot columns (`productNameAtPurchase`, `variantSkuAtPurchase`, `variantAttributesAtPurchase` JSONB object check, `categoryAtPurchase`, `productImageUrlAtPurchase` — nullable for historical legacy items, `CHECK`-required when `variantId IS NOT NULL`), and `UNIQUE ("id", "orderId", "productId", "quantity")` (`order_items_id_order_product_qty_key`) for reservation consistency.
- **`Cart` (`carts`)**: UUID PK, `userId` (FK `SET NULL`), `guestId`, `expiresAt`.
- **`CartItem` (`cart_items`)**: UUID PK, `cartId` (FK `CASCADE`), `productId` (FK → `products.id ON DELETE RESTRICT`), `variantId` (`UUID NULL`, composite FK `("productId", "variantId")` → `product_variants("productId", "id") ON UPDATE CASCADE ON DELETE RESTRICT`), `quantity` (`CHECK (quantity > 0) NOT VALID`), partial unique indexes `cart_items_cart_product_legacy_uidx` on `("cartId", "productId") WHERE "variantId" IS NULL` and `cart_items_cart_variant_uidx` on `("cartId", "variantId") WHERE "variantId" IS NOT NULL`, plus `cart_items_variant_id_idx`.
- **`InventoryReservation` (`inventory_reservations`)**:
  - `id` (`UUID PK`), `orderId` (`UUID NOT NULL`, FK → `orders.id ON DELETE RESTRICT`), `orderItemId` (`UUID NOT NULL UNIQUE`, FK → `order_items.id ON DELETE RESTRICT`), `productId` (`UUID NOT NULL`, FK → `products.id ON DELETE RESTRICT`), `variantId` (`UUID NULL`, composite FK `("productId", "variantId")` → `product_variants("productId", "id") ON DELETE RESTRICT`), `quantity` (`INTEGER NOT NULL`, `CHECK (quantity > 0)`), `state` (`VARCHAR(16) NOT NULL DEFAULT 'HELD'`, `CHECK (state IN ('HELD', 'CONSUMED', 'RELEASED', 'EXPIRED'))`), `expiresAt` (`TIMESTAMPTZ NOT NULL`), `finalizedAt` (`TIMESTAMPTZ NULL`, `CHECK` requiring `NULL` when `HELD` and `NOT NULL` otherwise), `createdAt`, `updatedAt`.
  - Additional DB integrity: composite consistency FK `("orderItemId", "orderId", "productId", "quantity")` → `order_items("id", "orderId", "productId", "quantity") ON UPDATE RESTRICT ON DELETE RESTRICT`, PL/pgSQL triggers enforcing `variantId` parity with `order_items` (`inventory_reservations_variant_consistency_trg`, `order_items_prevent_variant_mutation_trg`), and partial accounting/expiry indexes (`inventory_reservations_held_variant_idx`, `inventory_reservations_held_legacy_product_idx`, `inventory_reservations_held_expires_at_idx`).
- **`Review` (`reviews`)**: UUID PK, `productId` (FK → `products.id ON DELETE RESTRICT`), `userId` (FK → `users.id ON DELETE CASCADE`), `rating` (`1..5`), `title` (`<=100`), `comment` (`1..1000`), `isVerifiedPurchase` (`is_verified_purchase`), unique index `unique_product_user_review` on `(productId, userId)`.

### 2.3 Variant Attribute, SKU & Legacy Compatibility Design

1. **Canonical Attribute Representation (`productValidator.js`):**
   - Supported variant attribute keys in Phase 1: `color` (accepting `colour` alias normalized to `color`) and `size`.
   - Values are validated as non-control strings (`1..60` chars), trimmed, and whitespace-collapsed, preserving user-friendly display labels in `attributes` (keys sorted deterministically).
   - `combinationKey` is `'DEFAULT'` for simple attribute-free variants (`{}`) or `JSON.stringify(sortedKeys.map(k => [k, val.toLowerCase()]))` so cosmetic casing/whitespace variations collide cleanly at both application and DB (`UNIQUE ("productId", "combinationKey")`) layers.
   - A product cannot mix a `{}` default variant with configurable variants, and all configurable variants of a product must share the same attribute key set.
   - `Product.facets` holds shared listing metadata (e.g., `material`, `weave`), merged safely on partial updates (`null` removes a key). In Phase 4, storefront color/size selectors will derive options directly from active `ProductVariant.attributes` rather than `Product.facets` or frontend defaults.
2. **SKU Strategy (`skuGenerator.js`):**
   - Parent `products.sku` on `VARIANT` products uses the reserved parent-reference prefix `PRD-<CAT>-<8char>` (`TW`, `BP`, `BD` for `Tableware`, `Bags & Pouches`, `Beddings`). Custom variant SKUs starting with `PRD-` are rejected (`400`) to prevent identifier collisions across `products` and `product_variants`.
   - Variant auto-generation produces `<CAT>-<6char>` (default variant) or `<CAT>-<6char>-<ATTR_ABBREV>` with deterministic intra-batch collision disambiguation (`-2`, `-3`, ...), bounded retries (`5`) on rare concurrent auto-SKU collisions, and cross-table uniqueness verification against both `products.sku` and `product_variants.sku`.
   - Custom SKUs are trimmed/uppercased (`3..64` chars, `[A-Z0-9._-]`). Existing variant SKUs remain stable across product/attribute label updates unless explicitly changed.
3. **Compatibility Boundary (`LEGACY` vs `VARIANT`):**
   - Existing products remain `inventoryMode: 'LEGACY'`, using parent `price` and `pStock` in the storefront, cart, checkout, and `inventoryService.deductStockAtomically`.
   - Newly created products via `POST /products` are strictly `inventoryMode: 'VARIANT'`, `status: 'DRAFT'`, `isPre: false`.
   - Parent `products.price` (minimum price among active variants, or across all variants if all inactive) and `products.pStock` (sum of stock across active variants) are maintained as derived compatibility projections inside transactions and are not directly editable on `VARIANT` products.
   - **Phase 1 Transition Gate:** Until Phase 4 completes variant-aware commerce, `VARIANT` products cannot transition out of `DRAFT`, are excluded from `GET /products` and `GET /products/:id`, and are rejected (`409` or error rollback) by `cartController`, `paymentController`, and `inventoryService`.

### 2.4 Internal-Only Seller Authorization & Provisioning

- **Public Escalation Blocked:** `POST /auth/register` rejects any `role !== 'CUSTOMER'` (`403`) and always creates `CUSTOMER` accounts with `isApprovedSeller: false`. `oauthService` creates `CUSTOMER` accounts with `isApprovedSeller: false`. `PUT /auth/update-role` rejects privilege escalation (`403`).
- **`requireInternalSeller` (`authMiddleware.js`):** Runs after `protect` (which re-fetches `User` from PostgreSQL and rejects suspended users). Requires `emailStatus === 'VERIFIED'` and either `role === 'ADMIN'` (scoped strictly to own `sellerId` on product routes per `CC-024`) or `role === 'SELLER' && isApprovedSeller === true`. Legacy unapproved `SELLER` accounts remain intact without demotion or suspension, but receive `403` on seller product and order endpoints.
- **Provisioning & Revocation:**
  - Admin API: `PUT /admin/sellers/:userId/approve` and `PUT /admin/sellers/:userId/revoke` (atomic `LOCK.UPDATE` transactions; audit timestamps & approver ID recorded).
  - Operator CLI: `node backend/scripts/manage-seller.js approve|revoke|list --email <email>`.

### 2.5 Product Management API Contracts

All product routes live under `/products`:

| Method & Path | Auth / Ownership | Behavior & Key Rules |
| :--- | :--- | :--- |
| `GET /products` | Public | Returns `ACTIVE` + `LEGACY` products (`category` filter, trimmed `q` search, in-stock-first sort). Never returns `DRAFT` or `VARIANT` items. |
| `GET /products/:id` | Public | Returns a single `LEGACY` non-`DRAFT` product (`ACTIVE` or `OUT_OF_STOCK`). Returns `404` for malformed UUIDs, `DRAFT`, or `VARIANT` products. |
| `GET /products/seller` | `protect` + `requireInternalSeller` | Returns array of caller's products (`sellerId: req.user.id`) with ordered `variants` included. |
| `GET /products/seller/:id` | `protect` + `requireInternalSeller` + owner | Returns private product detail with ordered `variants`. Returns `400` on invalid UUID, `404` if missing or owned by another user. |
| `POST /products` | `protect` + `requireInternalSeller` | Transactionally creates a `VARIANT` `DRAFT` product + variants (simple `{ price, stock, sku? }` → 1 default variant, or configurable `variants: [...]`). Enforces approved categories, `isPre !== true`, strict allowlists, money/stock validation, and SKU uniqueness. Returns `201`. |
| `PUT /products/:id` | `protect` + `requireInternalSeller` + owner | Locks parent + variants (`LOCK.UPDATE`) in transaction; supports optional `expectedUpdatedAt` concurrency check (`409`). On `VARIANT` products: updates parent fields/facets, patches existing variants by `id`, adds new variants, removes eligible variants via `removeVariantIds` (at least 1 must remain), preserves unspecified variants/SKUs, blocks `ACTIVE`/`OUT_OF_STOCK` (`409`), recomputes derived parent `price`/`pStock`. On `LEGACY` products: allows safe updates, category validation only on change, unpublish to `DRAFT`, and legacy `ACTIVE` stock rule. |
| `DELETE /products/:id` | `protect` + `requireInternalSeller` + owner | Locks `Product` (`LOCK.UPDATE`) in transaction; requires `status === 'DRAFT'` (`409` otherwise); verifies zero `OrderItem`, `CartItem`, and `Review` references (backed by `ON DELETE RESTRICT` FKs); deletes owned `ProductVariant`s and parent `Product` atomically. |

### 2.6 Migration & Recovery Workflow (`backend/src/migrations/`)

- Tracked via PostgreSQL `"SequelizeMeta"` table and serialized using `pg_advisory_lock(63918274)` on a pinned Sequelize pool connection (`connectionManager.getConnection` / `releaseConnection`, destroying the connection if unlock fails so no session lock leaks back into the pool).
- Commands: `cd backend && npm run migrate` (apply pending migrations), `cd backend && npm run migrate:status` (inspect applied/pending).
- Steps:
  1. `202612030001_initial_legacy_schema_baseline.js` (idempotent legacy table baseline).
  2. `202612030002_phase1_product_variants_and_seller_approval.js` (adds `users` seller-approval columns, `products.inventoryMode` + index, `product_variants` table + constraints, and upgrades `order_items`/`cart_items`/`reviews` product FKs to `ON DELETE RESTRICT`).
  3. `202612030003_phase2_product_images.js` (adds `products.imageMode` + `CHECK` constraint, creates `product_images` table with lifecycle/ownership constraints, partial unique gallery-ordering index, and cleanup/quota indexes).
  4. `202612040004_phase4a_variant_commerce_foundation.js` (adds composite `product_variants("productId", "id")` uniqueness, `cart_items.variantId` + composite FK + partial unique indexes replacing legacy `("cartId", "productId")`, `orders.shippingAmount`, `order_items.variantId` + snapshot columns + consistency key, and `inventory_reservations` with `ON DELETE RESTRICT` FKs, partial indexes, and `variantId` parity triggers).
- Automatic destructive `down` migrations are intentionally omitted; recovery requires a verified PostgreSQL backup (`pg_dump`) restore.

### 2.7 Cloudinary Image Infrastructure (Phase 2)

- **Configuration (`backend/src/config/cloudinary.js` & `backend/src/constants/mediaConstants.js`):**
  - Uses `cloudinary` `v2` SDK configured strictly from backend environment variables (`CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`), with optional overrides for `CLOUDINARY_FOLDER_ROOT`, `CLOUDINARY_ENV_NAMESPACE` (`dev` | `test` | `prod`), upload/destroy timeouts, and free-tier quotas.
  - Absent or invalid credentials disable only media operations (`503 Service Unavailable`) without blocking server boot or unrelated routes. Credentials are never exposed to `VITE_*`, responses, or logs (`sanitizeProviderError`).
- **Server-Mediated Upload, Validation & Normalization (`uploadMiddleware.js`, `imageValidationService.js`, `mediaService.js`, `boundedSemaphore.js`):**
  - Express global JSON/URL-encoded `100kb` limits remain unchanged. `POST /media/products/upload` runs `protect` → `requireInternalSeller` → `mediaUploadLimiter` → `uploadSingleProductImage` (which fails fast on unconfigured Cloudinary, acquires a bounded admission permit from `createBoundedSemaphore` BEFORE `multer` buffers the multipart payload into memory, and releases/aborts cleanly on `finish` or premature client `close`) → `multer` (`5 MiB`, `1` file under field `image`, `fields: 0`).
  - `validateAndNormalizeProductImage` inspects magic bytes (`JPEG`, `PNG`, `WebP` only; rejects `SVG`, `HTML`, `PDF`, `GIF`, `EXE`, `video`, MIME/extension spoofing), enforces `24 MP` max decoded area (`10,000px` max input edge), rejects animated images (`pages > 1`), applies EXIF orientation (`.rotate()`), strips EXIF/GPS/XMP metadata, downscales proportionally to max `2400px` without upscaling, re-encodes, and verifies the processed output before any Cloudinary upload.
  - Admission concurrency (`MAX_CONCURRENT_UPLOADS = 2`, `MAX_UPLOAD_QUEUE = 4`, `UPLOAD_QUEUE_TIMEOUT_MS = 10000`) bounds end-to-end upload memory/network usage with stable queue-entry identity so timed-out or client-cancelled waiters never consume future slots.
  - Quota enforcement (`MAX_UNATTACHED_IMAGES_PER_SELLER = 30`, `DAILY_UPLOAD_COUNT_LIMIT = 100`, `DAILY_UPLOAD_BYTE_BUDGET = 100 MiB`) acquires a transaction-level PostgreSQL advisory lock (`pg_advisory_xact_lock(63918275)`) BEFORE locking the seller's `User` row, counting all rolling 24-hour `product_images` reservations (`UPLOADING`, `READY`, `ATTACHED`, `DELETE_PENDING`, `DELETED`) so delete-and-reupload cannot bypass the daily budget; locks commit before any Cloudinary network call.
- **Lifecycle, Cross-System Recovery & Cleanup (`mediaService.js`, `cloudinaryStorageService.js`, `scripts/cleanup-media.js`):**
  - Durable `UPLOADING` intent (`publicId = coloured-corners/<env>/products/<uuid>`) is committed before calling Cloudinary `upload_stream` (`overwrite: false`, `unique_filename: false`), with active upload stream/socket teardown on timeout or client abort (`destroyUploadStream`) and `lookupImageAsset` (`api.resource`) inspection support.
  - Upload errors distinguish confirmed pre-persist rejections (`[CONFIRMED_UPLOAD_FAILURE]`) from uncertain/timed-out outcomes (`[UNCERTAIN_UPLOAD]`, `assetId: null`). During cleanup/reconciliation (`safelyDeletePendingImages`, `runMediaCleanup`), early `not found` results on uncertain uploads within `UNCERTAIN_RECONCILE_GRACE_MINUTES` (`5m`) remain in `DELETE_PENDING` rather than prematurely concluding `DELETED`, allowing late provider completions to be destroyed cleanly on subsequent runs before finalizing after the grace window elapses.
  - Association via `POST /products` or `PUT /products/:id` (`imageAssetIds: [uuid, ...]`) locks `Product` → `ProductVariant` → `ProductImage` (sorted by `id ASC`), enforces `uploadedBy === sellerId` (`404` on foreign/missing), writes `sortOrder` (`0..9`), derives canonical `Product.imgs` URLs (`<= 255` chars), and sets `Product.imageMode = 'MANAGED'`.
  - Removing an image or deleting an eligible `DRAFT` product transitions detached `ProductImage` rows to `DELETE_PENDING` (`productId = NULL`) inside the DB transaction and only invokes Cloudinary `destroy` after commit and reference re-verification across `product_images` and `products.imgs`. Unpublishing to `DRAFT` preserves images.
  - Legacy products with unmanaged `imgs` reject implicit `imageAssetIds` overwrites (`409`) unless `retainLegacyImgs` (`true` to preserve alongside managed images, `false` to replace) is explicitly provided. Managed products reject raw `imgs` mutations (`409`).
  - `npm run media:cleanup [-- --dry-run] [--limit N]` reconciles stale `UPLOADING` (`> 60m`), expired unattached `READY` (`> 24h`), and retryable `DELETE_PENDING` records strictly within the current environment namespace.
  - **Privacy Note:** Draft product records remain private in PostgreSQL (`GET /products` / `GET /products/:id` exclude `DRAFT` and `VARIANT`), while standard storefront CDN URLs on Cloudinary are public delivery URLs and are not intended for confidential/private documents.
- **Media API Endpoints (`/media`):**
  - `POST /media/products/upload` (`201`): multipart field `image` → returns `{ id, productId, secureUrl, deliveryUrls, format, width, height, bytes, state, sortOrder, createdAt, updatedAt }`.
  - `GET /media/products/:imageId` (`200`): returns caller-owned non-deleted image metadata (`400` bad UUID, `404` missing/foreign).
  - `DELETE /media/products/:imageId` (`200`): discards an eligible unattached `READY` / `DELETE_PENDING` image (`409` if `ATTACHED` or `UPLOADING`, `404` if missing/foreign).
- **Optimized Delivery Profiles (`backend/src/utils/mediaDelivery.js`, `frontend/src/utils/mediaDelivery.js`):**
  - Five finite `c_limit,f_auto,q_auto` profiles (`INVENTORY_THUMBNAIL`: `w_200`, `GALLERY_THUMBNAIL`: `w_300`, `CATALOGUE_CARD`: `w_600`, `MAIN_PRODUCT`: `w_1200`, `ZOOM`: `w_2000`) applied only to trusted `https://res.cloudinary.com/.../image/upload/.../coloured-corners/...` URLs; external and relative URLs pass through unchanged. Currently integrated into `ProductCard.jsx`, `ProductDetail.jsx`, and `CartSidebar.jsx`.

### 2.8 Variant-Aware Commerce Foundation (Phase 4A)

1. **Database-Enforced vs Service-Enforced Guarantees:**
   - **Database-Enforced:** Primary keys, unique `orderItemId` per reservation, partial unique cart-line indexes (`variantId IS NULL` vs `variantId IS NOT NULL`), composite parent/variant FKs (`cart_items_product_variant_fkey`, `order_items_product_variant_fkey`, `inventory_reservations_product_variant_fkey`), `ON DELETE RESTRICT` FKs preventing deletion of referenced products, variants, orders, or order items, non-negative/positive `CHECK` constraints (`NOT VALID` on legacy tables so existing data is preserved while new writes satisfy stronger rules), reservation state/finalization checks, and cross-table `variantId` parity triggers on `inventory_reservations` / `order_items`.
   - **Transactional Service-Enforced:** `inventoryMode` compatibility (`LEGACY` requires `variantId === null`; `VARIANT` requires non-null `variantId`), `ACTIVE` listing & `isActive` variant checks for new reservations, all-or-nothing target aggregation across duplicate `OrderItem` lines, seller stock-floor and attribute/SKU immutability against `HELD` reservations, and server-authoritative financial/snapshot construction.
2. **Physical, Reserved, Available, and Purchasable Stock (`inventoryReservationService.js`):**
   - `physicalStock`: `ProductVariant.stock` (`VARIANT`) or `Product.pStock` (`LEGACY`). `Product.pStock` on `VARIANT` products remains the derived sum of physical stock across enabled variants (`computeDerivedParentMetrics` in `backend/src/utils/productMetrics.js`).
   - `reservedStock`: `SUM(quantity)` of `InventoryReservation` rows in `HELD` state (cart additions do not reserve inventory).
   - `availableStock`: `max(0, physicalStock - reservedStock)`; `purchasableStock` is `availableStock` only when `product.status === 'ACTIVE'` and (`LEGACY` or `variant.isActive !== false`).
   - Reservation creation (`createReservationsForOrder`) defaults `expiresAt` to PostgreSQL `clock_timestamp() + 900s` (configurable via `CHECKOUT_RESERVATION_TTL_SECONDS`). `HELD` reservations with elapsed `expiresAt` remain counted until explicitly transitioned to `EXPIRED` or `CONSUMED`.
   - Reservation consumption (`consumeOrderReservations`) deducts physical stock once, recomputes parent `Product.pStock`/`price` in the same transaction (without triggering Phase 4D auto-status changes), and transitions `HELD` → `CONSUMED`. Release/expiry transitions `HELD` → `RELEASED` | `EXPIRED` without altering physical stock.
3. **Caller-Owned Transaction Contract & Cycle-Free Locking Hierarchy:**
   - All mutating reservation primitives require an active caller-owned Sequelize `transaction` (`requireCallerTransaction`) and never open, commit, or roll back transactions internally; no Razorpay or Cloudinary network calls run while DB locks are held.
   - Global top-down lock acquisition order across commerce & seller operations:
     `Order (id ASC)` → `Product (id ASC)` → `ProductVariant (id ASC)` → `InventoryReservation (id ASC)` → `ProductImage (id ASC)`.
   - `productService.js` (`updateManagedProduct` and `deleteManagedProduct`) locks `Product` then `ProductVariant` (`id ASC`), then `InventoryReservation` (`id ASC`) in the same hierarchy, blocking (`409`) variant deletion when cart/order/reservation references exist, blocking stock reduction below `HELD` quantities, and blocking `attributes`/`sku` changes on variants with `HELD` reservations (while allowing variant disablement or unpublishing without invalidating existing holds).
4. **Purchase Snapshots, Legacy Safeguards & Phase 4C Boundaries (`orderFinancialService.js`, `cartController.js`, `authController.js`):**
   - `buildOrderItemSnapshot` derives `priceAtPurchase`, `productNameAtPurchase`, `variantSkuAtPurchase`, `variantAttributesAtPurchase`, `categoryAtPurchase`, and `productImageUrlAtPurchase` exclusively from locked `Product`/`ProductVariant` records. `formatOrderItemDisplay` exposes `hasPurchaseSnapshot` and preserves `NULL` snapshot honesty on historical orders.
   - `calculateOrderTotals` computes exact integer-paise math: `subtotal = sum(unitPrice * qty)`, `shippingAmount = 50.00 INR` (`5000` paise via `getFixedShippingConfig()`), `amount = subtotal + shippingAmount` (becomes operational in Phase 4C).
   - Legacy `cartController` remains legacy-only in Phase 4A, explicitly scoping `addToCart`, `updateItemQuantity`, and `removeItem` (`DELETE /cart/remove/:productId`) to `variantId: null` so legacy actions cannot alter or delete variant-bearing lines; `authController.login` guest cart merge matches by `(cartId, productId, variantId)` and `inventoryService.deductStockAtomically` rejects `variantId !== null`.
   - **Phase 4C Payment Boundaries:** Phase 4C will separate **Fulfillment state** (`PENDING`…`DELIVERED`), **Verified payment state** (Razorpay HMAC/webhook verified), **Reservation state** (`HELD`/`CONSUMED`/`RELEASED`/`EXPIRED`), **Manual payment-resolution state** (flagging captured payments that fail late inventory checks for external owner refunds), and **Test vs Live payment environment** (`rzp_test_*`).

### 2.9 Other Backend & Frontend Flows

- **Checkout, Payment & Atomic Inventory (`paymentController.js`, `inventoryService.js`):** `initiateCheckout` validates non-empty `cartItems`, UUIDs, positive integer `qty`, cumulative per-product stock, `inventoryMode === 'LEGACY'`, and `status === 'ACTIVE'`, using integer paise totals. `verifyPayment` validates Razorpay HMAC-SHA256 via `crypto.timingSafeEqual` and runs `deductStockAtomically` (explicit `sequelize.transaction()`, sorted `productId` `LOCK.UPDATE`, preserving `DRAFT` status if unpublished mid-checkout while completing already-captured legacy orders when stock permits).
- **Order Fulfillment FSM (`orderController.js`):** Enforces `requireInternalSeller` on `/orders/seller` and `/orders/:id/status`; preserves FSM transitions and seller item filtering.
- **Product Reviews (`reviewController.js`, `featureFlagMiddleware.js`):** Preserved intact and gated off by default (`PRODUCT_REVIEWS_ENABLED=false` → `404`).
- **Frontend Auth, Onboarding & Seller Workspace (Phase 3A & Phase 3B):**
  - `SignUp.jsx` and `OAuthSuccess.jsx` route directly to customer verification/storefront without `/choose-role` seller selection; `ChooseRole.jsx` provides a customer continuation notice only.
  - **Seller Route Structure & Shared Shell (`App.jsx`, `SellerLayout.jsx`, `SellerDashboard.jsx`):** Nested React Router routes mount `SellerLayout` around `/seller-dashboard` (existing Profile entry point resolving to `My Products`), `/seller/products` (`SellerProductsPage.jsx`), `/seller/products/new` (`SellerProductEditorPage.jsx`), `/seller/products/:id/edit` (`SellerProductEditorPage.jsx`), and `/seller/orders` (`SellerOrdersPage.jsx`). `SellerDashboard.jsx` re-exports `SellerProductsPage`. `SellerLayout` preserves `My Products` active highlight across `/seller/products/*` and preserves the mounted `<Outlet />` across in-workspace navigation while the verified session token remains unchanged.
  - **Authorization & Request Lifecycle (`SellerLayout.jsx`, `sellerApi.js`):** Rather than relying on client-side JWT decoding for authorization, `SellerLayout` verifies access against `GET /products/seller` (`protect` + `requireInternalSeller`) before exposing workspace UI or private state, uses `AbortController` + request sequence tracking + token-freshness checks before mutating session state, distinguishes `401` (expired/invalid → clears token & private data), `403` (denied/unapproved/revoked/suspended → clears private data), `413`/`429` media guards, `409` conflicts, and network/timeout errors (`uncertain`), and handles session revocation across subsequent mutations.
  - **Inventory Presentation & Management Boundaries (`sellerInventory.js`, `SellerProductsPage.jsx`, `VariantInspectionPanel.jsx`, `LegacyEditModal.jsx`, `DeleteProductDialog.jsx`, `ProductThumbnail.jsx`):**
    - `getVariantDisplayMetrics()` aligns client price-range and available-stock derivation with backend `computeDerivedParentMetrics()` (`LEGACY` uses parent `price`/`pStock`; `VARIANT` excludes `isActive === false` variants from available stock, handles all-disabled variants explicitly, and preserves decimal paise formatting).
    - `ProductThumbnail` reuses `buildOptimizedImageUrl(..., 'INVENTORY_THUMBNAIL')` with neutral `#E1E1D7` SVG fallback on missing/failed loads.
    - Client-side search (name, parent SKU, variant SKU) and combined category/status/stock filters preserve historical legacy categories alongside the 3 approved categories.
    - `LegacyEditModal` preserves legacy editing and unpublishing, enforces `imageMode === 'MANAGED'` protection (never sending raw `imgs`), preserves `imgs[1..]` on unmanaged legacy edits, and omits new pre-orders. `VARIANT` items provide read-only `VariantInspectionPanel` and link directly to `/seller/products/:id/edit` without public publishing. `DeleteProductDialog` executes `DELETE /products/:id` for eligible `DRAFT` items and surfaces `409` dependency conflicts cleanly.
  - **Shared Product Creation & Editing Architecture (`SellerProductEditorPage.jsx`, `productEditor.js`, `galleryQueue.js`, `ProductBasicInfoSection.jsx`, `ProductImageManager.jsx`, `ProductVariantsSection.jsx`, `ProductAdditionalDetailsSection.jsx`, `ProductCardPreview.jsx`, `UnsavedChangesDialog.jsx`):**
    - Single structured page using `POST /products`, `GET /products/seller/:id`, `PUT /products/:id`, `POST /media/products/upload`, and `DELETE /media/products/:imageId`.
    - **Variant State & Payloads (`productEditor.js`, `ProductVariantsSection.jsx`):** Supports `SIMPLE` (single default variant) and `CONFIGURABLE` (`color` and/or `size` labels normalized and deduplicated, Cartesian generation capped at `50` combinations, per-combination inclusion/exclusion, independent price/stock/SKU/enablement, bulk price/stock apply without overwriting SKUs, and explicit removal confirmation). `backend/src/services/productService.js` (`computeDerivedParentMetrics`) additionally enforces that aggregate enabled variant stock never exceeds `MAX_PG_INT` (`2147483647`), failing fast with `400` inside transactions.
    - **Image Upload & Gallery Lifecycle (`galleryQueue.js`, `ProductImageManager.jsx`):** Client-side JPEG/PNG/WebP + `5 MiB` + `10`-image cap validation, bounded `2`-concurrent upload queue (StrictMode-safe runner lifecycle), progress tracking, retry, keyboard/drag reordering, cover promotion without re-upload, staged attached-image removals (restorable until `Save Changes`), explicit keep/replace legacy-URL confirmation, and best-effort unattached asset cleanup on cancellation.
    - **Facets, Conflicts & Unsaved Guard:** Maps optional `Material`, `Dimensions`, `Care Instructions`, and `Country of Origin` onto `Product.facets` while preserving unknown facet keys and sending `null` to delete cleared fields. Supplies `expectedUpdatedAt` on updates with explicit `409` reload recovery, `beforeunload` warning, and `SellerLayout` sidebar `navigationGuardRef` confirmation dialog (`UnsavedChangesDialog`). `ProductCardPreview` renders a reactive `Preview Only` card without `CartContext` or navigation side effects.
  - **Order Management (`SellerOrdersPage.jsx`):** Preserves existing seller order retrieval, `PAID` new-order badge, status FSM transitions, and `#0A0A0A` dark shipping modal/cards unchanged until Phase 6.
