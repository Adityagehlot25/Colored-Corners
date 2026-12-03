# Current State — Coloured Corners

> **Last Verified Against Code:** `2026-12-03`

## 1. Git State

- **Active Branch:** `ui/catalogue_product` (started Phase 2 from committed Phase 1 baseline `4d32599fa1ae058ea3b4bcbcbfa2ef6e74689450` — *"feat: backend for seller product page and register fixes"*).
- **Local Working-Tree Scope:** Uncommitted Phase 2 Cloudinary image infrastructure covering pinned-connection migration locking (`migrator.js`), `ProductImage` model + `Product.imageMode` + Migration `003`, Cloudinary configuration & free-tier safeguards, `multer` + `sharp` image validation/normalization pipeline, `/media/products/*` endpoints, `productService` / `productValidator` `imageAssetIds` gallery management & safe deletion, `npm run media:cleanup` CLI + dev workflow script, frontend `mediaDelivery.js` integration (`ProductCard.jsx`, `ProductDetail.jsx`, `CartSidebar.jsx`), expanded backend unit/API/security/failure/concurrency/migration test suites (**61/61** passing), and updated documentation. (No automatic commits or pushes have been run.)
- **Project-Owner-Confirmed Local Environment (`colored_corners_dev_v2`):**
  - Phase 1 migrations (`001`, `002`) applied locally (`003` intentionally pending developer execution via `cd backend && npm run migrate`).
  - Project owner manually confirmed internal seller provisioning, authenticated seller dashboard access, customer registration, successful Gmail SMTP authentication, actual verification email delivery, and customer account verification and login.
- **Pre-Existing Stale Directory:** `/src/components/` at the repository root contains 3 Git-tracked files (`CategoryPills.jsx`, `SizeSelector.jsx`, `common/ProductCard.jsx`) plus 2 untracked files (`ProductReviews.jsx`, `StarRating.jsx`) duplicating `frontend/src/components/`; untouched and excluded from Vite builds.

---

## 2. Phase 1 & Phase 2 Status Breakdown

### Implemented and Verified
- **Variant Model & PostgreSQL Constraints:** `product_variants` table (`Product 1:N ProductVariant`) with DB-enforced PK, `ON DELETE RESTRICT` FK, `UNIQUE (sku)`, `UNIQUE ("productId", "combinationKey")`, `CHECK (price > 0)`, `CHECK (stock >= 0)`, and `CHECK (jsonb_typeof(attributes) = 'object')`.
- **Non-Destructive Versioned Migrations:** `SequelizeMeta`-tracked migrations (`001` baseline, `002` Phase 1 schema & `RESTRICT` FKs) replacing `sequelize.sync({ alter: true })` in `backend/server.js`, with PostgreSQL advisory locking and production startup pending-migration enforcement. Verified against fresh and pre-Phase-1 legacy isolated test databases.
- **Internal-Only Seller Authorization & Provisioning:** `POST /auth/register` and `PUT /auth/update-role` block privilege escalation (`403`); `oauthService` provisions `CUSTOMER` only (`isApprovedSeller: false`); `requireInternalSeller` guards seller product & order endpoints; admin `/admin/sellers/:userId/approve` & `/revoke` endpoints and `backend/scripts/manage-seller.js` CLI verified.
- **Product & Variant Management APIs:** `POST /products` (simple default variant + configurable variants), `GET /products/seller`, `GET /products/seller/:id`, `PUT /products/:id` (atomic parent/variant updates, variant addition, disablement, explicit removal, `LOCK.UPDATE` + optional `expectedUpdatedAt`), `DELETE /products/:id` (draft-only, dependency-checked, `RESTRICT`-protected), centralized validation, and collision-resistant SKU generation.
- **Compatibility Safeguards & Legacy Regression Preservation:** `VARIANT` products restricted to `DRAFT` and blocked from public `/products`, `/products/:id`, `/cart`, `/payments/checkout`, `/orders/checkout`, and `deductStockAtomically`. Existing `LEGACY` storefront browsing, cart, guest cart merge, Razorpay verification flow (with mocked SDK), legacy stock deduction, order fulfillment FSM, and feature-flag-disabled reviews (`ADR-010`) verified intact.
- **Automated Backend Tests:** **61/61** tests across 12 suites (`node --test --test-concurrency=1`) passing against isolated PostgreSQL test databases (`colored_corners_test`, `colored_corners_mig_fresh_test`, `colored_corners_mig_legacy_test`), covering Phase 1 regressions, SMTP failure/timeout/recovery, Phase 2 media validation/delivery unit checks, functional media/gallery APIs, security/authorization/quota/rate-limit checks, failure recovery, PostgreSQL concurrency, and concurrent migration advisory locking (with mocked Cloudinary, Razorpay, and SMTP adapters).
- **Phase 2 Cloudinary Image Infrastructure (`mediaRoutes.js`, `mediaService.js`, `imageValidationService.js`, `productService.js`, `cleanup-media.js`):**
  - Implemented authenticated `POST /media/products/upload`, `GET /media/products/:imageId`, `DELETE /media/products/:imageId`, `imageAssetIds` gallery attachment/reordering/replacement/removal in `POST /products` & `PUT /products/:id`, reference-aware post-commit cleanup, `npm run media:cleanup` (`--dry-run` supported), and `frontend/src/utils/mediaDelivery.js` integrated into `ProductCard.jsx`, `ProductDetail.jsx`, and `CartSidebar.jsx`.
  - **Blocked / Pending Live Cloudinary Verification:** A controlled live Cloudinary smoke test was attempted against the configured development account and rejected by Cloudinary's API with `Invalid cloud_name`. Live provider upload, CDN delivery, optimization, and deletion remain unverified until `CLOUDINARY_CLOUD_NAME` in `backend/.env` is updated to the exact lowercase Cloud Name from the Cloudinary Dashboard and re-tested.
  - **Frontend Build & Lint Baseline:** `cd frontend && npm run build` passes (`540ms`); `cd frontend && npm run lint` reports **20 pre-existing problems (18 errors, 2 warnings)** with **0** new lint issues introduced.
- **Registration & Verification Flow (`SignUp.jsx`, `PendingVerification.jsx`, `authController.js`, `sendEmail.js`):**
  - `SignUp.jsx` provides immediate loading feedback (`"Creating your account..."` + spinner), disables the button and form controls during submission, and guards against rapid double-clicks/Enter-key re-submissions via `useRef`.
  - `authController.register` persists `UNVERIFIED` `CUSTOMER` accounts atomically (catching concurrent `SequelizeUniqueConstraintError` → `409`), bounds SMTP wait via `sendEmailWithTimeout` (`8000ms` default + `sendEmail.js` transport timeouts), and returns `verificationEmailSent: true | false` without leaking SMTP credentials or errors.
  - `PendingVerification.jsx` shows accurate email-delivery-failure guidance (`"Your account has been created successfully, but we couldn't send your verification email..."`), fixes the invisible resend button text (caused by Tailwind v4 `text-[var(--text-button-nav-*)]` compiling to `color: 16px` overriding `text-[#FFF9EE]`), provides `sessionStorage` + inline email input recovery on refresh/duplicate-signup links, and prevents double-resends.
  - Verified end-to-end in browser against isolated test backend (`:8081` + `:5174`, simulated 1.5s `EAUTH` delay) on desktop (`1440×900`) and mobile (`390×844`) with 0 console errors.

### Implemented — Partially Verified
- **Frontend Onboarding & Legacy Seller UI Guards (`SignUp.jsx`, `OAuthSuccess.jsx`, `ChooseRole.jsx`, `SellerDashboard.jsx`):**
  - `cd frontend && npm run build` passes (`478ms`).
  - `cd frontend && npm run lint` reports **20 pre-existing problems (18 errors, 2 warnings)** with **0** new issues introduced.
  - Headless browser verification passed on `/`, `/dashboard`, `/choose-role`, `/signup` (`1440×900`), and `/pending-verification` (`1440×900` & `390×844`).
  - *Partial-Verification Limitations:* Mobile `390×844` check on `/signup` observed a pre-existing horizontal overflow in the `First Name` / `Last Name` flex row (and minor mobile header `Log out` overflow when authenticated); authenticated `/seller-dashboard` UI tabs/modal states could not be exercised in the browser sandbox (`localStorage` injection disallowed).

### Intentionally Disabled / Deferred
- **Variant-Managed Activation & Customer Variant Commerce:** Intentionally blocked in Phase 1 until Phase 4 connects cart, checkout, order line items, and storefront selectors to `ProductVariant`.
- **Legacy Seller Modal Creation (`SellerDashboard.jsx`):** `+ Add Product` creation and editing of `VARIANT` products via the legacy modal are disabled with explanatory seller notices until Phase 2–3.
- **Pre-Orders on New Products:** Rejected (`400`) for newly managed products; legacy `isPre` database column and historical behavior preserved.
- **Public Product Reviews & Ratings (`ADR-010`):** Preserved intact and disabled by default (`PRODUCT_REVIEWS_ENABLED=false`, `VITE_PRODUCT_REVIEWS_ENABLED=false`).
- **Local Primary Dev Database (`colored_corners_dev_v2`):** Phase 1 migrations (`001`, `002`) are applied; Phase 2 Migration `003` (`202612030003_phase2_product_images.js`) is ready and intentionally unapplied so developers can run `cd backend && npm run migrate` explicitly.

---

## 3. Known Bugs, Technical Debt & Remaining Limitations

1. **Broken `Profile.jsx` Display (`CC-020`):** `Profile.jsx` reads `user.email` from the decoded JWT payload, which only contains `{ id, role, emailStatus, isApprovedSeller }`.
2. **Inconsistent `VITE_BACKEND_URL` Fallback (`CC-026`):** Auth/Admin pages omit `|| 'http://localhost:8080'`.
3. **Inconsistent Visual Themes (`CC-025`):** `Profile.jsx`, `AdminDashboard.jsx`, `Checkout.jsx`, and `SellerDashboard.jsx` retain `#0A0A0A` dark styling (`Phase 6` scope).
4. **Mobile Overflow on `SignUp.jsx` Name Row:** Pre-existing `flex gap-4` without `min-w-0` causes `First Name` / `Last Name` overflow at `390px` width.
5. **Payment Release Blockers (`CC-001`–`CC-005`):** Unrelated P0 payment/fulfillment items (`updateStatus` seller-order ownership check, `PENDING -> PAID` status transition, payment/stock atomicity window, automated Razorpay refund on stock-out) remain open release gates outside Phase 1 scope.
6. **Unused/Misplaced Dependencies & Legacy Dual-Casing (`CC-031`, `CC-038`):** Preserved untouched out of Phase 1 scope.
7. **Primary Database `products_sku_key1..64` Historical Index Bloat:** Accumulated from prior `sequelize.sync({ alter: true })` runs in `colored_corners`; prevented from growing further by removing `sync({ alter: true })`, with cleanup optional during future DB maintenance.
8. **Local Gmail SMTP & Live Cloudinary Status:** Project owner confirmed local Gmail SMTP authentication and verification email delivery are working; live Cloudinary smoke verification is currently blocked on correcting `CLOUDINARY_CLOUD_NAME` in `backend/.env` (`Invalid cloud_name`). Production deployment email/media configuration remains tracked under `CC-019`.
9. **Pre-Existing `text-[var(--text-button-nav-*)]` Button Color Override on Unmodified Auth Pages:** `SignIn.jsx`, `ForgotPassword.jsx`, and `ResetPassword.jsx` share the Tailwind v4 arbitrary-variable `text-[var(--text-...)]` pattern fixed locally on `PendingVerification.jsx`; left untouched outside this targeted fix scope.
