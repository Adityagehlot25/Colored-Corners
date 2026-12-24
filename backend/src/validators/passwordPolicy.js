const { COMMON_WEAK_PASSWORD_SET } = require('../constants/commonPasswords');

const MIN_PASSWORD_CODE_POINTS = 15;
const MAX_PASSWORD_UTF8_BYTES = 72;

const PASSWORD_POLICY_SUMMARY =
  'Use at least 15 characters and no more than 72 UTF-8 bytes. Spaces, paste, password managers, and Unicode are allowed. Avoid common or repeated passwords.';

function getPasswordCodePointLength(password) {
  return Array.from(password).length;
}

function getPasswordByteLength(password) {
  return Buffer.byteLength(password, 'utf8');
}

function isSingleRepeatedCharacter(codePoints) {
  if (codePoints.length === 0) return false;
  const first = codePoints[0];
  return codePoints.every((cp) => cp === first);
}

function isSimpleSequentialRun(str) {
  if (!/^[a-z0-9]+$/i.test(str)) {
    return false;
  }
  const lower = str.toLowerCase();
  let asc = true;
  let desc = true;
  for (let i = 1; i < lower.length; i += 1) {
    const prev = lower.charCodeAt(i - 1);
    const curr = lower.charCodeAt(i);
    if (curr !== prev + 1) asc = false;
    if (curr !== prev - 1) desc = false;
    if (!asc && !desc) return false;
  }
  return asc || desc;
}

function isObviousCommonPassword(password, email = null) {
  const lower = password.toLowerCase();
  const compact = lower.replace(/[\s._-]+/g, '');

  if (COMMON_WEAK_PASSWORD_SET.has(lower) || COMMON_WEAK_PASSWORD_SET.has(compact)) {
    return true;
  }

  if (typeof email === 'string' && email.trim().length > 0) {
    const normalizedEmail = email.trim().toLowerCase();
    if (lower === normalizedEmail) {
      return true;
    }
  }

  return false;
}

/**
 * Validates new passwords for registration, password change, and password reset.
 * - Never trims or truncates input.
 * - Requires >= 15 Unicode code points and <= 72 UTF-8 bytes (bcrypt safe bound).
 * - Rejects obvious common, repeated-character, or sequential passwords offline.
 * - Must NOT be applied to login or current-password verification.
 */
function validateNewPasswordPolicy(password, { email = null } = {}) {
  if (typeof password !== 'string') {
    return {
      ok: false,
      code: 'PASSWORD_INVALID_TYPE',
      message: 'Password must be a text value.',
    };
  }

  const codePoints = Array.from(password);
  const byteLength = Buffer.byteLength(password, 'utf8');

  if (byteLength > MAX_PASSWORD_UTF8_BYTES) {
    return {
      ok: false,
      code: 'PASSWORD_TOO_LONG',
      message: `Password must not exceed ${MAX_PASSWORD_UTF8_BYTES} UTF-8 bytes. Please shorten it slightly (emoji and some Unicode characters use multiple bytes).`,
    };
  }

  if (codePoints.length < MIN_PASSWORD_CODE_POINTS) {
    return {
      ok: false,
      code: 'PASSWORD_TOO_SHORT',
      message: `Password must be at least ${MIN_PASSWORD_CODE_POINTS} characters long.`,
    };
  }

  if (isSingleRepeatedCharacter(codePoints)) {
    return {
      ok: false,
      code: 'PASSWORD_TOO_WEAK',
      message: 'Please choose a stronger password that is not just a repeated character.',
    };
  }

  if (isSimpleSequentialRun(password)) {
    return {
      ok: false,
      code: 'PASSWORD_TOO_WEAK',
      message: 'Please choose a stronger password that is not a simple sequence.',
    };
  }

  if (isObviousCommonPassword(password, email)) {
    return {
      ok: false,
      code: 'PASSWORD_COMMON',
      message: 'That password is too common or easy to guess. Please choose a more unique passphrase.',
    };
  }

  return { ok: true, codePoints: codePoints.length, byteLength };
}

module.exports = {
  MIN_PASSWORD_CODE_POINTS,
  MAX_PASSWORD_UTF8_BYTES,
  PASSWORD_POLICY_SUMMARY,
  getPasswordCodePointLength,
  getPasswordByteLength,
  validateNewPasswordPolicy,
};
