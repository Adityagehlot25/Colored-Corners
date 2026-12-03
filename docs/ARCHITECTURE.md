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
3. Configures `helmet()`, `cors()` (open origin), `express.json()`, and `express.urlencoded({ extended: true })`.
4. Mounts routers:
   - `/payments` → `paymentRoutes.js`
   - `/orders` → `orderRoutes.js`
   - `/auth` → `authRoutes.js`
   - `/products` → `globalLimiter` + `productRoutes.js`
   - `/cart` → `globalLimiter` + `cartRoutes.js`
   - `/admin` → `adminRoutes.js`
   - `/reviews` → `reviewRoutes.js`
   - `GET /ping` → health check (`200`)
5. Connects to PostgreSQL (`sequelize.authenticate()`), runs `sequelize.sync({ alter: true })`, and listens on hardcoded `PORT = 8080`.

### 2.2 Database Schema & Associations (`backend/src/models/`)

Configured in `backend/src/config/database.js` (PostgreSQL dialect, pool `max: 5`, `logging: false`) and `backend/src/models/index.js`:

- **`User` (`users`)**: UUID PK, `email` (unique, lowercased/trimmed in `beforeValidate`), `passwordHash` (nullable for OAuth; hashed with `bcryptjs` cost 10 in `beforeCreate`/`beforeUpdate`), `firstName`, `lastName`, `role` (`CUSTOMER` | `SELLER` | `ADMIN`), `authProvider` (`local` | `google`), `oauthId`, `emailStatus` (`UNVERIFIED` | `VERIFIED`), `verificationToken`, `verificationTokenExpires`, `resetPasswordToken`, `resetPasswordExpires`, `isSuspended`.
- **`Product` (`products`)**: UUID PK, `sellerId` (UUID), `sku` (unique), `name`, `desc`, `price` (`DECIMAL(10,2)`), `pStock` (`INTEGER >= 0`), `status` (`DRAFT` | `ACTIVE` | `OUT_OF_STOCK`), `isFinalSale`, `category`, `isPre` (pre-order flag), `imgs` (`STRING[]`), `facets` (`JSONB`), plus dual-named rating stats (`averageRating`/`average_rating`, `totalReviews`/`review_count`) normalized in `Product.prototype.toJSON`.
- **`Order` (`orders`)**: UUID PK, `userId`, `amount` (`DECIMAL(10,2)`), `subtotal`, `taxAmount`, `discountAmount`, `couponCode`, `shippingAddress` (`JSON`), `status` (`PENDING` | `PAID` | `PROCESSING` | `SHIPPED` | `DELIVERED` | `CANCELLED`), `carrier`, `trackingId`, `rzpOrderId`, `rzpPaymentId`, `rzpSignature`.
- **`OrderItem` (`order_items`)**: UUID PK, `orderId`, `productId`, `quantity`, `priceAtPurchase` (`DECIMAL(10,2)`).
- **`Cart` (`carts`)**: UUID PK, `userId` (nullable), `guestId` (nullable), `expiresAt` (7 days for guest carts).
- **`CartItem` (`cart_items`)**: UUID PK, `cartId`, `productId`, `quantity`, unique index on `(cartId, productId)`.
- **`Review` (`reviews`)**: UUID PK, `productId` (FK → `products`, CASCADE), `userId` (FK → `users`, CASCADE), `rating` (`1..5` integer), `title` (`<=100`), `comment` (`1..1000`), `isVerifiedPurchase` (mapped to `is_verified_purchase`), unique index `unique_product_user_review` on `(productId, userId)`.

**Associations:**
- `User` 1:N `Order`, `User` 1:1 `Cart`, `User` 1:N `Review`
- `Order` 1:N `OrderItem`, `Product` 1:N `OrderItem`
- `Cart` 1:N `CartItem`, `Product` 1:N `CartItem`
- `Product` 1:N `Review`

### 2.3 Key Backend Flows

1. **Authentication & Cart Merge (`authController.js`, `authMiddleware.js`, `oauthService.js`):**
   - Local registration hashes password, creates SHA-256 hashed verification token (24h expiry), and emails `${FRONTEND_URL}/verify/${rawToken}`.
   - Local login verifies `emailStatus === 'VERIFIED'`, password, and `!isSuspended`. If `guestId` is sent, merges or transfers the guest `Cart` into the user's `Cart`.
   - `protect` middleware validates `Bearer <jwt>` against `JWT_SECRET`, re-fetches `User` from DB, and blocks suspended users (`403`).
   - `authorizeRoles(...roles)` enforces RBAC on protected routes.
   - Google OAuth (`/auth/google/login` → `/auth/google/callback`) exchanges code via `oauthService`, provisions/links user with `emailStatus: 'VERIFIED'`, and redirects to `${FRONTEND_URL}/oauth-success?token=...`.

2. **Checkout, Payment & Atomic Inventory (`paymentController.js`, `paymentService.js`, `inventoryService.js`):**
   - `POST /payments/checkout` (also mounted at `/orders/checkout`): Validates product existence and stock (unless `isPre`), computes total from DB `Product.price`, creates `Order` (`PENDING`) + `OrderItem` rows, and creates a Razorpay order (paise = `Math.round(amount * 100)`).
   - `POST /payments/verify` (also `/orders/verify-payment`): Verifies Razorpay HMAC-SHA256 signature using `crypto.timingSafeEqual`, updates `Order` from `PENDING` to `PAID`, calls `deductStockAtomically(orderId)`, and sends confirmation email.
   - `deductStockAtomically`: Sorts `OrderItem`s by `productId` (anti-deadlock), opens a Sequelize transaction, locks each `Product` row with `LOCK.UPDATE`, deducts `pStock` (marking `OUT_OF_STOCK` if `0` and `!isPre`), and commits or rolls back. On deduction failure after payment, `paymentController` marks the order `CANCELLED` (automated Razorpay refund is not implemented).

3. **Order Fulfillment FSM (`orderController.js`):**
   - `getSellerOrders` filters `PAID`, `PROCESSING`, `SHIPPED` orders to items belonging to `req.user.id` (unless `ADMIN`).
   - `updateStatus` enforces transitions: `PENDING → [PAID, CANCELLED]`, `PAID → [PROCESSING, SHIPPED, CANCELLED]`, `PROCESSING → [SHIPPED, CANCELLED]`, `SHIPPED → [DELIVERED, CANCELLED]`, with `DELIVERED` and `CANCELLED` terminal. Records `carrier` and `trackingId` on `SHIPPED`.

4. **Product Reviews (`reviewController.js`, `featureFlagMiddleware.js`):**
   - Nested under `/products/:id/reviews` (and legacy `/reviews/:productId`), both guarded by `requireProductReviewsEnabled` (`PRODUCT_REVIEWS_ENABLED`, defaulting to `false` and returning `404 Not Found` when disabled).
   - When enabled, `getProductReviews` returns paginated reviews (`page`, `limit`, `sort`: `recent` | `highest` | `lowest`), rating distribution (`5..1`), `hasMore`, and `userReview` if authenticated, while `addReview`, `updateReview`, `deleteReview` run inside Sequelize transactions, verify purchase status against paid orders (`checkVerifiedPurchase`), and atomically recalculate `Product` rating averages and counts (`recalculateProductRating`).

---

## 3. Frontend Architecture (`frontend/`)

### 3.1 Entry & Routing (`frontend/src/main.jsx`, `frontend/src/App.jsx`)
- `App.jsx` wraps the app in `BrowserRouter`, `ScrollToTop`, `CartProvider`, global `CartSidebar`, and `react-hot-toast` `<Toaster />`.
- **Routes:**
  - Public Storefront: `/`, `/dashboard`, `/product/:id`
  - Auth & Account Recovery: `/signin`, `/signup`, `/pending-verification`, `/verify/:token`, `/forgot-password`, `/reset-password/:token`, `/oauth-success`, `/choose-role`
  - Authenticated Customer: `/checkout`, `/order-success`, `/order-failed`, `/orders/history`, `/profile`
  - Role-Guarded Dashboards: `/seller-dashboard` (`SELLER`/`ADMIN`), `/admin-dashboard` (`ADMIN`)

### 3.2 State Management & Auth Persistence
- **Cart State (`frontend/src/context/CartContext.jsx`):** Fetches cart from `GET /cart` on mount using `Bearer <token>` or `x-guest-id` (`guest_<uuid>` in `localStorage`). Provides `addToCart`, `updateQuantity` (optimistic UI + rollback on error), `removeFromCart`, `clearCart`, and drawer open/close state.
- **Auth State:** Stored in `localStorage.getItem('token')`. Frontend role checks decode the base64 JWT payload client-side (`atob(token.split('.')[1])`) in `SellerDashboard.jsx`, `AdminDashboard.jsx`, `Profile.jsx`, and `ProductReviews.jsx`. Backend remains the security authority.
