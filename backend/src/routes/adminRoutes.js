const express = require('express');
const router = express.Router();
const { protect, authorizeRoles } = require('../middlewares/authMiddleware');
const adminController = require('../controllers/adminController');

// Every route below requires an authenticated, non-suspended ADMIN JWT
router.use(protect, authorizeRoles('ADMIN'));

// Platform Stats
router.get('/stats', adminController.getPlatformStats);

// User Management
router.get('/users', adminController.getAllUsers);
router.put('/users/:userId/suspend', adminController.toggleUserSuspension);
router.put('/elevate-user', adminController.elevateToAdmin);

// Internal Seller Provisioning
router.put('/sellers/:userId/approve', adminController.approveInternalSeller);
router.put('/sellers/:userId/revoke', adminController.revokeInternalSeller);

// Audit Logs (deferred)
// router.get('/audit-logs', adminController.getAuditLogs);

module.exports = router;
