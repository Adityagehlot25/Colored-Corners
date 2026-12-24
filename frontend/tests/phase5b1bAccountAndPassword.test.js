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
  getPasswordByteLength,
  getPasswordCodePointLength,
  validateNewPassword,
} from '../src/utils/passwordPolicy.js';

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
    assert.deepEqual([...COMMON_WEAK_PASSWORDS], [...BACKEND_COMMON_WEAK_PASSWORDS]);

    assert.equal(getPasswordCodePointLength('🍵'.repeat(15)), 15);
    assert.equal(getPasswordByteLength('🍵'.repeat(18)), 72);
    assert.equal(validateNewPassword('warm clay linen bowl').ok, true);
    assert.equal(validateNewPassword('short pass').code, 'PASSWORD_TOO_SHORT');
    assert.equal(validateNewPassword('कखगघ'.repeat(6)).ok, true); // 24 code points, 72 UTF-8 bytes
    assert.equal(validateNewPassword(`${'कखगघ'.repeat(6)}क`).code, 'PASSWORD_TOO_LONG'); // 75 UTF-8 bytes
    assert.equal(validateNewPassword('Correct Horse Battery Staple').code, 'PASSWORD_COMMON');
    assert.equal(validateNewPassword('a'.repeat(15)).code, 'PASSWORD_TOO_WEAK');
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
    assert.equal(signInSrc.includes('minLength'), false);

    assert.match(cartSidebarSrc, /cartError/);
    assert.match(cartSidebarSrc, /Retry/);
  });
});
