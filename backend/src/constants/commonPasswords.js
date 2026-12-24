/**
 * Offline baseline list of common/obvious weak passwords and passphrases (15+ characters
 * or normalized roots that commonly appear padded/repeated in credential-stuffing lists).
 *
 * Source & Maintenance Notes:
 * - Curated locally from well-known public weak-password and passphrase examples
 *   (OWASP ASVS / NIST SP 800-63B guidance, NCSC top breached patterns, and classic
 *   public keyboard/dictionary examples such as "correcthorsebatterystaple").
 * - Keep mirrored in `frontend/src/utils/passwordPolicy.js` for consistent inline UX.
 *
 * Limitations:
 * - This compact offline list is a zero-dependency, privacy-preserving baseline that never
 *   transmits user passwords to third parties. It is NOT a comprehensive breached-password
 *   corpus (such as full Have I Been Pwned k-anonymity lookups) and cannot detect every
 *   publicly compromised password.
 */

const COMMON_WEAK_PASSWORDS = Object.freeze([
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

module.exports = {
  COMMON_WEAK_PASSWORDS,
  COMMON_WEAK_PASSWORD_SET,
};
