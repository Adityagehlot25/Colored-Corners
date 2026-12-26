const Razorpay = require('razorpay');
const { getRazorpayApiTimeoutMs } = require('../constants/commerceConstants');

class ProviderGatewayError extends Error {
  constructor(
    message,
    { statusCode = null, code = null, isUncertain = true, isDefinitiveClientError = false } = {}
  ) {
    super(message);
    this.name = 'ProviderGatewayError';
    this.statusCode = statusCode;
    this.code = code;
    this.isUncertain = isUncertain;
    this.isDefinitiveClientError = isDefinitiveClientError;
  }
}

function createRazorpayClient({ keyId, keySecret }) {
  const client = new Razorpay({
    key_id: keyId,
    key_secret: keySecret,
  });

  // Bound underlying Axios sockets cleanly and guard against razorpay@2.9.6
  // crashing on `err.response.status` during network/timeout failures.
  if (client?.api?.rq?.defaults) {
    client.api.rq.defaults.timeout = getRazorpayApiTimeoutMs();
    client.api.rq.interceptors?.response?.use(null, (err) => {
      if (err && !err.response) {
        const isTimeout = err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT';
        err.response = {
          status: isTimeout ? 504 : 503,
          data: {
            error: {
              code: err.code || 'NETWORK_ERROR',
              description: err.message || 'Razorpay provider network request failed.',
            },
          },
        };
      }
      return Promise.reject(err);
    });
  }

  return client;
}

function normalizeRazorpaySdkError(err) {
  if (err instanceof ProviderGatewayError) {
    return err;
  }

  // razorpay-node normalizes HTTP errors into `{ statusCode, error: { code, description, ... } }`
  const statusCode = Number.isInteger(err?.statusCode)
    ? err.statusCode
    : Number.isInteger(err?.response?.status)
      ? err.response.status
      : null;

  const code = err?.error?.code || err?.code || null;
  const rawMessage =
    err?.error?.description ||
    err?.message ||
    'Razorpay API request failed.';

  const isDefinitiveClientError =
    statusCode !== null &&
    statusCode >= 400 &&
    statusCode < 500 &&
    statusCode !== 408 &&
    statusCode !== 429;

  return new ProviderGatewayError(rawMessage, {
    statusCode,
    code,
    isUncertain: !isDefinitiveClientError,
    isDefinitiveClientError,
  });
}

async function ordersCreate(options, { keyId, keySecret }) {
  try {
    const client = createRazorpayClient({ keyId, keySecret });
    return await client.orders.create(options);
  } catch (err) {
    throw normalizeRazorpaySdkError(err);
  }
}

async function ordersAllByReceipt(receipt, { keyId, keySecret }) {
  try {
    const client = createRazorpayClient({ keyId, keySecret });
    return await client.orders.all({ receipt, count: 10 });
  } catch (err) {
    throw normalizeRazorpaySdkError(err);
  }
}

async function ordersFetch(rzpOrderId, { keyId, keySecret }) {
  try {
    const client = createRazorpayClient({ keyId, keySecret });
    return await client.orders.fetch(rzpOrderId);
  } catch (err) {
    throw normalizeRazorpaySdkError(err);
  }
}

async function ordersFetchPayments(rzpOrderId, { keyId, keySecret }) {
  try {
    const client = createRazorpayClient({ keyId, keySecret });
    return await client.orders.fetchPayments(rzpOrderId);
  } catch (err) {
    throw normalizeRazorpaySdkError(err);
  }
}

async function paymentsFetch(rzpPaymentId, { keyId, keySecret }) {
  try {
    const client = createRazorpayClient({ keyId, keySecret });
    return await client.payments.fetch(rzpPaymentId);
  } catch (err) {
    throw normalizeRazorpaySdkError(err);
  }
}

/**
 * Read-only GET /payments/:payment_id/refunds via official Razorpay SDK.
 * Never exposes or invokes refund creation, capture, edit, or transfer endpoints.
 */
async function paymentsFetchMultipleRefund(
  rzpPaymentId,
  { count = 100, skip = 0 } = {},
  { keyId, keySecret }
) {
  if (typeof rzpPaymentId !== 'string' || !rzpPaymentId.trim()) {
    throw new ProviderGatewayError('rzpPaymentId is required.', {
      statusCode: 400,
      code: 'BAD_REQUEST_ERROR',
      isUncertain: false,
      isDefinitiveClientError: true,
    });
  }
  const safeCount = Number.isInteger(count) && count >= 1 && count <= 100 ? count : 100;
  const safeSkip = Number.isInteger(skip) && skip >= 0 ? skip : 0;
  try {
    const client = createRazorpayClient({ keyId, keySecret });
    return await client.payments.fetchMultipleRefund(rzpPaymentId.trim(), {
      count: safeCount,
      skip: safeSkip,
    });
  } catch (err) {
    throw normalizeRazorpaySdkError(err);
  }
}

module.exports = {
  ProviderGatewayError,
  normalizeRazorpaySdkError,
  ordersCreate,
  ordersAllByReceipt,
  ordersFetch,
  ordersFetchPayments,
  paymentsFetch,
  paymentsFetchMultipleRefund,
};
