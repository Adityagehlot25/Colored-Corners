# Project Context — Coloured Corners

> **Scope & Authority:** All facts below are verified against the repository source code unless explicitly marked as *Inferred* or *Requires Clarification*.

## 1. Overview

**Coloured Corners** is a full-stack multi-role e-commerce web application built as an artisan/handcrafted goods marketplace (pricing in Indian Rupees `₹`, Razorpay INR payments, Indian state/city checkout support).

- **Verified Implementation:** Supports guest and authenticated browsing, category filtering and search, product detail views with ratings/reviews, persistent guest and user shopping carts with login merge, Razorpay checkout with atomic inventory deduction, customer order history, seller inventory/order fulfillment, and admin user/revenue management.
- **Inferred Intention:** Designed as a curated boutique storefront for handcrafted Indian goods (categories in the revamped UI: `Tableware`, `Bags & Pouches`, `Beddings`), though older seed data (`backend/seed.js`) and seller defaults (`backend/src/controllers/productController.js`, `frontend/src/pages/SellerDashboard.jsx`) still reference general categories (`Electronics`, `Apparel`, `Home & Kitchen`, `Gaming`, `Accessories`).

---

## 2. User Roles (RBAC)

Defined in `backend/src/models/User.js`, `backend/src/controllers/authController.js`, and enforced via `backend/src/middlewares/authMiddleware.js`:

| Role | Capabilities (Verified) |
| :--- | :--- |
| **Guest (Unauthenticated)** | Browse `ACTIVE` products, search/filter catalog, read product reviews, manage a guest cart (`x-guest-id` in `localStorage`, 7-day DB expiry). |
| **`CUSTOMER`** (Default) | All guest capabilities + add/edit/delete own reviews, checkout via Razorpay, view personal order history (`/orders/history`), view profile (`/profile`). |
| **`SELLER`** | All customer capabilities + create/update own products (`POST /products`, `PUT /products/:id`), view own inventory (`GET /products/seller`), view and advance fulfillment status of orders containing their products (`GET /orders/seller`, `PUT /orders/:id/status`). |
| **`ADMIN`** | Platform stats (`GET /admin/stats`), list users (`GET /admin/users`), suspend/unsuspend users (`PUT /admin/users/:userId/suspend`), elevate users to `ADMIN` (`PUT /admin/elevate-user`), delete any review, and view/manage all seller orders and products. |

---

## 3. Repository Layout

```text
Colored-Corners/
├── package.json              # Root manifest (only contains `xss` dependency; no scripts)
├── backend/                  # Express 5 + Sequelize + PostgreSQL REST API (port 8080)
│   ├── server.js             # Entry point, middleware, route mounting, DB sync
│   ├── seed.js               # Standalone product seeder (5 sample items)
│   └── src/
│       ├── config/database.js
│       ├── controllers/      # Route handlers (auth, product, cart, order, payment, admin, review)
│       ├── middlewares/      # JWT/RBAC (`authMiddleware`), `rateLimiter`, `xssSanitizer` (unused)
│       ├── models/           # Sequelize models & associations
│       ├── routes/           # Express routers
│       ├── services/         # `inventoryService`, `oauthService`, `paymentService`
│       └── utils/            # `jwt.js`, `sendEmail.js`
├── frontend/                 # React 19 + Vite 8 + Tailwind CSS v4 SPA
│   ├── index.html            # Google Fonts + Razorpay Checkout script
│   ├── vite.config.js        # Vite + React + Tailwind v4 plugin
│   ├── eslint.config.js      # ESLint 10 flat config
│   ├── public/               # Static SVGs, logos, category thumbnails
│   └── src/
│       ├── App.jsx           # React Router v7 routes, CartProvider, Toaster
│       ├── index.css         # Tailwind v4 `@theme` design system & base typography
│       ├── sharedStyles.js   # Legacy inline style object (unused)
│       ├── context/          # `CartContext.jsx`
│       ├── components/       # Navbar, Footer, CartSidebar, ProductReviews, StarRating, common/, icons/
│       └── pages/            # 18 route pages (storefront, auth, checkout, dashboards)
├── src/                      # UNTRACKED / STALE duplicate component directory (see CURRENT_STATE.md)
├── git notes/                # Historical branch/feature summaries from prior development
└── docs/                     # Persistent project knowledge base
```

---

## 4. Tech Stack Summary

- **Backend:** Node.js (CommonJS), Express `^5.2.1`, Sequelize `^6.37.8`, PostgreSQL (`pg` `^8.20.0`), `jsonwebtoken`, `bcryptjs` (used in `User.js`; `bcrypt` is also listed in `backend/package.json`), `razorpay`, `nodemailer`, `helmet`, `cors`, `express-rate-limit`, `axios`, `dotenv`.
- **Frontend:** React `^19.2.5`, Vite `^8.0.10`, React Router DOM `^7.14.2`, Tailwind CSS `^4.3.0` (`@tailwindcss/vite`), Axios `^1.15.2`, `react-hot-toast` `^2.6.0`.
- **External Integrations:**
  - **Google OAuth 2.0** (`backend/src/services/oauthService.js`) — authorization code flow.
  - **Razorpay** (`backend/src/services/paymentService.js`, `frontend/index.html`, `Checkout.jsx`) — INR order creation and HMAC-SHA256 payment verification.
  - **SMTP Email** (`backend/src/utils/sendEmail.js`) — verification, password reset, and order confirmation emails via Nodemailer.
  - **OpenStreetMap Nominatim** (`frontend/src/pages/Checkout.jsx`) — client-side Indian address autocomplete.

---

## 5. Questions Requiring Clarification from Project Owner

1. **Root `src/` directory:** Should the untracked `/src/components/` directory at the repository root be deleted?
2. **Product Categories:** Should the backend/seed/seller UI standardize strictly on `Tableware`, `Bags & Pouches`, and `Beddings`, or support additional categories?
3. **Theme Standardization:** Should legacy dark-themed pages (`Profile.jsx`, `AdminDashboard.jsx`) be migrated to the Warm Boutique Cream (`#FFF9EE`) design system?
4. **Testing & Deployment:** What test frameworks, CI/CD pipelines, and hosting targets (frontend/backend/PostgreSQL) are intended?
