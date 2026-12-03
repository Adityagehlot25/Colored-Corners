const express = require('express');
const router = express.Router();
const productCtrl = require('../controllers/productController');
const reviewCtrl = require('../controllers/reviewController');
const { protect, requireInternalSeller } = require('../middlewares/authMiddleware');
const { requireProductReviewsEnabled } = require('../middlewares/featureFlagMiddleware');

// 1. PUBLIC: Get all active legacy products
router.get('/', productCtrl.getAllProducts);

// 2. PROTECTED: Seller Inventory & Private Product Detail
// Registered BEFORE wildcard /:id routes so 'seller' is never mistaken for a product ID
router.get('/seller', protect, requireInternalSeller, productCtrl.getSellerInventory);
router.get('/seller/:id', protect, requireInternalSeller, productCtrl.getSellerProductById);

// --- REVIEWS NESTED ROUTES (Feature-flag gated) ---
router.use('/:id/reviews', requireProductReviewsEnabled);
router.get('/:id/reviews', reviewCtrl.getProductReviews);
router.post('/:id/reviews', protect, reviewCtrl.addReview);
router.put('/:id/reviews/:reviewId', protect, reviewCtrl.updateReview);
router.delete('/:id/reviews/:reviewId', protect, reviewCtrl.deleteReview);

// 3. PUBLIC: Get single public legacy product by ID
router.get('/:id', productCtrl.getProductById);

// 4. PROTECTED: Create, Update, and Safe Permanent Delete
router.post('/', protect, requireInternalSeller, productCtrl.createProduct);
router.put('/:id', protect, requireInternalSeller, productCtrl.updateProduct);
router.delete('/:id', protect, requireInternalSeller, productCtrl.deleteProduct);

module.exports = router;
