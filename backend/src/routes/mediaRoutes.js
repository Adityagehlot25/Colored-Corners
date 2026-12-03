const express = require('express');
const router = express.Router();
const mediaCtrl = require('../controllers/mediaController');
const { protect, requireInternalSeller } = require('../middlewares/authMiddleware');
const { globalLimiter, mediaUploadLimiter } = require('../middlewares/rateLimiter');
const { uploadSingleProductImage } = require('../middlewares/uploadMiddleware');

// Auth & internal-seller verification MUST run before upload rate limiting or multipart buffering
router.post(
  '/products/upload',
  protect,
  requireInternalSeller,
  mediaUploadLimiter,
  uploadSingleProductImage,
  mediaCtrl.uploadProductImage
);

router.get(
  '/products/:imageId',
  protect,
  requireInternalSeller,
  globalLimiter,
  mediaCtrl.getProductImage
);

router.delete(
  '/products/:imageId',
  protect,
  requireInternalSeller,
  globalLimiter,
  mediaCtrl.discardProductImage
);

module.exports = router;
