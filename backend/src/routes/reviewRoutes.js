const express = require('express');
const router = express.Router();
const { protect } = require('../middlewares/authMiddleware');
const { requireProductReviewsEnabled } = require('../middlewares/featureFlagMiddleware');
const reviewController = require('../controllers/reviewController');

router.use(requireProductReviewsEnabled);

// Add a new review (protected - logged in users only)
router.post('/:productId/add', protect, reviewController.addReview);
router.post('/:productId', protect, reviewController.addReview);

// Update / delete reviews
router.put('/:productId/:reviewId', protect, reviewController.updateReview);
router.delete('/:productId/:reviewId', protect, reviewController.deleteReview);

// Get reviews for a product (public)
router.get('/:productId', reviewController.getProductReviews);

module.exports = router;
