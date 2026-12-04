const express = require('express');
const router = express.Router();
const paymentController = require('../controllers/paymentController');
const { protect } = require('../middlewares/authMiddleware');
const { checkoutLimiter, globalLimiter } = require('../middlewares/rateLimiter');

// GET /payments/config (returns public Test Mode key ID only)
router.get('/config', protect, globalLimiter, paymentController.getPublicPaymentConfig);

// GET /payments/checkout/active (returns active unexpired pending checkout for caller)
router.get('/checkout/active', protect, globalLimiter, paymentController.getActiveCheckout);

// POST /payments/checkout
router.post('/checkout', protect, checkoutLimiter, paymentController.initiateCheckout);

// POST /payments/checkout/:orderId/recover
router.post('/checkout/:orderId/recover', protect, checkoutLimiter, paymentController.recoverCheckout);

// POST /payments/verify
router.post('/verify', protect, checkoutLimiter, paymentController.verifyPayment);

// GET /payments/orders/:orderId/status
router.get('/orders/:orderId/status', protect, globalLimiter, paymentController.getOrderPaymentStatus);

module.exports = router;
