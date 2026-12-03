const { isProductReviewsEnabled } = require('../config/featureFlags');

/**
 * Route guard for product review endpoints.
 * Responds with 404 Not Found when product reviews are disabled so callers
 * cannot read or mutate reviews without exposing internal flag details.
 */
function requireProductReviewsEnabled(req, res, next) {
  if (!isProductReviewsEnabled()) {
    return res.status(404).json({ message: 'Resource not found.' });
  }
  return next();
}

module.exports = {
  requireProductReviewsEnabled,
};
