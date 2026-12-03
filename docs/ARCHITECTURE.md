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
- **`Product` (`products`)**: UUID PK, `sellerId` (`UUID`, indexed via `products_seller_id_idx`), `sku` (unique), `name`, `desc`, `price` (`DECIMAL(10,2)`), `pStock` (`INTEGER >= 0`), `status` (`DRAFT` | `ACTIVE` | `OUT_OF_STOCK`), `isFinalSale`, `category`, `isPre`, `inventoryMode` (`VARCHAR(16) NOT NULL DEFAULT 'LEGACY'`, `CHECK ("inventoryMode" IN ('LEGACY', 'VARIANT'))`), `imgs` (`VARCHAR(255)[]`), `facets` (`JSONB`), and dual-named rating stats normalized in `Product.prototype.toJSON`.
- **`ProductVariant` (`product_variants`)**:
  - `id` (`UUID PK`), `productId` (`UUID NOT NULL`, FK → `products.id ON UPDATE CASCADE ON DELETE RESTRICT`), `sku` (`VARCHAR(64) NOT NULL UNIQUE`), `attributes` (`JSONB NOT NULL DEFAULT '{}'::jsonb`, `CHECK (jsonb_typeof(attributes) = 'object')`), `combinationKey` (`VARCHAR(512) NOT NULL`), `price` (`NUMERIC(10,2) NOT NULL`, `CHECK (price > 0)`), `stock` (`INTEGER NOT NULL DEFAULT 0`, `CHECK (stock >= 0)`), `isActive` (`BOOLEAN NOT NULL DEFAULT true`), `createdAt`, `updatedAt`.
  - Unique constraints: `product_variants_sku_key` (`sku`) and `product_variants_product_id_combination_key_key` (`"productId", "combinationKey"`). The composite constraint's leading `"productId"` index also serves parent-to-variant lookups without a redundant separate index.
  - `ProductVariant.prototype.toJSON` omits internal `combinationKey`.
- **`Order` (`orders`)**: UUID PK, `userId` (FK → `users.id CASCADE`), `amount` (`DECIMAL(10,2)`), `subtotal`, `taxAmount`, `discountAmount`, `couponCode`, `shippingAddress` (`JSON`), `status` (`PENDING` | `PAID` | `PROCESSING` | `SHIPPED` | `DELIVERED` | `CANCELLED`), `carrier`, `trackingId`, `rzpOrderId`, `rzpPaymentId`, `rzpSignature`.
- **`OrderItem` (`order_items`)**: UUID PK, `orderId` (FK `CASCADE`), `productId` (FK → `products.id ON DELETE RESTRICT`), `quantity`, `priceAtPurchase` (`DECIMAL(10,2)`).
- **`Cart` (`carts`)**: UUID PK, `userId` (FK `SET NULL`), `guestId`, `expiresAt`.
- **`CartItem` (`cart_items`)**: UUID PK, `cartId` (FK `CASCADE`), `productId` (FK → `products.id ON DELETE RESTRICT`), `quantity`, unique index on `(cartId, productId)`.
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

- Tracked via PostgreSQL `"SequelizeMeta"` table and serialized using `pg_advisory_lock(63918274)`.
- Commands: `cd backend && npm run migrate` (apply pending migrations), `cd backend && npm run migrate:status` (inspect applied/pending).
- Steps: `202612030001_initial_legacy_schema_baseline.js` (idempotent legacy table baseline) and `202612030002_phase1_product_variants_and_seller_approval.js` (adds `users` seller-approval columns, `products.inventoryMode` + index, `product_variants` table + constraints, and upgrades `order_items`/`cart_items`/`reviews` product FKs to `ON DELETE RESTRICT`).
- Automatic destructive `down` migrations are intentionally omitted; recovery requires a verified PostgreSQL backup (`pg_dump`) restore.

### 2.7 Other Backend & Frontend Flows

- **Checkout, Payment & Atomic Inventory (`paymentController.js`, `inventoryService.js`):** `initiateCheckout` validates non-empty `cartItems`, UUIDs, positive integer `qty`, cumulative per-product stock, `inventoryMode === 'LEGACY'`, and `status === 'ACTIVE'`, using integer paise totals. `verifyPayment` validates Razorpay HMAC-SHA256 via `crypto.timingSafeEqual` and runs `deductStockAtomically` (explicit `sequelize.transaction()`, sorted `productId` `LOCK.UPDATE`, preserving `DRAFT` status if unpublished mid-checkout while completing already-captured legacy orders when stock permits).
- **Order Fulfillment FSM (`orderController.js`):** Enforces `requireInternalSeller` on `/orders/seller` and `/orders/:id/status`; preserves FSM transitions and seller item filtering.
- **Product Reviews (`reviewController.js`, `featureFlagMiddleware.js`):** Preserved intact and gated off by default (`PRODUCT_REVIEWS_ENABLED=false` → `404`).
- **Frontend Auth, Onboarding & Seller Safeguards:** `SignUp.jsx` and `OAuthSuccess.jsx` route directly to customer verification/storefront without `/choose-role` seller selection; `ChooseRole.jsx` provides a customer continuation notice only; `SellerDashboard.jsx` pauses legacy `+ Add Product` creation, prevents editing `VARIANT` products in the legacy modal, preserves gallery `imgs[1..]` during legacy edits, displays internal-approval errors, and preserves the `Live Orders` tab.
