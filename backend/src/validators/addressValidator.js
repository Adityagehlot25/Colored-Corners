const {
  isPlainObject,
  findDisallowedFields,
  pickAllowlistedFields,
} = require('./productValidator');
const { validateShippingAddress } = require('./checkoutValidator');
const {
  ADDRESS_LABEL_TYPES,
  MAX_CUSTOM_LABEL_LENGTH,
} = require('../constants/addressConstants');

const CONTROL_CHAR_REGEX = /[\u0000-\u001F\u007F-\u009F]/;

const CREATE_ADDRESS_ALLOWED_FIELDS = Object.freeze([
  'labelType',
  'customLabel',
  'isDefault',
  'shippingAddress',
]);

const UPDATE_ADDRESS_ALLOWED_FIELDS = Object.freeze([
  'labelType',
  'customLabel',
  'isDefault',
  'shippingAddress',
  'expectedVersion',
]);

function countCodePoints(str) {
  return Array.from(str).length;
}

function validateLabelType(rawLabelType) {
  if (typeof rawLabelType !== 'string' || CONTROL_CHAR_REGEX.test(rawLabelType)) {
    return { ok: false, status: 400, message: 'Address label must be Home, Work, or Other.' };
  }
  const value = rawLabelType.trim();
  if (!ADDRESS_LABEL_TYPES.includes(value)) {
    return { ok: false, status: 400, message: 'Address label must be HOME, WORK, or OTHER.' };
  }
  return { ok: true, value };
}

function validateCustomLabel(rawCustomLabel, labelType) {
  if (rawCustomLabel === undefined || rawCustomLabel === null) {
    return { ok: true, value: null };
  }
  if (typeof rawCustomLabel !== 'string') {
    return { ok: false, status: 400, message: 'Custom label must be a string.' };
  }
  if (CONTROL_CHAR_REGEX.test(rawCustomLabel)) {
    return { ok: false, status: 400, message: 'Custom label contains invalid control characters.' };
  }

  const normalized = rawCustomLabel.trim().replace(/\s+/g, ' ');
  if (normalized.length === 0) {
    return { ok: true, value: null };
  }

  if (labelType !== 'OTHER') {
    return {
      ok: false,
      status: 400,
      message: 'Custom label is only supported when label type is OTHER.',
    };
  }

  if (countCodePoints(normalized) > MAX_CUSTOM_LABEL_LENGTH) {
    return {
      ok: false,
      status: 400,
      message: `Custom label must be ${MAX_CUSTOM_LABEL_LENGTH} characters or fewer.`,
    };
  }

  return { ok: true, value: normalized };
}

function validateExpectedVersion(rawVersion, { allowStringDigits = false } = {}) {
  if (rawVersion === undefined || rawVersion === null || rawVersion === '') {
    return { ok: true, provided: false, value: undefined };
  }
  if (allowStringDigits && typeof rawVersion === 'string') {
    if (!/^[1-9]\d*$/.test(rawVersion.trim())) {
      return { ok: false, status: 400, message: 'expectedVersion must be a positive integer.' };
    }
    const parsed = Number(rawVersion.trim());
    if (!Number.isSafeInteger(parsed) || parsed < 1) {
      return { ok: false, status: 400, message: 'expectedVersion must be a positive integer.' };
    }
    return { ok: true, provided: true, value: parsed };
  }
  if (!Number.isSafeInteger(rawVersion) || rawVersion < 1) {
    return { ok: false, status: 400, message: 'expectedVersion must be a positive integer.' };
  }
  return { ok: true, provided: true, value: rawVersion };
}

function validateCreateAddressPayload(rawBody) {
  if (!isPlainObject(rawBody)) {
    return { ok: false, status: 400, message: 'Request body must be a JSON object.' };
  }

  const disallowed = findDisallowedFields(rawBody, CREATE_ADDRESS_ALLOWED_FIELDS);
  if (disallowed.length > 0) {
    return {
      ok: false,
      status: 400,
      message: `Unsupported or protected fields in address request: ${disallowed.join(', ')}.`,
    };
  }

  const body = pickAllowlistedFields(rawBody, CREATE_ADDRESS_ALLOWED_FIELDS);

  const labelCheck = validateLabelType(body.labelType);
  if (!labelCheck.ok) return labelCheck;

  const customLabelCheck = validateCustomLabel(body.customLabel, labelCheck.value);
  if (!customLabelCheck.ok) return customLabelCheck;

  let isDefault = false;
  if (body.isDefault !== undefined) {
    if (typeof body.isDefault !== 'boolean') {
      return { ok: false, status: 400, message: 'isDefault must be a boolean.' };
    }
    isDefault = body.isDefault;
  }

  const shippingCheck = validateShippingAddress(body.shippingAddress);
  if (!shippingCheck.ok) return shippingCheck;

  return {
    ok: true,
    value: {
      labelType: labelCheck.value,
      customLabel: customLabelCheck.value,
      isDefault,
      shippingAddress: shippingCheck.value,
    },
  };
}

function validateUpdateAddressPayload(rawBody) {
  if (!isPlainObject(rawBody)) {
    return { ok: false, status: 400, message: 'Request body must be a JSON object.' };
  }

  const disallowed = findDisallowedFields(rawBody, UPDATE_ADDRESS_ALLOWED_FIELDS);
  if (disallowed.length > 0) {
    return {
      ok: false,
      status: 400,
      message: `Unsupported or protected fields in address update: ${disallowed.join(', ')}.`,
    };
  }

  const body = pickAllowlistedFields(rawBody, UPDATE_ADDRESS_ALLOWED_FIELDS);

  const versionCheck = validateExpectedVersion(body.expectedVersion);
  if (!versionCheck.ok) return versionCheck;

  const hasLabelType = Object.prototype.hasOwnProperty.call(rawBody, 'labelType');
  const hasCustomLabel = Object.prototype.hasOwnProperty.call(rawBody, 'customLabel');
  const hasShippingAddress = Object.prototype.hasOwnProperty.call(rawBody, 'shippingAddress');
  const hasIsDefault = Object.prototype.hasOwnProperty.call(rawBody, 'isDefault');

  if (!hasLabelType && !hasCustomLabel && !hasShippingAddress && !hasIsDefault) {
    return { ok: false, status: 400, message: 'No address fields provided to update.' };
  }

  const value = {
    hasLabelType,
    hasCustomLabel,
    hasShippingAddress,
    hasIsDefault,
    expectedVersion: versionCheck.value,
  };

  if (hasLabelType) {
    const labelCheck = validateLabelType(body.labelType);
    if (!labelCheck.ok) return labelCheck;
    value.labelType = labelCheck.value;
  }

  if (hasCustomLabel) {
    if (body.customLabel === null || body.customLabel === '') {
      value.customLabel = null;
    } else if (typeof body.customLabel !== 'string' || CONTROL_CHAR_REGEX.test(body.customLabel)) {
      return {
        ok: false,
        status: 400,
        message: 'Custom label contains invalid characters or type.',
      };
    } else {
      const normalized = body.customLabel.trim().replace(/\s+/g, ' ');
      if (normalized.length === 0) {
        value.customLabel = null;
      } else if (hasLabelType && value.labelType !== 'OTHER') {
        return {
          ok: false,
          status: 400,
          message: 'Custom label is only supported when label type is OTHER.',
        };
      } else if (countCodePoints(normalized) > MAX_CUSTOM_LABEL_LENGTH) {
        return {
          ok: false,
          status: 400,
          message: `Custom label must be ${MAX_CUSTOM_LABEL_LENGTH} characters or fewer.`,
        };
      } else {
        value.customLabel = normalized;
      }
    }
  }

  if (hasShippingAddress) {
    const shippingCheck = validateShippingAddress(body.shippingAddress);
    if (!shippingCheck.ok) return shippingCheck;
    value.shippingAddress = shippingCheck.value;
  }

  if (hasIsDefault) {
    if (typeof body.isDefault !== 'boolean') {
      return { ok: false, status: 400, message: 'isDefault must be a boolean.' };
    }
    if (body.isDefault === false) {
      return {
        ok: false,
        status: 400,
        message: 'Select another address as default to replace the current default.',
      };
    }
    value.isDefault = true;
  }

  return { ok: true, value };
}

module.exports = {
  CREATE_ADDRESS_ALLOWED_FIELDS,
  UPDATE_ADDRESS_ALLOWED_FIELDS,
  validateCustomLabel,
  validateExpectedVersion,
  validateCreateAddressPayload,
  validateUpdateAddressPayload,
};
