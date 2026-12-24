const { isPlainObject, findDisallowedFields } = require('./productValidator');

const MAX_PROFILE_NAME_LENGTH = 255;
const PROFILE_PATCH_ALLOWED_FIELDS = Object.freeze(['firstName', 'lastName']);
const CHANGE_PASSWORD_ALLOWED_FIELDS = Object.freeze(['currentPassword', 'newPassword']);
const RESET_PASSWORD_ALLOWED_FIELDS = Object.freeze(['newPassword']);
const CONTROL_CHAR_REGEX = /[\u0000-\u001F\u007F-\u009F]/;
const BCRYPT_HASH_REGEX = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;
const RESET_TOKEN_HEX_REGEX = /^[a-f0-9]{64}$/i;

function countUnicodeCodePoints(str) {
  return Array.from(str).length;
}

/**
 * Determines whether a user record possesses a usable local bcrypt password hash.
 * Google account linking can change `authProvider` to `'google'` while keeping an
 * existing local password hash, so callers MUST NOT infer eligibility from `authProvider`.
 */
function hasUsablePasswordHash(user) {
  const hash = user?.passwordHash;
  return typeof hash === 'string' && BCRYPT_HASH_REGEX.test(hash);
}

function validateSingleProfileName(rawValue, fieldLabel) {
  if (rawValue === null) {
    return { ok: true, value: null };
  }
  if (typeof rawValue !== 'string') {
    return { ok: false, message: `${fieldLabel} must be a string or null.` };
  }
  if (CONTROL_CHAR_REGEX.test(rawValue)) {
    return { ok: false, message: `${fieldLabel} contains invalid control characters.` };
  }
  const trimmed = rawValue.trim();
  if (trimmed.length === 0) {
    return { ok: true, value: null };
  }
  if (countUnicodeCodePoints(trimmed) > MAX_PROFILE_NAME_LENGTH) {
    return {
      ok: false,
      message: `${fieldLabel} cannot exceed ${MAX_PROFILE_NAME_LENGTH} characters.`,
    };
  }
  return { ok: true, value: trimmed };
}

function validateProfileNamePatch(body) {
  if (!isPlainObject(body)) {
    return { ok: false, message: 'Request body must be a JSON object.' };
  }

  const disallowed = findDisallowedFields(body, PROFILE_PATCH_ALLOWED_FIELDS);
  if (disallowed.length > 0) {
    return {
      ok: false,
      message: `Unsupported or protected fields in profile update: ${disallowed.join(', ')}.`,
    };
  }

  const keys = Object.keys(body);
  if (keys.length === 0) {
    return {
      ok: false,
      message: 'Please provide firstName or lastName to update.',
    };
  }

  const updates = {};
  if (Object.prototype.hasOwnProperty.call(body, 'firstName')) {
    const firstCheck = validateSingleProfileName(body.firstName, 'First name');
    if (!firstCheck.ok) {
      return firstCheck;
    }
    updates.firstName = firstCheck.value;
  }

  if (Object.prototype.hasOwnProperty.call(body, 'lastName')) {
    const lastCheck = validateSingleProfileName(body.lastName, 'Last name');
    if (!lastCheck.ok) {
      return lastCheck;
    }
    updates.lastName = lastCheck.value;
  }

  return { ok: true, value: updates };
}

function validateChangePasswordPayload(body) {
  if (!isPlainObject(body)) {
    return { ok: false, message: 'Request body must be a JSON object.' };
  }

  const disallowed = findDisallowedFields(body, CHANGE_PASSWORD_ALLOWED_FIELDS);
  if (disallowed.length > 0) {
    return {
      ok: false,
      message: `Unsupported fields in password change request: ${disallowed.join(', ')}.`,
    };
  }

  const { currentPassword, newPassword } = body;
  if (typeof currentPassword !== 'string' || currentPassword.length === 0) {
    return { ok: false, message: 'Current password is required.' };
  }
  if (typeof newPassword !== 'string' || newPassword.length === 0) {
    return { ok: false, message: 'New password is required.' };
  }

  return {
    ok: true,
    value: { currentPassword, newPassword },
  };
}

function validateResetPasswordPayload(body) {
  if (!isPlainObject(body)) {
    return { ok: false, message: 'Request body must be a JSON object.' };
  }

  const disallowed = findDisallowedFields(body, RESET_PASSWORD_ALLOWED_FIELDS);
  if (disallowed.length > 0) {
    return {
      ok: false,
      message: `Unsupported fields in password reset request: ${disallowed.join(', ')}.`,
    };
  }

  const { newPassword } = body;
  if (typeof newPassword !== 'string' || newPassword.length === 0) {
    return { ok: false, message: 'New password is required.' };
  }

  return {
    ok: true,
    value: { newPassword },
  };
}

function isValidResetTokenFormat(token) {
  return typeof token === 'string' && RESET_TOKEN_HEX_REGEX.test(token);
}

module.exports = {
  MAX_PROFILE_NAME_LENGTH,
  PROFILE_PATCH_ALLOWED_FIELDS,
  CHANGE_PASSWORD_ALLOWED_FIELDS,
  RESET_PASSWORD_ALLOWED_FIELDS,
  countUnicodeCodePoints,
  hasUsablePasswordHash,
  validateSingleProfileName,
  validateProfileNamePatch,
  validateChangePasswordPayload,
  validateResetPasswordPayload,
  isValidResetTokenFormat,
};
