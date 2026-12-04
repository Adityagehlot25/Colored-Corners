/**
 * Strictly parses a boolean-like environment variable.
 * Defaults to false when missing, empty, or invalid so features stay off
 * unless explicitly enabled with "true".
 *
 * @param {string | boolean | undefined} value
 * @param {boolean} [defaultValue=false]
 * @returns {boolean}
 */
function parseBooleanFlag(value, defaultValue = false) {
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'string') return defaultValue;

  const normalized = value.trim().toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;

  return defaultValue;
}

/**
 * Returns whether product review endpoints are enabled.
 * Reads process.env.PRODUCT_REVIEWS_ENABLED dynamically after dotenv initialization.
 *
 * @returns {boolean}
 */
function isProductReviewsEnabled() {
  return parseBooleanFlag(process.env.PRODUCT_REVIEWS_ENABLED, false);
}

/**
 * Returns whether variant-managed products are exposed on the public storefront
 * and variant-aware cart endpoints. Strictly fail-closed (defaults to false).
 *
 * @returns {boolean}
 */
function isVariantStorefrontEnabled() {
  return parseBooleanFlag(process.env.VARIANT_STOREFRONT_ENABLED, false);
}

module.exports = {
  parseBooleanFlag,
  isProductReviewsEnabled,
  isVariantStorefrontEnabled,
};
