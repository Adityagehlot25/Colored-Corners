const crypto = require('crypto');
const razorpayGateway = require('./razorpayGateway');
const {
  PAYMENT_ENVIRONMENTS,
  MIN_ORDER_PAISE,
  getMaxOrderPaise,
  getRazorpayApiTimeoutMs,
} = require('../constants/commerceConstants');
const { AppError } = require('../utils/appError');

const HEX_64_REGEX = /^[0-9a-f]{64}$/i;
const RZP_PAYMENT_ID_REGEX = /^pay_[A-Za-z0-9_]{1,120}$/;

function getRawCredentials() {
  const keyId = typeof process.env.RAZORPAY_KEY_ID === 'string'
    ? process.env.RAZORPAY_KEY_ID.trim()
    : '';
  const keySecret = typeof process.env.RAZORPAY_KEY_SECRET === 'string'
    ? process.env.RAZORPAY_KEY_SECRET.trim()
    : '';
  const webhookSecret = typeof process.env.RAZORPAY_WEBHOOK_SECRET === 'string'
    ? process.env.RAZORPAY_WEBHOOK_SECRET.trim()
    : '';
  const paymentMode = typeof process.env.RAZORPAY_PAYMENT_MODE === 'string'
    ? process.env.RAZORPAY_PAYMENT_MODE.trim().toUpperCase()
    : '';

  return { keyId, keySecret, webhookSecret, paymentMode };
}

function sanitizePaymentProviderError(err) {
  const { keyId, keySecret, webhookSecret } = getRawCredentials();
  let msg =
    err && typeof err.message === 'string' && err.message.trim()
      ? err.message
      : 'Payment gateway request failed.';

  for (const secret of [keySecret, webhookSecret, keyId]) {
    if (secret) {
      msg = msg.split(secret).join('[REDACTED]');
    }
  }

  msg = msg.replace(/key_secret=[^&\s]+/gi, 'key_secret=[REDACTED]');
  msg = msg.replace(/rzp_(?:test|live)_[A-Za-z0-9]+/g, 'rzp_[REDACTED]');
  return msg.slice(0, 500);
}

/**
 * Strictly enforces Razorpay Test Mode credentials and rejects missing or live-mode keys.
 * Never crashes application startup when unconfigured; fails safely when payment APIs are invoked.
 */
function assertRazorpayTestModeConfig({ requireWebhookSecret = false } = {}) {
  const { keyId, keySecret, webhookSecret, paymentMode } = getRawCredentials();

  if (paymentMode && paymentMode !== PAYMENT_ENVIRONMENTS.TEST) {
    throw new AppError(
      503,
      'Live payment mode is disabled. Only Razorpay Test Mode is enabled in this phase.'
    );
  }

  if (keyId.startsWith('rzp_live_')) {
    throw new AppError(
      503,
      'Live Razorpay credentials are not permitted. Configure Razorpay Test Mode keys (rzp_test_*).'
    );
  }

  if (!keyId || !keySecret) {
    throw new AppError(503, 'Payment gateway is currently unconfigured.');
  }

  if (!keyId.startsWith('rzp_test_')) {
    throw new AppError(
      503,
      'Invalid Razorpay key configuration. Test Mode credentials (rzp_test_*) are required.'
    );
  }

  if (requireWebhookSecret && !webhookSecret) {
    throw new AppError(503, 'Payment webhook verification secret is not configured.');
  }

  return {
    keyId,
    keySecret,
    webhookSecret,
    environment: PAYMENT_ENVIRONMENTS.TEST,
  };
}

function getPublicPaymentConfig() {
  const config = assertRazorpayTestModeConfig();
  return {
    keyId: config.keyId,
    environment: config.environment,
  };
}

async function runWithProviderTimeout(operationFn, { timeoutMs: overrideTimeoutMs } = {}) {
  const defaultTimeoutMs = getRazorpayApiTimeoutMs();
  const timeoutMs =
    Number.isInteger(overrideTimeoutMs) && overrideTimeoutMs > 0
      ? Math.min(overrideTimeoutMs, defaultTimeoutMs)
      : defaultTimeoutMs;
  let timeoutId;
  try {
    return await Promise.race([
      operationFn(),
      new Promise((_, reject) => {
        timeoutId = setTimeout(() => {
          reject(
            new razorpayGateway.ProviderGatewayError(
              `Razorpay provider API request timed out after ${timeoutMs}ms.`,
              {
                statusCode: 504,
                code: 'ETIMEDOUT',
                isUncertain: true,
                isDefinitiveClientError: false,
              }
            )
          );
        }, timeoutMs);
        if (typeof timeoutId.unref === 'function') {
          timeoutId.unref();
        }
      }),
    ]);
  } catch (err) {
    throw razorpayGateway.normalizeRazorpaySdkError(err);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

/**
 * Creates a Razorpay Order using exact integer paise (never float rupees).
 */
async function createRzpOrder({ amountPaise, currency = 'INR', receipt, notes = {} }) {
  const config = assertRazorpayTestModeConfig();

  if (!Number.isInteger(amountPaise) || amountPaise < MIN_ORDER_PAISE) {
    throw new AppError(
      400,
      `Order amount must be at least ${MIN_ORDER_PAISE} paise (₹1.00).`
    );
  }
  const maxOrderPaise = getMaxOrderPaise();
  if (amountPaise > maxOrderPaise) {
    throw new AppError(
      400,
      `Order total exceeds maximum permitted checkout limit (${maxOrderPaise} paise).`
    );
  }

  if (currency !== 'INR') {
    throw new AppError(400, 'Only INR currency is supported.');
  }

  if (typeof receipt !== 'string' || receipt.trim().length === 0 || receipt.trim().length > 40) {
    throw new AppError(400, 'Provider receipt must be a non-empty string up to 40 characters.');
  }

  const payload = {
    amount: amountPaise,
    currency: 'INR',
    receipt: receipt.trim(),
    notes: {
      ...notes,
      payment_environment: config.environment,
    },
  };

  return runWithProviderTimeout(() =>
    razorpayGateway.ordersCreate(payload, config)
  );
}

async function findRzpOrdersByReceipt(receipt) {
  const config = assertRazorpayTestModeConfig();
  if (typeof receipt !== 'string' || !receipt.trim() || receipt.trim().length > 40) {
    throw new AppError(400, 'Valid provider receipt is required for lookup.');
  }
  const res = await runWithProviderTimeout(() =>
    razorpayGateway.ordersAllByReceipt(receipt.trim(), config)
  );
  const items = Array.isArray(res?.items) ? res.items : Array.isArray(res) ? res : [];
  return items.filter((item) => item && item.receipt === receipt.trim());
}

async function fetchRzpOrder(rzpOrderId) {
  const config = assertRazorpayTestModeConfig();
  if (typeof rzpOrderId !== 'string' || !rzpOrderId.trim()) {
    throw new AppError(400, 'rzpOrderId is required.');
  }
  return runWithProviderTimeout(() =>
    razorpayGateway.ordersFetch(rzpOrderId.trim(), config)
  );
}

async function fetchRzpOrderPayments(rzpOrderId) {
  const config = assertRazorpayTestModeConfig();
  if (typeof rzpOrderId !== 'string' || !rzpOrderId.trim()) {
    throw new AppError(400, 'rzpOrderId is required.');
  }
  const res = await runWithProviderTimeout(() =>
    razorpayGateway.ordersFetchPayments(rzpOrderId.trim(), config)
  );
  return Array.isArray(res?.items) ? res.items : Array.isArray(res) ? res : [];
}

async function fetchRzpPayment(rzpPaymentId, { timeoutMs } = {}) {
  const config = assertRazorpayTestModeConfig();
  if (typeof rzpPaymentId !== 'string' || !rzpPaymentId.trim()) {
    throw new AppError(400, 'rzpPaymentId is required.');
  }
  return runWithProviderTimeout(
    () => razorpayGateway.paymentsFetch(rzpPaymentId.trim(), config),
    { timeoutMs }
  );
}

async function fetchRzpPaymentRefundsPage(
  rzpPaymentId,
  { count = 100, skip = 0 } = {},
  { timeoutMs } = {}
) {
  const config = assertRazorpayTestModeConfig();
  const trimmedId = typeof rzpPaymentId === 'string' ? rzpPaymentId.trim() : '';
  if (!RZP_PAYMENT_ID_REGEX.test(trimmedId)) {
    throw new AppError(400, 'Valid Razorpay payment ID is required for refund lookup.');
  }
  if (!Number.isInteger(count) || count < 1 || count > 100) {
    throw new AppError(400, 'Refund page count must be an integer between 1 and 100.');
  }
  if (!Number.isInteger(skip) || skip < 0) {
    throw new AppError(400, 'Refund page skip must be a non-negative integer.');
  }
  return runWithProviderTimeout(
    () => razorpayGateway.paymentsFetchMultipleRefund(trimmedId, { count, skip }, config),
    { timeoutMs }
  );
}

function timingSafeHexEqual(expectedHex, providedHex) {
  if (typeof providedHex !== 'string' || !HEX_64_REGEX.test(providedHex.trim())) {
    return false;
  }
  const expectedBuf = Buffer.from(expectedHex.toLowerCase(), 'utf8');
  const providedBuf = Buffer.from(providedHex.trim().toLowerCase(), 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

/**
 * Constant-time HMAC-SHA256 verification for Razorpay Standard Checkout callbacks.
 * Always expects the trusted stored `rzpOrderId` from the database.
 */
function verifyCheckoutSignature({ rzpOrderId, rzpPaymentId, rzpSignature }) {
  const config = assertRazorpayTestModeConfig();
  if (typeof rzpOrderId !== 'string' || !rzpOrderId || typeof rzpPaymentId !== 'string' || !rzpPaymentId) {
    return false;
  }
  const signatureBody = `${rzpOrderId}|${rzpPaymentId}`;
  const expectedSignature = crypto
    .createHmac('sha256', config.keySecret)
    .update(signatureBody)
    .digest('hex');

  return timingSafeHexEqual(expectedSignature, rzpSignature);
}

/**
 * Constant-time HMAC-SHA256 verification against exact raw webhook request bytes.
 */
function verifyWebhookSignature({ rawBodyBuffer, signature }) {
  const config = assertRazorpayTestModeConfig({ requireWebhookSecret: true });
  if (!Buffer.isBuffer(rawBodyBuffer) || rawBodyBuffer.length === 0) {
    return false;
  }
  const expectedSignature = crypto
    .createHmac('sha256', config.webhookSecret)
    .update(rawBodyBuffer)
    .digest('hex');

  return timingSafeHexEqual(expectedSignature, signature);
}

module.exports = {
  assertRazorpayTestModeConfig,
  getPublicPaymentConfig,
  sanitizePaymentProviderError,
  createRzpOrder,
  findRzpOrdersByReceipt,
  fetchRzpOrder,
  fetchRzpOrderPayments,
  fetchRzpPayment,
  fetchRzpPaymentRefundsPage,
  verifyCheckoutSignature,
  verifyWebhookSignature,
  RZP_PAYMENT_ID_REGEX,
};
