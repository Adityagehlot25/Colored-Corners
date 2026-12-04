const express = require('express');
const router = express.Router();
const cartController = require('../controllers/cartController');
const { protect } = require('../middlewares/authMiddleware');

// GET /cart
router.get('/', cartController.getCart);

// POST /cart/add
router.post('/add', cartController.addToCart);

// POST /cart/merge (authenticated post-login / OAuth guest basket merge)
router.post('/merge', protect, cartController.mergeGuestCart);

// Variant-aware line-ID routes
router.put('/items/:cartItemId', cartController.updateCartLine);
router.delete('/items/:cartItemId', cartController.removeCartLine);

// Legacy compatible routes
router.put('/update', cartController.updateItemQuantity);
router.delete('/remove/:productId', cartController.removeItem);
router.delete('/clear', cartController.clearCart);

module.exports = router;
