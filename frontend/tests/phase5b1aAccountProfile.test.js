import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildCustomerDisplayName,
  canAccessSellerHub,
  extractProfileNames,
  formatAccountRoleLabel,
  formatEmailStatusPresentation,
  getCustomerInitials,
  shouldApplyAccountResponse,
} from '../src/utils/accountProfile.js';
import { classifyAccountApiError } from '../src/utils/accountApi.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const profileSrc = fs.readFileSync(path.resolve(__dirname, '../src/pages/Profile.jsx'), 'utf8');

describe('Phase 5B.1A Frontend: Authenticated Customer Account Helpers & Profile Contract', () => {
  it('constructs readable display names and initials with graceful partial and missing name fallbacks', () => {
    assert.equal(
      buildCustomerDisplayName({ firstName: 'Ananya', lastName: 'Rao', email: 'ananya@example.com' }),
      'Ananya Rao'
    );
    assert.equal(
      buildCustomerDisplayName({ firstName: 'Ananya', lastName: null, email: 'ananya@example.com' }),
      'Ananya'
    );
    assert.equal(
      buildCustomerDisplayName({ firstName: '', lastName: 'Rao', email: 'ananya@example.com' }),
      'Rao'
    );
    assert.equal(
      buildCustomerDisplayName({ firstName: null, lastName: '  ', email: 'ananya@example.com' }),
      'ananya@example.com'
    );

    const longEmail =
      'very.long.customer.email.address.for.responsive.wrap.check+tag123@subdomain.colouredcorners.example.com';
    assert.equal(buildCustomerDisplayName({ firstName: null, lastName: null, email: longEmail }), longEmail);

    assert.deepEqual(extractProfileNames({ firstName: '  Kavita ', lastName: null }), {
      firstName: 'Kavita',
      lastName: null,
    });

    assert.equal(getCustomerInitials({ firstName: 'Ananya', lastName: 'Rao', email: 'a@b.com' }), 'AR');
    assert.equal(getCustomerInitials({ firstName: 'Ananya', lastName: null, email: 'a@b.com' }), 'A');
    assert.equal(getCustomerInitials({ firstName: null, lastName: null, email: 'zara@b.com' }), 'Z');
  });

  it('formats email verification status and role labels without fabricating missing data', () => {
    assert.equal(formatEmailStatusPresentation('VERIFIED').label, 'Verified');
    assert.equal(formatEmailStatusPresentation('UNVERIFIED').label, 'Unverified');
    assert.equal(formatEmailStatusPresentation(undefined).label, 'Status Unavailable');

    assert.equal(formatAccountRoleLabel('CUSTOMER', false), 'Customer');
    assert.equal(formatAccountRoleLabel('SELLER', false), 'Seller (Approval Pending)');
    assert.equal(formatAccountRoleLabel('SELLER', true), 'Approved Seller');
    assert.equal(formatAccountRoleLabel('ADMIN', false), 'Administrator');
  });

  it('aligns Seller Hub visibility strictly with backend requireInternalSeller policy', () => {
    assert.equal(canAccessSellerHub(null), false);
    assert.equal(
      canAccessSellerHub({ role: 'CUSTOMER', emailStatus: 'VERIFIED', isApprovedSeller: false }),
      false
    );
    assert.equal(
      canAccessSellerHub({ role: 'CUSTOMER', emailStatus: 'VERIFIED', isApprovedSeller: true }),
      false
    );
    assert.equal(
      canAccessSellerHub({ role: 'SELLER', emailStatus: 'VERIFIED', isApprovedSeller: false }),
      false
    );
    assert.equal(
      canAccessSellerHub({ role: 'SELLER', emailStatus: 'UNVERIFIED', isApprovedSeller: true }),
      false
    );
    assert.equal(
      canAccessSellerHub({ role: 'ADMIN', emailStatus: 'UNVERIFIED', isApprovedSeller: false }),
      false
    );
    assert.equal(
      canAccessSellerHub({ role: 'SELLER', emailStatus: 'VERIFIED', isApprovedSeller: true }),
      true
    );
    assert.equal(
      canAccessSellerHub({ role: 'ADMIN', emailStatus: 'VERIFIED', isApprovedSeller: false }),
      true
    );
  });

  it('guards against stale async responses across unmount, retry, logout, and account switching', () => {
    const valid = {
      requestSeq: 2,
      latestSeq: 2,
      requestEpoch: 1,
      currentEpoch: 1,
      requestToken: 'tok-user-b',
      currentToken: 'tok-user-b',
      isMounted: true,
    };
    assert.equal(shouldApplyAccountResponse(valid), true);
    assert.equal(shouldApplyAccountResponse({ ...valid, isMounted: false }), false);
    assert.equal(shouldApplyAccountResponse({ ...valid, requestSeq: 1 }), false);
    assert.equal(shouldApplyAccountResponse({ ...valid, requestEpoch: 0 }), false);
    assert.equal(shouldApplyAccountResponse({ ...valid, currentToken: null }), false);
    assert.equal(shouldApplyAccountResponse({ ...valid, currentToken: 'tok-user-c' }), false);
  });

  it('classifies cancellation, auth, suspension, network, and server errors accurately', () => {
    assert.equal(classifyAccountApiError({ code: 'ERR_CANCELED', name: 'CanceledError' }).kind, 'canceled');
    assert.equal(classifyAccountApiError({ response: { status: 401, data: { message: 'Expired' } } }).kind, 'unauthenticated');
    assert.equal(classifyAccountApiError({ response: { status: 403, data: { message: 'Suspended' } } }).kind, 'forbidden');
    assert.equal(classifyAccountApiError({ message: 'Network Error' }).kind, 'network');
    assert.equal(classifyAccountApiError({ code: 'ECONNABORTED' }).kind, 'network');
    assert.equal(classifyAccountApiError({ response: { status: 503, data: {} } }).kind, 'server');
  });

  it('updates Profile.jsx to use GET /auth/me, Warm Boutique Cream theme, and safe navigation without JWT decoding', () => {
    assert.equal(profileSrc.includes('atob('), false);
    assert.equal(profileSrc.includes('#0A0A0A'), false);
    assert.equal(/coming soon/i.test(profileSrc), false);
    assert.match(profileSrc, /fetchAuthenticatedUser/);
    assert.match(profileSrc, /canAccessSellerHub/);
    assert.match(profileSrc, /to="\/orders\/history"/);
    assert.match(profileSrc, /to="\/seller-dashboard"/);
    assert.match(profileSrc, /bg-\[#FFF9EE\]/);
    assert.match(profileSrc, /Try Again/);
    assert.match(profileSrc, /addEventListener\('storage'/);
    assert.match(profileSrc, /\[overflow-wrap:anywhere\]/);
  });
});
