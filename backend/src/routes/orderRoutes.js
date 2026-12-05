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

// --- STAFF / INTERNAL TEAM CENTRALIZED FULFILLMENT ROUTES ---
router.get('/seller', protect, requireInternalSeller, ordCtrl.getSellerOrders);
router.get('/seller/resolutions', protect, requireInternalSeller, ordCtrl.getManualPaymentResolutions);
router.put('/:id/status', protect, requireInternalSeller, ordCtrl.updateStatus);
router.post('/:id/cancel', protect, requireInternalSeller, ordCtrl.cancelOrder);
router.post('/:id/restore-inventory', protect, requireInternalSeller, ordCtrl.restoreCancelledOrderInventory);

module.exports = router;
