const { validatePrice } = require('../validators/productValidator');

const RESERVATION_STATES = Object.freeze({
  HELD: 'HELD',
  CONSUMED: 'CONSUMED',
  RELEASED: 'RELEASED',
  EXPIRED: 'EXPIRED',
});

const DEFAULT_RESERVATION_TTL_SECONDS = 900; // 15 minutes
const MIN_RESERVATION_TTL_SECONDS = 1;
const MAX_RESERVATION_TTL_SECONDS = 86400; // 24 hours

const DEFAULT_FIXED_SHIPPING_INR = '50.00';
const DEFAULT_FIXED_SHIPPING_PAISE = 5000;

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

module.exports = {
  RESERVATION_STATES,
  DEFAULT_RESERVATION_TTL_SECONDS,
  MIN_RESERVATION_TTL_SECONDS,
  MAX_RESERVATION_TTL_SECONDS,
  DEFAULT_FIXED_SHIPPING_INR,
  DEFAULT_FIXED_SHIPPING_PAISE,
  getReservationTtlSeconds,
  getFixedShippingConfig,
};
