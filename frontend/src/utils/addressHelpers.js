import {
  sanitizeShippingAddressInput,
  validateShippingAddressForm,
} from './cartHelpers.js';

export const MAX_SAVED_ADDRESSES = 10;
export const MAX_CUSTOM_LABEL_LENGTH = 40;

export const ADDRESS_LABEL_TYPES = Object.freeze(['HOME', 'WORK', 'OTHER']);

export const ADDRESS_LABEL_OPTIONS = Object.freeze([
  { value: 'HOME', label: 'Home' },
  { value: 'WORK', label: 'Work' },
  { value: 'OTHER', label: 'Other' },
]);

export const EMPTY_SHIPPING_ADDRESS = Object.freeze({
  recipientName: '',
  phone: '',
  flat: '',
  building: '',
  line2: '',
  pin: '',
  city: '',
  state: '',
});

function hasControlCharacters(str) {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      return true;
    }
  }
  return false;
}

export function normalizeShippingFieldsForForm(rawAddress) {
  if (!rawAddress || typeof rawAddress !== 'object') {
    return { ...EMPTY_SHIPPING_ADDRESS };
  }
  return {
    recipientName: typeof rawAddress.recipientName === 'string' ? rawAddress.recipientName : '',
    phone: typeof rawAddress.phone === 'string' ? rawAddress.phone : '',
    flat: typeof rawAddress.flat === 'string' ? rawAddress.flat : '',
    building: typeof rawAddress.building === 'string' ? rawAddress.building : '',
    line2: typeof rawAddress.line2 === 'string' ? rawAddress.line2 : '',
    pin: typeof rawAddress.pin === 'string' ? rawAddress.pin : '',
    city: typeof rawAddress.city === 'string' ? rawAddress.city : '',
    state: typeof rawAddress.state === 'string' ? rawAddress.state : '',
  };
}

export function formatAddressLabel(entry) {
  if (!entry || typeof entry !== 'object') return 'Other';
  if (
    entry.labelType === 'OTHER' &&
    typeof entry.customLabel === 'string' &&
    entry.customLabel.trim().length > 0
  ) {
    return entry.customLabel.trim();
  }
  if (entry.labelType === 'HOME') return 'Home';
  if (entry.labelType === 'WORK') return 'Work';
  return 'Other';
}

export function formatFullAddressLines(shippingAddress) {
  if (!shippingAddress || typeof shippingAddress !== 'object') {
    return { streetLine: '', localityLine: '', fullText: '' };
  }
  const flat = typeof shippingAddress.flat === 'string' ? shippingAddress.flat.trim() : '';
  const building = typeof shippingAddress.building === 'string' ? shippingAddress.building.trim() : '';
  const line2 = typeof shippingAddress.line2 === 'string' ? shippingAddress.line2.trim() : '';
  const city = typeof shippingAddress.city === 'string' ? shippingAddress.city.trim() : '';
  const state = typeof shippingAddress.state === 'string' ? shippingAddress.state.trim() : '';
  const pin = typeof shippingAddress.pin === 'string' ? shippingAddress.pin.trim() : '';

  const streetParts = [flat, building].filter(Boolean);
  const streetLine = streetParts.join(', ');
  const regionParts = [city, state].filter(Boolean).join(', ');
  const localityLine = regionParts ? (pin ? `${regionParts} - ${pin}` : regionParts) : pin;
  const fullText = [streetLine, line2, localityLine].filter(Boolean).join(', ');

  return {
    streetLine,
    line2,
    localityLine,
    fullText,
  };
}

export function validateAddressLabelFields({ labelType, customLabel }) {
  const errors = {};
  if (!ADDRESS_LABEL_TYPES.includes(labelType)) {
    errors.labelType = 'Choose Home, Work, or Other.';
    return { isValid: false, errors, labelType: 'HOME', customLabel: null };
  }

  let normalizedCustom = null;
  if (labelType === 'OTHER') {
    if (customLabel !== undefined && customLabel !== null && customLabel !== '') {
      if (typeof customLabel !== 'string' || hasControlCharacters(customLabel)) {
        errors.customLabel = 'Custom label contains invalid characters.';
      } else {
        const collapsed = customLabel.trim().replace(/\s+/g, ' ');
        if (Array.from(collapsed).length > MAX_CUSTOM_LABEL_LENGTH) {
          errors.customLabel = `Custom label must be ${MAX_CUSTOM_LABEL_LENGTH} characters or fewer.`;
        } else if (collapsed.length > 0) {
          normalizedCustom = collapsed;
        }
      }
    }
  }

  return {
    isValid: Object.keys(errors).length === 0,
    errors,
    labelType,
    customLabel: labelType === 'OTHER' ? normalizedCustom : null,
  };
}

export function buildSaveAddressPayload({
  shippingAddress,
  labelType,
  customLabel,
  isDefault,
  expectedVersion,
  isUpdate = false,
}) {
  const shippingCheck = validateShippingAddressForm(shippingAddress);
  const labelCheck = validateAddressLabelFields({ labelType, customLabel });

  const errors = {
    ...shippingCheck.errors,
    ...labelCheck.errors,
  };

  if (Object.keys(errors).length > 0) {
    return {
      isValid: false,
      errors,
      payload: null,
      sanitizedShipping: shippingCheck.sanitized,
    };
  }

  const payload = {
    labelType: labelCheck.labelType,
    customLabel: labelCheck.customLabel,
    shippingAddress: shippingCheck.sanitized,
  };

  if (isUpdate) {
    if (Number.isSafeInteger(expectedVersion) && expectedVersion >= 1) {
      payload.expectedVersion = expectedVersion;
    }
    if (isDefault === true) {
      payload.isDefault = true;
    }
  } else if (typeof isDefault === 'boolean') {
    payload.isDefault = isDefault;
  }

  return {
    isValid: true,
    errors: {},
    payload,
    sanitizedShipping: shippingCheck.sanitized,
  };
}

export function areShippingAddressesEqual(a, b) {
  const left = sanitizeShippingAddressInput(a || {});
  const right = sanitizeShippingAddressInput(b || {});
  return (
    left.recipientName === right.recipientName &&
    left.phone === right.phone &&
    left.flat === right.flat &&
    left.building === right.building &&
    left.line2 === right.line2 &&
    left.pin === right.pin &&
    left.city === right.city &&
    left.state === right.state &&
    left.country === right.country
  );
}

export function sortSavedAddresses(list) {
  if (!Array.isArray(list)) return [];
  return [...list].sort((a, b) => {
    const defDiff = Number(Boolean(b?.isDefault)) - Number(Boolean(a?.isDefault));
    if (defDiff !== 0) return defDiff;
    const timeA = a?.createdAt ? new Date(a.createdAt).getTime() : 0;
    const timeB = b?.createdAt ? new Date(b.createdAt).getTime() : 0;
    if (timeB !== timeA) return timeB - timeA;
    return String(b?.id || '').localeCompare(String(a?.id || ''));
  });
}

export function pickPredictedDefaultAfterDelete(list, deletingId) {
  const remaining = sortSavedAddresses(
    (Array.isArray(list) ? list : []).filter((entry) => entry && entry.id !== deletingId)
  );
  if (remaining.length === 0) return null;
  // Sort remaining strictly by newest createdAt DESC, id DESC to match backend default promotion
  return [...remaining].sort((a, b) => {
    const timeA = a?.createdAt ? new Date(a.createdAt).getTime() : 0;
    const timeB = b?.createdAt ? new Date(b.createdAt).getTime() : 0;
    if (timeB !== timeA) return timeB - timeA;
    return String(b?.id || '').localeCompare(String(a?.id || ''));
  })[0];
}

/**
 * Derives the visible saved-address cards for the checkout selector strictly
 * from the current sorted saved list (never appending stale or deleted records).
 * Confirmed one-time addresses remain separate and do not count toward maxCollapsed.
 */
export function getVisibleCheckoutAddresses({
  savedAddresses = [],
  selectedSource = 'none',
  selectedAddressId = null,
  showAllSaved = false,
  maxCollapsed = 3,
}) {
  const list = Array.isArray(savedAddresses) ? savedAddresses.filter(Boolean) : [];
  const total = list.length;
  const limit = Number.isInteger(maxCollapsed) && maxCollapsed >= 1 ? maxCollapsed : 3;
  const hasOverflow = total > limit;

  if (!hasOverflow) {
    return {
      visibleSaved: list,
      hiddenCount: 0,
      showToggle: false,
      isExpanded: false,
    };
  }

  if (showAllSaved) {
    return {
      visibleSaved: list,
      hiddenCount: 0,
      showToggle: true,
      isExpanded: true,
    };
  }

  const base = list.slice(0, limit);
  const selectedRecord =
    selectedSource === 'saved' && selectedAddressId
      ? list.find((entry) => entry.id === selectedAddressId) || null
      : null;

  const visibleSaved =
    selectedRecord && !base.some((entry) => entry.id === selectedRecord.id)
      ? [...list.slice(0, Math.max(0, limit - 1)), selectedRecord]
      : base;

  const hiddenCount = Math.max(0, total - visibleSaved.length);

  return {
    visibleSaved,
    hiddenCount,
    showToggle: hiddenCount > 0,
    isExpanded: false,
  };
}
