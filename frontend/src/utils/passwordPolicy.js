/**
 * Frontend mirror of `backend/src/validators/passwordPolicy.js` and
 * `backend/src/constants/commonPasswords.js` for consistent inline UX guidance.
 *
 * Source & Limitations:
 * - Compact offline weak-password baseline derived from public OWASP/NIST/NCSC examples.
 * - Never submits passwords to third parties and does not replace server-side validation
 *   or a full breached-password database check.
 * - Never apply this minimum-length policy to sign-in or current-password inputs.
 */

export const MIN_PASSWORD_CODE_POINTS = 15;
export const MAX_PASSWORD_UTF8_BYTES = 72;

export const PASSWORD_POLICY_SUMMARY =
  'Use at least 15 characters and no more than 72 UTF-8 bytes. Spaces, paste, password managers, and Unicode are allowed. Avoid common or repeated passwords.';

export const COMMON_WEAK_PASSWORDS = Object.freeze([
  'password1234567',
  'password12345678',
  'password123456789',
  'passwordpassword',
  'passw0rd1234567',
  'passw0rd12345678',
  'passw0rdpassw0rd',
  'p@ssword1234567',
  'p@ssword12345678',
  'p@ssw0rd1234567',
  'p@ssw0rd12345678',
  '123456789012345',
  '1234567890123456',
  '12345678901234567',
  '123456789012345678',
  '012345678901234',
  '0123456789012345',
  '987654321098765',
  '098765432109876',
  '1234567812345678',
  '1234123412341234',
  '123123123123123',
  '123451234512345',
  '111111111111111',
  '000000000000000',
  'abcdefghijklmno',
  'abcdefghijklmnop',
  'abcdefghijklmnopqrstuvwxyz',
  'qwertyuiopasdfg',
  'qwertyuiopasdfgh',
  'qwertyuiopasdfghjkl',
  'qwerty123456789',
  'qwerty1234567890',
  'qwertyqwerty123',
  'qwertyqwertyqwerty',
  'asdfghjklasdfgh',
  'asdfghjklzxcvbn',
  'zxcvbnmasdfghjk',
  '1q2w3e4r5t6y7u8i',
  '1qaz2wsx3edc4rfv',
  'letmein12345678',
  'letmeinletmein1',
  'letmeinletmein12',
  'welcome12345678',
  'welcome123456789',
  'welcomewelcome1',
  'welcometomypassword',
  'iloveyou1234567',
  'iloveyou12345678',
  'iloveyouiloveyou',
  'trustno1trustno1',
  'princess1234567',
  'sunshine1234567',
  'football1234567',
  'dragon123456789',
  'monkey123456789',
  'master123456789',
  'superman1234567',
  'shadow123456789',
  'michael12345678',
  'baseball1234567',
  'starwars1234567',
  'changeme1234567',
  'changeme12345678',
  'changemenow1234',
  'admin1234567890',
  'administrator12',
  'administrator123',
  'correcthorsebatterystaple',
  'thisismypassword',
  'thisisapassword',
  'mysecretpassword',
  'supersecretpassword',
  'forgotmypassword',
  'whatismypassword',
  'idontknowmypassword',
  'nopasswordneeded',
  'defaultpassword',
  'defaultpassword1',
  'temporarypassword',
  'temp12345678901',
  'testpassword123',
  'testing12345678',
  'colouredcorners',
  'colouredcorners1',
  'colouredcorners123',
  'coloredcorners1',
  'coloredcorners123',
  'pleaseletmein12',
  'donotusepassword',
  'openopenopenopen',
]);

const COMMON_WEAK_PASSWORD_SET = new Set(COMMON_WEAK_PASSWORDS);
const textEncoder = new TextEncoder();

export function getPasswordCodePointLength(password) {
  return Array.from(password).length;
}

export function getPasswordByteLength(password) {
  return textEncoder.encode(password).length;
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
    if (lower === email.trim().toLowerCase()) {
      return true;
    }
  }

  return false;
}

export function validateNewPassword(password, { email = null } = {}) {
  if (typeof password !== 'string') {
    return {
      ok: false,
      code: 'PASSWORD_INVALID_TYPE',
      message: 'Password must be a text value.',
    };
  }

  const codePoints = Array.from(password);
  const byteLength = getPasswordByteLength(password);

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
