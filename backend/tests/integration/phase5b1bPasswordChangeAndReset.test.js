const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');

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
const { User, Order, OrderItem } = require('../../src/models');
const { generateToken } = require('../../src/utils/jwt');

const STRONG_PASS_A = 'CopperKettleCeramic!2026';
const STRONG_PASS_B = 'TerracottaLinenQuilt!2026';
const STRONG_PASS_C = 'SaffronHandloomTable!2026';

describe('Phase 5B.1B Integration: Password Change & Reset Two-Client Revocation', () => {
  let srv;

  before(async () => {
    await ensureTestSchema();
    srv = await startTestHttpServer();
  });

  beforeEach(async () => {
    await resetTestData();
  });

  after(async () => {
    await srv.close();
    await sequelize.close();
  });

  it('changes password transactionally, supports legacy shorter login/current password, revokes all A sessions + prior reset links, and preserves B + A basket/orders', async () => {
    const seller = await createTestUser({ role: 'SELLER', isApprovedSeller: true });
    const prod = await createLegacyProduct({
      sellerId: seller.user.id,
      status: 'ACTIVE',
      price: '600.00',
      pStock: 5,
    });

    // Legacy 6-character password (below the new 8-char minimum) continues to work for login AND currentPassword verification
    const LEGACY_SHORT_PASS = 'oldpw!';
    const customerA = await createTestUser({
      email: 'revocation.a@test.local',
      password: LEGACY_SHORT_PASS,
      firstName: 'Dev',
      lastName: 'Sen',
    });
    const customerB = await createTestUser({
      email: 'revocation.b@test.local',
      password: STRONG_PASS_B,
      firstName: 'Nisha',
      lastName: 'Roy',
    });

    // Sign in as A on client 1 via HTTP login; mint independent A client 2 & B client tokens
    // (keeps total authLimiter calls in this file under 10 without weakening rate limiting)
    const loginA1 = await jsonRequest(srv.baseUrl, 'POST', '/auth/login', {
      body: { email: 'revocation.a@test.local', password: LEGACY_SHORT_PASS },
    });
    assert.equal(loginA1.status, 200);
    const tokenA2 = generateToken(customerA.user);
    const tokenB = customerB.token;

    await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      token: loginA1.data.token,
      body: { productId: prod.id, quantity: 2 },
    });
    const orderA = await Order.create({
      userId: customerA.user.id,
      amount: '650.00',
      subtotal: '600.00',
      shippingAmount: '50.00',
      status: 'PAID',
    });
    await OrderItem.create({
      orderId: orderA.id,
      productId: prod.id,
      quantity: 1,
      priceAtPurchase: '600.00',
    });

    // Issue a reset link for A before changing password
    const forgotRes = await jsonRequest(srv.baseUrl, 'POST', '/auth/forgot-password', {
      body: { email: 'revocation.a@test.local' },
    });
    assert.equal(forgotRes.status, 200);
    const oldResetToken = emailLog[emailLog.length - 1].message.match(/\/reset-password\/([a-f0-9]+)/)[1];

    // Wrong currentPassword returns 400 (NOT 401!) and keeps sessions valid
    const wrongCurrent = await jsonRequest(srv.baseUrl, 'POST', '/auth/change-password', {
      token: loginA1.data.token,
      body: { currentPassword: 'wrong-password!', newPassword: STRONG_PASS_A },
    });
    assert.equal(wrongCurrent.status, 400);
    assert.equal(wrongCurrent.data.code, 'INVALID_CURRENT_PASSWORD');
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/auth/me', { token: loginA1.data.token })).status, 200);

    // Policy & extra-field rejections (7-char, common 8-char, >72-byte, extra field) leave sessions and password intact
    assert.equal(
      (
        await jsonRequest(srv.baseUrl, 'POST', '/auth/change-password', {
          token: loginA1.data.token,
          body: { currentPassword: LEGACY_SHORT_PASS, newPassword: 'oak mug' }, // 7 chars
        })
      ).status,
      400
    );
    assert.equal(
      (
        await jsonRequest(srv.baseUrl, 'POST', '/auth/change-password', {
          token: loginA1.data.token,
          body: { currentPassword: LEGACY_SHORT_PASS, newPassword: 'password' }, // common 8 chars
        })
      ).status,
      400
    );
    assert.equal(
      (
        await jsonRequest(srv.baseUrl, 'POST', '/auth/change-password', {
          token: loginA1.data.token,
          body: { currentPassword: LEGACY_SHORT_PASS, newPassword: 'क'.repeat(25) }, // 75 bytes
        })
      ).status,
      400
    );
    assert.equal(
      (
        await jsonRequest(srv.baseUrl, 'POST', '/auth/change-password', {
          token: loginA1.data.token,
          body: { currentPassword: LEGACY_SHORT_PASS, newPassword: STRONG_PASS_A, confirmPassword: STRONG_PASS_A },
        })
      ).status,
      400
    );

    // Successful password change with a valid non-common 8-char password returns 200 with NO replacement token
    const VALID_8_CHAR = 'clay mug';
    const changeRes = await jsonRequest(srv.baseUrl, 'POST', '/auth/change-password', {
      token: loginA1.data.token,
      body: { currentPassword: LEGACY_SHORT_PASS, newPassword: VALID_8_CHAR },
    });
    assert.equal(changeRes.status, 200);
    assert.equal(changeRes.data.token, undefined);

    const reloadedA = await User.findByPk(customerA.user.id);
    assert.equal(reloadedA.sessionVersion, 1);
    assert.equal(reloadedA.resetPasswordToken, null);
    assert.equal(reloadedA.resetPasswordExpires, null);

    // Both original A tokens fail 401 across profile, cart, and order history
    for (const staleTok of [loginA1.data.token, tokenA2]) {
      assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/auth/me', { token: staleTok })).status, 401);
      assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/cart', { token: staleTok })).status, 401);
      assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/orders/history', { token: staleTok })).status, 401);
      assert.equal(
        (await jsonRequest(srv.baseUrl, 'PATCH', '/auth/me', { token: staleTok, body: { firstName: 'No' } })).status,
        401
      );
    }

    // Previously issued reset link fails after password change
    const staleResetRes = await jsonRequest(srv.baseUrl, 'POST', `/auth/reset-password/${oldResetToken}`, {
      body: { newPassword: STRONG_PASS_C },
    });
    assert.equal(staleResetRes.status, 400);

    // B stays signed in everywhere
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/auth/me', { token: tokenB })).status, 200);
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/cart', { token: tokenB })).status, 200);
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/orders/history', { token: tokenB })).status, 200);

    // Old password rejected, new 8-char password works, basket & order history preserved
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'POST', '/auth/login', { body: { email: 'revocation.a@test.local', password: LEGACY_SHORT_PASS } })).status,
      401
    );
    const reloginA = await jsonRequest(srv.baseUrl, 'POST', '/auth/login', {
      body: { email: 'revocation.a@test.local', password: VALID_8_CHAR },
    });
    assert.equal(reloginA.status, 200);
    assert.equal(jwt.verify(reloginA.data.token, process.env.JWT_SECRET).sv, 1);

    const unchangedRes = await jsonRequest(srv.baseUrl, 'POST', '/auth/change-password', {
      token: reloginA.data.token,
      body: { currentPassword: VALID_8_CHAR, newPassword: VALID_8_CHAR },
    });
    assert.equal(unchangedRes.status, 400);
    assert.equal(unchangedRes.data.code, 'PASSWORD_UNCHANGED');

    const cartA = await jsonRequest(srv.baseUrl, 'GET', '/cart', { token: reloginA.data.token });
    assert.equal(cartA.status, 200);
    assert.equal(cartA.data.items.length, 1);
    assert.equal(cartA.data.items[0].quantity, 2);

    const historyA = await jsonRequest(srv.baseUrl, 'GET', '/orders/history', { token: reloginA.data.token });
    assert.equal(historyA.status, 200);
    assert.equal(historyA.data.length, 1);
    assert.equal(historyA.data[0].id, orderA.id);

    // Repeat full revocation after password reset (two independent A sessions + B unaffected)
    const reloginA2 = generateToken(reloadedA);
    await jsonRequest(srv.baseUrl, 'POST', '/auth/forgot-password', {
      body: { email: 'revocation.a@test.local' },
    });
    const resetToken2 = emailLog[emailLog.length - 1].message.match(/\/reset-password\/([a-f0-9]+)/)[1];

    const resetOk = await jsonRequest(srv.baseUrl, 'POST', `/auth/reset-password/${resetToken2}`, {
      body: { newPassword: STRONG_PASS_C },
    });
    assert.equal(resetOk.status, 200);
    assert.equal(resetOk.data.token, undefined);
    assert.equal((await User.findByPk(customerA.user.id)).sessionVersion, 2);

    // Reused reset link fails
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'POST', `/auth/reset-password/${resetToken2}`, { body: { newPassword: STRONG_PASS_B } })).status,
      400
    );

    for (const staleTok of [reloginA.data.token, reloginA2]) {
      assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/auth/me', { token: staleTok })).status, 401);
      assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/cart', { token: staleTok })).status, 401);
      assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/orders/history', { token: staleTok })).status, 401);
    }
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/auth/me', { token: tokenB })).status, 200);

    // Expired reset link fails
    const rawExpired = crypto.randomBytes(32).toString('hex');
    const hashedExpired = crypto.createHash('sha256').update(rawExpired).digest('hex');
    await User.update(
      { resetPasswordToken: hashedExpired, resetPasswordExpires: new Date(Date.now() - 60000) },
      { where: { id: customerA.user.id } }
    );
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'POST', `/auth/reset-password/${rawExpired}`, { body: { newPassword: STRONG_PASS_B } })).status,
      400
    );
  });
});
