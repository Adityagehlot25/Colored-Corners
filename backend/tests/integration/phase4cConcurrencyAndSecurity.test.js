const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const {
  sequelize,
  razorpayMockState,
  seedMockRzpPayment,
  ensureTestSchema,
  resetTestData,
  startTestHttpServer,
  createTestUser,
  createLegacyProduct,
  jsonRequest,
} = require('../helpers/testDb');
const {
  Product,
  ProductVariant,
  Order,
  OrderItem,
  InventoryReservation,
} = require('../../src/models');
const productService = require('../../src/services/productService');

const ADDRESS_A = {
  recipientName: 'Buyer One',
  phone: '9876543210',
  flat: '101',
  building: 'Clay Apartments',
  pin: '400001',
  city: 'Mumbai',
  state: 'Maharashtra',
};

const ADDRESS_B = {
  recipientName: 'Buyer Two',
  phone: '9876501234',
  flat: '202',
  building: 'Stone Tower',
  pin: '560001',
  city: 'Bengaluru',
  state: 'Karnataka',
};

describe('Phase 4C Integration: Concurrency Races, Last-Unit Protection & Authorization Bypass Guards', () => {
  let srv;
  let sellerA;
  let sellerB;
  let buyer1;
  let buyer2;
  const originalStorefrontFlag = process.env.VARIANT_STOREFRONT_ENABLED;

  before(async () => {
    await ensureTestSchema();
    srv = await startTestHttpServer();
  });

  beforeEach(async () => {
    await resetTestData();
    process.env.VARIANT_STOREFRONT_ENABLED = 'true';
    sellerA = await createTestUser({ role: 'SELLER', isApprovedSeller: true });
    sellerB = await createTestUser({ role: 'SELLER', isApprovedSeller: true });
    buyer1 = await createTestUser({ role: 'CUSTOMER' });
    buyer2 = await createTestUser({ role: 'CUSTOMER' });
  });

  after(async () => {
    if (originalStorefrontFlag === undefined) delete process.env.VARIANT_STOREFRONT_ENABLED;
    else process.env.VARIANT_STOREFRONT_ENABLED = originalStorefrontFlag;
    await srv.close();
    await sequelize.close();
  });

  it('prevents two concurrent buyers from overselling the last legacy OR variant unit on checkout', async () => {
    const prod = await productService.createManagedProduct({
      sellerId: sellerA.user.id,
      payload: {
        name: 'One-of-One Vase',
        category: 'Tableware',
        variants: [{ attributes: { color: 'Cobalt' }, price: '1100.00', stock: 1, sku: 'VASE-COB-1' }],
      },
    });
    await Product.update({ status: 'ACTIVE' }, { where: { id: prod.id } });
    const v1 = prod.variants[0];

    await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      token: buyer1.token,
      body: { productId: prod.id, variantId: v1.id, quantity: 1 },
    });
    await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      token: buyer2.token,
      body: { productId: prod.id, variantId: v1.id, quantity: 1 },
    });

    const [res1, res2] = await Promise.all([
      jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
        token: buyer1.token,
        body: { idempotencyKey: crypto.randomUUID(), shippingAddress: ADDRESS_A },
      }),
      jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
        token: buyer2.token,
        body: { idempotencyKey: crypto.randomUUID(), shippingAddress: ADDRESS_B },
      }),
    ]);

    const statuses = [res1.status, res2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409]);

    assert.equal(await Order.count(), 1);
    assert.equal(await OrderItem.count(), 1);
    assert.equal(await InventoryReservation.count({ where: { state: 'HELD' } }), 1);

    // Physical stock unchanged while HELD
    assert.equal((await ProductVariant.findByPk(v1.id)).stock, 1);
  });

  it('serializes concurrent checkout initiation against seller stock reduction without allowing HELD > stock', async () => {
    const legacy = await createLegacyProduct({
      sellerId: sellerA.user.id,
      status: 'ACTIVE',
      price: '450.00',
      pStock: 3,
    });

    await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      token: buyer1.token,
      body: { productId: legacy.id, quantity: 2 },
    });

    const [chkRes, sellerEditRes] = await Promise.all([
      jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
        token: buyer1.token,
        body: { idempotencyKey: crypto.randomUUID(), shippingAddress: ADDRESS_A },
      }),
      jsonRequest(srv.baseUrl, 'PUT', `/products/${legacy.id}`, {
        token: sellerA.token,
        body: { pStock: 1 },
      }),
    ]);

    const reloaded = await Product.findByPk(legacy.id);
    const heldRows = await InventoryReservation.findAll({
      where: { productId: legacy.id, state: 'HELD' },
    });
    const totalHeld = heldRows.reduce((s, r) => s + r.quantity, 0);

    // Either checkout won first (so stock edit below 2 rejected with 409) OR stock reduced to 1 first (so qty 2 checkout rejected with 409)
    assert.ok(totalHeld <= reloaded.pStock, `Held (${totalHeld}) exceeded physical stock (${reloaded.pStock})`);
    assert.notEqual(chkRes.status, sellerEditRes.status);
  });

  it('collapses simultaneous duplicate checkout clicks with the same idempotencyKey into one Order and one Razorpay call', async () => {
    const prod = await createLegacyProduct({
      sellerId: sellerA.user.id,
      status: 'ACTIVE',
      price: '600.00',
      pStock: 5,
    });

    await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      token: buyer1.token,
      body: { productId: prod.id, quantity: 2 },
    });

    const sharedKey = 'double-click-idem-key-0001';
    const [r1, r2, r3] = await Promise.all([
      jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
        token: buyer1.token,
        body: { idempotencyKey: sharedKey, shippingAddress: ADDRESS_A },
      }),
      jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
        token: buyer1.token,
        body: { idempotencyKey: sharedKey, shippingAddress: ADDRESS_A },
      }),
      jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
        token: buyer1.token,
        body: { idempotencyKey: sharedKey, shippingAddress: ADDRESS_A },
      }),
    ]);

    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r3.status, 200);
    assert.equal(r1.data.orderId, r2.data.orderId);
    assert.equal(r1.data.orderId, r3.data.orderId);
    assert.equal(r1.data.rzpOrderId, r2.data.rzpOrderId);
    assert.equal(await Order.count(), 1);
    assert.equal(await InventoryReservation.count(), 1);
    assert.equal(razorpayMockState.createOrderCalls.length, 1);
  });

  it('closes PENDING -> PAID manual bypass, blocks fulfillment of unfinalized Phase 4C orders, and enforces seller ownership on order status updates', async () => {
    const prodA = await createLegacyProduct({
      sellerId: sellerA.user.id,
      status: 'ACTIVE',
      price: '500.00',
      pStock: 4,
    });
    const admin = await createTestUser({ role: 'ADMIN' });

    await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      token: buyer1.token,
      body: { productId: prodA.id, quantity: 1 },
    });

    const chk = await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
      token: buyer1.token,
      body: { idempotencyKey: crypto.randomUUID(), shippingAddress: ADDRESS_A },
    });
    assert.equal(chk.status, 200);
    const orderId = chk.data.orderId;

    // 1. Neither sellerA nor ADMIN can manually transition PENDING -> PAID
    for (const actor of [sellerA, admin]) {
      const bypass = await jsonRequest(srv.baseUrl, 'PUT', `/orders/${orderId}/status`, {
        token: actor.token,
        body: { status: 'PAID' },
      });
      assert.equal(bypass.status, 400);
    }

    // 2. Unfinalized Phase 4C order cannot appear in seller orders or be manually cancelled while awaiting payment
    const sellerOrdersPending = await jsonRequest(srv.baseUrl, 'GET', '/orders/seller', {
      token: sellerA.token,
    });
    assert.equal(sellerOrdersPending.status, 200);
    assert.equal(sellerOrdersPending.data.length, 0);

    const cancelPending = await jsonRequest(srv.baseUrl, 'PUT', `/orders/${orderId}/status`, {
      token: sellerA.token,
      body: { status: 'CANCELLED' },
    });
    assert.equal(cancelPending.status, 409);

    // 3. Finalize legitimately via verify
    const payId = 'pay_authz_ok_1';
    seedMockRzpPayment({
      rzpOrderId: chk.data.rzpOrderId,
      rzpPaymentId: payId,
      amountPaise: chk.data.amount,
      status: 'captured',
    });
    const sig = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(`${chk.data.rzpOrderId}|${payId}`)
      .digest('hex');

    const verRes = await jsonRequest(srv.baseUrl, 'POST', '/payments/verify', {
      token: buyer1.token,
      body: { orderId, rzpOrderId: chk.data.rzpOrderId, rzpPaymentId: payId, rzpSig: sig },
    });
    assert.equal(verRes.status, 200);

    // 4. Centralized internal fulfillment: approved internal Seller B can fulfill studio orders; invalid skips stay blocked
    const skipShipBlocked = await jsonRequest(srv.baseUrl, 'PUT', `/orders/${orderId}/status`, {
      token: sellerB.token,
      body: { status: 'SHIPPED' },
    });
    assert.equal(skipShipBlocked.status, 400);

    const procByTeamSeller = await jsonRequest(srv.baseUrl, 'PUT', `/orders/${orderId}/status`, {
      token: sellerB.token,
      body: { status: 'PROCESSING' },
    });
    assert.equal(procByTeamSeller.status, 200);

    // Pre-dispatch cancellation from PROCESSING via status transition or /cancel is permitted and opens resolution
    const cancelPreDispatch = await jsonRequest(srv.baseUrl, 'PUT', `/orders/${orderId}/status`, {
      token: sellerA.token,
      body: { status: 'CANCELLED', reason: 'Customer changed shipping request' },
    });
    assert.equal(cancelPreDispatch.status, 200);
    assert.equal(cancelPreDispatch.data.status, 'CANCELLED');
    assert.equal(cancelPreDispatch.data.paymentState, 'MANUAL_RESOLUTION_REQUIRED');
  });
});
