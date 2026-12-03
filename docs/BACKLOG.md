# Technical Improvement Backlog — Coloured Corners

## Purpose and Scope

This document preserves technical debt, architectural concerns, correctness issues, security risks, and maintainability opportunities identified during codebase investigation.

- **Non-Authorization:** Presence of an item in this backlog does **not** authorize implementation. Immediate development scope is governed strictly by the project owner's explicitly requested features and priorities.
- **Deduplication:** Where an issue is already detailed in [CURRENT_STATE.md](./CURRENT_STATE.md), [ARCHITECTURE.md](./ARCHITECTURE.md), [DECISIONS.md](./DECISIONS.md), [DESIGN_GUIDELINES.md](./DESIGN_GUIDELINES.md), or [ROADMAP.md](./ROADMAP.md), this backlog provides the classification, release gate, and cross-reference without duplicating full prose.

---

## Verification Baseline

- **Verification Date:** `2026-12-03`
- **Branch:** `ui/catalogue_product` (ahead of `origin/ui/catalogue_product` by 1 commit)
- **HEAD Commit:** `e6619846e403cf6df7378728d6c24a6d52e4e5f9` (*"added future improvement doc"*)
- **Local Working-Tree Scope:** Includes pre-existing uncommitted local changes (review system overhaul in `reviewController.js`, `Review.js`, `Product.js`, `models/index.js`, `productRoutes.js`, `reviewRoutes.js`, `ProductDetail.jsx`, `ProductReviews.jsx`, `StarRating.jsx`; UUID guard in `productController.js`; dev `globalLimiter` bump in `rateLimiter.js`; `ScrollToTop` in `App.jsx`; plus untracked `src/components/ProductReviews.jsx` and `StarRating.jsx`) and the initial-launch feature-flag gating for reviews (`frontend/src/config/featureFlags.js`, `backend/src/config/featureFlags.js`, `backend/src/middlewares/featureFlagMiddleware.js`).
- **Scope Note:** `CC-001`–`CC-040` reflect the repository baseline; `CC-041` captures the deferred post-launch reactivation of product reviews.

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
| [CC-001](#cc-001--seller-order-ownership-enforcement) | Seller order ownership enforcement | P0 | S | Verified Open | Release Blocker | Before real seller fulfillment access |
| [CC-002](#cc-002--separate-payment-confirmation-from-fulfillment-transitions) | Separate payment confirmation from fulfillment transitions | P0 | S | Verified Open | Release Blocker | Before enabling real payments or seller fulfillment |
| [CC-003](#cc-003--payment-and-inventory-consistency) | Payment and inventory consistency | P0 | L | Verified Open | Release Blocker | Before enabling real payments |
| [CC-004](#cc-004--server-side-checkout-input-validation) | Server-side checkout input validation | P0 | M | Verified Open | Release Blocker | Before enabling real payments |
| [CC-005](#cc-005--refund-handling-following-successful-payment-and-failed-stock-deduction) | Refund handling after payment & failed stock deduction | P0 | L | Verified Open | Release Blocker | Before enabling real payments |

### Detailed P0 Entries

#### CC-001 — Seller order ownership enforcement
- **Severity:** P0 | **Benefit:** Very High | **Effort:** S | **Verification:** Verified Open | **Scheduling:** Release Blocker
- **Release Gate:** Before real seller fulfillment access.
- **Issue:** `updateStatus` fetches an `Order` by primary key without verifying that the authenticated `SELLER` owns any product in that order, unlike `getSellerOrders` which filters by `sellerId`.
- **Evidence:** `backend/src/controllers/orderController.js` (`updateStatus` vs `getSellerOrders`), `backend/src/routes/orderRoutes.js`, `backend/src/middlewares/authMiddleware.js`.
- **Expected Outcome:** Prevent unauthorized modification of other sellers' or customers' orders.

#### CC-002 — Separate payment confirmation from fulfillment transitions
- **Severity:** P0 | **Benefit:** Very High | **Effort:** S | **Verification:** Verified Open | **Scheduling:** Release Blocker
- **Release Gate:** Before enabling real payments or seller fulfillment.
- **Issue:** `updateStatus` permits `'PENDING': ['PAID', 'CANCELLED']` in `validTransitions`, allowing sellers or admins to mark unpaid orders as `PAID` without Razorpay verification.
- **Evidence:** `backend/src/controllers/orderController.js` (`updateStatus`), `backend/src/controllers/paymentController.js`, `backend/src/routes/orderRoutes.js`, `backend/src/models/Order.js`.
- **Expected Outcome:** Preserve payment integrity so only verified payment flows transition orders to `PAID`.

#### CC-003 — Payment and inventory consistency
- **Severity:** P0 | **Benefit:** Very High | **Effort:** L | **Verification:** Verified Open | **Scheduling:** Release Blocker
- **Release Gate:** Before enabling real payments.
- **Issue:** `verifyPayment` updates `Order.status` to `PAID` before calling `deductStockAtomically(orderId)`, leaving a window where process interruption produces a paid order without stock deduction.
- **Evidence:** `backend/src/controllers/paymentController.js` (`verifyPayment`), `backend/src/services/inventoryService.js` (`deductStockAtomically`), `backend/src/models/Order.js`, `OrderItem.js`, `Product.js`.
- **Expected Outcome:** Consistent recovery across verified payments, order records, and inventory while preserving the existing deterministic `LOCK.UPDATE` strategy ([DECISIONS.md ADR-005](./DECISIONS.md#adr-005-anti-deadlock-row-locking-for-stock-deduction)).

#### CC-004 — Server-side checkout input validation
- **Severity:** P0 | **Benefit:** Very High | **Effort:** M | **Verification:** Verified Open | **Scheduling:** Release Blocker
- **Release Gate:** Before enabling real payments.
- **Issue:** `initiateCheckout` trusts DB `Product.price`, but does not validate that `cartItems` is a non-empty array, that `item.qty` is a positive integer (negative/fractional `qty` manipulates `calculatedTotal`), that `dbProduct.status === 'ACTIVE'`, or that duplicate `product.id` rows in `cartItems` don't bypass per-item stock checks.
- **Evidence:** `backend/src/controllers/paymentController.js` (`initiateCheckout`), `backend/src/routes/paymentRoutes.js`, `orderRoutes.js`, `OrderItem.js`, `Product.js`.
- **Expected Outcome:** Reject malformed, empty, inactive-product, or invalid-quantity checkout payloads before creating orders.

#### CC-005 — Refund handling following successful payment and failed stock deduction
- **Severity:** P0 | **Benefit:** Very High | **Effort:** L | **Verification:** Verified Open | **Scheduling:** Release Blocker
- **Release Gate:** Before enabling real payments.
- **Issue:** When `deductStockAtomically` fails after payment capture, `verifyPayment` marks the order `CANCELLED` without initiating a Razorpay refund or recording a structured reconciliation/manual-refund workflow.
- **Evidence & Cross-Ref:** `backend/src/controllers/paymentController.js`, `paymentService.js`, `inventoryService.js`, `Order.js`. See [CURRENT_STATE.md](./CURRENT_STATE.md#2-feature-status-matrix-verified) and [ROADMAP.md](./ROADMAP.md#2-known-bugs--incomplete-implementations-verified-in-code).
- **Expected Outcome:** Captured payments that cannot be fulfilled are reliably refunded (automated or explicitly approved auditable manual process).

---

## High-Priority Improvements

#### CC-006 — Payment webhooks, idempotency and reconciliation
- **Severity:** P1 | **Benefit:** Very High (reliable recovery for lost/delayed/repeated callbacks) | **Effort:** L | **Verification:** Verified Open | **Scheduling:** Deferred
- **Release Gate:** Before relying on unattended production payment processing.
- **Issue:** No Razorpay webhook endpoint or idempotency handling exists; payment confirmation relies solely on the client callback to `verifyPayment`. Depends on `CC-003`; distinct from `CC-005` refund handling.
- **Files:** `backend/src/controllers/paymentController.js`, `paymentService.js`, `paymentRoutes.js`, `Order.js`, `frontend/src/pages/Checkout.jsx`.

#### CC-007 — End-to-end product variant persistence
- **Severity:** P1 | **Benefit:** Very High (customers receive the selected color/size) | **Effort:** L–XL | **Verification:** Conditional — Product Decision Required | **Scheduling:** Deferred
- **Release Gate:** Before selling products whose selected color or size affects fulfillment.
- **Issue:** `ProductDetail.jsx` and `SizeSelector.jsx` allow selecting color/size, but `CartContext`, `CartItem`, `OrderItem`, and `cartController` only persist `productId` and `quantity`.
- **Dependencies:** Requires owner decision on whether variants have independent SKUs/stock/prices/images or are preference metadata.
- **Files:** `frontend/src/pages/ProductDetail.jsx`, `SizeSelector.jsx`, `CartContext.jsx`, `CartSidebar.jsx`, `Checkout.jsx`, `backend/src/models/Product.js`, `CartItem.js`, `OrderItem.js`, `cartController.js`, `paymentController.js`, `inventoryService.js`.

#### CC-008 — Pre-order inventory semantics
- **Severity:** P1 | **Benefit:** High (correct handling of future-stock/made-to-order items) | **Effort:** M | **Verification:** Conditional — Product Decision Required | **Scheduling:** Deferred
- **Issue:** `cartController.js` and `paymentController.js` bypass `pStock` checks when `isPre` is true, but `inventoryService.js` (`deductStockAtomically`) still executes `product.pStock -= item.quantity`, which violates `Product.pStock` `min: 0` validation when `pStock` is `0` (e.g., seeded pre-order item in `backend/seed.js`).
- **Dependencies:** Requires owner definition of pre-order stock semantics.
- **Files:** `backend/src/models/Product.js`, `cartController.js`, `paymentController.js`, `inventoryService.js`.

#### CC-009 — Public product visibility
- **Severity:** P1 | **Benefit:** High (prevents unintended exposure of unpublished `DRAFT` items) | **Effort:** S | **Verification:** Verified Open | **Scheduling:** Deferred
- **Issue:** `getAllProducts` filters `status: 'ACTIVE'`, whereas `getProductById` fetches by primary key without checking `status`. Distinct from `CC-022` (sold-out display policy).
- **Files:** `backend/src/controllers/productController.js`, `productRoutes.js`, `Product.js`.

#### CC-010 — Product mutation field allowlisting
- **Severity:** P1 | **Benefit:** High (prevents unauthorized overwrites of protected fields) | **Effort:** M | **Verification:** Verified Open | **Scheduling:** Deferred
- **Issue:** `createProduct` (`{ ...req.body, sellerId: req.user.id }`) and `updateProduct` (`product.update(req.body)`) pass `req.body` directly to Sequelize, allowing callers to supply `averageRating`, `totalReviews`, or `sellerId` (on update).
- **Files:** `backend/src/controllers/productController.js`, `productRoutes.js`, `Product.js`.

#### CC-011 — Multi-seller fulfillment architecture
- **Severity:** P1 | **Benefit:** Very High (independent per-seller shipment tracking if multi-seller) | **Effort:** XL | **Verification:** Conditional — Product Decision Required | **Scheduling:** Deferred
- **Issue:** `Order` stores a single `status`, `carrier`, and `trackingId` even though an order can include items from multiple sellers.
- **Dependencies:** Requires owner confirmation on single-brand vs central fulfillment vs independent multi-seller fulfillment.
- **Files:** `backend/src/models/Order.js`, `OrderItem.js`, `Product.js`, `orderController.js`, `frontend/src/pages/SellerDashboard.jsx`, `OrderHistory.jsx`.

#### CC-012 — Cart quantity validation and concurrency consistency
- **Severity:** P1 | **Benefit:** High (reliable basket quantities under malformed or concurrent requests) | **Effort:** M | **Verification:** Verified Open | **Scheduling:** Deferred
- **Issue:** `addToCart` and `updateItemQuantity` do not validate that `quantity` is a positive integer, and `addToCart` performs read-then-write outside a transaction/lock.
- **Files:** `backend/src/controllers/cartController.js`, `Cart.js`, `CartItem.js`, `cartRoutes.js`, `frontend/src/context/CartContext.jsx`.

#### CC-013 — Guest cart identity and expiry enforcement
- **Severity:** P1 | **Benefit:** High (reliable guest cart isolation and lifecycle cleanup) | **Effort:** M | **Verification:** Potential Risk — Investigation Required | **Scheduling:** Deferred
- **Issue:** `Cart.expiresAt` (7 days) is set on creation in `addToCart` but never checked on `getCart`/`updateItemQuantity` or purged; `getIdentity` silently falls back to `guestId` when a Bearer token is invalid and does not check `isSuspended`.
- **Files:** `backend/src/controllers/cartController.js`, `Cart.js`, `authMiddleware.js`, `frontend/src/context/CartContext.jsx`.

#### CC-015 — Controlled database migrations
- **Severity:** P1 | **Benefit:** Very High (predictable, reviewable schema evolution) | **Effort:** L | **Verification:** Verified Open | **Scheduling:** Deferred
- **Release Gate:** Before managing valuable production database contents.
- **Issue:** `backend/server.js` runs `sequelize.sync({ alter: true })` on startup instead of versioned migrations. See [ROADMAP.md](./ROADMAP.md#3-proposed-technical-debt--tooling-improvements) and [DECISIONS.md ADR-001](./DECISIONS.md#adr-001-postgresql--sequelize-with-sync-alter-true-).
- **Files:** `backend/server.js`, `database.js`, `backend/src/models/`, `backend/package.json`.

#### CC-016 — Automated tests for critical application flows
- **Severity:** P1 | **Benefit:** Very High (regression prevention across auth, cart, checkout, and fulfillment) | **Effort:** L–XL | **Verification:** Verified Open | **Scheduling:** Deferred
- **Issue:** No unit, integration, or E2E test suites exist in `backend/` or `frontend/`. See [CURRENT_STATE.md](./CURRENT_STATE.md#3-build-lint--test-status).
- **Files:** `backend/package.json`, `frontend/package.json`.

#### CC-017 — Production authentication and OAuth security review
- **Severity:** P1 | **Benefit:** High (stronger production identity and session security) | **Effort:** L | **Verification:** Potential Risk — Investigation Required | **Scheduling:** Deferred
- **Issue:** Google OAuth (`googleCallback`) redirects with `?token=...` in the URL query string without an OAuth `state` parameter on `/auth/google/login`, and the frontend stores JWTs in `localStorage`.
- **Files:** `backend/src/controllers/authController.js`, `oauthService.js`, `authMiddleware.js`, `jwt.js`, `authRoutes.js`, `frontend/src/pages/OAuthSuccess.jsx`, `SignIn.jsx`, `SignUp.jsx`.

#### CC-018 — Seller onboarding and role assignment policy
- **Severity:** P1 | **Benefit:** High (aligns seller privileges with business onboarding rules) | **Effort:** M–L | **Verification:** Conditional — Product Decision Required | **Scheduling:** Deferred
- **Issue:** `register` and `updateRole` allow any user to self-assign the `SELLER` role without approval.
- **Files:** `backend/src/controllers/authController.js`, `authRoutes.js`, `User.js`, `authMiddleware.js`, `frontend/src/pages/ChooseRole.jsx`, `SignUp.jsx`.

#### CC-019 — Production security and deployment configuration
- **Severity:** P1 | **Benefit:** High (predictable and appropriately secured production runtime) | **Effort:** M–L | **Verification:** Verified Open | **Scheduling:** Deferred
- **Release Gate:** Before public production deployment.
- **Issue:** `backend/server.js` uses open `cors()`, hardcodes `PORT = 8080`, lacks `trust proxy` configuration for `express-rate-limit` behind reverse proxies, and lacks startup environment variable validation.
- **Files:** `backend/server.js`, `database.js`, `rateLimiter.js`, `backend/package.json`, `frontend/vite.config.js`.

---

## Medium-Priority Improvements

#### CC-020 — Customer profile identity display
- **Severity:** P2 | **Benefit:** High (accurate display of signed-in user info) | **Effort:** S | **Verification:** Verified Open | **Scheduling:** Deferred
- **Issue:** `Profile.jsx` reads `user.email` from the decoded JWT, which only contains `{ id, role, emailStatus }`. See [CURRENT_STATE.md](./CURRENT_STATE.md#4-known-bugs-technical-debt--inconsistencies).
- **Files:** `frontend/src/pages/Profile.jsx`, `backend/src/utils/jwt.js`, `authController.js`, `authRoutes.js`.

#### CC-021 — Guest cart merge during Google OAuth
- **Severity:** P2 | **Benefit:** High (consistent basket continuity across login methods) | **Effort:** M | **Verification:** Verified Open | **Scheduling:** Deferred
- **Issue:** Local `login` merges `guestId` carts, whereas `googleCallback` + `OAuthSuccess.jsx` does not. Related to `CC-035` (merge atomicity). See [DECISIONS.md ADR-004](./DECISIONS.md#adr-004-guest-cart-persistence--login-merge).
- **Files:** `backend/src/controllers/authController.js`, `oauthService.js`, `frontend/src/pages/OAuthSuccess.jsx`, `CartContext.jsx`.

#### CC-022 — Sold-out catalogue visibility
- **Severity:** P2 | **Benefit:** High (consistent product discovery and availability UX) | **Effort:** S–M | **Verification:** Conditional — Product Decision Required | **Scheduling:** Deferred
- **Issue:** `getAllProducts` filters `status: 'ACTIVE'` while `deductStockAtomically` transitions exhausted non-pre-order items to `OUT_OF_STOCK`, making the `"pStock" > 0` sort order ineffective for those items.
- **Files:** `backend/src/controllers/productController.js`, `inventoryService.js`, `Product.js`, `frontend/src/pages/Dashboard.jsx`, `ProductCard.jsx`.

#### CC-023 — Product category standardization
- **Severity:** P2 | **Benefit:** High (consistent categorization across storefront and seller flows) | **Effort:** M | **Verification:** Conditional — Product Decision Required | **Scheduling:** Deferred
- **Issue:** Storefront (`Tableware`, `Bags & Pouches`, `Beddings`) differs from `SellerDashboard.jsx` (`Apparel` default) and `backend/seed.js`. See [CURRENT_STATE.md](./CURRENT_STATE.md#4-known-bugs-technical-debt--inconsistencies).
- **Files:** `frontend/src/pages/Dashboard.jsx`, `Navbar.jsx`, `SellerDashboard.jsx`, `backend/src/controllers/productController.js`, `Product.js`, `backend/seed.js`.

#### CC-024 — Administrative product permissions
- **Severity:** P2 | **Benefit:** High (aligns admin product access with intended RBAC policy) | **Effort:** M | **Verification:** Conditional — Product Decision Required | **Scheduling:** Deferred
- **Issue:** `productRoutes.js` permits `ADMIN` on `/products/seller` and `PUT /products/:id`, but `productController.js` scopes both queries strictly to `sellerId: req.user.id`.
- **Files:** `backend/src/controllers/productController.js`, `productRoutes.js`, `authMiddleware.js`, `frontend/src/pages/AdminDashboard.jsx`, `SellerDashboard.jsx`.

#### CC-025 — Legacy account and dashboard design consistency
- **Severity:** P2 | **Benefit:** High (unified Warm Boutique Cream visual identity) | **Effort:** L | **Verification:** Verified Open | **Scheduling:** Deferred
- **Issue:** `Profile.jsx`, `AdminDashboard.jsx`, and `Checkout.jsx` retain legacy `#0A0A0A` dark styling that diverges from [DESIGN_GUIDELINES.md](./DESIGN_GUIDELINES.md). (`SellerDashboard.jsx` should also be verified if updated.)
- **Files:** `frontend/src/pages/Profile.jsx`, `AdminDashboard.jsx`, `Checkout.jsx`, `SellerDashboard.jsx`, `frontend/src/index.css`, `sharedStyles.js`.

#### CC-026 — Consistent API base URL configuration
- **Severity:** P2 | **Benefit:** Medium (reliable API resolution across environments) | **Effort:** S | **Verification:** Verified Open | **Scheduling:** Deferred
- **Issue:** `SignIn.jsx`, `SignUp.jsx`, `AdminDashboard.jsx`, `ResetPassword.jsx`, `VerifyEmail.jsx`, `ForgotPassword.jsx`, `PendingVerification.jsx`, and `ChooseRole.jsx` omit the `|| 'http://localhost:8080'` fallback used elsewhere. See [CURRENT_STATE.md](./CURRENT_STATE.md#4-known-bugs-technical-debt--inconsistencies).
- **Files:** `frontend/src/pages/*.jsx`, `frontend/src/context/CartContext.jsx`.

#### CC-027 — Checkout pricing pipeline
- **Severity:** P2 | **Benefit:** High (consistent, auditable tax/discount/coupon math) | **Effort:** L | **Verification:** Conditional — Product Decision Required | **Scheduling:** Deferred
- **Issue:** `Order` defines `subtotal`, `taxAmount`, `discountAmount`, and `couponCode`, which are not computed or populated in `paymentController.js`. See [ROADMAP.md](./ROADMAP.md#2-known-bugs--incomplete-implementations-verified-in-code).
- **Files:** `backend/src/models/Order.js`, `paymentController.js`, `paymentService.js`, `frontend/src/pages/Checkout.jsx`, `OrderHistory.jsx`.

#### CC-028 — Administrative audit logs
- **Severity:** P2 | **Benefit:** High (traceability for admin suspensions/elevations) | **Effort:** M–L | **Verification:** Conditional — Product Decision Required | **Scheduling:** Deferred
- **Issue:** `backend/src/routes/adminRoutes.js` contains a commented-out `// router.get('/audit-logs', adminController.getAuditLogs);` placeholder. See [ROADMAP.md](./ROADMAP.md#2-known-bugs--incomplete-implementations-verified-in-code).
- **Files:** `backend/src/routes/adminRoutes.js`, `adminController.js`, `frontend/src/pages/AdminDashboard.jsx`.

#### CC-029 — Frontend authentication and route protection consistency
- **Severity:** P2 | **Benefit:** Medium (consistent protected-route UX and navigation) | **Effort:** M–L | **Verification:** Verified Open | **Scheduling:** Deferred
- **Issue:** Auth and role checks are duplicated inside individual page components using `atob` JWT decoding while `App.jsx` declares all routes flatly. Backend `protect`/`authorizeRoles` remains authoritative.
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
- **Severity:** P2 | **Benefit:** High (improved keyboard, screen-reader, and mobile usability) | **Effort:** L | **Verification:** Documented — Verification Required | **Scheduling:** Deferred
- **Issue:** Proposed audit of keyboard navigation, focus management, contrast, ARIA labels, drawer behavior, and mobile layouts across storefront components.
- **Files:** `frontend/src/index.css`, `Navbar.jsx`, `CartSidebar.jsx`, `ProductCard.jsx`, `CategoryPills.jsx`, `SizeSelector.jsx`, `Dashboard.jsx`, `ProductDetail.jsx`, `Checkout.jsx`.

#### CC-034 — Frontend performance and bundle size
- **Severity:** P2 | **Benefit:** Medium (faster initial load and responsiveness) | **Effort:** M–L | **Verification:** Verified Open | **Scheduling:** Deferred
- **Issue:** `vite build` outputs a `1,216.22 kB` JS bundle (>500 kB Vite chunk warning). See [CURRENT_STATE.md](./CURRENT_STATE.md#3-build-lint--test-status).
- **Files:** `frontend/src/App.jsx`, `frontend/vite.config.js`, `frontend/package.json`.

#### CC-035 — Transactional guest cart merge
- **Severity:** P2 | **Benefit:** High (prevents lost/duplicated cart items under concurrent logins) | **Effort:** M | **Verification:** Potential Risk — Investigation Required | **Scheduling:** Deferred
- **Issue:** `authController.js` (`login`) merges `CartItem` rows in a loop without a Sequelize transaction or stock-cap re-check. Related to `CC-021`.
- **Files:** `backend/src/controllers/authController.js`, `Cart.js`, `CartItem.js`, `cartController.js`.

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
- **Issue:** `cd frontend && npm run lint` reports 25 errors and 2 warnings; `frontend/src/sharedStyles.js` is unused. See [CURRENT_STATE.md](./CURRENT_STATE.md#3-build-lint--test-status).
- **Files:** `frontend/eslint.config.js`, `frontend/src/sharedStyles.js`, `CartContext.jsx`, `Profile.jsx`, `SellerDashboard.jsx`.

#### CC-040 — Documentation and implementation reconciliation
- **Severity:** P3 | **Benefit:** High (keeps persistent AI context accurate) | **Effort:** S–M | **Verification:** Verified Open | **Scheduling:** Deferred
- **Issue:** Reconcile minor remaining inaccuracies in persistent docs: (1) `CURRENT_STATE.md` describes all of root `src/` as untracked, whereas 3 files in `src/components/` are Git-tracked; (2) `DECISIONS.md` (`ADR-005`) and `AGENTS.md` refer to `inventoryService.js` transactions as "managed", whereas it explicitly calls `sequelize.transaction()`, `commit()`, and `rollback()`; (3) `DESIGN_GUIDELINES.md` and `CURRENT_STATE.md` do not note that `Checkout.jsx` also retains the `#0A0A0A` dark theme.
- **Files:** `docs/CURRENT_STATE.md`, `docs/DECISIONS.md`, `docs/DESIGN_GUIDELINES.md`, `AGENTS.md`.

---

## Product Decisions and Dependencies

Unresolved product decisions that directly gate backlog classification or feasibility:
- **Variant Model (`CC-007`):** Do color/size selections map to distinct SKUs/stock/prices or simple order preferences?
- **Pre-Order Semantics (`CC-008`):** Should pre-orders allow negative/untracked stock or require a separate pre-order capacity?
- **Fulfillment Model (`CC-011`):** Single brand, central fulfillment, or independent per-seller shipments?
- **Seller Onboarding (`CC-018`) & Admin Product Scope (`CC-024`):** Self-serve seller signup vs approval; admin override on seller products.
- **Sold-Out Visibility (`CC-022`), Categories (`CC-023`), Pricing Pipeline (`CC-027`), Audit Logs (`CC-028`):** Product scope confirmation required.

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
