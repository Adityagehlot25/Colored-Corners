# Current State — Coloured Corners

> **Last Verified Against Code:** `2026-12-03`

## 1. Git State

- **Current Branch:** `ui/catalogue_product` (ahead of `origin/ui/catalogue_product` by 1 commit)
- **HEAD Commit:** `e6619846e403cf6df7378728d6c24a6d52e4e5f9` — *"added future improvement doc"*
- **Uncommitted Changes (Modified):**
  - `backend/src/controllers/productController.js` (+UUID validation on `getProductById`)
  - `backend/src/controllers/reviewController.js` (major overhaul: pagination, sorting, rating summary/distribution, verified purchase check, edit/delete, atomic product rating recalculation)
  - `backend/src/middlewares/rateLimiter.js` (`globalLimiter` dev limit raised to `5000`)
  - `backend/src/models/Product.js` (rating/review count columns + `toJSON` normalization)
  - `backend/src/models/Review.js` (`title`, `isVerifiedPurchase`, `unique_product_user_review`, `toJSON`)
  - `backend/src/models/index.js` (`CASCADE` + `hooks: true` on `Review` associations)
  - `backend/src/routes/productRoutes.js` (nested `/:id/reviews` routes gated by `requireProductReviewsEnabled`)
  - `backend/src/routes/reviewRoutes.js` (updated route mappings gated by `requireProductReviewsEnabled`)
  - `frontend/.env.example` (+`VITE_PRODUCT_REVIEWS_ENABLED=false`)
  - `frontend/src/App.jsx` (`ScrollToTop`, updated imports/routes)
  - `frontend/src/components/Footer.jsx` (restored 3-region grid layout with reserved center logo track, `#5C5140` earthy brown surface, masked dot-grid backdrop, explicit Inter/Instrument typography, and bottom-aligned social/contact rows)
  - `frontend/src/pages/ProductDetail.jsx` (integrated `ProductReviews`, `StarRating`, `SizeSelector`, variant selection; review/rating UI gated by `isProductReviewsEnabled()`)
- **Untracked Files:**
  - `backend/src/config/featureFlags.js` (`parseBooleanFlag`, `isProductReviewsEnabled`)
  - `backend/src/middlewares/featureFlagMiddleware.js` (`requireProductReviewsEnabled`)
  - `frontend/src/config/featureFlags.js` (`parseBooleanFlag`, `isProductReviewsEnabled`)
  - `frontend/src/components/ProductReviews.jsx` (new, gated by `isProductReviewsEnabled()`)
  - `frontend/src/components/StarRating.jsx` (new)
  - `src/components/ProductReviews.jsx`, `src/components/StarRating.jsx` (plus existing `src/components/CategoryPills.jsx`, `SizeSelector.jsx`, `common/ProductCard.jsx` — stale root `src/` copy)

---

## 2. Feature Status Matrix (Verified)

| Domain | Status | Notes |
| :--- | :--- | :--- |
| **Local Auth & Email Verification** | Implemented | Register, login, email verify, resend, forgot/reset password. |
| **Google OAuth2** | Implemented | Code exchange, user provisioning/linking, frontend token redirect. |
| **Product Catalog & Search** | Implemented | `ACTIVE` filter, category filter, `iLike` search (`name`/`desc`/`sku`), in-stock-first sort. |
| **Product Reviews & Ratings** | **Implemented — Temporarily Disabled for Initial Launch** | Complete system (paginated reviews, sort, distribution bars, verified purchase badge, owner edit/delete, DB models/columns) is preserved intact, but disabled by default via `VITE_PRODUCT_REVIEWS_ENABLED=false` and `PRODUCT_REVIEWS_ENABLED=false` (see [DECISIONS.md ADR-010](./DECISIONS.md#adr-010-defer-public-product-reviews-and-ratings-for-initial-launch)). Frontend hides review/rating UI and makes zero review requests; backend `/reviews/*` and `/products/:id/reviews*` return `404 Not Found`. |
| **Guest & User Cart** | Implemented | Persistent DB carts, 7-day guest expiry, login cart merge, optimistic UI. |
| **Checkout & Razorpay** | Implemented | Razorpay order + HMAC-SHA256 verify + atomic `LOCK.UPDATE` stock deduction + Nominatim autocomplete. |
| **Order History & Fulfillment** | Implemented | Customer history; seller/admin FSM status updates + carrier/tracking ID. |
| **Seller Dashboard** | Implemented | Inventory CRUD + order fulfillment tabs. |
| **Admin Dashboard** | Implemented (Legacy UI) | Stats, user list, suspension toggle, admin elevation. Audit logs route commented out. |
| **Coupons / Tax / Shipping Math** | Incomplete | `Order` model has `subtotal`, `taxAmount`, `discountAmount`, `couponCode`, but `paymentController.js` does not compute or populate them. |
| **Automated Refunds** | Not Implemented | Failed stock deduction after payment logs error and sets order to `CANCELLED` without calling Razorpay refund API. |

---

## 3. Build, Lint & Test Status

- **Frontend Production Build (`cd frontend && npm run build`):** **Passes** (`vite build` succeeds in `506ms` after the `Footer.jsx` update; produces `1,217.77 kB` JS bundle warning > 500 kB).
- **Frontend Linter (`cd frontend && npm run lint`):** **Fails** with **27 pre-existing problems (25 errors, 2 warnings)** — unchanged from baseline, with **0 lint issues** in `Footer.jsx`, `ProductDetail.jsx`, `ProductReviews.jsx`, `StarRating.jsx`, or `featureFlags.js`.
- **Footer Layout Restoration & Browser Verification (`2026-12-03`):**
  - *Investigation & Root Cause:* Git history showed `Footer.jsx` was introduced in commit `6f3e27e` with latent defects: (1) an `absolute`-positioned center `Logo.svg` without reserved horizontal space overlapped `About` / `Our Story` at `<= 1280px` and both columns at `<= 1060px`; (2) `md:max-w-[420px]` conflicted with `100px`/`120px`/`90px` min-widths + `64px` gaps (`438px > 420px`); (3) global `@layer base` `h4` (`Instrument Serif`) and `a` (`16px`) rules in `index.css` overrode footer headings and nav link sizing, causing multi-line nav wrapping; (4) fixed vertical gaps misaligned bottom social/contact rows; (5) `#3A332B` differed from `#5C5140` (`--Primary---Brown`).
  - *Verification:* Live browser bounding-box and visual checks on `/` (`1440×900`, `1280×900`, `1060×900`, `1024×900`, `768×900`, `390×844`, `320×844`) plus `/dashboard` and `/product/...` confirmed `0` logo/nav overlaps, `0` nav link line-wraps (`21px` single-line height), `0px` bottom logo alignment diff with top vine/flower protrusion (`59.18px` at `1280–1440px`, `17.11px` at `1024–1060px`), `0px` bottom alignment diff between social icons and `Say hi` block at `768–1440px`, and `0` footer horizontal child overflows. *Limitation:* The reference screenshots mentioned in the request were not attached to the message payload, so Figma color/grid choices (`#5C5140`, dot-grid) were grounded in `DESIGN_GUIDELINES.md`, `CategoryPills.jsx`, and `index.css`; pre-existing page-level horizontal overflow above the footer on `/` at `<= 1060px` remains outside `Footer.jsx`.
- **Feature Flag & Route Gating Verification (`2026-12-03`):**
  - Backend Express router dispatch checks passed for disabled (`false`, missing, invalid -> `404`) and enabled (`true` -> reaches `protect`/`reviewController`) states, plus `GET /products/not-a-uuid` regression check.
  - Frontend `parseBooleanFlag` and Vite SSR render checks passed for `false`, `invalid`, missing, and `true` states.
  - Live PostgreSQL server was not running locally (`pg_isready` reported no response), so full DB-backed end-to-end HTTP requests against PostgreSQL could not be executed.
- **Backend Tests / Scripts:** **None.** `backend/package.json` has no `scripts` block; there are no unit, integration, or E2E test suites in the repository.

---

## 4. Known Bugs, Technical Debt & Inconsistencies

1. **Broken `Profile.jsx` Display:** `Profile.jsx` reads `user.email` from the decoded JWT payload, but `backend/src/utils/jwt.js` only signs `{ id, role, emailStatus }`. As a result, `Profile.jsx` displays `'U'` and `'User'` instead of the user's email.
2. **Stale Root `src/` Directory:** `/src/components/` duplicates and diverges from `/frontend/src/components/` (`diff -rq` confirms differences). Vite builds from `frontend/src/`, so root `/src/` is dead code.
3. **Inconsistent `VITE_BACKEND_URL` Fallback:** Auth/Admin pages (`SignIn.jsx`, `SignUp.jsx`, `AdminDashboard.jsx`, etc.) use `import.meta.env.VITE_BACKEND_URL` without `|| 'http://localhost:8080'`, whereas storefront/cart pages include the fallback. Missing `.env` breaks auth pages.
4. **Inconsistent Visual Themes:** Storefront/Auth/Checkout pages use the Warm Boutique Cream theme (`#FFF9EE`), while `Profile.jsx` and `AdminDashboard.jsx` retain the legacy dark theme (`#0A0A0A`). `frontend/src/sharedStyles.js` is unused.
5. **Dual-Casing Technical Debt:** `Product.js` and `Review.js` maintain both camelCase and snake_case columns (`averageRating`/`average_rating`, `totalReviews`/`review_count`, `isVerifiedPurchase`/`is_verified_purchase`) synced via `toJSON()` and controller updates.
6. **Unused/Misplaced Dependencies & Middleware:**
   - `frontend/package.json` includes `express-mongo-sanitize` (a backend MongoDB package).
   - `backend/package.json` includes both `bcrypt` and `bcryptjs`, plus `xss-clean`.
   - `backend/src/middlewares/xssSanitizer.js` exists (and root `package.json` installs `xss`), but `backend/server.js` never mounts `xssSanitizer`.
7. **Hardcoded Values:** `backend/server.js` hardcodes `PORT = 8080` instead of reading `process.env.PORT`; `backend/seed.js` hardcodes a specific seller email (`23bcs011@iiitdmj.ac.in`).
8. **Category Mismatch:** `Dashboard.jsx` and `Navbar.jsx` filter on `Tableware`, `Bags & Pouches`, `Beddings`, while `SellerDashboard.jsx` defaults to `Apparel` and `seed.js` seeds `Electronics`, `Apparel`, `Home & Kitchen`, `Gaming`, `Accessories`.
