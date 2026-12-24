const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');

const {
  generateToken,
  extractBearerToken,
  verifyAuthToken,
  isSessionVersionValid,
  isDatabaseUnavailableError,
} = require('../../src/utils/jwt');
const {
  hasUsablePasswordHash,
  validateProfileNamePatch,
  validateChangePasswordPayload,
  validateResetPasswordPayload,
  isValidResetTokenFormat,
} = require('../../src/validators/accountValidator');
const {
  MIN_PASSWORD_CODE_POINTS,
  MAX_PASSWORD_UTF8_BYTES,
  PASSWORD_POLICY_SUMMARY,
  getPasswordCodePointLength,
  getPasswordByteLength,
  validateNewPasswordPolicy,
} = require('../../src/validators/passwordPolicy');
const { COMMON_WEAK_PASSWORDS } = require('../../src/constants/commonPasswords');

describe('Phase 5B.1B Unit Tests: JWT Session Version, Error Classification, Name & Password Policies', () => {
  const originalSecret = process.env.JWT_SECRET;
  const originalExpires = process.env.JWT_EXPIRES_IN;

  afterEach(() => {
    if (originalSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalSecret;

    if (originalExpires === undefined) delete process.env.JWT_EXPIRES_IN;
    else process.env.JWT_EXPIRES_IN = originalExpires;
  });

  it('signs minimal JWT payload including sv while preserving expiry and excluding private fields', () => {
    process.env.JWT_SECRET = 'unit-test-jwt-secret';
    process.env.JWT_EXPIRES_IN = '7d';

    const userId = crypto.randomUUID();
    const token = generateToken({
      id: userId,
      role: 'CUSTOMER',
      emailStatus: 'VERIFIED',
      isApprovedSeller: false,
      sessionVersion: 3,
      email: 'private@example.com',
      passwordHash: '$2b$10$aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      oauthId: 'google-secret-id',
      resetPasswordToken: 'reset-secret',
    });

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    assert.deepEqual(
      Object.keys(decoded).sort(),
      ['emailStatus', 'exp', 'iat', 'id', 'isApprovedSeller', 'role', 'sv']
    );
    assert.equal(decoded.id, userId);
    assert.equal(decoded.role, 'CUSTOMER');
    assert.equal(decoded.emailStatus, 'VERIFIED');
    assert.equal(decoded.isApprovedSeller, false);
    assert.equal(decoded.sv, 3);
    assert.ok(decoded.exp - decoded.iat === 7 * 24 * 60 * 60);

    // Rejects invalid sessionVersion when signing
    assert.throws(
      () => generateToken({ id: userId, role: 'CUSTOMER', emailStatus: 'VERIFIED', sessionVersion: -1 }),
      /Invalid user sessionVersion/i
    );
    assert.throws(
      () => generateToken({ id: userId, role: 'CUSTOMER', emailStatus: 'VERIFIED', sessionVersion: '0' }),
      /Invalid user sessionVersion/i
    );
  });

  it('extracts bearer headers strictly and validates legacy absent vs malformed sv claims', () => {
    process.env.JWT_SECRET = 'unit-test-jwt-secret';
    const userId = crypto.randomUUID();

    assert.deepEqual(extractBearerToken(undefined), { present: false, validFormat: false, token: null });
    assert.equal(extractBearerToken('Basic abc').validFormat, false);
    assert.equal(extractBearerToken('Bearer ').validFormat, false);
    assert.equal(extractBearerToken('Bearer   ').validFormat, false);
    assert.equal(extractBearerToken('Bearer a b').validFormat, false);
    assert.equal(extractBearerToken('Bearer token.part.sig').token, 'token.part.sig');

    // Absent sv claim (legacy token) maps to null and succeeds only at DB version 0
    const legacyToken = jwt.sign(
      { id: userId, role: 'CUSTOMER', emailStatus: 'VERIFIED', isApprovedSeller: false },
      process.env.JWT_SECRET
    );
    const legacyResult = verifyAuthToken(legacyToken);
    assert.equal(legacyResult.ok, true);
    assert.equal(legacyResult.tokenSessionVersion, null);
    assert.deepEqual(isSessionVersionValid(null, 0), { valid: true, invalidDbState: false });
    assert.deepEqual(isSessionVersionValid(null, 1), { valid: false, invalidDbState: false });

    // Malformed explicit sv claims MUST be rejected
    const badSvValues = [null, '0', 1.5, -1, true, false, {}, []];
    for (const badSv of badSvValues) {
      const badToken = jwt.sign(
        { id: userId, role: 'CUSTOMER', emailStatus: 'VERIFIED', isApprovedSeller: false, sv: badSv },
        process.env.JWT_SECRET
      );
      const res = verifyAuthToken(badToken);
      assert.equal(res.ok, false, `Expected sv=${JSON.stringify(badSv)} to fail verification`);
      assert.equal(res.kind, 'invalid_token');
    }

    // Valid matching and mismatched versions
    assert.deepEqual(isSessionVersionValid(2, 2), { valid: true, invalidDbState: false });
    assert.deepEqual(isSessionVersionValid(1, 2), { valid: false, invalidDbState: false });
    assert.deepEqual(isSessionVersionValid(2, 1), { valid: false, invalidDbState: false });
    assert.deepEqual(isSessionVersionValid(0, -1), { valid: false, invalidDbState: true });
    assert.deepEqual(isSessionVersionValid(0, null), { valid: false, invalidDbState: true });

    // Missing JWT_SECRET is classified as server_error (500), never invalid_token (401)
    delete process.env.JWT_SECRET;
    const missingSecretRes = verifyAuthToken(legacyToken);
    assert.equal(missingSecretRes.ok, false);
    assert.equal(missingSecretRes.kind, 'server_error');
  });

  it('classifies transient database outages separately from unexpected errors', () => {
    assert.equal(isDatabaseUnavailableError({ name: 'SequelizeConnectionError' }), true);
    assert.equal(isDatabaseUnavailableError({ name: 'SequelizeConnectionRefusedError' }), true);
    assert.equal(isDatabaseUnavailableError({ name: 'SequelizeConnectionAcquireTimeoutError' }), true);
    assert.equal(isDatabaseUnavailableError({ name: 'SequelizeDatabaseError', parent: { code: '57P03' } }), true);
    assert.equal(isDatabaseUnavailableError({ name: 'SequelizeDatabaseError', original: { code: '08006' } }), true);
    assert.equal(isDatabaseUnavailableError({ code: 'ECONNREFUSED' }), true);
    assert.equal(isDatabaseUnavailableError({ code: 'ETIMEDOUT' }), true);

    assert.equal(isDatabaseUnavailableError(new Error('Unexpected programming failure')), false);
    assert.equal(isDatabaseUnavailableError(new TypeError('Cannot read property x')), false);
    assert.equal(isDatabaseUnavailableError({ name: 'SequelizeDatabaseError', parent: { code: '42P01' } }), false);
    assert.equal(isDatabaseUnavailableError(null), false);
  });

  it('validates usable bcrypt password hashes accurately', () => {
    assert.equal(hasUsablePasswordHash({ passwordHash: '$2b$10$ZQFjM9C4gQPWMtGhxyaj8.KyI42HWomgYeiJJvhZ8wO6phXuOtWIm' }), true);
    assert.equal(hasUsablePasswordHash({ passwordHash: '$2a$10$ZQFjM9C4gQPWMtGhxyaj8.KyI42HWomgYeiJJvhZ8wO6phXuOtWIm' }), true);
    assert.equal(hasUsablePasswordHash({ passwordHash: null }), false);
    assert.equal(hasUsablePasswordHash({ passwordHash: '' }), false);
    assert.equal(hasUsablePasswordHash({ passwordHash: '   ' }), false);
    assert.equal(hasUsablePasswordHash({ passwordHash: 'not-a-bcrypt-hash' }), false);
    assert.equal(hasUsablePasswordHash(null), false);
  });

  it('validates profile name PATCH payloads strictly with Unicode, trimming, clearing, and length bounds', () => {
    // Valid partial, full, Unicode, single name, clearing
    assert.deepEqual(validateProfileNamePatch({ firstName: '  अनीता  ' }), {
      ok: true,
      value: { firstName: 'अनीता' },
    });
    assert.deepEqual(validateProfileNamePatch({ lastName: '   ' }), {
      ok: true,
      value: { lastName: null },
    });
    assert.deepEqual(validateProfileNamePatch({ firstName: '', lastName: null }), {
      ok: true,
      value: { firstName: null, lastName: null },
    });

    // Exactly 255 Unicode code points (including astral-plane emoji) passes; 256 fails
    const exact255 = 'é'.repeat(254) + '🌿';
    assert.equal(Array.from(exact255).length, 255);
    assert.equal(validateProfileNamePatch({ firstName: `  ${exact255}  ` }).ok, true);
    assert.equal(validateProfileNamePatch({ firstName: `${exact255}x` }).ok, false);

    // Reject empty, unknown/protected fields, invalid types, and control characters
    assert.equal(validateProfileNamePatch({}).ok, false);
    assert.equal(validateProfileNamePatch(null).ok, false);
    assert.equal(validateProfileNamePatch([]).ok, false);
    assert.equal(validateProfileNamePatch({ email: 'a@b.com' }).ok, false);
    assert.equal(validateProfileNamePatch({ firstName: 'A', role: 'ADMIN' }).ok, false);
    assert.equal(validateProfileNamePatch({ firstName: 'A', sessionVersion: 0 }).ok, false);
    assert.equal(validateProfileNamePatch({ firstName: 123 }).ok, false);
    assert.equal(validateProfileNamePatch({ lastName: true }).ok, false);
    assert.equal(validateProfileNamePatch({ firstName: 'A\nB' }).ok, false);
    assert.equal(validateProfileNamePatch({ firstName: 'A\x00B' }).ok, false);
    assert.equal(validateProfileNamePatch({ lastName: 'A\x7FB' }).ok, false);
  });

  it('enforces 8-code-point min, 72-UTF-8-byte max, whitespace preservation, multibyte bounds, and offline common-password checks', () => {
    assert.equal(MIN_PASSWORD_CODE_POINTS, 8);
    assert.equal(MAX_PASSWORD_UTF8_BYTES, 72);
    assert.equal(
      PASSWORD_POLICY_SUMMARY,
      'Use at least 8 characters. Try a few unrelated words you can remember.'
    );
    assert.equal(
      new Set(COMMON_WEAK_PASSWORDS).size,
      COMMON_WEAK_PASSWORDS.length,
      'COMMON_WEAK_PASSWORDS must not contain duplicates'
    );

    // Non-common 8-char passwords (lowercase + space, no mandatory symbol/digit/case rules)
    assert.equal(validateNewPasswordPolicy('clay mug').ok, true);
    assert.equal(validateNewPasswordPolicy('short pass').ok, true); // 10 chars
    assert.equal(validateNewPasswordPolicy('warm linen clay bowl').ok, true); // 20 chars
    assert.equal(validateNewPasswordPolicy('a2b3c4d5e6f7g8').ok, true); // 14 chars non-common

    // Leading/trailing spaces are preserved, never trimmed
    const spaced8 = '  clay  ';
    assert.equal(getPasswordCodePointLength(spaced8), 8);
    assert.equal(validateNewPasswordPolicy(spaced8).ok, true);

    // 7 code points rejected (ASCII, Devanagari, emoji)
    assert.equal(validateNewPasswordPolicy('oak mug').code, 'PASSWORD_TOO_SHORT');
    assert.equal(validateNewPasswordPolicy('कखगघङचछ').code, 'PASSWORD_TOO_SHORT');
    assert.equal(validateNewPasswordPolicy('🍵'.repeat(7)).code, 'PASSWORD_TOO_SHORT');

    // Exact 8 multibyte code points accepted (including mixed Unicode)
    assert.equal(validateNewPasswordPolicy('कखगघङचछज').ok, true); // 8 code points, 24 bytes
    assert.equal(validateNewPasswordPolicy('कप चाय☕1').ok, true); // 8 code points, 20 bytes
    assert.equal(validateNewPasswordPolicy('🍵🏺🧵🎨🌿🕯📖🏡').ok, true); // 8 code points, 32 bytes

    // Exact 72 UTF-8 bytes accepted; 73+ rejected without truncation
    const ascii72 = 'zK9!'.repeat(18);
    assert.equal(getPasswordByteLength(ascii72), 72);
    assert.equal(validateNewPasswordPolicy(ascii72).ok, true);
    assert.equal(validateNewPasswordPolicy(`${ascii72}a`).code, 'PASSWORD_TOO_LONG');

    const devanagari24 = 'कखगघ'.repeat(6); // 24 code points, 72 bytes
    assert.equal(getPasswordByteLength(devanagari24), 72);
    assert.equal(validateNewPasswordPolicy(devanagari24).ok, true);
    assert.equal(validateNewPasswordPolicy(`${devanagari24}क`).code, 'PASSWORD_TOO_LONG'); // 75 bytes

    const emoji18 = '🍵🏺'.repeat(9); // 18 code points, 72 bytes
    assert.equal(getPasswordByteLength(emoji18), 72);
    assert.equal(validateNewPasswordPolicy(emoji18).ok, true);
    assert.equal(validateNewPasswordPolicy(`${emoji18}🍵`).code, 'PASSWORD_TOO_LONG'); // 76 bytes

    // Common 8-14 char and 15+ char, repeated, sequential, and email-matching passwords rejected
    for (const weak of [
      'password',
      'password123',
      'qwerty123',
      'letmein1',
      'welcome123',
      'tableware',
      'beddings',
      'handcrafted',
      'coloured',
      'corners1',
      'colouredcorners',
      'password12345678',
      'Correct Horse Battery Staple',
      'coloured corners',
      '123456789012345',
      '987654321098765',
    ]) {
      assert.equal(
        validateNewPasswordPolicy(weak).code,
        'PASSWORD_COMMON',
        `Expected "${weak}" to be rejected as PASSWORD_COMMON`
      );
    }
    assert.equal(validateNewPasswordPolicy('a'.repeat(8)).code, 'PASSWORD_TOO_WEAK');
    assert.equal(validateNewPasswordPolicy('z'.repeat(15)).code, 'PASSWORD_TOO_WEAK');
    assert.equal(validateNewPasswordPolicy('bcdefghi').code, 'PASSWORD_TOO_WEAK');
    assert.equal(validateNewPasswordPolicy('87654321').code, 'PASSWORD_TOO_WEAK');
    assert.equal(validateNewPasswordPolicy('bcdefghijklmnop').code, 'PASSWORD_TOO_WEAK');
    assert.equal(
      validateNewPasswordPolicy('long.customer@example.com', { email: 'long.customer@example.com' }).code,
      'PASSWORD_COMMON'
    );

    // Payload allowlists & reset token format
    assert.equal(validateChangePasswordPayload({ currentPassword: 'old', newPassword: 'new', confirmPassword: 'new' }).ok, false);
    assert.equal(validateChangePasswordPayload({ currentPassword: '', newPassword: 'new' }).ok, false);
    assert.equal(validateResetPasswordPayload({ newPassword: 'new', sessionVersion: 99 }).ok, false);
    assert.equal(isValidResetTokenFormat('a'.repeat(64)), true);
    assert.equal(isValidResetTokenFormat('short'), false);
    assert.equal(isValidResetTokenFormat('z'.repeat(64)), false);
  });
});
