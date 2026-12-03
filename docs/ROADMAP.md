# Roadmap & Technical Debt — Coloured Corners

> **Scope & Authority:** Items below are strictly derived from incomplete implementations, commented-out code, and technical debt verified in the repository. **No new product features have been invented.** Any prioritization or feature expansion requires project owner confirmation.
>
> Prioritized technical improvement opportunities, release blockers, and verification statuses are tracked in [BACKLOG.md](./BACKLOG.md).

## 1. Uncommitted Work to Finalize (Current Branch: `ui/catalogue_product`)

- **Review & Rating System (Temporarily Disabled for Launch):** Review and commit the modified backend review system (`Review.js`, `Product.js`, `reviewController.js`, `productRoutes.js`, `reviewRoutes.js`, `featureFlagMiddleware.js`, `featureFlags.js`) and frontend components (`ProductReviews.jsx`, `StarRating.jsx`, `ProductDetail.jsx`, `featureFlags.js`). Public reviews are gated off by default for initial launch (`ADR-010`); post-launch reactivation is deferred under [BACKLOG.md CC-041](./BACKLOG.md#cc-041--reintroduce-product-reviews-and-customer-feedback-after-launch).
- **Clean Up Untracked Root `src/`:** Confirm with project owner and remove stale `/src/` directory at the repository root.

---

## 2. Known Bugs & Incomplete Implementations (Verified in Code)

| Priority | Item | Evidence / Location |
| :--- | :--- | :--- |
| **High** | **Fix `Profile.jsx` JWT email display** | `Profile.jsx` reads `user.email` from JWT, but `jwt.js` only signs `{ id, role, emailStatus }`. Either fetch user profile from a `/auth/me` endpoint or include safe display fields. |
| **High** | **Razorpay automated refund on stock-out** | `paymentController.js` (`L108-113`) explicitly notes automated Razorpay refund is not implemented when `deductStockAtomically` fails post-payment. |
| **Medium** | **Standardize `VITE_BACKEND_URL` fallback** | Auth & Admin pages omit `|| 'http://localhost:8080'` fallback present in storefront pages. |
| **Medium** | **Mount or remove `xssSanitizer.js`** | `backend/src/middlewares/xssSanitizer.js` is implemented but not mounted in `backend/server.js`. |
| **Medium** | **Guest cart merge on Google OAuth** | `authController.js` merges `guestId` cart on local `login`, but `googleCallback` does not. |
| **Low** | **Populate `Order` math pipeline fields** | `Order.js` defines `subtotal`, `taxAmount`, `discountAmount`, `couponCode`, which are currently unused (`0`/`null`) in `paymentController.js`. |
| **Low** | **Admin audit logs** | `backend/src/routes/adminRoutes.js` (`L18`) has a commented-out `// router.get('/audit-logs', adminController.getAuditLogs);` placeholder. |

---

## 3. Proposed Technical Debt & Tooling Improvements

- **Resolve ESLint Errors:** Fix the 25 ESLint errors and 2 warnings in `frontend/` (`npm run lint`) and add a `lint` / `start` / `dev` script to `backend/package.json`.
- **Unify UI Theme:** Migrate `Profile.jsx` and `AdminDashboard.jsx` from legacy `#0A0A0A` dark theme to the Warm Boutique Cream (`#FFF9EE`) design system, and remove unused `frontend/src/sharedStyles.js`.
- **Align Product Categories:** Reconcile `Dashboard.jsx` (`Tableware`, `Bags & Pouches`, `Beddings`) with `SellerDashboard.jsx` (`Apparel` default) and `backend/seed.js`.
- **Clean Up Dependencies:** Remove misplaced `express-mongo-sanitize` from `frontend/package.json` and duplicate `bcrypt`/`bcryptjs` in `backend/package.json`.
- **Database Migrations & Env Port:** Replace `sequelize.sync({ alter: true })` with versioned Sequelize migrations before production, and read `process.env.PORT || 8080` in `backend/server.js`.
- **Automated Testing:** Establish backend API tests and frontend component/E2E tests (none currently exist).

---

## 4. Needs Clarification from Project Owner

- Are `subtotal`, `taxAmount`, `discountAmount`, and `couponCode` planned for an upcoming checkout/promotions milestone?
- Are admin audit logs (`/admin/audit-logs`) still in scope?
- What is the target deployment platform and production database/migration strategy?
