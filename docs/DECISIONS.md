# Architectural Decisions — Coloured Corners

> **Scope & Authority:** Records decisions observed in the codebase. Rationales explicitly documented in code comments are marked **Verified**; rationales deduced from implementation structure are marked **Inferred**.

## ADR-001: PostgreSQL + Sequelize with `sync({ alter: true })` *(Superseded by ADR-011)*
- **Status:** Superseded for server boot by [ADR-011](#adr-011-versioned-additive-migrations-and-boot-time-schema-safety) (`backend/server.js`, `backend/src/config/database.js`)
- **Decision:** Use PostgreSQL with Sequelize ORM, UUID v4 primary keys across all tables, and `sequelize.sync({ alter: true })` on server boot instead of migration files.
- **Rationale:**
  - **Verified:** UUIDs prevent sequential ID guessing attacks (`Order.js` comment). `DECIMAL(10, 2)` is used for monetary fields to avoid JS floating-point precision errors (`Order.js` comment).
  - **Inferred:** `sync({ alter: true })` prioritizes rapid schema iteration during early development over controlled production migrations.

## ADR-002: Backend Server Port 8080
- **Status:** Active (`backend/server.js`)
- **Decision:** Run Express on port `8080` (`const PORT = 8080;`).
- **Rationale:** **Verified** (`server.js` comment: *"Avoid Port 5000! Let's use 8080 instead."* — typical macOS AirPlay Receiver conflict on port 5000).

## ADR-003: Minimal JWT Payload + DB Re-fetch in `protect`
- **Status:** Active (`backend/src/utils/jwt.js`, `backend/src/middlewares/authMiddleware.js`)
- **Decision:** Sign only `{ id, role, emailStatus }` into the JWT (7-day default expiry), and re-fetch the `User` row from PostgreSQL on every protected request.
- **Rationale:** **Verified** (`jwt.js` / `authMiddleware.js` comments: encodes only safe internal identifiers; DB lookup enables real-time suspension checks via `isSuspended` and rejects deleted users).

## ADR-004: Guest Cart Persistence & Login Merge
- **Status:** Active (`backend/src/models/Cart.js`, `backend/src/controllers/cartController.js`, `backend/src/controllers/authController.js`, `frontend/src/context/CartContext.jsx`)
- **Decision:** Persist guest carts in PostgreSQL keyed by a client-generated `guest_<uuid>` (`localStorage` + `x-guest-id` header) with a 7-day `expiresAt`. On local login, merge or transfer the guest cart to the authenticated user's cart.
- **Rationale:** **Verified** (Comments in `Cart.js`, `CartItem.js`, `authController.js` — unique index on `(cartId, productId)` prevents race-condition duplicate rows). *Note: Google OAuth login (`googleCallback`) does not currently perform this guest cart merge.*

## ADR-005: Anti-Deadlock Row Locking for Stock Deduction
- **Status:** Active (`backend/src/services/inventoryService.js`)
- **Decision:** Deduct inventory after Razorpay payment verification by sorting `OrderItem`s by `productId`, opening an explicit Sequelize transaction (`sequelize.transaction()` with explicit `commit()`/`rollback()`), and acquiring `LOCK.UPDATE` (`SELECT ... FOR UPDATE`) on each `Product` row.
- **Rationale:** **Verified** (`inventoryService.js` comments: deterministic `productId` sort order prevents circular deadlocks under concurrent checkouts; `LOCK.UPDATE` prevents overselling). Phase 1 also enforces `inventoryMode === 'LEGACY'` inside the lock so variant-managed products cannot enter legacy stock deduction.

## ADR-006: Constant-Time Razorpay Signature Verification
- **Status:** Active (`backend/src/controllers/paymentController.js`)
- **Decision:** Verify `rzpOrderId + "|" + rzpPaymentId` HMAC-SHA256 signature using `crypto.timingSafeEqual` after length check, and conditionally update `Order` only where `status: 'PENDING'`.
- **Rationale:** **Inferred:** Prevents timing side-channel attacks and duplicate payment verification transitions.

## ADR-007: Strict Order Fulfillment Finite State Machine (FSM)
- **Status:** Active (`backend/src/controllers/orderController.js`, `backend/src/models/Order.js`)
- **Decision:** Enforce order status transitions via a PostgreSQL `ENUM` and an explicit transition map in `updateStatus`, isolating seller queries by `product.sellerId` (bypassed for `ADMIN`).
- **Rationale:** **Verified** (`Order.js` / `orderController.js` comments: `BR-ORD-01` strict FSM enforcement and RBAC seller isolation).

## ADR-008: Dual-Casing Rating Fields on `Product` and `Review`
- **Status:** Active (Uncommitted in `backend/src/models/Product.js`, `Review.js`, `reviewController.js`)
- **Decision:** Store and serialize both camelCase (`averageRating`, `totalReviews`, `isVerifiedPurchase`) and snake_case (`average_rating`, `review_count`, `is_verified_purchase`) attributes.
- **Rationale:** **Inferred:** Compatibility bridge while aligning frontend components (`ProductDetail.jsx`, `ProductReviews.jsx`) and backend models.

## ADR-009: Tailwind CSS v4 `@theme` Boutique Design System
- **Status:** Active (`frontend/src/index.css`)
- **Decision:** Define typography scales (`Instrument Serif` + `Inter`), colors, and utility classes (`.bg-boutique-grid`, `.animate-marquee`) directly in CSS via Tailwind v4 `@theme`.
- **Rationale:** **Inferred:** Replaces ad-hoc inline styles (`sharedStyles.js`) and earlier dark-mode pages with a cohesive warm-cream boutique aesthetic.

## ADR-010: Defer Public Product Reviews and Ratings for Initial Launch
- **Status:** Active (`frontend/src/config/featureFlags.js`, `backend/src/config/featureFlags.js`, `backend/src/middlewares/featureFlagMiddleware.js`)
- **Decision:** Temporarily disable customer-facing product reviews, star ratings, and review API endpoints for the initial launch using simple configuration-based feature flags (`VITE_PRODUCT_REVIEWS_ENABLED` on frontend, `PRODUCT_REVIEWS_ENABLED` on backend), both defaulting strictly to `false` unless explicitly set to `"true"`.
- **Rationale:** **Verified (Product Decision):** At initial launch without an established customer base, displaying empty stars, `0.0` ratings, `0` review counts, and empty customer review sections detracts from the intended premium boutique shopping experience. Temporarily disabling the completed system via configuration avoids misleading empty states without dismantling completed work.
- **Preservation & Reactivation:**
  - All existing review source code (`ProductReviews.jsx`, `StarRating.jsx`, `reviewController.js`, `reviewRoutes.js`, nested routes in `productRoutes.js`) and database models/columns/constraints (`Review.js`, `Product.js` rating columns, `models/index.js` associations) remain completely intact.
  - When disabled, frontend review UI and API requests are skipped (`ProductDetail.jsx`, `ProductReviews.jsx`) and backend review routes (`/reviews/*`, `/products/:id/reviews*`) return `404 Not Found` via `requireProductReviewsEnabled`.
  - Reactivating the full review experience requires enabling **both** `VITE_PRODUCT_REVIEWS_ENABLED=true` (with a frontend Vite rebuild) and `PRODUCT_REVIEWS_ENABLED=true` (with a backend server restart).
  - Reintroduction of customer reviews and potential post-launch feedback workflows will be revisited once Coloured Corners begins receiving genuine customer feedback (tracked in [BACKLOG.md CC-041](./BACKLOG.md#cc-041--reintroduce-product-reviews-and-customer-feedback-after-launch)).

---

## ADR-011: Versioned Additive Migrations and Boot-Time Schema Safety
- **Status:** Active (`backend/src/migrations/migrator.js`, `backend/src/migrations/steps/`, `backend/scripts/migrate.js`, `backend/server.js`)
- **Decision:** Replace `sequelize.sync({ alter: true })` on server boot with a zero-dependency Sequelize v6 / PostgreSQL versioned migration runner tracked in `"SequelizeMeta"` and protected by a PostgreSQL advisory lock. Non-production boots run pending additive migrations automatically; production boots run `assertNoPendingMigrations()` and refuse startup if migrations have not been applied. Destructive automatic `down` migrations are intentionally omitted.
- **Rationale & Trade-offs:** `sync({ alter: true })` accumulated 64 duplicate unique constraints on existing tables, cannot safely evolve custom `CHECK` constraints or `ON DELETE RESTRICT` foreign keys, and risks destructive production alterations. Writing a lightweight programmatic runner around Sequelize's `QueryInterface` avoids adding `umzug`/`sequelize-cli` dependencies while preserving full compatibility with `"SequelizeMeta"` if adopted later.

## ADR-012: `ProductVariant` Table with JSONB Attributes and Explicit `inventoryMode` Compatibility Boundary
- **Status:** Active (`backend/src/models/Product.js`, `backend/src/models/ProductVariant.js`, `backend/src/validators/productValidator.js`, `backend/src/services/productService.js`)
- **Decision:** Model independently priced and stocked product configurations in a dedicated `product_variants` table (`Product 1:N ProductVariant`), storing canonicalized display attributes (`color`, `size`, with `colour` aliased to `color`) in `JSONB` alongside a deterministic unique `combinationKey` (`'DEFAULT'` or sorted lowercase JSON tuple string). Distinguish legacy parent-stocked items from new variant-managed items via an explicit `products.inventoryMode` (`'LEGACY' | 'VARIANT'`) column, treating parent `price` and `pStock` on `'VARIANT'` products as server-derived read-only projections.
- **Rationale & Trade-offs:** JSONB + `UNIQUE ("productId", "combinationKey")` supports simple default variants, single-axis variants, and sparse two-axis subsets without an over-engineered EAV schema, while enforcing combination uniqueness at the PostgreSQL level. An explicit `inventoryMode` column avoids fragile inference from variant counts (a simple product with 1 default variant is still `'VARIANT'`).

## ADR-013: Reserved Parent Reference SKU Namespace (`PRD-`) and Collision-Resistant Variant SKUs
- **Status:** Active (`backend/src/utils/skuGenerator.js`, `backend/src/services/productService.js`)
- **Decision:** Reserve `PRD-<CAT>-<8char>` strictly for parent `products.sku` rows on `'VARIANT'` products and reject custom variant SKUs beginning with `PRD-`. Auto-generate variant SKUs using `<CAT>-<6char>` cryptographic tokens plus attribute abbreviations and batch disambiguation (`TW`, `BP`, `BD` for the three approved categories), enforcing uniqueness across both `products.sku` and `product_variants.sku` with bounded retry on concurrent auto-SKU collisions.
- **Rationale & Trade-offs:** Because `products.sku` remains `NOT NULL UNIQUE` for legacy compatibility, separating parent reference identifiers into `PRD-` and validating cross-table uniqueness prevents ambiguous competing purchasable SKUs across tables without requiring PostgreSQL global sequences or `COUNT(*) + 1` locking bottlenecks.

## ADR-014: Internal-Only Seller Access via `isApprovedSeller` and Public Escalation Lockout
- **Status:** Active (`backend/src/models/User.js`, `backend/src/middlewares/authMiddleware.js`, `backend/src/controllers/authController.js`, `backend/src/controllers/adminController.js`, `backend/scripts/manage-seller.js`)
- **Decision:** Add `isApprovedSeller` (default `false`), `sellerApprovedAt`, and `sellerApprovedBy` to `users`, enforce `requireInternalSeller` (`ADMIN` or email-verified `SELLER` with `isApprovedSeller === true`) on seller product and order routes, reject non-`CUSTOMER` role requests in `POST /auth/register` and `PUT /auth/update-role` (`403`), and provide both protected admin approval/revocation endpoints and a local CLI provisioning tool. Existing self-registered `SELLER` accounts are preserved without demotion or suspension, but disabled for seller management until explicitly approved.
- **Rationale & Trade-offs:** Rejecting public privilege escalation alone would leave previously self-assigned `SELLER` accounts trusted. Separating `role` preservation from explicit `isApprovedSeller` authorization avoids destructive data edits while guaranteeing immediate revocation via `protect`'s live DB lookup. `ADMIN` product management remains scoped to `sellerId === req.user.id` (`CC-024`) pending a separate cross-seller override decision.

## ADR-015: Draft-Only Safe Permanent Deletion and `ON DELETE RESTRICT` Foreign Key Protections
- **Status:** Active (`backend/src/models/index.js`, `backend/src/models/Review.js`, `backend/src/services/productService.js`, Migration `002`)
- **Decision:** Restrict permanent deletion (`DELETE /products/:id`) to `DRAFT` products owned by the requester with zero `OrderItem`, `CartItem`, and `Review` records, executed inside a `LOCK.UPDATE` transaction on the parent `Product`. Simultaneously upgrade `order_items.productId`, `cart_items.productId`, `reviews.productId`, and `product_variants.productId` foreign keys to `ON DELETE RESTRICT` while preserving `User` → `Review` `ON DELETE CASCADE`.
- **Rationale & Trade-offs:** Application-level dependency queries alone are vulnerable to concurrent `INSERT` races under PostgreSQL `READ COMMITTED`, especially when `ON DELETE CASCADE` was configured on `order_items` and `reviews`. Combining `FOR UPDATE` parent locking with `ON DELETE RESTRICT` enforces referential safety at both layers while preserving existing user-deletion review cleanup.

## ADR-016: Phase 1 Transition Gate Blocking Activation and Legacy Purchasing of Variant Drafts
- **Status:** Active (`backend/src/validators/productValidator.js`, `backend/src/controllers/productController.js`, `cartController.js`, `paymentController.js`, `backend/src/services/inventoryService.js`, `frontend/src/pages/SellerDashboard.jsx`)
- **Decision:** Keep all `VARIANT` products strictly in `DRAFT` status during Phase 1 via a centralized `validatePublishEligibility` boundary, exclude `VARIANT` and `DRAFT` items from public `/products` and `/products/:id`, reject them in `/cart` and `/payments/checkout` (`/orders/checkout`), guard `deductStockAtomically`, and pause legacy creation and variant editing in `SellerDashboard.jsx`.
- **Rationale & Trade-offs:** Because existing cart, checkout, and order line items still key solely on `productId` without `variantId` (Phase 4 scope), allowing `VARIANT` products to publish early would cause customers to purchase unselectable/untracked configurations or corrupt parent stock. Legacy `ACTIVE` products remain fully shoppable throughout the transition.

---

## ADR-017: Cloudinary as Initial Cloud Image Provider with Free-Tier Safeguards
- **Status:** Active (`backend/src/config/cloudinary.js`, `backend/src/constants/mediaConstants.js`, `backend/src/services/cloudinaryStorageService.js`, `backend/src/middlewares/rateLimiter.js`)
- **Decision:** Use Cloudinary (`cloudinary` v2 SDK) on the free plan as the initial product-image provider, protected by centralized backend limits (`5 MiB` upload cap, `24 MP` decoded area cap, `10` images/product, `2400px` max retained edge without upscaling, bounded concurrency `2`, per-user `mediaUploadLimiter`, DB-backed per-seller unattached cap `30`, and 24-hour application-wide upload count/byte budgets) plus a small fixed set of 5 `c_limit,f_auto,q_auto` delivery profiles (`200px`–`2000px`) without paid add-ons or AI transformations.
- **Rationale & Trade-offs:** Avoids provisioning separate S3/CloudFront/CDN infrastructure at Coloured Corners' current scale while capping free-tier storage, transformation, and bandwidth consumption. Isolating SDK calls behind `cloudinaryStorageService.js` and keeping canonical `secureUrl` values in PostgreSQL preserves portability if another provider is adopted later.

## ADR-018: Server-Mediated Authenticated Uploads with `multer` + `sharp` Normalization
- **Status:** Active (`backend/src/middlewares/uploadMiddleware.js`, `backend/src/services/imageValidationService.js`, `backend/src/routes/mediaRoutes.js`)
- **Decision:** Accept one image per multipart request (`POST /media/products/upload`) mediated by Express after `protect` and `requireInternalSeller` authentication, enforcing magic-byte + `sharp` decode validation (JPEG, PNG, WebP only; no SVG/HTML/PDF/animated images), EXIF orientation normalization, EXIF/GPS metadata stripping, proportional downscaling (`<= 2400px`), and output re-verification before uploading to Cloudinary. Do not expose signed browser-direct upload endpoints, unsigned presets, or remote-URL fetching.
- **Rationale & Trade-offs:** For an internal-only seller team, server-mediated uploads eliminate client-side signing attack surfaces, SSRF via remote URLs, and unvalidated direct uploads reaching Cloudinary storage before inspection. Direct browser-to-Cloudinary uploads can be added later only if upload concurrency warrants it.

## ADR-019: `ProductImage` Metadata Table, Lifecycle States, and `imageMode` Compatibility Boundary
- **Status:** Active (`backend/src/models/ProductImage.js`, `backend/src/models/Product.js`, `backend/src/migrations/steps/202612030003_phase2_product_images.js`, `backend/src/services/productService.js`)
- **Decision:** Persist provider asset identity (`assetId`, `publicId`, `secureUrl`, `version`, dimensions, bytes, `uploadedBy`, `productId`, `sortOrder`, and `state` in `UPLOADING | READY | ATTACHED | DELETE_PENDING | DELETED`) in a dedicated `product_images` table (`ON DELETE SET NULL` on `productId`) alongside `products.imageMode` (`'LEGACY' | 'MANAGED'`), while keeping `Product.imgs` (`VARCHAR(255)[]`) as the storefront-compatible ordered URL array (`imgs[0]` = cover image).
- **Rationale & Trade-offs:** Separating managed image ownership and lifecycle state into `product_images` avoids breaking existing storefront `Product.imgs` consumers, prevents raw `imgs` mutations from bypassing ownership once a product is `MANAGED`, and supports explicit non-destructive transitions (`retainLegacyImgs`) for legacy products without requiring variant-specific galleries yet.

## ADR-020: Reference-Aware Post-Commit Deletion, Recoverable Cleanup, and Pinned Migration Locking
- **Status:** Active (`backend/src/services/mediaService.js`, `backend/scripts/cleanup-media.js`, `backend/src/migrations/migrator.js`)
- **Decision:** Commit durable `UPLOADING` intent before network uploads, detach removed/deleted product images to `DELETE_PENDING` inside database transactions, execute Cloudinary `destroy` only after commit and reference re-verification across `product_images` and `products.imgs`, and provide `npm run media:cleanup` (`--dry-run` supported) for abandoned/failed/interrupted assets without introducing Redis or a distributed job broker. Simultaneously fix `migrator.js` to acquire and release `pg_advisory_lock` on a single pinned pool connection.
- **Rationale & Trade-offs:** External HTTP calls cannot participate in PostgreSQL ACID transactions; durable pre-upload intents and post-commit `DELETE_PENDING` records make cross-system failures recoverable and retryable at zero extra infrastructure cost. Pinning the connection in `migrator.js` ensures pooled Sequelize queries never unlock a different session than the one holding the advisory lock.

---

## ADR-021: Phase 3 Seller Workspace Architecture & Approved Product/UX Decisions
- **Status:** Implemented (`Phase 3A` & `Phase 3B` complete; `Phase 3C` verification pending)
- **Approved Product & UX Decisions:**
  1. **Dedicated Seller Sidebar (`Phase 3A` — Implemented):** Use a dedicated Warm Boutique Cream (`#FFF9EE` / `#FAF4E8`) seller workspace shell (`SellerLayout.jsx`) with `My Products` and `Orders` as principal sections, storefront/account navigation, and a responsive mobile drawer rather than hosting seller tools inside the customer `Navbar`.
  2. **Preserved Order Management (`Phase 3A` — Implemented):** Extract and preserve existing seller order retrieval, `PAID` new-order badge, status FSM controls, and `#0A0A0A` dark visual styling inside `SellerOrdersPage.jsx`, deferring visual restyling to `Phase 6`.
  3. **Single Structured Creation Page (`Phase 3B` — Implemented):** Use a single structured product creation/editing page (`/seller/products/new`, `/seller/products/:id/edit` in `SellerProductEditorPage.jsx`) rather than a multi-step wizard.
  4. **Live Product Card Preview (`Phase 3B` — Implemented):** Include a live storefront product card preview (`ProductCardPreview.jsx`) beside the creation/editing form without cart/navigation side effects.
  5. **Optional Additional Product Details (`Phase 3B` — Implemented):** Support optional structured details (`Material`, `Dimensions`, `Care instructions`, `Country of origin`) mapped onto `Product.facets` with unknown-facet preservation and null-delete clearing.
  6. **Interactive Variant Generator & Bulk Editing (`Phase 3B` — Implemented):** Support automatic combination generation (`ProductVariantsSection.jsx` / `productEditor.js`), exclusion of unavailable combinations, independent variant editing, and bulk price/stock editing.
- **Preserved Phase 1–2 Business Invariants:** Internal-only approved sellers (`requireInternalSeller`), 3 approved categories (`Tableware`, `Bags & Pouches`, `Beddings`), independent variant price/stock, auto-generated SKUs with optional customization, Cloudinary image storage, selling price only, no launch pre-orders, safe unpublishing and restricted draft deletion, disabled product reviews (`ADR-010`), and private `DRAFT`-only restrictions for `VARIANT` products until `Phase 4`.
- **Phase 3A / 3B / 3C Boundary:** `Phase 3A` delivered the workspace shell, `My Products` inventory (`SellerProductsPage.jsx`), search/filtering, `VariantInspectionPanel`, `LegacyEditModal`, `DeleteProductDialog`, and preserved `SellerOrdersPage`. `Phase 3B` delivered the shared creation/editing form, Cloudinary gallery manager (`ProductImageManager.jsx`), variant generator/bulk editor, live preview, `expectedUpdatedAt` conflict recovery, unsaved-change guards, and the `computeDerivedParentMetrics` aggregate `MAX_PG_INT` stock safeguard. `Phase 3C` completed hardening and integrated real-Cloudinary + CDP fault verification.

---

## ADR-022: Approved Phase 4 Business & Commerce Model Decisions
- **Status:** Active (Business Policy Approved; Implementation Phased Across `4A`–`4E`)
- **Decisions (Approved by Project Owner):**
  1. **Single-Brand Model & Centralized Fulfillment:** Coloured Corners operates as a single-brand e-commerce store rather than a multi-vendor marketplace. Only approved internal team members manage products (preserving individual `sellerId` product-editing ownership), while customers may purchase products created by different team members in one order and explicitly authorized internal staff perform centralized order fulfillment. Marketplace commissions, seller payouts, independent per-seller shipments, and public seller registration are excluded.
  2. **Publishing & Catalogue Lifecycle (Deferred Activation Until Phase 4D):** New products start as private `DRAFT`s. Publishing (activated in Phase 4D) requires a valid name, approved category, description, at least one valid photograph, and at least one enabled in-stock variant. Published products that sell out stay visible at the bottom of the catalogue with a Sold Out indicator; restocking a published sold-out product restores availability, while restocking a manually unpublished `DRAFT` must not publish it. Configurable product cards will use `Select Options` to open `ProductDetail`, while simple cards retain direct `Add to Cart`.
  3. **Reservation & Inventory Policy:** Cart additions do not reserve inventory. Checkout creates durable inventory reservations for `900` seconds (`15` minutes) by default, configurable via `CHECKOUT_RESERVATION_TTL_SECONDS`. Physical stock (`ProductVariant.stock` / `Product.pStock`) and held reserved stock are strictly distinguished, and seller stock edits must respect active holds.
  4. **Online Payment, Manual External Refunds & Deferred Providers:** Online payment is processed exclusively via Razorpay Test Mode (no Cash on Delivery; no live keys or merchant activation until commercial release readiness). Phase 4C will implement robust signature/webhook verification, idempotency, and reconciliation. No automatic refund API calls are initiated by the app; the owner handles cancellations and refunds externally while Phase 4C retains authoritative payment metadata and flags captured payments requiring manual resolution. Customer self-service cancellations, returns/exchanges, WhatsApp support, and GoKwik evaluation are deferred.
  5. **Fixed Shipping & Deferred Taxation:** Initial checkout applies a fixed `₹50.00` (`5000` paise) shipping charge per order (`COMMERCE_FIXED_SHIPPING_INR`, `DEFAULT_FIXED_SHIPPING_INR`), computed authoritatively on the backend and persisted on `Order.shippingAmount` (`Phase 4C` operationalization). Dynamic shipping rates are deferred. Tax/GST treatment and invoicing requirements are deferred pending separate finalization and remain a mandatory commercial launch prerequisite (not a determination of tax exemption).
  6. **Manual Fulfillment & No Courier APIs:** Order fulfillment remains manually managed by internal staff via the controlled `Order` finite state machine (`orderController.js`), where only verified payment processing may transition orders to `PAID`. Automated courier/delivery APIs are omitted while preserving optional `carrier` and `trackingId` fields.

## ADR-023: Variant-Aware `CartItem` & `OrderItem` Identity, Composite Foreign Keys, and Immutable Purchase Snapshots (`Phase 4A`)
- **Status:** Active (`backend/src/models/CartItem.js`, `OrderItem.js`, `Order.js`, `ProductVariant.js`, `backend/src/services/orderFinancialService.js`, Migration `004`)
- **Decisions:**
  1. **Nullable Variant Reference with Composite Parent/Variant FK:** Add nullable `variantId` (`UUID`) to `cart_items` and `order_items`, backed by `UNIQUE ("productId", "id")` on `product_variants` and composite `FOREIGN KEY ("productId", "variantId") REFERENCES product_variants("productId", "id") ON UPDATE CASCADE ON DELETE RESTRICT`. Under PostgreSQL `MATCH SIMPLE`, legacy rows (`variantId IS NULL`) stay valid while any non-null `variantId` is guaranteed at the database layer to exist and belong to `productId`, preventing variant deletion while referenced.
  2. **Partial Unique Indexes on `cart_items`:** Inspect and drop the obsolete non-partial unique constraint/index on `("cartId", "productId")` regardless of constraint/index name, replacing it with `cart_items_cart_product_legacy_uidx` (`("cartId", "productId") WHERE "variantId" IS NULL`) and `cart_items_cart_variant_uidx` (`("cartId", "variantId") WHERE "variantId" IS NOT NULL`).
  3. **Typed Purchase Snapshots on `order_items` & Nullable `Order.shippingAmount`:** Add nullable snapshot columns (`productNameAtPurchase`, `variantSkuAtPurchase`, `categoryAtPurchase`, `productImageUrlAtPurchase` as bounded `VARCHAR`, plus `variantAttributesAtPurchase` as `JSONB` with `jsonb_typeof(...) = 'object'` check) constructed exclusively server-side by `buildOrderItemSnapshot`. Enforce snapshot completeness via `CHECK` whenever `variantId IS NOT NULL` while keeping pre-Phase-4A rows `NULL` and exposing `hasPurchaseSnapshot` in `formatOrderItemDisplay` so historical records are never fabricated. Add nullable `Order.shippingAmount` (`DECIMAL(10, 2)`) defaulting to `NULL` so historical orders never receive a fabricated `₹0` or retroactive `₹50` charge.
- **Rationale & Trade-offs:** Composite FKs enforce cross-column parent ownership declaratively in PostgreSQL without subqueries in `CHECK` constraints or brittle triggers. Typed scalar snapshot columns paired with `JSONB` attributes align with `ProductVariant` while remaining directly queryable in SQL and strictly immutable against subsequent product/variant edits. Legacy `cart_items`, `order_items`, and `orders` quantity/money checks use PostgreSQL `CHECK (...) NOT VALID` so historical rows are never silently rewritten or rejected while all new writes enforce positive quantities and non-negative amounts.

## ADR-024: `InventoryReservation` Accounting, Cycle-Free Locking Hierarchy, and Seller Edit Protections (`Phase 4A`)
- **Status:** Active (`backend/src/models/InventoryReservation.js`, `backend/src/constants/commerceConstants.js`, `backend/src/services/inventoryReservationService.js`, `backend/src/services/productService.js`, Migration `004`)
- **Decisions:**
  1. **Single Authoritative Physical Stock + Reservation Accounting:** Retain `ProductVariant.stock` (for `VARIANT`) and `Product.pStock` (for `LEGACY`) as the sole persisted physical stock counters and preserve `Product.pStock` as the seller-facing derived physical stock sum (`computeDerivedParentMetrics`). Model temporary checkout holds in `inventory_reservations` (`HELD | CONSUMED | RELEASED | EXPIRED`) with `orderItemId` uniqueness, positive integer `quantity`, DB-clock `expiresAt` (`900s` default via `clock_timestamp()`), `finalizedAt` state invariants, `ON DELETE RESTRICT` FKs across `orders`, `order_items`, `products`, and `product_variants`, composite consistency FK `("orderItemId", "orderId", "productId", "quantity")`, and a cross-table trigger enforcing `variantId` parity with `order_items`. Compute `availableStock = max(0, physicalStock - heldReservedStock)` via `inventoryReservationService`.
  2. **Conservative Expiry Semantics:** A `HELD` reservation with an elapsed `expiresAt` continues to count against available inventory until explicitly and atomically transitioned to `EXPIRED` or `CONSUMED` (Phase 4C will introduce expiry processing and provider reconciliation).
  3. **Caller-Owned Transaction Contract & Cycle-Free Locking DAG:** Mutating reservation primitives (`createReservationsForOrder`, `consumeOrderReservations`, `releaseOrderReservations`, `expireOrderReservations`, `releaseReservation`, `expireReservation`) strictly require an active caller-owned Sequelize transaction and never open, commit, or roll back transactions internally. All commerce and seller transactions acquire locks strictly top-down: `Order (id ASC) -> Product (id ASC) -> ProductVariant (id ASC) -> InventoryReservation (id ASC) -> ProductImage (id ASC)`, updating `productService.js` to lock variants by `id ASC` rather than `createdAt ASC`.
  4. **Seller Conflict & Deletion Boundaries:** Reject (`409 Conflict`) variant deletion (`removeVariantIds`) when referenced by carts, orders, or reservations instead of silently converting deletions into disables; reject (`409`) seller stock reductions below `HELD` quantities (`ProductVariant.stock` or legacy `Product.pStock`) and destructive `attributes` or `sku` mutations while `HELD` reservations exist. Disabling a variant (`isActive: false`) or unpublishing a product (`DRAFT`) prevents new reservations while preserving existing valid `HELD` holds until consumption, release, or expiry.
- **Rationale & Trade-offs:** Locking `Product` and `ProductVariant` rows *before* reading `SUM(quantity)` of `HELD` reservations prevents PostgreSQL `READ COMMITTED` phantom over-reservation without requiring `SERIALIZABLE` retry loops, while the strict top-down lock DAG prevents deadlocks between concurrent multi-item checkouts, consumption/release races, and seller inventory edits.

## ADR-025: Functional-First UI & Designer-Led Visual Refinement Policy
- **Status:** Active (`docs/DESIGN_GUIDELINES.md`, `AGENTS.md`)
- **Decision:** During Phase 4 customer commerce implementation (`4B`–`4D`), prioritize correct functionality, security, maintainability, and usability using responsive, Warm-Boutique-Cream-consistent rough interfaces whose presentation layer stays decoupled from backend business logic. Defer designer-led pixel-perfect visual refinement to Phase 6.
- **Rationale:** Decoupling clean functional implementation from final aesthetic polish prevents unnecessary churn while commerce contracts stabilize, and ensures Phase 6 redesigns can execute without rewriting domain services or APIs.
