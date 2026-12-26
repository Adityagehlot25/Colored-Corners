const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const axios = require('axios');

const {
  sequelize,
  emailLog,
  seedMockRzpPayment,
  ensureTestSchema,
  resetTestData,
  startTestHttpServer,
  createTestUser,
  createLegacyProduct,
  jsonRequest,
} = require('../helpers/testDb');
const { User, Product, Review, InventoryReservation } = require('../../src/models');

async function withVariantStorefrontFlag(enabled, fn) {
  const prev = process.env.VARIANT_STOREFRONT_ENABLED;
  process.env.VARIANT_STOREFRONT_ENABLED = enabled ? 'true' : 'false';
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.VARIANT_STOREFRONT_ENABLED;
    else process.env.VARIANT_STOREFRONT_ENABLED = prev;
  }
}
const oauthService = require('../../src/services/oauthService');

describe('Existing Functionality Regression Tests', () => {
  let srv;
  let approvedSeller;
  let unapprovedSeller;
  let admin;

  before(async () => {
    await ensureTestSchema();
    srv = await startTestHttpServer();
  });

  beforeEach(async () => {
    await resetTestData();
    approvedSeller = await createTestUser({
      role: 'SELLER',
      isApprovedSeller: true,
      firstName: 'Maya',
      lastName: 'Artisan',
    });
    unapprovedSeller = await createTestUser({ role: 'SELLER', isApprovedSeller: false });
    admin = await createTestUser({ role: 'ADMIN' });
    process.env.PRODUCT_REVIEWS_ENABLED = 'false';
  });

  after(async () => {
    await srv.close();
    await sequelize.close();
  });

  it('preserves customer registration, email verification, login, password recovery, and Google OAuth', async () => {
    // 1. Register customer
    const regRes = await jsonRequest(srv.baseUrl, 'POST', '/auth/register', {
      body: {
        email: 'reg_customer@test.local',
        password: 'RiverStoneTableware!2026',
        firstName: 'Ananya',
        lastName: 'Sharma',
      },
    });
    assert.equal(regRes.status, 201);
    assert.equal(regRes.data.verificationEmailSent, true);
    assert.ok(regRes.data.token);

    const dbUser = await User.findOne({ where: { email: 'reg_customer@test.local' } });
    assert.equal(dbUser.role, 'CUSTOMER');
    assert.equal(dbUser.isApprovedSeller, false);
    assert.equal(dbUser.emailStatus, 'UNVERIFIED');

    // Login before verification blocked
    const unverifiedLogin = await jsonRequest(srv.baseUrl, 'POST', '/auth/login', {
      body: { email: 'reg_customer@test.local', password: 'RiverStoneTableware!2026' },
    });
    assert.equal(unverifiedLogin.status, 403);

    // Extract verification token from mocked email
    assert.equal(emailLog.length, 1);
    const verifyMatch = emailLog[0].message.match(/\/verify\/([a-f0-9]+)/);
    assert.ok(verifyMatch);
    const rawVerifyToken = verifyMatch[1];

    const verifyRes = await jsonRequest(srv.baseUrl, 'GET', `/auth/verify-email/${rawVerifyToken}`);
    assert.equal(verifyRes.status, 200);

    // Guest cart created before login
    const guestId = `guest_${crypto.randomUUID()}`;
    const legacyBowl = await createLegacyProduct({
      sellerId: approvedSeller.user.id,
      category: 'Tableware',
      name: 'Clay Mixing Bowl',
      price: '550.00',
      pStock: 8,
    });

    const guestAdd = await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      headers: { 'x-guest-id': guestId },
      body: { productId: legacyBowl.id, quantity: 2 },
    });
    assert.equal(guestAdd.status, 200);

    // Login with guestId merges guest cart into authenticated user cart
    const loginRes = await jsonRequest(srv.baseUrl, 'POST', '/auth/login', {
      body: {
        email: 'reg_customer@test.local',
        password: 'RiverStoneTableware!2026',
        guestId,
      },
    });
    assert.equal(loginRes.status, 200);
    const customerToken = loginRes.data.token;

    const mergedCart = await jsonRequest(srv.baseUrl, 'GET', '/cart', { token: customerToken });
    assert.equal(mergedCart.status, 200);
    assert.equal(mergedCart.data.items.length, 1);
    assert.equal(mergedCart.data.items[0].quantity, 2);

    // Forgot & reset password flow
    const forgotRes = await jsonRequest(srv.baseUrl, 'POST', '/auth/forgot-password', {
      body: { email: 'reg_customer@test.local' },
    });
    assert.equal(forgotRes.status, 200);
    const resetMatch = emailLog[emailLog.length - 1].message.match(/\/reset-password\/([a-f0-9]+)/);
    assert.ok(resetMatch);

    const resetRes = await jsonRequest(srv.baseUrl, 'POST', `/auth/reset-password/${resetMatch[1]}`, {
      body: { newPassword: 'TerracottaQuiltStudio!2026' },
    });
    assert.equal(resetRes.status, 200);

    const loginNewPass = await jsonRequest(srv.baseUrl, 'POST', '/auth/login', {
      body: { email: 'reg_customer@test.local', password: 'TerracottaQuiltStudio!2026' },
    });
    assert.equal(loginNewPass.status, 200);

    // Google OAuth service provisions CUSTOMER with isApprovedSeller: false (stubbing axios)
    const origPost = axios.post;
    const origGet = axios.get;
    axios.post = async () => ({ data: { access_token: 'mock_google_access_token' } });
    axios.get = async () => ({
      data: {
        id: 'google_oauth_sub_123',
        email: 'oauth_user@test.local',
        given_name: 'Rohan',
        family_name: 'Mehta',
        verified_email: true,
      },
    });
    try {
      const oauthUser = await oauthService.handleGoogleCallback('mock_auth_code');
      assert.equal(oauthUser.role, 'CUSTOMER');
      assert.equal(oauthUser.isApprovedSeller, false);
      assert.equal(oauthUser.emailStatus, 'VERIFIED');
    } finally {
      axios.post = origPost;
      axios.get = origGet;
    }
  });

  it('preserves public catalogue, category filter, search, legacy detail, checkout, payment verify, inventory deduction & seller fulfillment', async () => {
    const customer = await createTestUser({ role: 'CUSTOMER', firstName: 'Priya', lastName: 'Patel' });

    const p1 = await createLegacyProduct({
      sellerId: approvedSeller.user.id,
      sku: 'TW-MUG-01',
      name: 'Painted Ceramic Mug',
      desc: 'Hand-painted stoneware',
      category: 'Tableware',
      price: '350.00',
      pStock: 5,
      status: 'ACTIVE',
    });
    const p2 = await createLegacyProduct({
      sellerId: approvedSeller.user.id,
      sku: 'BP-TOTE-01',
      name: 'Jute Tote Bag',
      category: 'Bags & Pouches',
      price: '650.00',
      pStock: 0,
      status: 'OUT_OF_STOCK',
    });

    // Public catalog & filters under BOTH flag modes (explicitly verifying ordering & availability)
    await withVariantStorefrontFlag(false, async () => {
      const allOff = await jsonRequest(srv.baseUrl, 'GET', '/products');
      assert.equal(allOff.status, 200);
      assert.deepEqual(
        allOff.data.map((p) => p.id),
        [p1.id]
      );
    });

    await withVariantStorefrontFlag(true, async () => {
      const allOn = await jsonRequest(srv.baseUrl, 'GET', '/products');
      assert.equal(allOn.status, 200);
      assert.deepEqual(
        allOn.data.map((p) => p.id),
        [p1.id, p2.id]
      );
      // Sold-out tote stays unpurchasable
      const addOos = await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
        token: customer.token,
        body: { productId: p2.id, quantity: 1 },
      });
      assert.equal(addOos.status, 409);
    });

    const catRes = await jsonRequest(srv.baseUrl, 'GET', '/products?category=Tableware&q=Stoneware');
    assert.equal(catRes.status, 200);
    assert.equal(catRes.data.length, 1);

    // Public legacy detail still returns OUT_OF_STOCK item for direct view
    const detailOos = await jsonRequest(srv.baseUrl, 'GET', `/products/${p2.id}`);
    assert.equal(detailOos.status, 200);
    assert.equal(detailOos.data.status, 'OUT_OF_STOCK');

    // Legacy product safe edit preserves existing category when unchanged
    const editLegacy = await jsonRequest(srv.baseUrl, 'PUT', `/products/${p1.id}`, {
      token: approvedSeller.token,
      body: { desc: 'Updated stoneware mug' },
    });
    assert.equal(editLegacy.status, 200);
    assert.equal(editLegacy.data.desc, 'Updated stoneware mug');

    // Authenticated cart + checkout + Razorpay verify + atomic stock deduction
    const cartAdd = await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      token: customer.token,
      body: { productId: p1.id, quantity: 2 },
    });
    assert.equal(cartAdd.status, 200);

    const checkoutRes = await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
      token: customer.token,
      body: {
        idempotencyKey: crypto.randomUUID(),
        shippingAddress: {
          recipientName: 'Priya Patel',
          flat: '12A',
          building: 'Lotus Residency',
          city: 'Mumbai',
          state: 'Maharashtra',
          pin: '400001',
          phone: '9876543210',
        },
      },
    });
    assert.equal(checkoutRes.status, 200);
    // ₹350 x 2 + ₹50 fixed shipping = ₹750 (75000 paise)
    assert.equal(checkoutRes.data.amount, 75000);

    const rzpPaymentId = 'pay_test_12345';
    seedMockRzpPayment({
      rzpOrderId: checkoutRes.data.rzpOrderId,
      rzpPaymentId,
      amountPaise: 75000,
      status: 'captured',
    });

    const sig = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(`${checkoutRes.data.rzpOrderId}|${rzpPaymentId}`)
      .digest('hex');

    const verifyRes = await jsonRequest(srv.baseUrl, 'POST', '/payments/verify', {
      token: customer.token,
      body: {
        rzpOrderId: checkoutRes.data.rzpOrderId,
        rzpPaymentId,
        rzpSig: sig,
        orderId: checkoutRes.data.orderId,
      },
    });
    assert.equal(verifyRes.status, 200);

    const updatedProduct = await Product.findByPk(p1.id);
    assert.equal(updatedProduct.pStock, 3);
    const consumedRes = await InventoryReservation.findAll({
      where: { orderId: checkoutRes.data.orderId },
    });
    assert.equal(consumedRes.length, 1);
    assert.equal(consumedRes[0].state, 'CONSUMED');

    // Customer order history
    const historyRes = await jsonRequest(srv.baseUrl, 'GET', '/orders/history', {
      token: customer.token,
    });
    assert.equal(historyRes.status, 200);
    assert.equal(historyRes.data.length, 1);
    assert.equal(historyRes.data[0].status, 'PAID');

    // Seller fulfillment accessible to approvedSeller, blocked for unapprovedSeller
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'GET', '/orders/seller', { token: unapprovedSeller.token })).status,
      403
    );

    const sellerOrdersRes = await jsonRequest(srv.baseUrl, 'GET', '/orders/seller', {
      token: approvedSeller.token,
    });
    assert.equal(sellerOrdersRes.status, 200);
    assert.equal(sellerOrdersRes.data.length, 1);

    const invalidFsmRes = await jsonRequest(srv.baseUrl, 'PUT', `/orders/${checkoutRes.data.orderId}/status`, {
      token: approvedSeller.token,
      body: { status: 'DELIVERED' },
    });
    // Note: PAID -> DELIVERED skips SHIPPED and violates the FSM!
    assert.equal(invalidFsmRes.status, 400);

    const procRes = await jsonRequest(srv.baseUrl, 'PUT', `/orders/${checkoutRes.data.orderId}/status`, {
      token: approvedSeller.token,
      body: { status: 'PROCESSING' },
    });
    assert.equal(procRes.status, 200);

    const shipRes2 = await jsonRequest(srv.baseUrl, 'PUT', `/orders/${checkoutRes.data.orderId}/status`, {
      token: approvedSeller.token,
      body: { status: 'SHIPPED', carrier: 'BlueDart', trackingId: 'BD998877' },
    });
    assert.equal(shipRes2.status, 200);
    assert.equal(shipRes2.data.trackingId, 'BD998877');

    // Admin stats & user management preserved
    const adminStats = await jsonRequest(srv.baseUrl, 'GET', '/admin/stats', { token: admin.token });
    assert.equal(adminStats.status, 200);
    assert.equal(adminStats.data.totalSellers, 1);
    assert.equal(adminStats.data.unapprovedSellers, 1);
  });

  it('preserves review data and keeps review endpoints gated off by default feature flag', async () => {
    const customer = await createTestUser({ role: 'CUSTOMER' });
    const legacy = await createLegacyProduct({ sellerId: approvedSeller.user.id, status: 'ACTIVE', pStock: 4 });
    await Review.create({
      productId: legacy.id,
      userId: customer.user.id,
      rating: 5,
      comment: 'Preserved historical review',
    });

    // Disabled by default -> 404 on both nested and legacy review endpoints
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', `/products/${legacy.id}/reviews`)).status, 404);
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', `/reviews/${legacy.id}`)).status, 404);

    // When toggled true in env -> still works cleanly with preserved review data
    process.env.PRODUCT_REVIEWS_ENABLED = 'true';
    const enabledRes = await jsonRequest(srv.baseUrl, 'GET', `/products/${legacy.id}/reviews`);
    assert.equal(enabledRes.status, 200);
    assert.equal(enabledRes.data.reviews.length, 1);
    assert.equal(enabledRes.data.reviews[0].comment, 'Preserved historical review');
  });
});
