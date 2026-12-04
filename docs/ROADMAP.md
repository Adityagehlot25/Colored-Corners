# Roadmap & Technical Debt — Coloured Corners

> **Scope & Authority:** Milestone sequence reflects the finalized Seller Product Management & Storefront Rollout plan; technical debt items are verified in the codebase and tracked in [BACKLOG.md](./BACKLOG.md).

## 1. Seller Product Management & Storefront Milestone Roadmap

1. **Phase 1: Product Architecture and Secure Seller Backend Foundation — Completed (Verified on Isolated DBs)**
   - Introduced `ProductVariant` (`product_variants`) with PostgreSQL constraints (`UNIQUE sku`, `UNIQUE ("productId", "combinationKey")`, positive price, non-negative integer stock, JSONB object check) and explicit `Product.inventoryMode` (`LEGACY` | `VARIANT`).
   - Replaced `sequelize.sync({ alter: true })` with versioned additive migrations (`SequelizeMeta`, advisory lock, `ON DELETE RESTRICT` FK protections).
   - Enforced internal-only seller access (`isApprovedSeller`, blocked public role escalation, added admin API & CLI provisioning, adjusted customer onboarding pages).
   - Implemented transactional product/variant CRUD APIs (`/products/seller`, `/products/seller/:id`, `POST/PUT/DELETE /products`), SKU generation, strict allowlists/validation, Phase 1 publishing & legacy purchasing gates, and 35 automated backend tests.
2. **Phase 2: Cloud Image Infrastructure — Completed (Verified on Isolated DBs, Live Cloudinary & Fixture Browser)**
   - Implemented Cloudinary `v2` configuration & conservative free-tier safeguards (`100` uploads / `100 MiB` daily global budget enforced via `pg_advisory_xact_lock`, `2` concurrent uploads via bounded admission semaphore), `multer` + `sharp` content validation/normalization, `ProductImage` (`product_images`) lifecycle schema + `Product.imageMode` + Migration `003` + pinned advisory-lock fix in `migrator.js`, stream cancellation & bounded uncertain-upload reconciliation, `/media/products/*` APIs, `imageAssetIds` integration in `POST/PUT /products` & safe `DELETE /products/:id`, `npm run media:cleanup`, and finite delivery profiles (`ProductCard.jsx`, `ProductDetail.jsx`, `CartSidebar.jsx`).
   - Verified with **66/66** automated backend tests across 12 suites, live Cloudinary 14-assertion E2E workflow (`verify-media-workflow.js`), fixture-backed desktop/mobile browser regression verification, and `frontend` build/lint.
3. **Phase 3: Seller Product Management Frontend — Completed (`Phase 3A`, `Phase 3B` & `Phase 3C` Completed)**
   - **Phase 3A (Seller Workspace & My Products — Completed):** Built Warm Boutique Cream (`#FFF9EE`) `SellerLayout` sidebar/mobile drawer (`/seller-dashboard`, `/seller/products`, `/seller/orders`), real backend authorization gating, `My Products` inventory summaries, search/combined filters (including historical categories and variant SKUs), read-only `VariantInspectionPanel` aligned with `computeDerivedParentMetrics`, safe `LegacyEditModal` (`imageMode` protection), `DeleteProductDialog`, and preserved dark-themed `SellerOrdersPage`.
   - **Phase 3B (Shared Product Creation & Editing Form — Completed):** Implemented single structured creation/editing page (`/seller/products/new`, `/seller/products/:id/edit`), live `ProductCardPreview`, optional `facets` inputs (`Material`, `Dimensions`, `Care instructions`, `Country of origin`), Cloudinary gallery uploader (`ProductImageManager` with bounded 2-concurrent queue, progress, retry, cover selection, reordering, and staged removal), interactive variant matrix generator (`ProductVariantsSection` with exclusion, independent editing, and bulk price/stock editing), aggregate variant stock `MAX_PG_INT` backend safeguard, `expectedUpdatedAt` conflict recovery, and unsaved-change guards.
   - **Phase 3C (Final Seller Workflow Hardening & Integrated Verification — Completed):** Hardened simple `isActive` availability, sparse previously-excluded matrix preservation, combined legacy+managed `<= 10` image capacity & `confirmLegacyReplace`, post-commit `productService.js` write separation/fallback, reconciled uncertain save recovery without casual unlock or unattached image loss, `stale_conflict` `409` dirty-reload unattached cleanup, and `authEpochRef`/unmount race protection across delayed saves and uploads; verified with 71/71 backend tests, 21/21 frontend tests, real-Cloudinary browser workflows A–D, and deterministic CDP fault checks.
4. **Phase 4: Customer-Facing Variant Commerce Integration — In Progress (`4A` & `4B` Completed; `4C`–`4E` Planned)**
   - **Phase 4A (Database & Variant-Aware Commerce Foundation — Completed):** Added Migration `004` (`202612040004_phase4a_variant_commerce_foundation.js`), nullable `variantId` + composite parent/variant FKs on `CartItem` & `OrderItem`, partial unique cart-line indexes, server-authoritative `OrderItem` purchase snapshot columns + `Order.shippingAmount`, `InventoryReservation` (`HELD | CONSUMED | RELEASED | EXPIRED`) schema & `ON DELETE RESTRICT` protections, `commerceConstants.js`, `orderFinancialService.js`, `inventoryReservationService.js` (caller-owned transaction contract + cycle-free locking DAG), seller stock/attribute/deletion reservation protections in `productService.js`, and legacy `cartController`/`authController`/`inventoryService` safeguards; verified with **93/93** backend tests across 18 suites against isolated PostgreSQL test databases.
   - **Phase 4B (Customer Catalogue, Product Detail & Variant-Aware Basket — Completed):** Added fail-closed `VARIANT_STOREFRONT_ENABLED` rollout gate (`featureFlags.js`), allowlisted `publicProductService.js` (batched `HELD` availability, `SIMPLE`/`CONFIGURABLE` derivation, disabled-variant exclusion, purchasable-before-sold-out ordering), Migration `005` (`202612050005_phase4b_cart_identity_uniqueness.js`) canonical cart uniqueness, transactional `cartService.js` (line-ID update/delete, strict Bearer/guest identity, 7-day expiry, shared transactional guest merge for local login and Google OAuth via `POST /cart/merge`), atomic variant/mixed-basket checkout rejection in `paymentController.js` & `Checkout.jsx`, variant-aware `CartContext.jsx` (paise totals, async stale/session guards, per-line mutation coalescing), `CartSidebar.jsx`, `ProductCard.jsx` (`Select Options` vs `defaultVariantId`), and `ProductDetail.jsx` (real variant selectors, sparse matrix handling, optional Phase 3 facets).
   - **Phase 4C (Secure Checkout, Payment Processing & Inventory Reservation Integration — Planned):** Integrate `InventoryReservation` holds (`15m` default) + fixed `₹50` shipping + Razorpay Test Mode webhooks, idempotency, reconciliation, and manual refund-resolution flagging (`CC-003`–`CC-006`).
   - **Phase 4D (Product Publishing, Centralized Fulfillment & Order History — Planned):** Lift Phase 1 `validatePublishEligibility` gate with completeness rules, sold-out/restock visibility ordering, centralized internal staff order fulfillment (`CC-001`, `CC-002`, `CC-011`), and snapshot-aware order history.
   - **Phase 4E (Integrated Commerce Verification — Planned):** Consolidated full-stack E2E browser, API, payment-test-double, and concurrency verification across Phases 4A–4D.
5. **Phase 5: End-to-End Verification & Pre-Launch Readiness — Planned**
   - Full-stack E2E browser/API verification across seller creation, cloud uploads, publishing, customer variant selection, cart, checkout, fulfillment, mock-product cleanup, and mandatory commercial launch prerequisites (tax/GST resolution, live Razorpay activation).
6. **Phase 6: Visual Refinement — Planned**
   - Designer-led polish and standardization of remaining `#0A0A0A` dark-themed pages (`SellerDashboard.jsx`, `AdminDashboard.jsx`, `Profile.jsx`, `Checkout.jsx`, `OrderHistory.jsx`, `SellerOrdersPage.jsx`) to Warm Boutique Cream (`DESIGN_GUIDELINES.md`, `ADR-025`) plus responsive/accessibility polish (`CC-025`, `CC-033`, `SignUp.jsx` mobile name row).

---

## 2. Known Bugs & Incomplete Implementations (Verified in Code)

| Priority | Item | Evidence / Location |
| :--- | :--- | :--- |
| **High** | **Fix `Profile.jsx` JWT email display** | `Profile.jsx` reads `user.email` from JWT, which signs `{ id, role, emailStatus, isApprovedSeller }`. |
| **High** | **Manual external refund resolution flagging (`CC-005`)** | `paymentController.js` marks order `CANCELLED` when `deductStockAtomically` fails post-payment without structured reconciliation / manual-refund flagging (automated refunds deferred; owner handles externally). |
| **High** | **P0 fulfillment & payment blockers (`CC-001`–`CC-004`)** | See [BACKLOG.md](./BACKLOG.md#critical-release-blockers); `initiateCheckout` input/stock/status validation hardened in Phase 1, remaining P0 items require Phase 4C/4D implementation. |
| **High** | **Tax/GST & live Razorpay activation (`CC-043`, `CC-044`)** | Deferred for development (`Phase 4A`–`4E`); mandatory commercial launch prerequisites before live payments. |
| **Medium** | **Standardize `VITE_BACKEND_URL` fallback (`CC-026`)** | Auth & Admin pages omit `|| 'http://localhost:8080'` fallback. |
| **Medium** | **Mount or remove `xssSanitizer.js` (`CC-038`)** | `backend/src/middlewares/xssSanitizer.js` is not mounted in `backend/server.js`. |
| **Medium** | **Guest cart merge on Google OAuth (`CC-021`)** | Resolved locally in Phase 4B (`POST /cart/merge` + `OAuthSuccess.jsx`); pending final commit/Phase 4E verification. |
| **Low** | **Populate `Order` math pipeline fields (`CC-027`)** | `Order.js` defines `subtotal`, `shippingAmount`, `taxAmount`, `discountAmount`, `couponCode`; Phase 4A adds `shippingAmount` schema + `orderFinancialService` contract for Phase 4C. |
| **Low** | **Admin audit logs (`CC-028`)** | `backend/src/routes/adminRoutes.js` has a commented-out `getAuditLogs` placeholder. |

---

## 3. Technical Debt & Tooling

- **ESLint Issues (`CC-039`):** 19 remaining pre-existing lint problems (17 errors, 2 warnings) in `frontend/`; zero in backend tests.
- **Root `src/` Cleanup (`CC-037`):** Stale `/src/components/` awaiting owner confirmation for deletion.
- **Post-Launch Reviews (`CC-041`):** Temporarily gated off behind `PRODUCT_REVIEWS_ENABLED` / `VITE_PRODUCT_REVIEWS_ENABLED`.
