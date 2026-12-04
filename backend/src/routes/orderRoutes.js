const express = require('express');
const router = express.Router();
const { checkoutLimiter } = require('../middlewares/rateLimiter');

const ordCtrl = require('../controllers/orderController');
const payCtrl = require('../controllers/paymentController');

const { protect, requireInternalSeller } = require('../middlewares/authMiddleware');

// --- CUSTOMER ROUTES ---
router.post('/checkout', protect, checkoutLimiter, payCtrl.initiateCheckout);
router.post('/verify-payment', protect, checkoutLimiter, payCtrl.verifyPayment);
router.get('/history', protect, ordCtrl.getCustomerOrders);

// --- SELLER / ADMIN ROUTES ---
router.get('/seller', protect, requireInternalSeller, ordCtrl.getSellerOrders);
router.put('/:id/status', protect, requireInternalSeller, ordCtrl.updateStatus);

module.exports = router;
