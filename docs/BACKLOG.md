# Technical Improvement Backlog — Coloured Corners

## Purpose and Scope

This document preserves technical debt, architectural concerns, correctness issues, security risks, and maintainability opportunities identified during codebase investigation.

- **Non-Authorization:** Presence of an item in this backlog does **not** authorize implementation. Immediate development scope is governed strictly by the project owner's explicitly requested features and priorities.
- **Deduplication:** Where an issue is already detailed in [CURRENT_STATE.md](./CURRENT_STATE.md), [ARCHITECTURE.md](./ARCHITECTURE.md), [DECISIONS.md](./DECISIONS.md), [DESIGN_GUIDELINES.md](./DESIGN_GUIDELINES.md), or [ROADMAP.md](./ROADMAP.md), this backlog provides the classification, release gate, and cross-reference without duplicating full prose.

---

## Verification Baseline

- **Verification Date:** `2026-12-06`
- **Branch:** `ui/catalogue_product`
- **Baseline Commit:** `23c4a4c728343b87871e987196d32cdf01b15338`
- **Local Working-Tree Scope:** Phase 4F Storefront & Brand Identity Cleanup (`frontend/public/brand/`, `frontend/src/data/testimonials.js`, `frontend/src/utils/collectionSection.js`, `frontend/src/components/icons/{BrandIdentity,BrandLogo,CompanyNameText,index}.*`, `frontend/src/components/{Navbar,Footer,seller/SellerLayout}.jsx`, `frontend/src/pages/LandingPage.jsx`, `frontend/tests/phase4fStorefrontAndBrand.test.js`, docs). Prior Phase 4A–4F responsive work is committed on `ui/catalogue_product`.
- **Scope Note:** `CC-001`–`CC-040` reflect repository backlog items; `CC-041`–`CC-042` capture post-launch review reactivation and media scale; `CC-043`–`CC-044` track mandatory commercial launch prerequisites (tax/GST & live Razorpay activation); `CC-045`–`CC-052` capture explicitly deferred Phase 4 post-launch scope and maintainability cleanups. Phases `4D` and `4E` complete/harden `CC-001`, `CC-005`, `CC-006`, `CC-007`, `CC-009`, `CC-011`, and `CC-022` locally, leaving owner manual review (`VARIANT_STOREFRONT_ENABLED` + live webhook secret setup if desired) and commercial launch blockers (`CC-043`, `CC-044`) ahead.

---

## Prioritization and Classification

### Severity
- **P0 — Critical:** Security vulnerability, financial integrity issue, or serious data integrity risk. Blocks production release of affected functionality.
- **P1 — High:** Significant functional, architectural, or reliability concern. Should be addressed before the relevant production milestone.
- **P2 — Medium:** Valuable improvement to functionality, UX, performance, or maintainability. Can generally be deferred.
- **P3 — Low:** Optional cleanup, optimization, or housekeeping.

### Expected Benefit
- `Very High` | `High` | `Medium` | `Low` (always accompanied by a concise benefit statement).

### Approximate Effort
- `XS`: Under 1 hour | `S`: ~1–3 hours | `M`: ~3–8 hours | `L`: ~1–3 working days | `XL`: Multiple working days / major initiative.

### Verification Status
- `Verified Open` | `Documented — Verification Required` | `Potential Risk — Investigation Required` | `Conditional — Product Decision Required` | `Resolved Locally — Not Yet Committed` | `Resolved` | `Superseded`

### Scheduling Status
- `Release Blocker` | `Deferred` | `Planned` | `Active` | `Completed` | `Not Applicable`

### Release Gates
Explicit milestones blocked by unresolved issues (e.g., *Before enabling real payments*, *Before real seller fulfillment access*, *Before selling products with selectable variants*, *Before public production deployment*).

---

## Critical Release Blockers

| ID | Title | Severity | Effort | Verification | Scheduling | Release Gate |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| [CC-001](#cc-001--seller-order-ownership-enforcement) | Seller order ownership enforcement | P0 | S | Resolved Locally (`Phase 4D` Centralized Internal Staff Fulfillment) | Completed (`Phase 4D`) | Verified in backend & CDP checks |
| [CC-002](#cc-002--separate-payment-confirmation-from-fulfillment-transitions) | Separate payment confirmation from fulfillment transitions | P0 | S | Resolved Locally (`Phase 4C` / `4D`) | Completed (`Phase 4C` / `4D`) | Verified in backend suites |
| [CC-003](#cc-003--payment-and-inventory-consistency) | Payment and inventory consistency | P0 | L | Resolved Locally (`Phase 4C` / `4D`) | Completed (`Phase 4C` / `4D`) | Verified in DB concurrency & fault suites |
| [CC-004](#cc-004--server-side-checkout-input-validation) | Server-side checkout input validation | P0 | M | Resolved Locally (`Phase 4C`) | Completed (`Phase 4C`) | Verified in backend & CDP checks |
| [CC-005](#cc-005--manual-refund-resolution-flagging-following-successful-payment-and-failed-stock-deduction) | Manual refund flagging after payment & failed stock deduction | P0 | L | Resolved Locally (`Phase 4C`; Hardened `4D` Partial Refunds) | Completed (`Phase 4C` / `4D`) | Verified with Migration `007`, `PaymentResolution` & webhooks |
| [CC-043](#cc-043--tax-gst-treatment-and-invoicing-compliance) | Tax / GST calculation and invoicing compliance | P0 | L | Conditional — Legal/Tax Finalization Required | Release Blocker | Before commercial launch |
| [CC-044](#cc-044--live-razorpay-production-activation) | Live Razorpay production activation & merchant verification | P0 | M | Verified Open | Release Blocker | Before live customer payments |

### Detailed P0 Entries

#### CC-001 — Seller order ownership enforcement
- **Severity:** P0 | **Benefit:** Very High | **Effort:** S | **Verification:** Resolved Locally (`Phase 4D`) | **Scheduling:** Completed (`Phase 4D`)
- **Resolution:** Phase 4D completed centralized single-brand internal team fulfillment (`protect` + `requireInternalSeller` replacing partial `sellerId` filtering on `/orders/seller`, `/orders/:id/status`, `/orders/:id/cancel`, `/orders/:id/restore-inventory`, `/orders/seller/resolutions`), strict FSM transitions (`PAID -> PROCESSING -> SHIPPED -> DELIVERED` + pre-dispatch `CANCELLED`), and optional validated shipping fields (`ADR-022`, `ADR-028`).
- **Evidence:** `backend/src/controllers/orderController.js`, `backend/src/routes/orderRoutes.js`, `backend/src/middlewares/authMiddleware.js`, `frontend/src/pages/seller/SellerOrdersPage.jsx`.

#### CC-002 — Separate payment confirmation from fulfillment transitions
- **Severity:** P0 | **Benefit:** Very High | **Effort:** S | **Verification:** Resolved Locally (`Phase 4C`) | **Scheduling:** Completed (`Phase 4C`)
- **Resolution:** Closed `PENDING -> PAID` on `/orders/:id/status`, separated `Order.paymentState` from fulfillment `Order.status`, and required verified payment finalization before fulfillment (`PAID`).

#### CC-003 — Payment and inventory consistency
- **Severity:** P0 | **Benefit:** Very High | **Effort:** L | **Verification:** Resolved Locally (`Phase 4C`) | **Scheduling:** Completed (`Phase 4C`)
- **Resolution:** Implemented two-transaction finalization (`paymentFinalizationService.js`: Tx A durable capture + Tx B atomic `consumeOrFulfillOrderReservations` and cart delta reconciliation) and blocked legacy `deductStockAtomically` for Phase 4C/reservation-bearing orders.

#### CC-004 — Server-side checkout input validation
- **Severity:** P0 | **Benefit:** Very High | **Effort:** M | **Verification:** Resolved Locally (`Phase 4C`) | **Scheduling:** Completed (`Phase 4C`)
- **Resolution:** Rejects client-provided `cartItems`, `amount`, or `status`; validates persisted `Cart`/`CartItem` + locked `Product`/`ProductVariant`, active status, no pre-orders, Indian shipping addresses (`checkoutValidator.js`), `idempotencyKey`, and `expectedQuote`.

#### CC-005 — Manual refund resolution flagging following successful payment and failed stock deduction
- **Severity:** P0 | **Benefit:** Very High | **Effort:** L | **Verification:** Resolved Locally (`Phase 4C`; Hardened `Phase 4D`) | **Scheduling:** Completed (`Phase 4C` / `4D`)
- **Resolution:** Added durable `PaymentAttempt` & `PaymentResolution` tracking `MANUAL_RESOLUTION_REQUIRED` / `OPEN` cases (`LATE_PAYMENT_OUT_OF_STOCK`, `LATE_PAYMENT_PRODUCT_UNAVAILABLE`, `DUPLICATE_CAPTURED_PAYMENT`, `AMOUNT_MISMATCH`, `ORDER_CANCELLED_PRE_DISPATCH`); Phase 4D (Migration `007` + `recordExternalRefund`) added `Order -> PaymentAttempt -> PaymentResolution` lock ordering, idempotent `rfnd_*` `refundRecords` partial refund accumulation (`PARTIALLY_REFUNDED` preserving unresolved balances), and `EXTERNALLY_REFUNDED` / `EXTERNALLY_RESOLVED` completion transitions (`CC-047` automated refund API remains deferred).

#### CC-043 — Tax / GST treatment and invoicing compliance
- **Severity:** P0 | **Benefit:** Very High (regulatory and commercial launch compliance) | **Effort:** L | **Verification:** Conditional — Legal/Tax Finalization Required | **Scheduling:** Release Blocker
- **Release Gate:** Mandatory before genuine commercial launch (separate from deferred Phase 4 development scope).
- **Issue:** `Order.taxAmount` remains `0.00` during initial development (`Phase 4A`–`4E`). Deferring tax implementation for initial development is **not** a determination that products are tax-exempt. Actual GST classification, tax rates, and invoice requirements must be finalized and implemented before commercial launch.
- **Files:** `backend/src/models/Order.js`, `backend/src/services/orderFinancialService.js`, `backend/src/controllers/paymentController.js`.

#### CC-044 — Live Razorpay production activation
- **Severity:** P0 | **Benefit:** Very High (enables genuine customer payments safely) | **Effort:** M | **Verification:** Verified Open | **Scheduling:** Release Blocker
- **Release Gate:** Mandatory before genuine commercial launch and real money processing.
- **Issue:** Application operates strictly in Razorpay Test Mode (`rzp_test_*`) through Phases 4A–4E. Live keys, merchant verification, production webhook secrets, and environment separation remain blocked until Phase 4C/4E verification and `CC-043` pass.
- **Files:** `backend/src/services/paymentService.js`, `backend/src/controllers/paymentController.js`, `frontend/src/pages/Checkout.jsx`.

---

## High-Priority Improvements

#### CC-006 — Payment webhooks, idempotency and reconciliation
- **Severity:** P1 | **Benefit:** Very High (reliable recovery for lost/delayed/repeated callbacks) | **Effort:** L | **Verification:** Resolved Locally (`Phase 4C`) | **Scheduling:** Completed (`Phase 4C`)
- **Resolution:** Added raw-body `POST /payments/webhook` HMAC verification & `WebhookEvent` deduplication (`webhookService.js`), per-user `idempotencyKey` + `expectedQuote` checkout recovery (`checkoutService.js`), and bounded advisory-locked reconciliation (`reconciliationService.js`, `reconcileWorker.js`, `npm run orders:reconcile`).
- **Files:** `backend/src/services/webhookService.js`, `reconciliationService.js`, `reconcileWorker.js`, `checkoutService.js`, `webhookController.js`, `server.js`, `Order.js`, `WebhookEvent.js`.

#### CC-007 — End-to-end product variant persistence
- **Severity:** P1 | **Benefit:** Very High (customers receive the selected color/size) | **Effort:** L–XL | **Verification:** Resolved Locally (`Phase 1`–`4D`) | **Scheduling:** Completed (`Phase 4D`)
- **Resolution:** Completed across Phases `1`–`4D`: `ProductVariant`, `OrderItem` immutable snapshots, `InventoryReservation` holds/consumption, variant-aware cart & merge, checkout/verification/webhooks, explicit in-transaction draft publication (`VARIANT_STOREFRONT_ENABLED`), and snapshot-aware `OrderHistory.jsx`.
- **Files:** `backend/src/models/ProductVariant.js`, `Product.js`, `CartItem.js`, `OrderItem.js`, `InventoryReservation.js`, `publicProductService.js`, `productService.js`, `productValidator.js`, `cartService.js`, `paymentController.js`, `orderController.js`, `frontend/src/pages/{ProductDetail,OrderHistory,Checkout,seller/SellerProductEditorPage}.jsx`.

#### CC-008 — Pre-order inventory semantics
- **Severity:** P1 | **Benefit:** High (correct handling of future-stock/made-to-order items) | **Effort:** M | **Verification:** Conditional — Product Decision Required | **Scheduling:** Deferred
- **Issue:** Initial launch decision disables pre-orders (`isPre: true` rejected on all new `VARIANT` products and new toggles on legacy products). Historical `isPre` column and legacy `cartController`/`paymentController` bypasses remain preserved for legacy items; `deductStockAtomically` still decrements `pStock` when `isPre` is true (`min: 0` risk on `pStock: 0` legacy pre-order items remains deferred).
- **Files:** `backend/src/models/Product.js`, `productValidator.js`, `cartController.js`, `paymentController.js`, `inventoryService.js`.

#### CC-009 — Public product visibility
- **Severity:** P1 | **Benefit:** High (prevents unintended exposure of unpublished `DRAFT` items) | **Effort:** S | **Verification:** Resolved Locally (`Phase 1`, `4B`, `4D`) | **Scheduling:** Completed (`Phase 1` / `4B` / `4D`)
- **Resolution:** `DRAFT` products remain strictly excluded from public `/products` & `/products/:id` and unpurchasable; Phase 4D enables explicit `VARIANT` publishing (`VARIANT_STOREFRONT_ENABLED`) with in-transaction `validatePublishEligibility` while keeping `OUT_OF_STOCK` items visible at the bottom of the catalogue.
- **Files:** `backend/src/controllers/productController.js`, `backend/src/services/{publicProductService,productService}.js`, `backend/src/validators/productValidator.js`, `cartController.js`, `paymentController.js`, `inventoryService.js`.

#### CC-010 — Product mutation field allowlisting
- **Severity:** P1 | **Benefit:** High (prevents unauthorized overwrites of protected fields) | **Effort:** M | **Verification:** Resolved Locally — Not Yet Committed | **Scheduling:** Completed (Phase 1)
- **Resolution:** `productValidator.js` and `productService.js` enforce explicit editable-field allowlists and reject protected/unknown/prototype fields (`sellerId`, `inventoryMode`, rating aggregates, timestamps, parent `price`/`pStock`/`sku` on `VARIANT` products) with `400 Bad Request` across `POST /products` and `PUT /products/:id`.
- **Files:** `backend/src/validators/productValidator.js`, `backend/src/services/productService.js`, `backend/src/controllers/productController.js`.

#### CC-011 — Centralized internal staff fulfillment architecture
- **Severity:** P1 | **Benefit:** Very High (centralized fulfillment across internal team products) | **Effort:** M | **Verification:** Resolved Locally (`Phase 4D`) | **Scheduling:** Completed (`Phase 4D`)
- **Resolution:** Implemented single-brand centralized fulfillment (`ADR-022`, `ADR-028`): approved internal team members (`ADMIN` and verified approved `SELLER`) can view and fulfill studio orders across mixed creators, cancel pre-dispatch orders cleanly, monitor `PaymentResolution` states, and explicitly restore sellable inventory once.
- **Files:** `backend/src/models/Order.js`, `OrderItem.js`, `Product.js`, `orderController.js`, `orderRoutes.js`, `frontend/src/pages/seller/SellerOrdersPage.jsx`, `OrderHistory.jsx`.

#### CC-012 — Cart quantity validation and concurrency consistency
- **Severity:** P1 | **Benefit:** High (reliable basket quantities under malformed or concurrent requests) | **Effort:** M | **Verification:** Resolved Locally — Not Yet Committed | **Scheduling:** Completed (Phase 4B)
- **Resolution:** Implemented `cartService.js` with strict positive-integer (`1..1000`) validation, strict payload field allowlists, Migration `005` canonical `carts` partial unique indexes (`carts_user_id_uidx`, `carts_guest_id_uidx`), atomic `ON CONFLICT DO NOTHING` + `LOCK.UPDATE` serialization, per-line `cartItemId` endpoints (`/cart/items/:cartItemId`), and `CartContext.jsx` per-line mutation coalescing (`createLineMutationCoordinator`).
- **Files:** `backend/src/services/cartService.js`, `cartController.js`, `cartRoutes.js`, `Cart.js`, `CartItem.js`, `202612050005_phase4b_cart_identity_uniqueness.js`, `frontend/src/context/CartContext.jsx`, `frontend/src/utils/cartHelpers.js`.

#### CC-013 — Guest cart identity and expiry enforcement
- **Severity:** P1 | **Benefit:** High (reliable guest cart isolation and lifecycle cleanup) | **Effort:** M | **Verification:** Resolved Locally — Not Yet Committed | **Scheduling:** Completed (Phase 4B)
- **Resolution:** `cartService.resolveCartIdentity` validates `x-guest-id` strictly as `guest_<uuid>`, rejects invalid/expired Bearer tokens (`401`) and suspended accounts (`403`) without silent guest downgrade, and enforces the 7-day `expiresAt` policy across read, add, update, delete, and merge by purging expired guest carts rather than reviving stale items.
- **Files:** `backend/src/services/cartService.js`, `cartController.js`, `Cart.js`, `frontend/src/context/CartContext.jsx`.

#### CC-015 — Controlled database migrations
- **Severity:** P1 | **Benefit:** Very High (predictable, reviewable schema evolution) | **Effort:** L | **Verification:** Partially Resolved Locally — Ongoing Scope Remaining | **Scheduling:** Planned
- **Release Gate:** Before managing valuable production database contents.
- **Completed in Phase 1, Phase 2 & Phase 4A:** Removed `sequelize.sync({ alter: true })` from `backend/server.js`, introduced `SequelizeMeta`-tracked advisory-locked migrations (`backend/src/migrations/migrator.js` with pinned-connection locking in Phase 2, `001` baseline, `002` Phase 1 variants/approvals/FK protections, `003` Phase 2 `product_images` & `imageMode`, `004` Phase 4A variant-aware cart/order/snapshots/`InventoryReservation` & `Order.shippingAmount`), added `npm run migrate` / `migrate:status` scripts, and enforced `assertNoPendingMigrations` on production startup; migrations `001`–`003` applied on `colored_corners_dev_v2` (`004` pending owner execution).
- **Remaining Scope:** Full production backup/rollback automation, CI migration dry-run checks, and applying migrations on future staging/production databases.
- **Files:** `backend/server.js`, `backend/src/migrations/`, `backend/scripts/migrate.js`, `backend/package.json`.

#### CC-016 — Automated tests for critical application flows
- **Severity:** P1 | **Benefit:** Very High (regression prevention across auth, cart, checkout, and fulfillment) | **Effort:** L–XL | **Verification:** Partially Resolved Locally — Ongoing Scope Remaining | **Scheduling:** Planned
- **Completed in Phase 1, Phase 2, Phase 3 & Phase 4A:** Established Node built-in test runner (`backend/package.json` `npm test`, **93/93** tests across **18** suites) covering Phase 1–3 validators/SKUs, PostgreSQL constraints, functional APIs, auth/authz security matrix, concurrency/transactions, fresh/pre-Phase-1 legacy/Phase 3 upgrade/rollback/concurrent migrations, registration/SMTP recovery, Phase 2 media validation/delivery/semaphore/quota/concurrency, Phase 3 workspace/inventory/order-management regressions, and Phase 4A commerce constants/financial math/snapshots, `CartItem` & `OrderItem` DB invariants, reference/deletion/stock-floor protections, `InventoryReservation` lifecycle, and real-PostgreSQL barrier-synchronized concurrency (controlled Cloudinary, Razorpay & SMTP test doubles), plus `frontend/tests/` (**21/21** unit tests across `5` suites via `node --test`), live Cloudinary upload/attach/cleanup smoke verification, and Phase 3 real-Cloudinary & CDP browser verification.
- **Remaining Scope:** Phase 4B–4E E2E commerce integration tests, automated React component/E2E test runner, and CI workflow execution.
- **Files:** `backend/package.json`, `backend/tests/`, `frontend/package.json`, `frontend/tests/`.

#### CC-017 — Production authentication and OAuth security review
- **Severity:** P1 | **Benefit:** High (stronger production identity and session security) | **Effort:** L | **Verification:** Potential Risk — Investigation Required | **Scheduling:** Deferred
- **Issue:** Google OAuth (`googleCallback`) redirects with `?token=...` in the URL query string without an OAuth `state` parameter on `/auth/google/login`, and the frontend stores JWTs in `localStorage`.
- **Files:** `backend/src/controllers/authController.js`, `oauthService.js`, `authMiddleware.js`, `jwt.js`, `authRoutes.js`, `frontend/src/pages/OAuthSuccess.jsx`, `SignIn.jsx`, `SignUp.jsx`.

#### CC-018 — Seller onboarding and role assignment policy
- **Severity:** P1 | **Benefit:** High (aligns seller privileges with business onboarding rules) | **Effort:** M–L | **Verification:** Resolved Locally — Not Yet Committed | **Scheduling:** Completed (Phase 1)
- **Resolution:** Internal-only seller policy enforced. `POST /auth/register` and `PUT /auth/update-role` reject privileged role assignment (`403`); `oauthService` creates `CUSTOMER` accounts only; `User.isApprovedSeller` + `requireInternalSeller` lock out unapproved legacy `SELLER` accounts; admin endpoints (`/admin/sellers/:userId/approve|revoke`) and `backend/scripts/manage-seller.js` manage internal approvals; `SignUp.jsx`, `OAuthSuccess.jsx`, and `ChooseRole.jsx` remove self-service seller signup.
- **Files:** `backend/src/controllers/authController.js`, `adminController.js`, `authMiddleware.js`, `User.js`, `backend/scripts/manage-seller.js`, `frontend/src/pages/ChooseRole.jsx`, `SignUp.jsx`, `OAuthSuccess.jsx`.

#### CC-019 — Production security and deployment configuration
- **Severity:** P1 | **Benefit:** High (predictable and appropriately secured production runtime) | **Effort:** M–L | **Verification:** Verified Open | **Scheduling:** Deferred
- **Release Gate:** Before public production deployment.
- **Issue:** `backend/server.js` uses open `cors()`, lacks `trust proxy` configuration for `express-rate-limit` behind reverse proxies, and lacks startup environment variable validation. Project owner confirmed local Gmail SMTP and Cloudinary setup in `colored_corners_dev_v2`, while production email/media/cleanup scheduler configuration remains open before launch.
- **Files:** `backend/server.js`, `database.js`, `rateLimiter.js`, `sendEmail.js`, `authController.js`, `cloudinary.js`, `cleanup-media.js`, `backend/package.json`, `frontend/vite.config.js`.

---

## Medium-Priority Improvements

#### CC-020 — Customer profile identity display
- **Severity:** P2 | **Benefit:** High (accurate display of signed-in user info) | **Effort:** S | **Verification:** Resolved Locally (`Phase 5B.1A`) | **Scheduling:** Completed Locally (`Phase 5B.1A` — Pending Owner Acceptance)
- **Resolution:** Added authenticated `GET /auth/me` (`authRoutes.js`, `authController.getMe`) backed by `protect` (`req.user` DB re-fetch, allowlisted `{ user: { id, firstName, lastName, email, role, emailStatus, isApprovedSeller } }`, private `no-store` cache headers, zero secret leakage) and updated `Profile.jsx` (`accountApi.js`, `accountProfile.js`) to retrieve identity from `GET /auth/me` without JWT decoding, handle loading/retry/session errors, align Seller Hub visibility with `requireInternalSeller`, and adopt functional-first Warm Boutique Cream styling (`ADR-025`). Verified via `phase5b1aAuthMe.test.js`, `phase5b1aAccountProfile.test.js`, and Headless Chrome CDP checks (`320px`–`1440px`).
- **Files:** `backend/src/controllers/authController.js`, `backend/src/routes/authRoutes.js`, `frontend/src/utils/accountApi.js`, `frontend/src/utils/accountProfile.js`, `frontend/src/pages/Profile.jsx`.

#### CC-021 — Guest cart merge during Google OAuth
- **Severity:** P2 | **Benefit:** High (consistent basket continuity across login methods) | **Effort:** M | **Verification:** Resolved Locally — Not Yet Committed | **Scheduling:** Completed (Phase 4B)
- **Resolution:** Added authenticated `POST /cart/merge` (`protect`) backed by transactional `cartService.mergeGuestCart`, invoked post-authentication from `OAuthSuccess.jsx` using local `guestId` without exposing guest capabilities in OAuth redirect URLs. Verified with controlled Google OAuth provider doubles.
- **Files:** `backend/src/services/cartService.js`, `cartController.js`, `cartRoutes.js`, `frontend/src/pages/OAuthSuccess.jsx`, `CartContext.jsx`.

#### CC-022 — Sold-out catalogue visibility
- **Severity:** P2 | **Benefit:** High (consistent product discovery and availability UX) | **Effort:** S–M | **Verification:** Resolved Locally (`Phase 4D`) | **Scheduling:** Completed (`Phase 4D`)
- **Resolution:** Published `OUT_OF_STOCK` products (both `LEGACY` and `VARIANT`) remain visible at the bottom of `publicProductService.js` / `LandingPage.jsx` with `Sold Out` badges; `deriveProductLifecycleStatus` automatically synchronizes `ACTIVE <-> OUT_OF_STOCK` on stock exhaustion and restock while keeping `DRAFT` private when restocked.
- **Files:** `backend/src/utils/productMetrics.js`, `backend/src/services/{publicProductService,productService,inventoryReservationService}.js`, `frontend/src/pages/LandingPage.jsx`, `frontend/src/components/common/ProductCard.jsx`.

#### CC-023 — Product category standardization
- **Severity:** P2 | **Benefit:** High (consistent categorization across storefront and seller flows) | **Effort:** M | **Verification:** Partially Resolved Locally (New Products Standardized; Legacy Mock Data Preserved) | **Scheduling:** Planned (Pre-Launch Mock Cleanup)
- **Resolution & Remaining Scope:** Phase 1 centralizes and enforces the three approved launch categories (`Tableware`, `Bags & Pouches`, `Beddings`) on all newly created products, category changes, and `SellerDashboard.jsx` defaults, while intentionally preserving existing legacy products and `backend/seed.js` mock records for storefront regression testing until pre-deployment cleanup.
- **Files:** `backend/src/constants/productConstants.js`, `productValidator.js`, `frontend/src/pages/Dashboard.jsx`, `Navbar.jsx`, `SellerDashboard.jsx`, `backend/seed.js`.

#### CC-024 — Administrative product permissions
- **Severity:** P2 | **Benefit:** High (aligns admin product access with intended RBAC policy) | **Effort:** M | **Verification:** Conditional — Product Decision Required | **Scheduling:** Deferred
- **Issue:** Phase 1 preserves strict ownership scoping (`sellerId: req.user.id`) for `ADMIN` users on `/products/seller`, `GET /products/seller/:id`, `PUT /products/:id`, and `DELETE /products/:id` without broadening cross-seller override authority, while adding explicit admin seller-approval routes (`/admin/sellers/:userId/approve|revoke`). Cross-seller admin product moderation remains deferred pending owner policy.
- **Files:** `backend/src/controllers/productController.js`, `productService.js`, `productRoutes.js`, `adminRoutes.js`, `authMiddleware.js`.

#### CC-025 — Legacy account and dashboard design consistency
- **Severity:** P2 | **Benefit:** High (unified Warm Boutique Cream visual identity) | **Effort:** L | **Verification:** Partially Resolved Locally (`Phase 3A` Seller Workspace & `Phase 5B.1A` `Profile.jsx` Functional-First Warm Cream; Remaining Legacy Pages Deferred to `Phase 6`) | **Scheduling:** Deferred
- **Issue:** `AdminDashboard.jsx`, `Checkout.jsx`, `OrderHistory.jsx`, and the preserved order-management view (`SellerOrdersPage.jsx`) retain legacy `#0A0A0A` dark styling or rough functional styling that diverges from final [DESIGN_GUIDELINES.md](./DESIGN_GUIDELINES.md) polish. Phase 3A migrated the Seller Workspace shell and `My Products` inventory experience, and Phase 5B.1A migrated `Profile.jsx` to functional-first Warm Boutique Cream (`ADR-025`), leaving final visual polish and remaining dark pages to Phase 6.
- **Files:** `frontend/src/pages/Profile.jsx`, `AdminDashboard.jsx`, `Checkout.jsx`, `OrderHistory.jsx`, `frontend/src/pages/seller/SellerOrdersPage.jsx`, `frontend/src/index.css`, `sharedStyles.js`.

#### CC-026 — Consistent API base URL configuration
- **Severity:** P2 | **Benefit:** Medium (reliable API resolution across environments) | **Effort:** S | **Verification:** Verified Open | **Scheduling:** Deferred
- **Issue:** `SignIn.jsx`, `SignUp.jsx`, `AdminDashboard.jsx`, `ResetPassword.jsx`, `VerifyEmail.jsx`, `ForgotPassword.jsx`, `PendingVerification.jsx`, and `ChooseRole.jsx` omit the `|| 'http://localhost:8080'` fallback used elsewhere. See [CURRENT_STATE.md](./CURRENT_STATE.md#4-known-bugs-technical-debt--inconsistencies).
- **Files:** `frontend/src/pages/*.jsx`, `frontend/src/context/CartContext.jsx`.

#### CC-027 — Checkout pricing pipeline
- **Severity:** P2 | **Benefit:** High (consistent, auditable shipping/tax/discount/coupon math) | **Effort:** M–L | **Verification:** Resolved Locally (`Phase 4C` Fixed Shipping & Subtotal/Total Pipeline; Dynamic Shipping/Tax/Coupons Deferred) | **Scheduling:** Completed (`Phase 4C`) / Deferred (`CC-043`, `CC-045`)
- **Resolution:** `checkoutService.js` + `orderFinancialService.js` now compute and persist authoritative integer-paise `subtotal`, fixed `₹50.00` `shippingAmount`, `currency: 'INR'`, and `amount` (`Order.taxAmount`/`discountAmount` remain `0.00` while dynamic shipping `CC-045`, tax/GST `CC-043`, and coupons remain deferred).
- **Files:** `backend/src/models/Order.js`, `backend/src/services/orderFinancialService.js`, `paymentController.js`, `paymentService.js`, `frontend/src/pages/Checkout.jsx`, `OrderHistory.jsx`.

#### CC-028 — Administrative audit logs
- **Severity:** P2 | **Benefit:** High (traceability for admin suspensions/elevations) | **Effort:** M–L | **Verification:** Conditional — Product Decision Required | **Scheduling:** Deferred
- **Issue:** `backend/src/routes/adminRoutes.js` contains a commented-out `// router.get('/audit-logs', adminController.getAuditLogs);` placeholder. See [ROADMAP.md](./ROADMAP.md#2-known-bugs--incomplete-implementations-verified-in-code).
- **Files:** `backend/src/routes/adminRoutes.js`, `adminController.js`, `frontend/src/pages/AdminDashboard.jsx`.

#### CC-029 — Frontend authentication and route protection consistency
- **Severity:** P2 | **Benefit:** Medium (consistent protected-route UX and navigation) | **Effort:** M–L | **Verification:** Partially Resolved Locally (`Profile.jsx` via `GET /auth/me`, `SellerLayout` via `GET /products/seller`; Other Pages Open) | **Scheduling:** Deferred
- **Issue:** Auth and role checks are still duplicated inside `AdminDashboard.jsx`, `Checkout.jsx`, and `OrderHistory.jsx` while `App.jsx` declares all routes flatly (`Profile.jsx` now verifies via `GET /auth/me` and `SellerLayout` verifies via `GET /products/seller`). Backend `protect`/`authorizeRoles`/`requireInternalSeller` remains authoritative.
- **Files:** `frontend/src/App.jsx`, `Profile.jsx`, `SellerDashboard.jsx`, `AdminDashboard.jsx`, `Checkout.jsx`, `OrderHistory.jsx`, `OAuthSuccess.jsx`.

#### CC-030 — API rate-limiting strategy
- **Severity:** P2 | **Benefit:** Medium (balanced abuse protection without dev/proxy lockouts) | **Effort:** S–M | **Verification:** Verified Open | **Scheduling:** Deferred
- **Issue:** `rateLimiter.js` uses `5000` dev / `300` prod in `globalLimiter` (local uncommitted edit); `/orders/verify-payment` omits `checkoutLimiter` unlike `/payments/verify`.
- **Files:** `backend/src/middlewares/rateLimiter.js`, `server.js`, `authRoutes.js`, `paymentRoutes.js`, `orderRoutes.js`, `cartRoutes.js`, `productRoutes.js`.

#### CC-031 — Rating field naming consistency
- **Severity:** P2 | **Benefit:** Medium (single canonical data contract without duplicate columns) | **Effort:** M | **Verification:** Verified Open | **Scheduling:** Deferred
- **Issue:** Local uncommitted changes on `Product.js` and `Review.js` define and serialize both camelCase (`averageRating`, `totalReviews`, `isVerifiedPurchase`) and snake_case (`average_rating`, `review_count`, `is_verified_purchase`) fields. See [DECISIONS.md ADR-008](./DECISIONS.md#adr-008-dual-casing-rating-fields-on-product-and-review).
- **Files:** `backend/src/models/Product.js`, `Review.js`, `reviewController.js`, `frontend/src/pages/ProductDetail.jsx`, `ProductReviews.jsx`, `ProductCard.jsx`.

#### CC-032 — Operational logging and observability
- **Severity:** P2 | **Benefit:** High (faster diagnosis of payment/fulfillment/inventory failures) | **Effort:** M–L | **Verification:** Documented — Verification Required | **Scheduling:** Deferred
- **Issue:** Recommended future improvement: backend relies on `console.log`/`console.error` with Sequelize `logging: false` and no structured alerting on payment/inventory errors.
- **Files:** `backend/server.js`, `paymentController.js`, `orderController.js`, `inventoryService.js`, `paymentService.js`.

#### CC-033 — Accessibility and responsive design audit
- **Severity:** P2 | **Benefit:** High (improved keyboard, screen-reader, and mobile usability) | **Effort:** L | **Verification:** Partially Resolved Locally (`Phase 4F` Homepage & Navbar); Remaining Storefront/Auth Audit Deferred | **Scheduling:** Deferred (`Phase 6`)
- **Issue & Partial Resolution:** Phase 4F resolved homepage category-card overflow, mobile hero/about vertical spacing, and `<Navbar />` tablet/mobile compression & accessible account dropdown (`0px` horizontal overflow verified across `320px`–`1440px`). Broader WCAG/responsive audit across `CartSidebar.jsx`, `ProductCard.jsx`, `CategoryPills.jsx`, `SizeSelector.jsx`, `Dashboard.jsx`, `ProductDetail.jsx`, `Checkout.jsx`, and `SignUp.jsx` (`390px` name row) remains deferred to Phase 6.
- **Files:** `frontend/src/index.css`, `Navbar.jsx`, `LandingPage.jsx`, `CartSidebar.jsx`, `ProductCard.jsx`, `CategoryPills.jsx`, `SizeSelector.jsx`, `Dashboard.jsx`, `ProductDetail.jsx`, `Checkout.jsx`, `SignUp.jsx`.

#### CC-034 — Frontend performance and bundle size
- **Severity:** P2 | **Benefit:** Medium (faster initial load and responsiveness) | **Effort:** M–L | **Verification:** Verified Open | **Scheduling:** Deferred
- **Issue:** `vite build` outputs a `1,216.22 kB` JS bundle (>500 kB Vite chunk warning). See [CURRENT_STATE.md](./CURRENT_STATE.md#3-build-lint--test-status).
- **Files:** `frontend/src/App.jsx`, `frontend/vite.config.js`, `frontend/package.json`.

#### CC-035 — Transactional guest cart merge
- **Severity:** P2 | **Benefit:** High (prevents lost/duplicated cart items under concurrent logins) | **Effort:** M | **Verification:** Resolved Locally — Not Yet Committed | **Scheduling:** Completed (Phase 4B)
- **Resolution:** Replaced the non-transactional merge loop in `authController.login` with shared `cartService.mergeGuestCart({ userId, guestId })` (`userCart -> guestCart -> Product -> ProductVariant` lock order), combining matching `(productId, variantId)` quantities up to authoritative `availableStock`, preserving distinct variants, retaining unavailable lines as `isAvailable: false`, ignoring/purging expired guest carts, and consuming the guest cart atomically once.
- **Files:** `backend/src/services/cartService.js`, `authController.js`, `cartController.js`, `Cart.js`, `CartItem.js`.

#### CC-036 — Backend scripts and CI workflow
- **Severity:** P2 | **Benefit:** Medium (repeatable dev, start, lint, and CI verification) | **Effort:** M | **Verification:** Verified Open | **Scheduling:** Deferred
- **Issue:** `backend/package.json` has no `scripts` block, and no CI workflow configuration exists in the repository.
- **Files:** `backend/package.json`, `frontend/package.json`, `frontend/eslint.config.js`.

#### CC-041 — Reintroduce Product Reviews and Customer Feedback After Launch
- **Severity:** P2 | **Benefit:** High (authentic social proof and customer feedback once genuine orders accumulate) | **Effort:** S (basic flag reactivation; broader feedback workflows require separate estimation) | **Verification:** Conditional — Product Decision Required | **Scheduling:** Deferred
- **Activation Milestone:** After initial launch and when genuine customer feedback is available.
- **Scope & Distinction:** Product-level reactivation and post-launch review strategy per [DECISIONS.md ADR-010](./DECISIONS.md#adr-010-defer-public-product-reviews-and-ratings-for-initial-launch) — distinct from technical-debt entries `CC-014` (completed review implementation) and `CC-031` (dual-casing rating fields), which remain unaffected in their respective statuses.
- **Future Considerations (Not Finalized Requirements):** Collecting feedback from genuine customers, encouraging verified-purchase reviews, defining moderation and publication policies, reintroducing ratings/review sections, hiding rating indicators on products without reviews, and evaluating post-purchase review requests (no arbitrary minimum review counts or publication thresholds are approved yet).
- **Files:** `frontend/src/config/featureFlags.js`, `backend/src/config/featureFlags.js`, `backend/src/middlewares/featureFlagMiddleware.js`, `frontend/src/pages/ProductDetail.jsx`, `frontend/src/components/ProductReviews.jsx`, `backend/src/routes/productRoutes.js`, `backend/src/routes/reviewRoutes.js`.

#### CC-042 — Future Media Scalability, Variant Media & Operations
- **Severity:** P2 | **Benefit:** Medium–High (supports larger catalog/team scale beyond initial launch) | **Effort:** M–L | **Verification:** Documented — Future Scope | **Scheduling:** Planned / Deferred Post-Launch
- **Future Considerations (Outside Phase 2 Scope):**
  - Variant-specific image galleries if distinct variant photography is later required beyond shared parent `Product` galleries.
  - Signed direct browser-to-Cloudinary uploads if seller upload volume outgrows server-mediated uploads.
  - Explicitly scheduled production execution of `npm run media:cleanup` and periodic Cloudinary free-plan usage/credit monitoring (`cloudinary.api.usage()`).
  - Provider portability via `cloudinaryStorageService.js` abstraction if commercial/storage needs evolve.
- **Files:** `backend/src/services/cloudinaryStorageService.js`, `mediaService.js`, `backend/scripts/cleanup-media.js`, `ProductImage.js`.

#### CC-045 — Dynamic shipping rate calculation
- **Severity:** P2 | **Benefit:** Medium (distance/weight-based shipping rates if needed at scale) | **Effort:** M–L | **Verification:** Decision Finalized (`ADR-022`) | **Scheduling:** Deferred
- **Issue:** Initial launch uses a fixed `₹50.00` per-order shipping fee (`CC-027` / Phase 4C). Weight, pincode, or order-tier dynamic shipping calculation is explicitly deferred.

#### CC-046 — GoKwik and alternative checkout provider evaluation
- **Severity:** P2 | **Benefit:** Medium (alternative express checkout evaluation) | **Effort:** L | **Verification:** Decision Finalized (`ADR-022`) | **Scheduling:** Deferred
- **Issue:** Initial commerce uses Razorpay Test Mode exclusively (`ADR-022`); GoKwik and alternative checkout integrations are explicitly deferred.

#### CC-047 — Automated Razorpay refund API integration
- **Severity:** P2 | **Benefit:** Medium (reduces manual owner effort on cancelled/unfulfillable captured payments) | **Effort:** M | **Verification:** Decision Finalized (`ADR-022`) | **Scheduling:** Deferred
- **Issue:** Owner handles cancellations and refunds externally (`CC-005` tracks manual resolution flagging); automated Razorpay refund API calls are explicitly deferred.

#### CC-048 — Customer self-service order cancellation
- **Severity:** P2 | **Benefit:** Medium (self-serve cancellation before shipment) | **Effort:** M | **Verification:** Decision Finalized (`ADR-022`) | **Scheduling:** Deferred
- **Issue:** Customer self-service order cancellation UI and endpoints are deferred; cancellations are managed manually by the owner.

#### CC-049 — Returns and exchanges workflow
- **Severity:** P2 | **Benefit:** Medium (post-delivery return/exchange handling) | **Effort:** L | **Verification:** Decision Finalized (`ADR-022`) | **Scheduling:** Deferred
- **Issue:** Customer return and exchange workflows are deferred post-launch.

#### CC-050 — WhatsApp customer support integration
- **Severity:** P3 | **Benefit:** Low–Medium (direct messaging touchpoint) | **Effort:** S | **Verification:** Decision Finalized (`ADR-022`) | **Scheduling:** Deferred
- **Issue:** WhatsApp support widget or automated order notifications are deferred.

#### CC-051 — Automated courier and delivery service API integration
- **Severity:** P2 | **Benefit:** Medium (automated airway bill generation and tracking sync) | **Effort:** L | **Verification:** Decision Finalized (`ADR-022`) | **Scheduling:** Deferred
- **Issue:** Fulfillment uses manual owner-entered optional `carrier` and `trackingId` fields; live courier API integrations (e.g., Shiprocket/Delhivery/BlueDart) are explicitly deferred.

#### CC-052 — Modularize `checkoutService.js` and `paymentFinalizationService.js`
- **Severity:** P3 | **Benefit:** Medium (smaller, easier-to-maintain backend payment modules) | **Effort:** M | **Verification:** Verified Open (`checkoutService.js` & `paymentFinalizationService.js` exceed 1,000 LOC each) | **Scheduling:** Deferred
- **Issue:** Both files bundle several cohesive transaction workflows (checkout initiation/recovery, payment verification, capture durability, fulfillment finalization, and refund accounting). Splitting them into smaller focused sub-modules is deferred to a post-rollout maintainability pass to avoid unnecessary churn during Phase 4 delivery.
- **Files:** `backend/src/services/checkoutService.js`, `backend/src/services/paymentFinalizationService.js`.

---

## Low-Priority Cleanup

#### CC-037 — Stale root source directory
- **Severity:** P3 | **Benefit:** Medium (eliminates ambiguity about authoritative frontend components) | **Effort:** XS–S | **Verification:** Verified Open | **Scheduling:** Deferred
- **Issue:** `src/components/CategoryPills.jsx`, `SizeSelector.jsx`, and `common/ProductCard.jsx` are tracked in Git at the repo root (alongside untracked `ProductReviews.jsx` and `StarRating.jsx`), duplicating and diverging from `frontend/src/components/`.
- **Files:** `src/components/`, `frontend/src/components/`, `frontend/vite.config.js`.

#### CC-038 — Redundant dependencies and unused middleware
- **Severity:** P3 | **Benefit:** Medium (smaller maintenance surface and clearer dependency ownership) | **Effort:** S | **Verification:** Verified Open | **Scheduling:** Deferred
- **Issue:** `frontend/package.json` includes `express-mongo-sanitize`; `backend/package.json` includes both `bcrypt` and `bcryptjs` plus `xss-clean`; root `package.json` includes `xss`; `backend/src/middlewares/xssSanitizer.js` is not mounted in `server.js`. See [CURRENT_STATE.md](./CURRENT_STATE.md#4-known-bugs-technical-debt--inconsistencies).
- **Files:** `package.json`, `backend/package.json`, `frontend/package.json`, `backend/src/middlewares/xssSanitizer.js`, `backend/server.js`.

#### CC-039 — Lint and legacy utility cleanup
- **Severity:** P3 | **Benefit:** Medium (cleaner, lint-compliant codebase) | **Effort:** M | **Verification:** Verified Open | **Scheduling:** Deferred
- **Issue:** `cd frontend && npm run lint` reports 19 problems (17 errors, 2 warnings) across legacy frontend files; `frontend/src/sharedStyles.js` is unused. See [CURRENT_STATE.md](./CURRENT_STATE.md).
- **Files:** `frontend/eslint.config.js`, `frontend/src/sharedStyles.js`, `CartContext.jsx`, `Profile.jsx`, `SellerDashboard.jsx`.

#### CC-040 — Documentation and implementation reconciliation
- **Severity:** P3 | **Benefit:** High (keeps persistent AI context accurate) | **Effort:** S–M | **Verification:** Verified Open | **Scheduling:** Deferred
- **Issue:** Minor remaining historical notes in older backlog entries if any; Phase 4A reconciled `CURRENT_STATE.md`, `ARCHITECTURE.md`, `DECISIONS.md`, `ROADMAP.md`, `DESIGN_GUIDELINES.md`, and `AGENTS.md` against the current codebase.
- **Files:** `docs/CURRENT_STATE.md`, `docs/DECISIONS.md`, `docs/DESIGN_GUIDELINES.md`, `AGENTS.md`.

---

## Product Decisions and Commercial Prerequisites

- **Finalized Phase 4 Decisions (`ADR-022`):** Single-brand model (`CC-018`), centralized internal staff fulfillment (`CC-011`), independent variant SKUs/prices/stock (`CC-007`), no pre-orders on new products (`CC-008`), sold-out catalogue bottom ordering & restock rules (`CC-022`), fixed `₹50` shipping (`CC-027`), 15-minute checkout reservations (`ADR-024`), Razorpay Test Mode only, and manual external refunds (`CC-005`).
- **Remaining Mandatory Commercial Launch Prerequisites:**
  - **Tax / GST & Invoicing (`CC-043`):** Must be finalized and implemented before genuine commercial launch.
  - **Live Razorpay Activation (`CC-044`):** Live keys, merchant verification, and `CC-001`–`CC-006` release blockers must be verified before processing real customer payments.
  - **Genuine Homepage Testimonials (`frontend/src/data/testimonials.js`):** Replace `PLACEHOLDER_TESTIMONIALS` with genuine, consented offline-interview feedback before commercial launch (never label interview participants as verified purchasers unless factually established).
  - **Designer Editable Vector Brand Artwork (Deferred to Phase 6):** Dedicated dark-background and editable vector wordmark/logo artwork remains deferred to designer availability (`ADR-025`).
  - **Admin Cross-Seller Scope (`CC-024`) & Audit Logs (`CC-028`):** Confirm whether admins need cross-seller product override beyond centralized order fulfillment.

---

## Resolved or Superseded Items

#### CC-014 — Review integrity and atomic rating updates
- **Original Severity:** P1 | **Effort:** M–L | **Verification:** Resolved Locally — Not Yet Committed | **Scheduling:** Not Applicable
- **Resolution:** Local uncommitted changes implement unique `(productId, userId)` review constraint, pagination, sorting (`recent`/`highest`/`lowest`), rating distribution summary, `isVerifiedPurchase` detection, owner edit/delete, and transactional `recalculateProductRating`.
- **Evidence:** `backend/src/controllers/reviewController.js`, `Review.js`, `Product.js`, `models/index.js`, `productRoutes.js`, `reviewRoutes.js`, `frontend/src/pages/ProductDetail.jsx`, `ProductReviews.jsx`, `StarRating.jsx`.
- **Follow-up:** Commit local review work; dual-casing cleanup is tracked separately under `CC-031`.

---

## Backlog Maintenance Policy

1. Preserve stable `CC-NNN` identifiers; never silently delete resolved items (move them to [Resolved or Superseded Items](#resolved-or-superseded-items)).
2. Add new items only when supported by source inspection, verified behavior, or clearly labeled recommendations.
3. Distinguish `Verified Open` issues from `Potential Risk — Investigation Required` and `Conditional — Product Decision Required`.
4. Do **not** automatically convert `Deferred` backlog items into `Active` or `Planned` tasks without explicit project-owner approval.
5. Raise `P0` release blockers when they directly affect active requirements or release readiness, without performing unauthorized edits.
6. Update verification status when relevant code changes, and reference resolved `CC-NNN` IDs in completion reports with verification evidence.
7. Keep entries concise and link to existing `docs/` files rather than duplicating full descriptions.
