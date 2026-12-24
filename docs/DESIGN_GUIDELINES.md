# Design Guidelines — Coloured Corners

> **Scope & Authority:** Verified against `frontend/src/index.css`, `frontend/index.html`, and active storefront/component files.

## 1. Brand Aesthetic & Color Palette

Coloured Corners uses a **Warm Boutique Cream** aesthetic:

| Token / Usage | Hex / Value | Verified Location |
| :--- | :--- | :--- |
| **Page Background (Cream)** | `#FFF9EE` | `index.css` (`body`, `.bg-boutique-grid`), `Navbar.jsx`, `CartSidebar.jsx` |
| **Primary Heading Text (Espresso)** | `#3A332B` | `index.css` (`h1`–`h6`), `Navbar.jsx`, `SignIn.jsx` |
| **Primary Body / Accent (Earthy Brown)** | `#5C5140` (hover/CTA `#5F5444` / `#3A332B`) | `index.css`, `Navbar.jsx`, `CartSidebar.jsx` |
| **Card / Button Surface (Muted Sand)** | `#DBD0BC` (hover `#cabaa3`) | `ProductCard.jsx`, `Navbar.jsx` |
| **Subtle Border / Divider** | `#E8E1D3` / `#DBD0BC` | `CartSidebar.jsx`, `ProductCard.jsx`, `Navbar.jsx` |
| **Image Backdrop** | `#E1E1D7` | `ProductCard.jsx` |
| **Product Title / Price Text** | `#222222` (strikethrough `#0000008A`) | `ProductCard.jsx`, `ProductReviews.jsx` |
| **Star Rating Active / Empty** | `#F0B550` / `#CBCBCB` | `StarRating.jsx` |
| **Secondary Pastel Accents** | `#E4ACB2`, `#EABCA8`, `#FAEDCD`, `#CCD5AE`, `#99BAB9` | `LandingPage.jsx` (`secondaryColors`) |
| **Toast Notifications** | `#1A1A1A` bg, `#FFFFFF` text, `#16A34A` success icon | `App.jsx` (`<Toaster />`) |

---

## 2. Typography (`frontend/index.html` & `frontend/src/index.css`)

- **Display / Headings (`h1`–`h6`):** `"Instrument Serif", Georgia, serif` (`.font-instrument` / `--font-serif-instrument`), tight tracking `-0.04em`.
  - Desktop (`>= 1024px`): `h1` `64px`, `h2` `48px`, `h3` `36px`, `h4` `24px`.
  - Mobile: `h1` `40px`, `h2` `32px`, `h3` `24px`, `h4` `20px`.
- **Body / UI (`p`, `li`, `input`, `button`):** `"Inter", system-ui, sans-serif` (`.font-inter` / `--font-sans-inter`), tracking `-0.02em`, line-height `1.6` (body) / `1.2` (nav/labels).
  - Desktop body: `16px` (`--text-body-m-d`); Mobile body: `14px` (`--text-body-m-m`).
- **Note:** `index.html` also loads `Inter Tight` from Google Fonts, and `ProductCard.jsx` references `Inter_Display` with `Inter` fallback.

---

## 3. Layout & Visual Patterns

- **Container Width:** Max width `1440px` centered (`mx-auto`), responsive horizontal padding `px-[16px] sm:px-[32px] lg:px-[64px]` on `LandingPage.jsx`, `px-4 sm:px-8 lg:px-16` on `Navbar.jsx`, or `px-[49px]` (Auth).
- **Boutique Dot Grid:** `.bg-boutique-grid` in `index.css` renders a `24px × 24px` radial dot pattern (`rgba(92, 80, 64, 0.25)`) over `#FFF9EE` with zero extra DOM nodes. Auth pages use a `16px × 16px` masked variant. Decorative section dot grids (e.g., About section in `LandingPage.jsx`) remain bounded/clipped inside their section wrapper so they never widen the document.
- **Sticky Header & Responsive Navbar (`Navbar.jsx`):** `h-[80px]`, `sticky top-0 z-40`, `bg-[#FFF9EE]/95 backdrop-blur-md`, always single-row (`0px` horizontal overflow).
  - **Desktop (`>= 1024px` / `lg:`):** Displays `BrandIdentity` (`variant="compact"`, house + multicoloured wordmark), navigation links (`Shop`, `Tableware`, `Beddings`), `Search`, `Basket` (with quantity badge), `Account` link (`/profile`), and `Log out` button.
  - **Mobile & Tablet (`< 1024px`):** Displays compact single-row controls (`BrandIdentity` `variant="compact"`: icon-only `< 360px` with accessible label, proportional house + multicoloured wordmark at `360px+`), `Search`, `Basket`, and either a compact `Log in` button (unauthenticated) or an `Account` icon trigger opening an accessible popover menu (`My Account` → `/profile`, `My Orders` → `/orders/history`, `Log out` clearing token + resetting guest cart via `resetSessionCart()`; closes on outside click, `Escape` returning focus, navigation, or `>= 1024px` layout switch).
- **Canonical Brand Identity (`frontend/src/components/icons/BrandIdentity.jsx`):**
  - **Canonical Artwork:** Consumes lossless transparent PNGs extracted from the original `1004×1004` master artwork (`frontend/public/brand/coloured-corners-house.png`, `635×687`; `frontend/public/brand/coloured-corners-wordmark.png`, `580×58`), eliminating duplicated ~374 KB base64 JSX payloads while preserving exact original colours, shapes, and antialiased edges until designer-provided editable vector artwork is created later.
  - **Lockup Variants:** Supports `horizontal`, `compact`, `stacked`, and `icon-only` across `Navbar.jsx`, `SellerLayout.jsx`, and `Footer.jsx`. `BrandLogo.jsx` and `CompanyNameText.jsx` remain backwards-compatible wrappers pointing to the shared canonical PNGs.
- **Homepage Collection, Categories, Testimonials & Spacing (`LandingPage.jsx`):**
  - **Explore Our Collection (`collectionSection.js`):** Renders only genuinely published API products (`ACTIVE` / `OUT_OF_STOCK` in server sort order; zero mock fallback). Shows skeletons while loading, compact retry alert on error, hides the entire section cleanly on empty catalogue responses, and shows carousel arrows/pagination dots only when `> 1` item overflows its container.
  - **Testimonials (`frontend/src/data/testimonials.js`):** Marquee uses `PLACEHOLDER_TESTIMONIALS`; current quotes are development placeholders that must be replaced with genuine, consented offline-interview feedback prior to commercial launch.
  - **Category Cards (`CategoryCard`):** Native `<Link>` elements (`Tableware`, `Bags & Pouches`, `Beddings`) with responsive width-matched glassmorphism title bar (`left-[4px] right-[4px]`). Below `640px`, cards stack vertically in `aspect-[16/9]` landscape with `16px` gaps; `640px–1023px` uses a `3`-column square grid (`gap-[20px]`) with proportional `Instrument Serif` labels (`text-[20px]`/`text-[24px]`); `>= 1024px` preserves the `3`-column square layout (`max-w-[1111px]` preserving `357px × 357px` max card dimensions on `1280px`+ screens).
  - **Content-Driven Section Spacing:** Hero heading/CTAs stack/grow naturally without fixed heights; hero illustration scales via `aspect-[1051/471]` without fixed mobile height; About text drops `min-h-[670px]` on mobile/tablet and uses responsive bento row heights (`160px` mobile / `240px` tablet / `330px` desktop); adjacent sections sum to `~64px` mobile, `~80px` tablet, and `~100px` desktop spacing without accumulated double gaps.
- **Product Card (`ProductCard.jsx`):** Fixed `300px × 463px` vertical card (`300px × 300px` `rounded-[12px]` image container + `147px` details + `51px` CTA that morphs smoothly between `Add to Cart` and `- qty +` stepper).
- **Slide-Over Cart (`CartSidebar.jsx`):** Right-anchored `max-w-[420px]` drawer (`z-50`) with `backdrop-blur-xs` overlay, `Escape` key close, and body scroll lock.
- **Currency Formatting:** Indian Rupees formatted via `₹{Number(price).toLocaleString('en-IN')}`.
- **Shared Footer (`Footer.jsx`):**
  - **Container & Surface:** Full-width `#FFF9EE` outer wrapper with a top-masked `24px × 24px` boutique dot-grid backdrop (`pt-16 sm:pt-20 px-3 sm:px-4 pb-3 sm:pb-4`), enclosing a `max-w-[1280px]` `#5C5140` (`--Primary---Brown`) card (`rounded-[20px]`, `pt-9 pb-7 px-6 sm:px-10 lg:px-8 xl:px-14`).
  - **Desktop 3-Region Grid (`>= 1024px` / `lg:`):** `grid-cols-[1fr_auto_1fr]` (`lg:gap-6 xl:gap-10`, `items-stretch`) separating Left (nav + social icons), Center (reserved `w-[235px] xl:w-[270px]` logo slot), and Right (subscription form + contact section).
  - **Central Bleeding Logo (`BrandIdentity` `variant="stacked"` `tone="on-dark"`):** Participates horizontally via the reserved center track (`-bottom-5`), rendering the transparent house PNG over its aligned `#FFF9EE` cream silhouette so the upper vine and flower extend into the top cream dot-grid area, paired with the transparent multicoloured wordmark inside a softly rounded `#FFF9EE` cream pill (`rounded-[10px] px-3.5 py-2`) with zero sharp white rectangle. Dedicated dark-background vector artwork remains deferred to the designer.
  - **Footer Typography & Bottom Alignment:** Left nav headings (`Shop`, `Help`, `About`) and `Subscribe for latest Products` explicitly use `font-inter text-[14px] font-semibold` (title-case, overriding global `h4` Instrument Serif); nav links explicitly apply `font-inter text-[14px] leading-[1.5] whitespace-nowrap` (overriding global `a` `16px`). Left and right columns use `flex-col justify-between` so bottom-left social icons (`Instagram`, `LinkedIn`, `WhatsApp`) align horizontally with bottom-right `Say hi` and `hello@colouredcorners.com` (`font-instrument text-[22px] lg:text-[24px]`).
  - **Responsive Behavior:** `md:` (`768px–1023px`) renders a 2-column grid without the central logo; `< 768px` stacks into a single column with no horizontal overflow.

---

## 4. Seller Workspace Design Conventions (Phase 3A)

- **Shell & Sidebar (`frontend/src/components/seller/SellerLayout.jsx`):** Uses the Warm Boutique Cream palette (`#FFF9EE` main canvas, `#FAF4E8` sidebar surface, `#E8E1D3` / `#DBD0BC` borders, `#3A332B` espresso headings with `Instrument Serif`, `#5C5140` earthy brown active states and body text with `Inter`).
  - **Desktop (`>= 1024px` / `lg:`):** Sticky `w-64` left sidebar (`My Products`, `Orders` with live `PAID` new-order pill, `Back to Shop`, `My Account`, `Log out`) paired with a `min-w-0` flexible main region.
  - **Mobile / Tablet (`< 1024px`):** Compact top bar with collapsible slide-over navigation drawer (`Escape`, backdrop click, and explicit close button) and stacked product cards without horizontal overflow.
- **My Products Inventory (`frontend/src/pages/seller/SellerProductsPage.jsx`):**
  - Whole-inventory summary strip (`Total Products`, `Draft Products`, `Active Listings`, `No Available Stock`), distinct from the filtered count (`Showing X of Y products`).
  - Status indicators (`StatusBadge.jsx`) always pair color tint + dot with explicit text (`Draft`, `Active`, `Out of Stock`, `Legacy`, `Variant-Managed`).
  - Missing or failed product thumbnails render a neutral `#E1E1D7` / `#DBD0BC` SVG placeholder (`ProductThumbnail.jsx`) using the `INVENTORY_THUMBNAIL` (`w_200`) delivery profile.
  - `LegacyEditModal.jsx` and `DeleteProductDialog.jsx` adopt Warm Boutique Cream surfaces (`#FFF9EE`, `#DBD0BC`, `#5C5140`, `#9A3424` destructive CTA).
- **Shared Product Editor (`frontend/src/pages/seller/SellerProductEditorPage.jsx`, Phase 3B):**
  - Structured single-page 2-column layout on desktop (main 4-section form column + sticky `340px` status/save & live `ProductCardPreview` column) stacking cleanly to single column on tablet/mobile without horizontal overflow.
  - Uses Warm Boutique Cream section cards (`bg-white`, `border-[#E8E1D3]`), `#FAF4E8` mode toggles/bulk bars/summaries, `Instrument Serif` section titles, `Inter` labels/controls/validation text, and `GALLERY_THUMBNAIL` (`w_300`) / `CATALOGUE_CARD` (`w_600`) image delivery profiles.
  - `ProductCardPreview.jsx` mirrors storefront `ProductCard` square `#E1E1D7` image proportions and `#DBD0BC` CTA while remaining explicitly labeled `Preview Only` and non-interactive.

---

## 5. Legacy Styling Inconsistencies (Do Not Replicate)

- `frontend/src/pages/AdminDashboard.jsx`, `frontend/src/pages/OrderHistory.jsx`, and the preserved order-management panel (`frontend/src/pages/seller/SellerOrdersPage.jsx`) retain the older `#0A0A0A` dark theme. `SellerOrdersPage.jsx` is intentionally isolated inside a dark card container within the Warm Boutique Cream workspace until `Phase 6` visual standardization. (`Profile.jsx` was migrated to functional-first Warm Boutique Cream under `ADR-025` in Phase 5B.1A, with final designer polish reserved for Phase 6.)
- `frontend/src/sharedStyles.js` is an unused legacy inline-style file and should not be imported in new components.

---

## 6. Functional-First, Designer-Led Visual Refinement Policy (`ADR-025`)

- During Phase 4 functional commerce milestones (`4B`–`4D`), prioritize **correct functionality, security, maintainability, and usability** over pixel-perfect visual polish.
- Build functional, responsive, Warm-Boutique-Cream-consistent rough interfaces for customer variant selection, cart, checkout, and fulfillment views while keeping presentation components cleanly separated from business logic and API/domain helpers so Phase 6 designer-led visual refinement can restyle views without architectural rewrites.
