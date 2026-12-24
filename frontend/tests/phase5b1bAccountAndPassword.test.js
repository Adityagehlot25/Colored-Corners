import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

import {
  buildProfileNamePatch,
  validateProfileNameField,
} from '../src/utils/accountProfile.js';
import { classifyAccountApiError } from '../src/utils/accountApi.js';
import {
  COMMON_WEAK_PASSWORDS,
  MIN_PASSWORD_CODE_POINTS,
  MAX_PASSWORD_UTF8_BYTES,
  PASSWORD_POLICY_SUMMARY,
  PASSWORD_OVER_LIMIT_RECOVERY_MESSAGE,
  getPasswordByteLength,
  getPasswordCodePointLength,
  isPasswordOverByteLimit,
  validateNewPassword,
} from '../src/utils/passwordPolicy.js';
import {
  SESSION_EXPIRED_MESSAGE,
  captureAuthRequestContext,
  clearLocalSession,
  getSafeErrorLogInfo,
  getSessionExpiredNotice,
  handleProtectedUnauthorized,
  isAuthContextCurrent,
  isProtectedAppRequestUrl,
  notifyExternalTokenChange,
  resetSessionManagerForTests,
  setLocalSessionToken,
  subscribeSessionChanges,
} from '../src/utils/sessionManager.js';

const require = createRequire(import.meta.url);
const { COMMON_WEAK_PASSWORDS: BACKEND_COMMON_WEAK_PASSWORDS } = require('../../backend/src/constants/commonPasswords.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const profileSrc = fs.readFileSync(path.resolve(__dirname, '../src/pages/Profile.jsx'), 'utf8');
const signUpSrc = fs.readFileSync(path.resolve(__dirname, '../src/pages/SignUp.jsx'), 'utf8');
const resetSrc = fs.readFileSync(path.resolve(__dirname, '../src/pages/ResetPassword.jsx'), 'utf8');
const forgotSrc = fs.readFileSync(path.resolve(__dirname, '../src/pages/ForgotPassword.jsx'), 'utf8');
const signInSrc = fs.readFileSync(path.resolve(__dirname, '../src/pages/SignIn.jsx'), 'utf8');
const passwordFieldSrc = fs.readFileSync(path.resolve(__dirname, '../src/components/common/PasswordField.jsx'), 'utf8');
const cartSidebarSrc = fs.readFileSync(path.resolve(__dirname, '../src/components/CartSidebar.jsx'), 'utf8');
const orderHistorySrc = fs.readFileSync(path.resolve(__dirname, '../src/pages/OrderHistory.jsx'), 'utf8');
const navbarSrc = fs.readFileSync(path.resolve(__dirname, '../src/components/Navbar.jsx'), 'utf8');

describe('Phase 5B.1B Frontend: Profile Name Editing, Password Policy & Auth UI Contracts', () => {
  it('validates and builds minimal profile name PATCH payloads with Unicode and clearing', () => {
    assert.deepEqual(validateProfileNameField('  अनीता  ', 'First name'), {
      ok: true,
      value: 'अनीता',
    });
    assert.deepEqual(validateProfileNameField('   ', 'Last name'), {
      ok: true,
      value: null,
    });
    assert.equal(validateProfileNameField('Bad\nName', 'First name').ok, false);
    assert.equal(validateProfileNameField('a'.repeat(256), 'First name').ok, false);
    assert.equal(validateProfileNameField('🌿'.repeat(255), 'First name').ok, true);

    const noChange = buildProfileNamePatch({
      originalUser: { firstName: 'Ananya', lastName: 'Rao' },
      firstNameInput: '  Ananya ',
      lastNameInput: 'Rao',
    });
    assert.equal(noChange.ok, true);
    assert.equal(noChange.changed, false);
    assert.deepEqual(noChange.payload, {});

    const partial = buildProfileNamePatch({
      originalUser: { firstName: 'Ananya', lastName: 'Rao' },
      firstNameInput: 'Ananya',
      lastNameInput: '',
    });
    assert.equal(partial.ok, true);
    assert.equal(partial.changed, true);
    assert.deepEqual(partial.payload, { lastName: null });
  });

  it('keeps frontend and backend password policies and offline common lists in exact parity', () => {
    assert.equal(MIN_PASSWORD_CODE_POINTS, 8);
    assert.equal(MAX_PASSWORD_UTF8_BYTES, 72);
    assert.equal(
      PASSWORD_POLICY_SUMMARY,
      'Use at least 8 characters. Try a few unrelated words you can remember.'
    );
    assert.equal(
      PASSWORD_OVER_LIMIT_RECOVERY_MESSAGE,
      'This password exceeds the 72-byte limit. If you used it before, choose Forgot password to set a new one.'
    );
    assert.deepEqual([...COMMON_WEAK_PASSWORDS], [...BACKEND_COMMON_WEAK_PASSWORDS]);
    assert.equal(new Set(COMMON_WEAK_PASSWORDS).size, COMMON_WEAK_PASSWORDS.length);

    assert.equal(getPasswordCodePointLength('🍵'.repeat(8)), 8);
    assert.equal(getPasswordByteLength('🍵'.repeat(18)), 72);
    assert.equal(validateNewPassword('oak mug').code, 'PASSWORD_TOO_SHORT'); // 7 chars
    assert.equal(validateNewPassword('clay mug').ok, true); // 8 chars non-common
    assert.equal(validateNewPassword('short pass').ok, true); // 10 chars non-common
    assert.equal(validateNewPassword('a2b3c4d5e6f7g8').ok, true); // 14 chars non-common
    assert.equal(validateNewPassword('warm clay linen bowl').ok, true); // 20 chars
    assert.equal(validateNewPassword('कप चाय☕1').ok, true); // 8 mixed Unicode code points
    assert.equal(validateNewPassword('कखगघ'.repeat(6)).ok, true); // 24 code points, 72 UTF-8 bytes
    assert.equal(validateNewPassword(`${'कखगघ'.repeat(6)}क`).code, 'PASSWORD_TOO_LONG'); // 75 UTF-8 bytes

    assert.equal(isPasswordOverByteLimit('a'.repeat(72)), false);
    assert.equal(isPasswordOverByteLimit('a'.repeat(73)), true);
    assert.equal(isPasswordOverByteLimit('कखगघ'.repeat(6)), false);
    assert.equal(isPasswordOverByteLimit(`${'कखगघ'.repeat(6)}क`), true);

    assert.equal(validateNewPassword('password').code, 'PASSWORD_COMMON');
    assert.equal(validateNewPassword('tableware').code, 'PASSWORD_COMMON');
    assert.equal(validateNewPassword('colouredcorners').code, 'PASSWORD_COMMON');
    assert.equal(validateNewPassword('Correct Horse Battery Staple').code, 'PASSWORD_COMMON');
    assert.equal(validateNewPassword('a'.repeat(8)).code, 'PASSWORD_TOO_WEAK');
    assert.equal(validateNewPassword('123456789012345').code, 'PASSWORD_COMMON');
    assert.equal(validateNewPassword('bcdefghijklmnop').code, 'PASSWORD_TOO_WEAK');
  });

  it('classifies validation, rate-limit, forbidden, auth, network, and server errors distinctly', () => {
    assert.equal(
      classifyAccountApiError({ response: { status: 400, data: { code: 'INVALID_CURRENT_PASSWORD', message: 'Wrong' } } }).kind,
      'validation'
    );
    assert.equal(
      classifyAccountApiError({ response: { status: 429, data: { message: 'Slow down' } } }).kind,
      'rate_limited'
    );
    assert.equal(
      classifyAccountApiError({ response: { status: 403, data: { message: 'Denied' } } }).kind,
      'forbidden'
    );
    assert.equal(
      classifyAccountApiError({ response: { status: 401, data: { message: 'Expired' } } }).kind,
      'unauthenticated'
    );
    assert.equal(
      classifyAccountApiError({ response: { status: 503, data: { message: 'Unavailable' } } }).kind,
      'server'
    );
  });

  it('wires accessible profile editing, password controls, Google-only messaging, and safe session behavior', () => {
    assert.match(profileSrc, /You sign in with Google/);
    assert.match(profileSrc, /updateAuthenticatedUserProfile/);
    assert.match(profileSrc, /changeAuthenticatedUserPassword/);
    assert.match(profileSrc, /autoComplete="current-password"/);
    assert.match(profileSrc, /autoComplete="new-password"/);
    assert.match(profileSrc, /autoComplete="given-name"/);
    assert.match(profileSrc, /autoComplete="family-name"/);
    assert.equal(profileSrc.includes('clearCart('), false);
    assert.equal(profileSrc.includes('console.log('), false);

    assert.match(passwordFieldSrc, /aria-pressed=\{visible\}/);
    assert.match(passwordFieldSrc, /aria-controls=\{id\}/);

    assert.match(signUpSrc, /validateNewPassword/);
    assert.equal(signUpSrc.includes('minLength={6}'), false);

    assert.match(resetSrc, /validateNewPassword/);
    assert.match(resetSrc, /Confirm New Password/);
    assert.equal(resetSrc.includes('localStorage.removeItem'), false);

    assert.match(forgotSrc, /If an eligible account/);
    assert.match(signInSrc, /location\.state\?\.notice/);
    assert.match(signInSrc, /PASSWORD_OVER_LIMIT_RECOVERY_MESSAGE/);
    assert.match(signInSrc, /to="\/forgot-password"/);
    assert.equal(signInSrc.includes('minLength'), false);
    assert.equal(signInSrc.includes('validateNewPassword'), false);

    assert.match(cartSidebarSrc, /cartError/);
    assert.match(cartSidebarSrc, /isSessionExpired/);
    assert.match(cartSidebarSrc, /Sign in again/);
    assert.match(cartSidebarSrc, /Retry/);

    assert.match(orderHistorySrc, /SESSION_EXPIRED_MESSAGE/);
    assert.match(orderHistorySrc, /Sign in again/);
    assert.match(orderHistorySrc, /Try Again/);

    assert.match(navbarSrc, /subscribeSessionChanges/);
  });

  it('handles session expiry, deduplication, stale-response isolation, cross-tab sync, and safe logging behaviorally', () => {
    const store = new Map();
    const originalStorage = globalThis.localStorage;
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
      clear: () => store.clear(),
    };

    try {
      resetSessionManagerForTests();
      store.set('guestId', 'guest_11111111-1111-1111-1111-111111111111');
      setLocalSessionToken('tok-user-a');

      const events = [];
      const unsub = subscribeSessionChanges((evt) => events.push(evt));

      const ctxA = captureAuthRequestContext();
      assert.equal(ctxA.token, 'tok-user-a');
      assert.equal(isAuthContextCurrent(ctxA), true);

      // Protected URL classification excludes public auth and third-party origins
      assert.equal(isProtectedAppRequestUrl('http://localhost:8080/auth/me', 'http://localhost:8080'), true);
      assert.equal(isProtectedAppRequestUrl('http://localhost:8080/orders/history', 'http://localhost:8080'), true);
      assert.equal(isProtectedAppRequestUrl('http://localhost:8080/cart', 'http://localhost:8080'), true);
      assert.equal(isProtectedAppRequestUrl('http://localhost:8080/auth/login', 'http://localhost:8080'), false);
      assert.equal(isProtectedAppRequestUrl('http://localhost:8080/auth/register', 'http://localhost:8080'), false);
      assert.equal(isProtectedAppRequestUrl('http://localhost:8080/auth/forgot-password', 'http://localhost:8080'), false);
      assert.equal(isProtectedAppRequestUrl('http://localhost:8080/auth/reset-password/abc', 'http://localhost:8080'), false);
      assert.equal(isProtectedAppRequestUrl('https://api.thirdparty.example/orders/history', 'http://localhost:8080'), false);

      // Guest or non-protected 401 does NOT clear session
      assert.equal(
        handleProtectedUnauthorized({ requestToken: null, requestGeneration: ctxA.generation }).handled,
        false
      );
      assert.equal(
        handleProtectedUnauthorized({ requestToken: 'tok-user-a', requestGeneration: ctxA.generation, isProtected: false }).handled,
        false
      );
      assert.equal(store.get('token'), 'tok-user-a');

      // Parallel 401s for A deduplicate into exactly ONE expiry notification; guestId preserved
      const r1 = handleProtectedUnauthorized({ requestToken: ctxA.token, requestGeneration: ctxA.generation });
      const r2 = handleProtectedUnauthorized({ requestToken: ctxA.token, requestGeneration: ctxA.generation });
      assert.equal(r1.handled, true);
      assert.equal(r2.handled, false);
      assert.equal(r2.alreadyExpired, true);
      assert.equal(store.get('token'), undefined);
      assert.equal(store.get('guestId'), 'guest_11111111-1111-1111-1111-111111111111');
      assert.equal(getSessionExpiredNotice(), SESSION_EXPIRED_MESSAGE);
      assert.equal(events.filter((e) => e.type === 'expired').length, 1);

      // Switch to account B: delayed 401 from A MUST NOT sign B out
      setLocalSessionToken('tok-user-b');
      const ctxB = captureAuthRequestContext();
      assert.equal(getSessionExpiredNotice(), null);
      assert.equal(isAuthContextCurrent(ctxA), false);
      assert.equal(isAuthContextCurrent(ctxB), true);

      const staleA = handleProtectedUnauthorized({ requestToken: ctxA.token, requestGeneration: ctxA.generation });
      assert.equal(staleA.handled, false);
      assert.equal(staleA.alreadyExpired, false);
      assert.equal(store.get('token'), 'tok-user-b');

      // clearLocalSession with expectedToken guard never clears B when expecting A
      assert.equal(clearLocalSession({ expectedToken: 'tok-user-a' }), false);
      assert.equal(store.get('token'), 'tok-user-b');

      // Cross-tab sign-out bumps generation and notifies subscribers
      store.delete('token');
      notifyExternalTokenChange(null);
      assert.equal(isAuthContextCurrent(ctxB), false);
      assert.equal(events[events.length - 1].type, 'signed_out');

      // Safe error log helper strips headers and credentials
      const safe = getSafeErrorLogInfo({
        name: 'AxiosError',
        code: 'ERR_BAD_REQUEST',
        config: { headers: { Authorization: 'Bearer secret' }, data: '{"password":"secret"}' },
        response: { status: 401, data: { code: 'TOKEN_REVOKED', message: 'Denied' } },
      });
      assert.deepEqual(safe, { name: 'AxiosError', status: 401, code: 'TOKEN_REVOKED' });
      assert.equal(JSON.stringify(safe).includes('secret'), false);

      unsub();
    } finally {
      if (originalStorage === undefined) delete globalThis.localStorage;
      else globalThis.localStorage = originalStorage;
      resetSessionManagerForTests();
    }
  });
});
