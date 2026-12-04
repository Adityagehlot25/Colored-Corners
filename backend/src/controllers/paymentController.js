const checkoutService = require('../services/checkoutService');
const paymentService = require('../services/paymentService');

function handlePaymentControllerError(res, error, fallbackMessage) {
  if (error && error.isAppError) {
    return res.status(error.status).json({
      message: error.message,
      ...(error.extra && typeof error.extra === 'object' ? error.extra : {}),
    });
  }
  console.error(`${fallbackMessage}:`, error);
  return res.status(500).json({ message: fallbackMessage });
}

exports.getPublicPaymentConfig = async (req, res) => {
  try {
    const config = paymentService.getPublicPaymentConfig();
    return res.status(200).json(config);
  } catch (error) {
    return handlePaymentControllerError(res, error, 'Payment gateway configuration error.');
  }
};

exports.getActiveCheckout = async (req, res) => {
  try {
    const result = await checkoutService.getActiveCheckoutForUser(req.user.id);
    return res.status(200).json(result);
  } catch (error) {
    return handlePaymentControllerError(res, error, 'Failed to check active checkout.');
  }
};

exports.initiateCheckout = async (req, res) => {
  try {
    const result = await checkoutService.initiateCheckout({
      user: req.user,
      rawBody: req.body,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePaymentControllerError(res, error, 'Failed to initiate checkout process.');
  }
};

exports.recoverCheckout = async (req, res) => {
  try {
    const result = await checkoutService.recoverCheckout({
      orderId: req.params.orderId,
      userId: req.user.id,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePaymentControllerError(res, error, 'Failed to recover checkout session.');
  }
};

exports.verifyPayment = async (req, res) => {
  try {
    const result = await checkoutService.verifyPaymentCallback({
      userId: req.user.id,
      rawBody: req.body,
    });
    return res.status(result.httpStatus).json(result.body);
  } catch (error) {
    return handlePaymentControllerError(res, error, 'Internal server error during verification.');
  }
};

exports.getOrderPaymentStatus = async (req, res) => {
  try {
    const sync = String(req.query?.sync || '').trim().toLowerCase() === '1' ||
      String(req.query?.sync || '').trim().toLowerCase() === 'true';
    const result = await checkoutService.syncAndReturnOrderResult(
      req.params.orderId,
      req.user.id,
      { sync }
    );
    return res.status(200).json(result);
  } catch (error) {
    return handlePaymentControllerError(res, error, 'Failed to load order payment status.');
  }
};
