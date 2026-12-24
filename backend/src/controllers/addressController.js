const addressService = require('../services/addressService');
const { PRIVATE_NO_STORE_HEADERS } = require('../constants/addressConstants');
const { isDatabaseUnavailableError } = require('../utils/jwt');

function applyNoStoreHeaders(res) {
  res.set(PRIVATE_NO_STORE_HEADERS);
}

function handleAddressControllerError(res, error, fallbackMessage) {
  applyNoStoreHeaders(res);

  if (error && error.isAppError) {
    return res.status(error.status).json({
      message: error.message,
      ...(error.extra && typeof error.extra === 'object' ? error.extra : {}),
    });
  }

  if (isDatabaseUnavailableError(error)) {
    console.error('Address Service Unavailable:', error?.name || 'Error');
    return res.status(503).json({
      message: 'Address book service is temporarily unavailable. Please try again.',
    });
  }

  console.error(`${fallbackMessage}:`, error?.name || 'Error');
  return res.status(500).json({ message: fallbackMessage });
}

exports.listAddresses = async (req, res) => {
  try {
    const result = await addressService.listAddresses({ userId: req.user.id });
    applyNoStoreHeaders(res);
    return res.status(200).json(result);
  } catch (error) {
    return handleAddressControllerError(res, error, 'Could not load saved addresses.');
  }
};

exports.createAddress = async (req, res) => {
  try {
    const result = await addressService.createAddress({
      userId: req.user.id,
      tokenSessionVersion: req.auth?.tokenSessionVersion ?? null,
      rawBody: req.body,
    });
    applyNoStoreHeaders(res);
    return res.status(201).json(result);
  } catch (error) {
    return handleAddressControllerError(res, error, 'Could not save address.');
  }
};

exports.updateAddress = async (req, res) => {
  try {
    const result = await addressService.updateAddress({
      userId: req.user.id,
      tokenSessionVersion: req.auth?.tokenSessionVersion ?? null,
      addressId: req.params.id,
      rawBody: req.body,
    });
    applyNoStoreHeaders(res);
    return res.status(200).json(result);
  } catch (error) {
    return handleAddressControllerError(res, error, 'Could not update saved address.');
  }
};

exports.setDefaultAddress = async (req, res) => {
  try {
    const result = await addressService.setDefaultAddress({
      userId: req.user.id,
      tokenSessionVersion: req.auth?.tokenSessionVersion ?? null,
      addressId: req.params.id,
    });
    applyNoStoreHeaders(res);
    return res.status(200).json(result);
  } catch (error) {
    return handleAddressControllerError(res, error, 'Could not update default address.');
  }
};

exports.deleteAddress = async (req, res) => {
  try {
    const expectedVersionRaw =
      req.query?.expectedVersion !== undefined ? req.query.expectedVersion : req.body?.expectedVersion;
    const result = await addressService.deleteAddress({
      userId: req.user.id,
      tokenSessionVersion: req.auth?.tokenSessionVersion ?? null,
      addressId: req.params.id,
      expectedVersionRaw,
    });
    applyNoStoreHeaders(res);
    return res.status(200).json(result);
  } catch (error) {
    return handleAddressControllerError(res, error, 'Could not delete saved address.');
  }
};
