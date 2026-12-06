/**
 * Helpers for the homepage "Explore Our Collection" section.
 *
 * Preserves server-side ordering (ACTIVE items first, OUT_OF_STOCK items after)
 * and excludes private DRAFTs or malformed records without fabricating fallback items.
 */

export const COLLECTION_SECTION_COPY = {
  pillLabel: 'Our Collection',
  heading: 'Explore Our Collection',
  subheading: 'Handcrafted treasures for every corner of your home.',
  errorMessage: 'We could not load our collection right now. Please try again.',
  retryLabel: 'Try Again',
};

/**
 * Filter public API products to only genuinely published storefront entries
 * while preserving server-supplied ordering.
 *
 * @param {unknown} rawProducts
 * @returns {Array<object>}
 */
export function filterPublishedCollectionProducts(rawProducts) {
  if (!Array.isArray(rawProducts)) return [];
  return rawProducts.filter(
    (item) => item && (item.status === 'ACTIVE' || item.status === 'OUT_OF_STOCK')
  );
}

/**
 * Compute whether the homepage collection section should render and whether
 * carousel navigation controls are useful for the current state.
 *
 * @param {{ status: 'loading' | 'ready' | 'empty' | 'error', products: Array<object>, hasCarouselOverflow?: boolean }} params
 */
export function deriveCollectionViewState({ status, products, hasCarouselOverflow = false }) {
  const count = Array.isArray(products) ? products.length : 0;

  if (status === 'empty' || (status === 'ready' && count === 0)) {
    return {
      shouldRenderSection: false,
      showSkeletons: false,
      showError: false,
      showProducts: false,
      showCarouselControls: false,
      centerStaticGrid: false,
    };
  }

  if (status === 'error') {
    return {
      shouldRenderSection: true,
      showSkeletons: false,
      showError: true,
      showProducts: false,
      showCarouselControls: false,
      centerStaticGrid: false,
    };
  }

  if (status === 'loading') {
    return {
      shouldRenderSection: true,
      showSkeletons: true,
      showError: false,
      showProducts: false,
      showCarouselControls: false,
      centerStaticGrid: false,
    };
  }

  // Only expose carousel arrows/pagination dots when there are multiple items
  // AND the rendered track actually overflows its viewport container.
  const showCarouselControls = count > 1 && Boolean(hasCarouselOverflow);

  return {
    shouldRenderSection: true,
    showSkeletons: false,
    showError: false,
    showProducts: true,
    showCarouselControls,
    centerStaticGrid: count <= 3 && !showCarouselControls,
  };
}
