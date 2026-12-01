# Current State — Coloured Corners

> **Last Verified Against Code:** `2026-12-01`

## 1. Git State

- **Current Branch:** `ui/catalogue_product` (tracking `origin/ui/catalogue_product`)
- **HEAD Commit:** `c95097f83cadc197528c8c52252bb75fef2dd97c` — *"Revamped UI Dashboard, Product Page and Payment Status Pages"*
- **Uncommitted Changes (Modified):**
  - `backend/src/controllers/productController.js` (+UUID validation on `getProductById`)
  - `backend/src/controllers/reviewController.js` (major overhaul: pagination, sorting, rating summary/distribution, verified purchase check, edit/delete, atomic product rating recalculation)
  - `backend/src/middlewares/rateLimiter.js` (`globalLimiter` dev limit raised to `5000`)
  - `backend/src/models/Product.js` (rating/review count columns + `toJSON` normalization)
  - `backend/src/models/Review.js` (`title`, `isVerifiedPurchase`, `unique_product_user_review`, `toJSON`)
  - `backend/src/models/index.js` (`CASCADE` + `hooks: true` on `Review` associations)
  - `backend/src/routes/productRoutes.js` (nested `/:id/reviews` routes)
  - `backend/src/routes/reviewRoutes.js` (updated route mappings)
  - `frontend/src/App.jsx` (`ScrollToTop`, updated imports/routes)
  - `frontend/src/pages/ProductDetail.jsx` (integrated `ProductReviews`, `StarRating`, `SizeSelector`, variant selection)
- **Untracked Files:**
  - `frontend/src/components/ProductReviews.jsx` (new)
  - `frontend/src/components/StarRating.jsx` (new)
  - `src/components/ProductReviews.jsx`, `src/components/StarRating.jsx` (plus existing `src/components/CategoryPills.jsx`, `SizeSelector.jsx`, `common/ProductCard.jsx` — stale root `src/` copy)

---

## 2. Feature Status Matrix (Verified)

| Domain | Status | Notes |
| :--- | :--- | :--- |
| **Local Auth & Email Verification** | Implemented | Register, login, email verify, resend, forgot/reset password. |
| **Google OAuth2** | Implemented | Code exchange, user provisioning/linking, frontend token redirect. |
| **Product Catalog & Search** | Implemented | `ACTIVE` filter, category filter, `iLike` search (`name`/`desc`/`sku`), in-stock-first sort. |
| **Product Reviews & Ratings** | Implemented (Uncommitted) | Paginated reviews, sort, distribution bars, verified purchase badge, owner edit/delete. |
| **Guest & User Cart** | Implemented | Persistent DB carts, 7-day guest expiry, login cart merge, optimistic UI. |
| **Checkout & Razorpay** | Implemented | Razorpay order + HMAC-SHA256 verify + atomic `LOCK.UPDATE` stock deduction + Nominatim autocomplete. |
| **Order History & Fulfillment** | Implemented | Customer history; seller/admin FSM status updates + carrier/tracking ID. |
| **Seller Dashboard** | Implemented | Inventory CRUD + order fulfillment tabs. |
| **Admin Dashboard** | Implemented (Legacy UI) | Stats, user list, suspension toggle, admin elevation. Audit logs route commented out. |
| **Coupons / Tax / Shipping Math** | Incomplete | `Order` model has `subtotal`, `taxAmount`, `discountAmount`, `couponCode`, but `paymentController.js` does not compute or populate them. |
| **Automated Refunds** | Not Implemented | Failed stock deduction after payment logs error and sets order to `CANCELLED` without calling Razorpay refund API. |

---

## 3. Build, Lint & Test Status

- **Frontend Production Build (`cd frontend && npm run build`):** **Passes** (`vite build` succeeds in 426ms; produces `1,216.22 kB` JS bundle warning > 500 kB).
- **Frontend Linter (`cd frontend && npm run lint`):** **Fails** with **27 problems (25 errors, 2 warnings)** — unused `React`/`className`/`err` vars, `react-hooks/set-state-in-effect` errors in `CartContext.jsx`, `Profile.jsx`, `SellerDashboard.jsx`, etc., and `react-refresh/only-export-components` in `CartContext.jsx`.
- **Backend Tests / Scripts:** **None.** `backend/package.json` has no `scripts` block; there are no unit, integration, or E2E tests in the repository.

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
