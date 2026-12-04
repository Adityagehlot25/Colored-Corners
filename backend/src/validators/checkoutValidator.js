const {
  isValidUuid,
  isPlainObject,
  findDisallowedFields,
  pickAllowlistedFields,
} = require('./productValidator');
const { INDIAN_STATES_AND_UTS } = require('../constants/commerceConstants');

const CONTROL_CHAR_REGEX = /[\x00-\x1F\x7F]/;
const IDEMPOTENCY_KEY_REGEX = /^[a-zA-Z0-9._:-]{16,128}$/;
const INDIAN_PHONE_REGEX = /^[6-9]\d{9}$/;
const INDIAN_PIN_REGEX = /^[1-9]\d{5}$/;
const RAZORPAY_ID_REGEX = /^[a-zA-Z0-9_]{4,128}$/;
const HEX_64_REGEX = /^[0-9a-f]{64}$/i;

const CHECKOUT_ALLOWED_FIELDS = Object.freeze([
  'shippingAddress',
  'idempotencyKey',
  'expectedQuote',
]);

const SHIPPING_ADDRESS_ALLOWED_FIELDS = Object.freeze([
  'recipientName',
  'phone',
  'flat',
  'building',
  'line2',
  'pin',
  'city',
  'state',
  'country',
]);

const EXPECTED_QUOTE_ALLOWED_FIELDS = Object.freeze([
  'subtotalPaise',
  'shippingPaise',
  'totalPaise',
  'lines',
]);

const EXPECTED_QUOTE_LINE_ALLOWED_FIELDS = Object.freeze([
  'cartItemId',
  'productId',
  'variantId',
  'quantity',
  'unitPricePaise',
]);

const VERIFY_PAYMENT_ALLOWED_FIELDS = Object.freeze([
  'orderId',
  'rzpOrderId',
  'rzpPaymentId',
  'rzpSig',
]);

const CANONICAL_STATE_MAP = new Map(
  INDIAN_STATES_AND_UTS.map((state) => [state.toLowerCase(), state])
);

function normalizeCollapsedString(raw, { fieldName, minLen = 0, maxLen = 150, required = true } = {}) {
  if (raw === undefined || raw === null) {
    if (!required) return { ok: true, value: '' };
    return { ok: false, message: `${fieldName} is required.` };
  }
  if (typeof raw !== 'string') {
    return { ok: false, message: `${fieldName} must be a string.` };
  }
  if (CONTROL_CHAR_REGEX.test(raw)) {
    return { ok: false, message: `${fieldName} contains invalid control characters.` };
  }

  const normalized = raw.trim().replace(/\s+/g, ' ');
  if (required && normalized.length === 0) {
    return { ok: false, message: `${fieldName} is required.` };
  }
  if (normalized.length < minLen || normalized.length > maxLen) {
    return {
      ok: false,
      message: `${fieldName} must be between ${minLen} and ${maxLen} characters.`,
    };
  }
  return { ok: true, value: normalized };
}

function validateShippingAddress(rawAddress) {
  if (!isPlainObject(rawAddress)) {
    return { ok: false, status: 400, message: 'Shipping address must be a valid object.' };
  }

  const disallowed = findDisallowedFields(rawAddress, SHIPPING_ADDRESS_ALLOWED_FIELDS);
  if (disallowed.length > 0) {
    return {
      ok: false,
      status: 400,
      message: `Unsupported fields in shipping address: ${disallowed.join(', ')}.`,
    };
  }

  const addr = pickAllowlistedFields(rawAddress, SHIPPING_ADDRESS_ALLOWED_FIELDS);

  const nameRes = normalizeCollapsedString(addr.recipientName, {
    fieldName: 'Recipient name',
    minLen: 2,
    maxLen: 100,
    required: true,
  });
  if (!nameRes.ok) return { ok: false, status: 400, message: nameRes.message };

  if (typeof addr.phone !== 'string' || CONTROL_CHAR_REGEX.test(addr.phone)) {
    return { ok: false, status: 400, message: 'Phone number must be a valid 10-digit Indian mobile number.' };
  }
  const phoneNormalized = addr.phone.trim().replace(/\s+/g, '');
  if (!INDIAN_PHONE_REGEX.test(phoneNormalized)) {
    return { ok: false, status: 400, message: 'Phone number must be a valid 10-digit Indian mobile number.' };
  }

  const flatRes = normalizeCollapsedString(addr.flat, {
    fieldName: 'Flat / Floor No.',
    minLen: 1,
    maxLen: 60,
    required: true,
  });
  if (!flatRes.ok) return { ok: false, status: 400, message: flatRes.message };

  const buildingRes = normalizeCollapsedString(addr.building, {
    fieldName: 'Building / Street',
    minLen: 2,
    maxLen: 150,
    required: true,
  });
  if (!buildingRes.ok) return { ok: false, status: 400, message: buildingRes.message };

  const line2Res = normalizeCollapsedString(addr.line2, {
    fieldName: 'Address line 2',
    minLen: 0,
    maxLen: 150,
    required: false,
  });
  if (!line2Res.ok) return { ok: false, status: 400, message: line2Res.message };

  if (typeof addr.pin !== 'string' || CONTROL_CHAR_REGEX.test(addr.pin)) {
    return { ok: false, status: 400, message: 'PIN code must be a valid 6-digit Indian postal code.' };
  }
  const pinNormalized = addr.pin.trim();
  if (!INDIAN_PIN_REGEX.test(pinNormalized)) {
    return { ok: false, status: 400, message: 'PIN code must be a valid 6-digit Indian postal code.' };
  }

  const cityRes = normalizeCollapsedString(addr.city, {
    fieldName: 'City',
    minLen: 2,
    maxLen: 80,
    required: true,
  });
  if (!cityRes.ok) return { ok: false, status: 400, message: cityRes.message };

  const rawStateRes = normalizeCollapsedString(addr.state, {
    fieldName: 'State',
    minLen: 2,
    maxLen: 80,
    required: true,
  });
  if (!rawStateRes.ok) return { ok: false, status: 400, message: rawStateRes.message };
  const canonicalState = CANONICAL_STATE_MAP.get(rawStateRes.value.toLowerCase());
  if (!canonicalState) {
    return { ok: false, status: 400, message: 'Please select a valid Indian state or union territory.' };
  }

  let countryNormalized = 'India';
  if (addr.country !== undefined && addr.country !== null && addr.country !== '') {
    const countryRes = normalizeCollapsedString(addr.country, {
      fieldName: 'Country',
      minLen: 2,
      maxLen: 40,
      required: true,
    });
    if (!countryRes.ok) return { ok: false, status: 400, message: countryRes.message };
    if (countryRes.value.toLowerCase() !== 'india') {
      return { ok: false, status: 400, message: 'Shipping is currently supported within India only.' };
    }
    countryNormalized = 'India';
  }

  return {
    ok: true,
    value: {
      recipientName: nameRes.value,
      phone: phoneNormalized,
      flat: flatRes.value,
      building: buildingRes.value,
      line2: line2Res.value,
      pin: pinNormalized,
      city: cityRes.value,
      state: canonicalState,
      country: countryNormalized,
    },
  };
}

function validateIdempotencyKey(rawKey) {
  if (typeof rawKey !== 'string') {
    return { ok: false, status: 400, message: 'idempotencyKey is required.' };
  }
  const trimmed = rawKey.trim();
  if (!IDEMPOTENCY_KEY_REGEX.test(trimmed)) {
    return {
      ok: false,
      status: 400,
      message: 'idempotencyKey must be 16 to 128 characters using letters, numbers, ".", "_", ":", or "-".',
    };
  }
  return { ok: true, value: trimmed };
}

function validateExpectedQuote(rawQuote) {
  if (rawQuote === undefined || rawQuote === null) {
    return { ok: true, value: null };
  }
  if (!isPlainObject(rawQuote)) {
    return { ok: false, status: 400, message: 'expectedQuote must be an object.' };
  }
  const disallowed = findDisallowedFields(rawQuote, EXPECTED_QUOTE_ALLOWED_FIELDS);
  if (disallowed.length > 0) {
    return {
      ok: false,
      status: 400,
      message: `Unsupported fields in expectedQuote: ${disallowed.join(', ')}.`,
    };
  }
  const q = pickAllowlistedFields(rawQuote, EXPECTED_QUOTE_ALLOWED_FIELDS);

  if (!Number.isSafeInteger(q.subtotalPaise) || q.subtotalPaise < 0) {
    return { ok: false, status: 400, message: 'expectedQuote.subtotalPaise must be a non-negative integer.' };
  }
  if (!Number.isSafeInteger(q.shippingPaise) || q.shippingPaise < 0) {
    return { ok: false, status: 400, message: 'expectedQuote.shippingPaise must be a non-negative integer.' };
  }
  if (!Number.isSafeInteger(q.totalPaise) || q.totalPaise <= 0) {
    return { ok: false, status: 400, message: 'expectedQuote.totalPaise must be a positive integer.' };
  }

  let normalizedLines = null;
  if (q.lines !== undefined) {
    if (!Array.isArray(q.lines) || q.lines.length === 0 || q.lines.length > 200) {
      return { ok: false, status: 400, message: 'expectedQuote.lines must be a non-empty array.' };
    }
    normalizedLines = [];
    for (let i = 0; i < q.lines.length; i += 1) {
      const rawLine = q.lines[i];
      if (!isPlainObject(rawLine)) {
        return { ok: false, status: 400, message: `expectedQuote.lines[${i}] must be an object.` };
      }
      const lineDisallowed = findDisallowedFields(rawLine, EXPECTED_QUOTE_LINE_ALLOWED_FIELDS);
      if (lineDisallowed.length > 0) {
        return {
          ok: false,
          status: 400,
          message: `Unsupported fields in expectedQuote.lines[${i}]: ${lineDisallowed.join(', ')}.`,
        };
      }
      const line = pickAllowlistedFields(rawLine, EXPECTED_QUOTE_LINE_ALLOWED_FIELDS);
      if (line.cartItemId !== undefined && line.cartItemId !== null && !isValidUuid(line.cartItemId)) {
        return { ok: false, status: 400, message: `expectedQuote.lines[${i}].cartItemId is invalid.` };
      }
      if (!isValidUuid(line.productId)) {
        return { ok: false, status: 400, message: `expectedQuote.lines[${i}].productId is invalid.` };
      }
      if (line.variantId !== undefined && line.variantId !== null && !isValidUuid(line.variantId)) {
        return { ok: false, status: 400, message: `expectedQuote.lines[${i}].variantId is invalid.` };
      }
      if (!Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > 1000) {
        return { ok: false, status: 400, message: `expectedQuote.lines[${i}].quantity is invalid.` };
      }
      if (!Number.isSafeInteger(line.unitPricePaise) || line.unitPricePaise <= 0) {
        return { ok: false, status: 400, message: `expectedQuote.lines[${i}].unitPricePaise is invalid.` };
      }
      normalizedLines.push({
        cartItemId: line.cartItemId ?? null,
        productId: line.productId,
        variantId: line.variantId ?? null,
        quantity: line.quantity,
        unitPricePaise: line.unitPricePaise,
      });
    }
  }

  return {
    ok: true,
    value: {
      subtotalPaise: q.subtotalPaise,
      shippingPaise: q.shippingPaise,
      totalPaise: q.totalPaise,
      lines: normalizedLines,
    },
  };
}

function validateCheckoutPayload(rawBody) {
  if (!isPlainObject(rawBody)) {
    return { ok: false, status: 400, message: 'Checkout request body must be a JSON object.' };
  }

  const disallowed = findDisallowedFields(rawBody, CHECKOUT_ALLOWED_FIELDS);
  if (disallowed.length > 0) {
    return {
      ok: false,
      status: 400,
      message: `Unsupported or untrusted fields in checkout request: ${disallowed.join(', ')}.`,
    };
  }

  const body = pickAllowlistedFields(rawBody, CHECKOUT_ALLOWED_FIELDS);

  const addressRes = validateShippingAddress(body.shippingAddress);
  if (!addressRes.ok) return addressRes;

  const keyRes = validateIdempotencyKey(body.idempotencyKey);
  if (!keyRes.ok) return keyRes;

  const quoteRes = validateExpectedQuote(body.expectedQuote);
  if (!quoteRes.ok) return quoteRes;

  return {
    ok: true,
    value: {
      shippingAddress: addressRes.value,
      idempotencyKey: keyRes.value,
      expectedQuote: quoteRes.value,
    },
  };
}

function validateVerifyPaymentPayload(rawBody) {
  if (!isPlainObject(rawBody)) {
    return { ok: false, status: 400, message: 'Payment verification payload must be a JSON object.' };
  }

  const disallowed = findDisallowedFields(rawBody, VERIFY_PAYMENT_ALLOWED_FIELDS);
  if (disallowed.length > 0) {
    return {
      ok: false,
      status: 400,
      message: `Unsupported fields in payment verification payload: ${disallowed.join(', ')}.`,
    };
  }

  const body = pickAllowlistedFields(rawBody, VERIFY_PAYMENT_ALLOWED_FIELDS);
  const { orderId, rzpOrderId, rzpPaymentId, rzpSig } = body;

  if (!orderId || !rzpOrderId || !rzpPaymentId || !rzpSig) {
    return { ok: false, status: 400, message: 'Missing required payment verification parameters.' };
  }

  if (!isValidUuid(orderId)) {
    return { ok: false, status: 400, message: 'Invalid orderId format.' };
  }
  if (typeof rzpOrderId !== 'string' || !RAZORPAY_ID_REGEX.test(rzpOrderId.trim())) {
    return { ok: false, status: 400, message: 'Invalid rzpOrderId format.' };
  }
  if (typeof rzpPaymentId !== 'string' || !RAZORPAY_ID_REGEX.test(rzpPaymentId.trim())) {
    return { ok: false, status: 400, message: 'Invalid rzpPaymentId format.' };
  }
  if (typeof rzpSig !== 'string' || !HEX_64_REGEX.test(rzpSig.trim())) {
    return { ok: false, status: 400, message: 'Invalid payment signature format.' };
  }

  return {
    ok: true,
    value: {
      orderId,
      rzpOrderId: rzpOrderId.trim(),
      rzpPaymentId: rzpPaymentId.trim(),
      rzpSig: rzpSig.trim().toLowerCase(),
    },
  };
}

module.exports = {
  CHECKOUT_ALLOWED_FIELDS,
  SHIPPING_ADDRESS_ALLOWED_FIELDS,
  VERIFY_PAYMENT_ALLOWED_FIELDS,
  validateShippingAddress,
  validateIdempotencyKey,
  validateExpectedQuote,
  validateCheckoutPayload,
  validateVerifyPaymentPayload,
};
