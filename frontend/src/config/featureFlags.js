/**
 * Strictly parses a boolean-like environment variable.
 * Defaults to false when missing, empty, or invalid so features stay off
 * unless explicitly enabled with "true".
 *
 * @param {string | boolean | undefined} value
 * @param {boolean} [defaultValue=false]
 * @returns {boolean}
 */
export function parseBooleanFlag(value, defaultValue = false) {
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'string') return defaultValue;

  const normalized = value.trim().toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;

  return defaultValue;
}

export const FEATURE_FLAGS = Object.freeze({
  PRODUCT_REVIEWS_ENABLED: parseBooleanFlag(
    import.meta.env.VITE_PRODUCT_REVIEWS_ENABLED,
    false
  ),
});

/**
 * Returns whether customer-facing product reviews and ratings are enabled.
 * @returns {boolean}
 */
export function isProductReviewsEnabled() {
  return FEATURE_FLAGS.PRODUCT_REVIEWS_ENABLED;
}
