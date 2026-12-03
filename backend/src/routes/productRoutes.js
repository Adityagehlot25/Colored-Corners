const express = require('express');
const router = express.Router();
const productCtrl = require('../controllers/productController');
const reviewCtrl = require('../controllers/reviewController');
const { protect , authorizeRoles } = require('../middlewares/authMiddleware');
const { requireProductReviewsEnabled } = require('../middlewares/featureFlagMiddleware');

// 1. PUBLIC: Get all products
router.get('/', productCtrl.getAllProducts);

// 2. PROTECTED: Get Seller Inventory 
// (MUST be above /:id so 'seller' isn't mistaken for a product ID)
router.get('/seller', protect,authorizeRoles('SELLER', 'ADMIN'), productCtrl.getSellerInventory);

// --- REVIEWS NESTED ROUTES ---
router.use('/:id/reviews', requireProductReviewsEnabled);
router.get('/:id/reviews', reviewCtrl.getProductReviews);
router.post('/:id/reviews', protect, reviewCtrl.addReview);
router.put('/:id/reviews/:reviewId', protect, reviewCtrl.updateReview);
router.delete('/:id/reviews/:reviewId', protect, reviewCtrl.deleteReview);

// 3. PUBLIC: Get single product by ID (The Wildcard)
router.get('/:id', productCtrl.getProductById);

// 4. PROTECTED: Create and Update
router.post('/', protect,authorizeRoles('SELLER', 'ADMIN'), productCtrl.createProduct);
router.put('/:id', protect,authorizeRoles('SELLER', 'ADMIN'), productCtrl.updateProduct);

module.exports = router;