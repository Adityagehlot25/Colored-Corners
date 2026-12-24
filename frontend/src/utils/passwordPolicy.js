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

export const MIN_PASSWORD_CODE_POINTS = 8;
export const MAX_PASSWORD_UTF8_BYTES = 72;

export const PASSWORD_POLICY_SUMMARY = `Use at least ${MIN_PASSWORD_CODE_POINTS} characters. Try a few unrelated words you can remember.`;

export const PASSWORD_OVER_LIMIT_RECOVERY_MESSAGE = `This password exceeds the ${MAX_PASSWORD_UTF8_BYTES}-byte limit. If you used it before, choose Forgot password to set a new one.`;

export const COMMON_WEAK_PASSWORDS = Object.freeze([
  // Common 8-14 character dictionary, keyboard, numeric, and store-name choices
  'password',
  'password1',
  'password12',
  'password123',
  'password1234',
  'password12345',
  'password123456',
  'password!',
  'passw0rd',
  'passw0rd1',
  'passw0rd12',
  'passw0rd123',
  'passw0rd1234',
  'passw0rd12345',
  'p@ssword',
  'p@ssword1',
  'p@ssword123',
  'p@ssw0rd',
  'p@ssw0rd1',
  'p@ssw0rd123',
  'pass1234',
  'pass12345',
  'pass123456',
  '12345678',
  '123456789',
  '1234567890',
  '12345678901',
  '123456789012',
  '1234567890123',
  '12345678901234',
  '01234567',
  '012345678',
  '0123456789',
  '98765432',
  '987654321',
  '9876543210',
  '12341234',
  '1234512345',
  '123123123',
  '1231231231',
  '11111111',
  '00000000',
  'abcdefgh',
  'abcdefghi',
  'abcdefghij',
  'abc12345',
  'abc123456',
  'abcd1234',
  'qwertyui',
  'qwertyuio',
  'qwertyuiop',
  'qwerty12',
  'qwerty123',
  'qwerty1234',
  'qwerty12345',
  'qwerty123456',
  'qwerty1234567',
  'qwerty12345678',
  'qwertyqwerty',
  'asdfghjk',
  'asdfghjkl',
  'asdf1234',
  'zxcvbnm1',
  'zxcvbnm123',
  'zxcv1234',
  '1q2w3e4r',
  '1q2w3e4r5t',
  '1q2w3e4r5t6y',
  '1qaz2wsx',
  '1qaz2wsx3edc',
  'letmein1',
  'letmein12',
  'letmein123',
  'letmein1234',
  'letmein!',
  'welcome1',
  'welcome12',
  'welcome123',
  'welcome1234',
  'welcome!',
  'iloveyou',
  'iloveyou1',
  'iloveyou123',
  'trustno1',
  'princess',
  'princess1',
  'princess123',
  'sunshine',
  'sunshine1',
  'sunshine123',
  'football',
  'football1',
  'football123',
  'dragon12',
  'dragon123',
  'monkey12',
  'monkey123',
  'master12',
  'master123',
  'superman',
  'superman1',
  'superman123',
  'shadow12',
  'shadow123',
  'michael1',
  'baseball',
  'starwars',
  'changeme',
  'changeme1',
  'changeme123',
  'admin123',
  'admin1234',
  'admin12345',
  'admin@123',
  'administrator',
  'mypassword',
  'secret123',
  'mysecret',
  'default1',
  'temp1234',
  'test1234',
  'test12345',
  'testing1',
  'testing123',
  'login123',
  'access123',
  'whatever',
  'freedom1',
  'computer',
  'internet',
  'india123',
  'india@123',
  'charlie1',
  'november',
  'december',
  'september',
  'flower123',
  'summer123',
  'winter123',
  'coloured',
  'coloured1',
  'coloured123',
  'colored1',
  'colored123',
  'colours1',
  'colors12',
  'corners1',
  'corners123',
  'ccorners',
  'ccorners123',
  'colouredcorner',
  'coloredcorner',
  'colouredcorners12',
  'coloredcorners12',
  'handcrafted',
  'handcraft',
  'tableware',
  'tableware1',
  'beddings',
  'beddings1',
  'pouches1',
  'bagsandpouches',
  // Common 15+ character weak passwords and passphrases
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

export function isPasswordOverByteLimit(password) {
  return typeof password === 'string' && getPasswordByteLength(password) > MAX_PASSWORD_UTF8_BYTES;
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
      message: `Use at least ${MIN_PASSWORD_CODE_POINTS} characters. Try a few unrelated words you can remember.`,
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
