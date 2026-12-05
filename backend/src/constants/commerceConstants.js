const { validatePrice } = require('../validators/productValidator');
const { MAX_DECIMAL_PAISE } = require('./productConstants');

const RESERVATION_STATES = Object.freeze({
  HELD: 'HELD',
  CONSUMED: 'CONSUMED',
  RELEASED: 'RELEASED',
  EXPIRED: 'EXPIRED',
});

const PAYMENT_STATES = Object.freeze({
  INITIATED: 'INITIATED',
  PROVIDER_ORDER_UNCERTAIN: 'PROVIDER_ORDER_UNCERTAIN',
  AWAITING_PAYMENT: 'AWAITING_PAYMENT',
  AUTHORIZED: 'AUTHORIZED',
  CAPTURED_PENDING_FINALIZATION: 'CAPTURED_PENDING_FINALIZATION',
  FINALIZED: 'FINALIZED',
  EXPIRED: 'EXPIRED',
  CANCELLED: 'CANCELLED',
  MANUAL_RESOLUTION_REQUIRED: 'MANUAL_RESOLUTION_REQUIRED',
  EXTERNALLY_RESOLVED: 'EXTERNALLY_RESOLVED',
});

const PAYMENT_ENVIRONMENTS = Object.freeze({
  TEST: 'TEST',
  LIVE: 'LIVE',
});

const PAYMENT_ATTEMPT_STATUSES = Object.freeze({
  CREATED: 'CREATED',
  AUTHORIZED: 'AUTHORIZED',
  CAPTURED: 'CAPTURED',
  FAILED: 'FAILED',
  REFUNDED: 'REFUNDED',
});

const PAYMENT_ATTEMPT_SOURCES = Object.freeze({
  CALLBACK: 'CALLBACK',
  WEBHOOK: 'WEBHOOK',
  RECONCILIATION: 'RECONCILIATION',
});

const WEBHOOK_EVENT_STATUSES = Object.freeze({
  RECEIVED: 'RECEIVED',
  PROCESSING: 'PROCESSING',
  PROCESSED: 'PROCESSED',
  IGNORED: 'IGNORED',
  FAILED: 'FAILED',
});

const MANUAL_RESOLUTION_REASONS = Object.freeze({
  FINALIZATION_STOCK_UNAVAILABLE: 'FINALIZATION_STOCK_UNAVAILABLE',
  LATE_PAYMENT_OUT_OF_STOCK: 'LATE_PAYMENT_OUT_OF_STOCK',
  LATE_PAYMENT_PRODUCT_UNAVAILABLE: 'LATE_PAYMENT_PRODUCT_UNAVAILABLE',
  DUPLICATE_CAPTURED_PAYMENT: 'DUPLICATE_CAPTURED_PAYMENT',
  ORDER_ALREADY_CANCELLED: 'ORDER_ALREADY_CANCELLED',
  ORDER_CANCELLED_PRE_DISPATCH: 'ORDER_CANCELLED_PRE_DISPATCH',
  PRIMARY_PAYMENT_REFUNDED: 'PRIMARY_PAYMENT_REFUNDED',
  AMOUNT_MISMATCH: 'AMOUNT_MISMATCH',
  INCOMPLETE_RESERVATIONS: 'INCOMPLETE_RESERVATIONS',
  FINALIZATION_FAILED: 'FINALIZATION_FAILED',
});

const MANUAL_RESOLUTION_STATUSES = Object.freeze({
  OPEN: 'OPEN',
  REFUND_INITIATED_EXTERNAL: 'REFUND_INITIATED_EXTERNAL',
  PARTIALLY_REFUNDED: 'PARTIALLY_REFUNDED',
  EXTERNALLY_REFUNDED: 'EXTERNALLY_REFUNDED',
  RESOLVED_MANUALLY: 'RESOLVED_MANUALLY',
});

const DEFAULT_RESERVATION_TTL_SECONDS = 900; // 15 minutes
const MIN_RESERVATION_TTL_SECONDS = 1;
const MAX_RESERVATION_TTL_SECONDS = 86400; // 24 hours

const DEFAULT_UNCERTAIN_PROVIDER_GRACE_SECONDS = 300; // 5 minutes
const DEFAULT_PROVIDER_ORDER_LEASE_SECONDS = 30;
const DEFAULT_RAZORPAY_API_TIMEOUT_MS = 10000;
const RECONCILIATION_ADVISORY_LOCK_KEY = 63918276;

const DEFAULT_FIXED_SHIPPING_INR = '50.00';
const DEFAULT_FIXED_SHIPPING_PAISE = 5000;

const MIN_ORDER_PAISE = 100; // ₹1.00 Razorpay minimum
const DEFAULT_MAX_ORDER_PAISE = 100_000_000; // ₹10,00,000.00

const INDIAN_STATES_AND_UTS = Object.freeze([
  'Andhra Pradesh',
  'Arunachal Pradesh',
  'Assam',
  'Bihar',
  'Chhattisgarh',
  'Goa',
  'Gujarat',
  'Haryana',
  'Himachal Pradesh',
  'Jharkhand',
  'Karnataka',
  'Kerala',
  'Madhya Pradesh',
  'Maharashtra',
  'Manipur',
  'Meghalaya',
  'Mizoram',
  'Nagaland',
  'Odisha',
  'Punjab',
  'Rajasthan',
  'Sikkim',
  'Tamil Nadu',
  'Telangana',
  'Tripura',
  'Uttar Pradesh',
  'Uttarakhand',
  'West Bengal',
  'Andaman and Nicobar Islands',
  'Chandigarh',
  'Dadra and Nagar Haveli and Daman and Diu',
  'Delhi',
  'Jammu and Kashmir',
  'Ladakh',
  'Lakshadweep',
  'Puducherry',
]);

function getReservationTtlSeconds(overrideSeconds) {
  if (overrideSeconds !== undefined && overrideSeconds !== null) {
    if (
      typeof overrideSeconds !== 'number' ||
      !Number.isInteger(overrideSeconds) ||
      overrideSeconds < MIN_RESERVATION_TTL_SECONDS ||
      overrideSeconds > MAX_RESERVATION_TTL_SECONDS
    ) {
      throw new Error(
        `Reservation TTL must be an integer between ${MIN_RESERVATION_TTL_SECONDS} and ${MAX_RESERVATION_TTL_SECONDS} seconds.`
      );
    }
    return overrideSeconds;
  }

  const rawEnv = process.env.CHECKOUT_RESERVATION_TTL_SECONDS;
  if (rawEnv === undefined || rawEnv === null || String(rawEnv).trim() === '') {
    return DEFAULT_RESERVATION_TTL_SECONDS;
  }

  const trimmed = String(rawEnv).trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `Invalid CHECKOUT_RESERVATION_TTL_SECONDS value "${rawEnv}". Must be an integer between ${MIN_RESERVATION_TTL_SECONDS} and ${MAX_RESERVATION_TTL_SECONDS}.`
    );
  }

  const parsed = Number(trimmed);
  if (
    !Number.isInteger(parsed) ||
    parsed < MIN_RESERVATION_TTL_SECONDS ||
    parsed > MAX_RESERVATION_TTL_SECONDS
  ) {
    throw new Error(
      `Invalid CHECKOUT_RESERVATION_TTL_SECONDS value "${rawEnv}". Must be between ${MIN_RESERVATION_TTL_SECONDS} and ${MAX_RESERVATION_TTL_SECONDS} seconds.`
    );
  }

  return parsed;
}

function getFixedShippingConfig() {
  const rawEnv = process.env.COMMERCE_FIXED_SHIPPING_INR;
  if (rawEnv === undefined || rawEnv === null || String(rawEnv).trim() === '') {
    return {
      amountInr: DEFAULT_FIXED_SHIPPING_INR,
      amountPaise: DEFAULT_FIXED_SHIPPING_PAISE,
    };
  }

  const priceRes = validatePrice(String(rawEnv).trim(), { allowZero: true });
  if (!priceRes.ok) {
    throw new Error(`Invalid COMMERCE_FIXED_SHIPPING_INR value "${rawEnv}": ${priceRes.message}`);
  }

  return {
    amountInr: priceRes.value,
    amountPaise: priceRes.paise,
  };
}

function getMaxOrderPaise() {
  const rawEnv = process.env.COMMERCE_MAX_ORDER_PAISE;
  if (rawEnv === undefined || rawEnv === null || String(rawEnv).trim() === '') {
    return DEFAULT_MAX_ORDER_PAISE;
  }
  const trimmed = String(rawEnv).trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid COMMERCE_MAX_ORDER_PAISE value "${rawEnv}".`);
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < MIN_ORDER_PAISE || parsed > MAX_DECIMAL_PAISE) {
    throw new Error(
      `COMMERCE_MAX_ORDER_PAISE must be between ${MIN_ORDER_PAISE} and ${MAX_DECIMAL_PAISE}.`
    );
  }
  return parsed;
}

function getUncertainProviderGraceSeconds() {
  const rawEnv = process.env.CHECKOUT_UNCERTAIN_PROVIDER_GRACE_SECONDS;
  if (rawEnv === undefined || rawEnv === null || String(rawEnv).trim() === '') {
    return DEFAULT_UNCERTAIN_PROVIDER_GRACE_SECONDS;
  }
  const trimmed = String(rawEnv).trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid CHECKOUT_UNCERTAIN_PROVIDER_GRACE_SECONDS value "${rawEnv}".`);
  }
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 86400) {
    throw new Error('CHECKOUT_UNCERTAIN_PROVIDER_GRACE_SECONDS must be between 0 and 86400.');
  }
  return parsed;
}

function getRazorpayApiTimeoutMs() {
  const rawEnv = process.env.RAZORPAY_API_TIMEOUT_MS;
  if (rawEnv === undefined || rawEnv === null || String(rawEnv).trim() === '') {
    return DEFAULT_RAZORPAY_API_TIMEOUT_MS;
  }
  const parsed = Number(rawEnv);
  if (!Number.isInteger(parsed) || parsed < 50 || parsed > 60000) {
    throw new Error('RAZORPAY_API_TIMEOUT_MS must be an integer between 50 and 60000.');
  }
  return parsed;
}

module.exports = {
  RESERVATION_STATES,
  PAYMENT_STATES,
  PAYMENT_ENVIRONMENTS,
  PAYMENT_ATTEMPT_STATUSES,
  PAYMENT_ATTEMPT_SOURCES,
  WEBHOOK_EVENT_STATUSES,
  MANUAL_RESOLUTION_REASONS,
  MANUAL_RESOLUTION_STATUSES,
  DEFAULT_RESERVATION_TTL_SECONDS,
  MIN_RESERVATION_TTL_SECONDS,
  MAX_RESERVATION_TTL_SECONDS,
  DEFAULT_UNCERTAIN_PROVIDER_GRACE_SECONDS,
  DEFAULT_PROVIDER_ORDER_LEASE_SECONDS,
  DEFAULT_RAZORPAY_API_TIMEOUT_MS,
  RECONCILIATION_ADVISORY_LOCK_KEY,
  DEFAULT_FIXED_SHIPPING_INR,
  DEFAULT_FIXED_SHIPPING_PAISE,
  MIN_ORDER_PAISE,
  DEFAULT_MAX_ORDER_PAISE,
  INDIAN_STATES_AND_UTS,
  getReservationTtlSeconds,
  getFixedShippingConfig,
  getMaxOrderPaise,
  getUncertainProviderGraceSeconds,
  getRazorpayApiTimeoutMs,
};
