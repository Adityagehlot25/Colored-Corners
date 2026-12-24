const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const axios = require('axios');
const { ConnectionError } = require('sequelize');

const {
  sequelize,
  emailLog,
  ensureTestSchema,
  resetTestData,
  startTestHttpServer,
  createTestUser,
  createLegacyProduct,
  jsonRequest,
} = require('../helpers/testDb');
const { User, Order, OrderItem, Review } = require('../../src/models');

const STRONG_PASS_A = 'CopperKettleCeramic!2026';
const STRONG_PASS_B = 'TerracottaLinenQuilt!2026';

describe('Phase 5B.1B Integration: Auth Reliability, Session Version Claims & Profile Editing', () => {
  let srv;
  const originalJwtSecret = process.env.JWT_SECRET;
  const originalReviewsFlag = process.env.PRODUCT_REVIEWS_ENABLED;

  before(async () => {
    await ensureTestSchema();
    srv = await startTestHttpServer();
  });

  beforeEach(async () => {
    await resetTestData();
    process.env.JWT_SECRET = originalJwtSecret;
    process.env.PRODUCT_REVIEWS_ENABLED = 'false';
  });

  after(async () => {
    process.env.JWT_SECRET = originalJwtSecret;
    if (originalReviewsFlag === undefined) delete process.env.PRODUCT_REVIEWS_ENABLED;
    else process.env.PRODUCT_REVIEWS_ENABLED = originalReviewsFlag;
    await srv.close();
    await sequelize.close();
  });

  it('distinguishes 401 token failures, 403 suspension, 503 DB outage, and safe 500 internal failures with retry recovery', async () => {
    const active = await createTestUser({
      email: 'reliable.auth@test.local',
      password: STRONG_PASS_A,
    });
    const suspended = await createTestUser({
      email: 'suspended.auth@test.local',
      password: STRONG_PASS_A,
      isSuspended: true,
    });
    const deleted = await createTestUser({
      email: 'deleted.auth@test.local',
      password: STRONG_PASS_A,
    });
    await deleted.user.destroy();

    const expiredToken = jwt.sign(
      { id: active.user.id, role: 'CUSTOMER', emailStatus: 'VERIFIED', isApprovedSeller: false, sv: 0 },
      process.env.JWT_SECRET,
      { expiresIn: -15 }
    );
    const badSvToken = jwt.sign(
      { id: active.user.id, role: 'CUSTOMER', emailStatus: 'VERIFIED', isApprovedSeller: false, sv: '0' },
      process.env.JWT_SECRET
    );
    const nullSvToken = jwt.sign(
      { id: active.user.id, role: 'CUSTOMER', emailStatus: 'VERIFIED', isApprovedSeller: false, sv: null },
      process.env.JWT_SECRET
    );

    assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/auth/me')).status, 401);
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'GET', '/auth/me', { headers: { Authorization: 'Basic abc' } })).status,
      401
    );
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'GET', '/auth/me', { headers: { Authorization: 'Bearer a b' } })).status,
      401
    );
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/auth/me', { token: expiredToken })).status, 401);
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/auth/me', { token: badSvToken })).status, 401);
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/auth/me', { token: nullSvToken })).status, 401);
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/auth/me', { token: deleted.token })).status, 401);
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/auth/me', { token: suspended.token })).status, 403);

    // Pre-migration token without sv works ONLY when DB sessionVersion === 0
    const preMigrationToken = jwt.sign(
      { id: active.user.id, role: 'CUSTOMER', emailStatus: 'VERIFIED', isApprovedSeller: false },
      process.env.JWT_SECRET
    );
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/auth/me', { token: preMigrationToken })).status, 200);

    // Simulate temporary DB outage in real protect middleware -> 503, then retry with same token -> 200
    const originalFindByPk = User.findByPk.bind(User);
    const guestId = `guest_${crypto.randomUUID()}`;
    try {
      User.findByPk = async () => {
        throw new ConnectionError(new Error('Simulated pool outage'));
      };
      const meOutage = await jsonRequest(srv.baseUrl, 'GET', '/auth/me', { token: active.token });
      assert.equal(meOutage.status, 503);
      assert.doesNotMatch(JSON.stringify(meOutage.data), /pool outage/i);

      // Cart with Bearer + x-guest-id during DB outage MUST return 503, never downgrade to guest
      const cartOutage = await jsonRequest(srv.baseUrl, 'GET', '/cart', {
        token: active.token,
        headers: { 'x-guest-id': guestId },
      });
      assert.equal(cartOutage.status, 503);

      // Unexpected internal failure -> safe 500 without leaking error details
      User.findByPk = async () => {
        throw new Error('secret-internal-bug-details');
      };
      const me500 = await jsonRequest(srv.baseUrl, 'GET', '/auth/me', { token: active.token });
      assert.equal(me500.status, 500);
      assert.doesNotMatch(JSON.stringify(me500.data), /secret-internal-bug-details/i);
    } finally {
      User.findByPk = originalFindByPk;
    }

    // Retry after DB recovery succeeds with the exact same token
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/auth/me', { token: active.token })).status, 200);

    // Missing JWT_SECRET -> 500, never 401
    delete process.env.JWT_SECRET;
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/auth/me', { token: active.token })).status, 500);
    process.env.JWT_SECRET = originalJwtSecret;

    // Bump sessionVersion -> pre-migration token MUST fail with 401 everywhere
    await active.user.update({ sessionVersion: 1 });
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/auth/me', { token: preMigrationToken })).status, 401);
    assert.equal(
      (
        await jsonRequest(srv.baseUrl, 'GET', '/cart', {
          token: preMigrationToken,
          headers: { 'x-guest-id': guestId },
        })
      ).status,
      401
    );

    // Guest basket without Authorization still works
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'GET', '/cart', { headers: { 'x-guest-id': guestId } })).status,
      200
    );
  });

  it('issues sv claim across register, login, and Google callback while protecting optional review reads', async () => {
    const regRes = await jsonRequest(srv.baseUrl, 'POST', '/auth/register', {
      body: {
        email: 'sv.register@test.local',
        password: STRONG_PASS_A,
        firstName: 'Kavita',
        lastName: 'Rao',
      },
    });
    assert.equal(regRes.status, 201);
    assert.equal(jwt.verify(regRes.data.token, process.env.JWT_SECRET).sv, 0);

    const verifyMatch = emailLog[0].message.match(/\/verify\/([a-f0-9]+)/);
    await jsonRequest(srv.baseUrl, 'GET', `/auth/verify-email/${verifyMatch[1]}`);

    const loginRes = await jsonRequest(srv.baseUrl, 'POST', '/auth/login', {
      body: { email: 'sv.register@test.local', password: STRONG_PASS_A },
    });
    assert.equal(loginRes.status, 200);
    assert.equal(jwt.verify(loginRes.data.token, process.env.JWT_SECRET).sv, 0);

    const origPost = axios.post;
    const origGet = axios.get;
    axios.post = async () => ({ data: { access_token: 'mock_access' } });
    axios.get = async () => ({
      data: {
        id: 'google_sub_sv_test',
        email: 'google.only.sv@test.local',
        given_name: 'Maya',
        family_name: 'Sen',
        verified_email: true,
      },
    });
    try {
      const oauthRes = await fetch(`${srv.baseUrl}/auth/google/callback?code=mock_code`, {
        redirect: 'manual',
      });
      assert.equal(oauthRes.status, 302);
      const location = oauthRes.headers.get('location') || '';
      const tokenMatch = location.match(/[?&]token=([^&]+)/);
      assert.ok(tokenMatch);
      assert.equal(jwt.verify(tokenMatch[1], process.env.JWT_SECRET).sv, 0);
    } finally {
      axios.post = origPost;
      axios.get = origGet;
    }

    const seller = await createTestUser({ role: 'SELLER', isApprovedSeller: true });
    const prod = await createLegacyProduct({ sellerId: seller.user.id, status: 'ACTIVE' });
    const regUser = await User.findOne({ where: { email: 'sv.register@test.local' } });
    await Review.create({
      productId: prod.id,
      userId: regUser.id,
      rating: 5,
      title: 'Lovely craft',
      comment: 'Finished beautifully',
      isVerifiedPurchase: false,
    });

    // Flag disabled by default -> 404 preserved
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', `/products/${prod.id}/reviews`)).status, 404);

    // Temporarily enable flag inside this test only
    process.env.PRODUCT_REVIEWS_ENABLED = 'true';
    try {
      const validReviewRes = await jsonRequest(srv.baseUrl, 'GET', `/products/${prod.id}/reviews`, {
        token: loginRes.data.token,
      });
      assert.equal(validReviewRes.status, 200);
      assert.equal(validReviewRes.data.reviews.length, 1);
      assert.ok(validReviewRes.data.userReview);

      await regUser.update({ sessionVersion: 1 });
      const revokedReviewRes = await jsonRequest(srv.baseUrl, 'GET', `/products/${prod.id}/reviews`, {
        token: loginRes.data.token,
      });
      assert.equal(revokedReviewRes.status, 200);
      assert.equal(revokedReviewRes.data.reviews.length, 1);
      assert.equal(revokedReviewRes.data.userReview, null);

      const freshToken = jwt.sign(
        { id: regUser.id, role: 'CUSTOMER', emailStatus: 'VERIFIED', isApprovedSeller: false, sv: 1 },
        process.env.JWT_SECRET
      );
      await regUser.update({ isSuspended: true });
      const suspendedReviewRes = await jsonRequest(srv.baseUrl, 'GET', `/products/${prod.id}/reviews`, {
        token: freshToken,
      });
      assert.equal(suspendedReviewRes.status, 200);
      assert.equal(suspendedReviewRes.data.userReview, null);
    } finally {
      process.env.PRODUCT_REVIEWS_ENABLED = 'false';
    }
  });

  it('edits own names cleanly via PATCH /auth/me without altering sensitive fields, orders, or other accounts', async () => {
    const seller = await createTestUser({ role: 'SELLER', isApprovedSeller: true });
    const prod = await createLegacyProduct({ sellerId: seller.user.id, status: 'ACTIVE', price: '400.00' });

    const customerA = await createTestUser({
      email: 'edit.a@test.local',
      password: STRONG_PASS_A,
      firstName: 'Ananya',
      lastName: 'Verma',
    });
    const customerB = await createTestUser({
      email: 'edit.b@test.local',
      password: STRONG_PASS_B,
      firstName: 'Rohan',
      lastName: 'Patel',
    });

    const originalPasswordHash = customerA.user.passwordHash;
    const orderA = await Order.create({
      userId: customerA.user.id,
      amount: '450.00',
      subtotal: '400.00',
      shippingAmount: '50.00',
      status: 'PAID',
    });
    await OrderItem.create({
      orderId: orderA.id,
      productId: prod.id,
      quantity: 1,
      priceAtPurchase: '400.00',
    });

    const partialRes = await jsonRequest(
      srv.baseUrl,
      'PATCH',
      `/auth/me?userId=${encodeURIComponent(customerB.user.id)}`,
      {
        token: customerA.token,
        headers: { 'x-user-id': customerB.user.id },
        body: { firstName: '  अनीता  ' },
      }
    );
    assert.equal(partialRes.status, 200);
    assert.match(partialRes.headers.get('cache-control') || '', /no-store/i);
    assert.deepEqual(partialRes.data.user, {
      id: customerA.user.id,
      firstName: 'अनीता',
      lastName: 'Verma',
      email: 'edit.a@test.local',
      role: 'CUSTOMER',
      emailStatus: 'VERIFIED',
      isApprovedSeller: false,
      canChangePassword: true,
    });

    const clearLastRes = await jsonRequest(srv.baseUrl, 'PATCH', '/auth/me', {
      token: customerA.token,
      body: { lastName: '   ' },
    });
    assert.equal(clearLastRes.status, 200);
    assert.equal(clearLastRes.data.user.firstName, 'अनीता');
    assert.equal(clearLastRes.data.user.lastName, null);

    const clearFirstRes = await jsonRequest(srv.baseUrl, 'PATCH', '/auth/me', {
      token: customerA.token,
      body: { firstName: null },
    });
    assert.equal(clearFirstRes.status, 200);
    assert.equal(clearFirstRes.data.user.firstName, null);
    assert.equal(clearFirstRes.data.user.lastName, null);

    assert.equal((await jsonRequest(srv.baseUrl, 'PATCH', '/auth/me', { token: customerA.token, body: {} })).status, 400);
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'PATCH', '/auth/me', { token: customerA.token, body: { firstName: 'X', email: 'hack@test.local' } })).status,
      400
    );
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'PATCH', '/auth/me', { token: customerA.token, body: { firstName: 'X', role: 'ADMIN' } })).status,
      400
    );
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'PATCH', '/auth/me', { token: customerA.token, body: { firstName: 'X', id: customerB.user.id } })).status,
      400
    );
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'PATCH', '/auth/me', { token: customerA.token, body: { firstName: 'Bad\nName' } })).status,
      400
    );
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'PATCH', '/auth/me', { token: customerA.token, body: { firstName: 'a'.repeat(256) } })).status,
      400
    );
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'PATCH', '/auth/me', { token: customerA.token, body: { firstName: 42 } })).status,
      400
    );

    const originalFindByPk = User.findByPk.bind(User);
    let callCount = 0;
    try {
      User.findByPk = async (...args) => {
        callCount += 1;
        if (callCount === 2) {
          throw new ConnectionError(new Error('Simulated write outage'));
        }
        return originalFindByPk(...args);
      };
      const patchOutage = await jsonRequest(srv.baseUrl, 'PATCH', '/auth/me', {
        token: customerA.token,
        body: { firstName: 'Meera' },
      });
      assert.equal(patchOutage.status, 503);
    } finally {
      User.findByPk = originalFindByPk;
    }
    const retryOk = await jsonRequest(srv.baseUrl, 'PATCH', '/auth/me', {
      token: customerA.token,
      body: { firstName: 'Meera', lastName: 'Iyer' },
    });
    assert.equal(retryOk.status, 200);
    assert.equal(retryOk.data.user.firstName, 'Meera');

    const reloadedA = await User.findByPk(customerA.user.id);
    const reloadedB = await User.findByPk(customerB.user.id);
    assert.equal(reloadedA.passwordHash, originalPasswordHash);
    assert.equal(reloadedA.sessionVersion, 0);
    assert.equal(reloadedA.role, 'CUSTOMER');
    assert.equal(reloadedA.emailStatus, 'VERIFIED');
    assert.equal(reloadedA.isApprovedSeller, false);
    assert.equal(reloadedB.firstName, 'Rohan');
    assert.equal(reloadedB.lastName, 'Patel');
    assert.equal((await Order.findByPk(orderA.id)).userId, customerA.user.id);
  });
});
