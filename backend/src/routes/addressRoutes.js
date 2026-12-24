const express = require('express');
const router = express.Router();
const addressController = require('../controllers/addressController');
const { protect } = require('../middlewares/authMiddleware');
const { PRIVATE_NO_STORE_HEADERS } = require('../constants/addressConstants');

// Always mark address-book responses private/non-cacheable, including auth errors.
router.use((req, res, next) => {
  res.set(PRIVATE_NO_STORE_HEADERS);
  next();
});

// Every address-book operation requires an authenticated, eligible user.
router.use(protect);

router.get('/', addressController.listAddresses);
router.post('/', addressController.createAddress);
router.patch('/:id/default', addressController.setDefaultAddress);
router.patch('/:id', addressController.updateAddress);
router.delete('/:id', addressController.deleteAddress);

module.exports = router;
