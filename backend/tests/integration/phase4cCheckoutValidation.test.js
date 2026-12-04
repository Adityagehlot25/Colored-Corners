const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const {
  sequelize,
  razorpayMockState,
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
  Cart,
  CartItem,
  Order,
  OrderItem,
  InventoryReservation,
} = require('../../src/models');
const productService = require('../../src/services/productService');

const BASE_ADDRESS = {
  recipientName: 'Ananya Verma',
  phone: '9876543210',
  flat: '402',
  building: 'Terracotta Residency',
  line2: 'Indiranagar 12th Main',
  pin: '560038',
  city: 'Bengaluru',
  state: 'Karnataka',
  country: 'India',
};

describe('Phase 4C Integration: Persisted Basket Validation, Financial Snapshots, Idempotency & Auth', () => {
  let srv;
  let seller;
  let customerA;
  let customerB;
  let suspendedCustomer;
  const originalEnv = {};

  before(async () => {
    await ensureTestSchema();
    srv = await startTestHttpServer();
  });

  beforeEach(async () => {
    await resetTestData();
    originalEnv.VARIANT_STOREFRONT_ENABLED = process.env.VARIANT_STOREFRONT_ENABLED;
    originalEnv.COMMERCE_MAX_ORDER_PAISE = process.env.COMMERCE_MAX_ORDER_PAISE;
    process.env.VARIANT_STOREFRONT_ENABLED = 'true';
    delete process.env.COMMERCE_MAX_ORDER_PAISE;

    seller = await createTestUser({ role: 'SELLER', isApprovedSeller: true });
    customerA = await createTestUser({ role: 'CUSTOMER', firstName: 'Ananya', lastName: 'Verma' });
    customerB = await createTestUser({ role: 'CUSTOMER', firstName: 'Vikram', lastName: 'Rao' });
    suspendedCustomer = await createTestUser({ role: 'CUSTOMER', isSuspended: true });
  });

  const restoreEnv = () => {
    for (const [k, v] of Object.entries(originalEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };

  after(async () => {
    restoreEnv();
    await srv.close();
    await sequelize.close();
  });

  it('enforces auth boundaries, public config secret-safety, empty basket rejection, and tampered field blocking', async () => {
    // Public config requires authentication and never returns secret keys
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/payments/config')).status, 401);
    const cfgRes = await jsonRequest(srv.baseUrl, 'GET', '/payments/config', {
      token: customerA.token,
    });
    assert.equal(cfgRes.status, 200);
    assert.equal(cfgRes.data.keyId, process.env.RAZORPAY_KEY_ID);
    assert.equal(cfgRes.data.environment, 'TEST');
    assert.equal(cfgRes.data.keySecret, undefined);
    assert.equal(cfgRes.data.webhookSecret, undefined);

    // Suspended customer rejected from checkout
    const suspRes = await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
      token: suspendedCustomer.token,
      body: { idempotencyKey: crypto.randomUUID(), shippingAddress: BASE_ADDRESS },
    });
    assert.equal(suspRes.status, 403);

    // Empty basket rejected cleanly
    const emptyRes = await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
      token: customerA.token,
      body: { idempotencyKey: crypto.randomUUID(), shippingAddress: BASE_ADDRESS },
    });
    assert.equal(emptyRes.status, 400);
    assert.equal(await Order.count(), 0);

    // Client-supplied cartItems, amount, status, totalAmount rejected with zero DB mutations
    const forgedRes = await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
      token: customerA.token,
      body: {
        idempotencyKey: crypto.randomUUID(),
        shippingAddress: BASE_ADDRESS,
        amount: 100,
        cartItems: [{ product: { id: crypto.randomUUID(), name: 'Fake' }, qty: 1 }],
      },
    });
    assert.equal(forgedRes.status, 400);
    assert.equal(await Order.count(), 0);
  });

  it('computes authoritative ₹50 shipping + line totals from persisted mixed basket, creates HELD reservations, freezes snapshots, and enforces MAX_ORDER_PAISE', async () => {
    const legacy = await createLegacyProduct({
      sellerId: seller.user.id,
      status: 'ACTIVE',
      price: '299.50',
      pStock: 5,
      name: 'Woven Coaster Set',
      imgs: ['https://res.cloudinary.com/test/image/upload/v1/coaster.jpg'],
    });

    const variantProd = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: {
        name: 'Artisan Quilt',
        category: 'Beddings',
        variants: [
          { attributes: { color: 'Terracotta', size: 'Queen' }, price: '1450.25', stock: 3, sku: 'QUILT-TER-Q' },
        ],
      },
    });
    await Product.update({ status: 'ACTIVE' }, { where: { id: variantProd.id } });
    const vQueen = variantProd.variants[0];

    await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      token: customerA.token,
      body: { productId: legacy.id, quantity: 2 },
    });
    await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      token: customerA.token,
      body: { productId: variantProd.id, variantId: vQueen.id, quantity: 1 },
    });

    // COMMERCE_MAX_ORDER_PAISE guardrail
    process.env.COMMERCE_MAX_ORDER_PAISE = '100000'; // ₹1000 cap
    const maxCapRes = await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
      token: customerA.token,
      body: { idempotencyKey: crypto.randomUUID(), shippingAddress: BASE_ADDRESS },
    });
    assert.equal(maxCapRes.status, 400);
    assert.equal(await Order.count(), 0);
    assert.equal(await InventoryReservation.count(), 0);
    delete process.env.COMMERCE_MAX_ORDER_PAISE;

    // Fetch server cart to build exact expectedQuote
    const cartRes = await jsonRequest(srv.baseUrl, 'GET', '/cart', { token: customerA.token });
    assert.equal(cartRes.status, 200);
    assert.equal(cartRes.data.items.length, 2);

    const idemKey = crypto.randomUUID();
    const expectedQuote = {
      subtotalPaise: 2 * 29950 + 145025, // 204925 paise = ₹2049.25
      shippingPaise: 5000,
      totalPaise: 2 * 29950 + 145025 + 5000, // 209925 paise = ₹2099.25
      lines: cartRes.data.items.map((item) => ({
        cartItemId: item.id,
        productId: item.productId,
        variantId: item.variantId || null,
        quantity: item.quantity,
        unitPricePaise: Math.round(Number(item.unitPrice) * 100),
      })),
    };

    const checkoutRes = await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
      token: customerA.token,
      body: {
        idempotencyKey: idemKey,
        shippingAddress: BASE_ADDRESS,
        expectedQuote,
      },
    });
    assert.equal(checkoutRes.status, 200);
    assert.equal(checkoutRes.data.amount, 209925);
    assert.equal(checkoutRes.data.currency, 'INR');
    assert.equal(checkoutRes.data.paymentState, 'AWAITING_PAYMENT');
    assert.equal(checkoutRes.data.environment, 'TEST');
    assert.ok(checkoutRes.data.reservationExpiresAt);

    // Physical stock NOT deducted yet while order is HELD/AWAITING_PAYMENT; HELD reservations created with 15-min TTL
    const reloadedOrder = await Order.findByPk(checkoutRes.data.orderId, {
      include: [{ model: OrderItem, as: 'items' }],
    });
    assert.equal(reloadedOrder.subtotal, '2049.25');
    assert.equal(reloadedOrder.shippingAmount, '50.00');
    assert.equal(reloadedOrder.amount, '2099.25');
    assert.equal(reloadedOrder.paymentEnvironment, 'TEST');
    assert.equal(reloadedOrder.items.length, 2);

    const ttlMs =
      new Date(reloadedOrder.reservationExpiresAt).getTime() - new Date(reloadedOrder.createdAt).getTime();
    assert.ok(ttlMs >= 890000 && ttlMs <= 910000, `Unexpected reservation TTL ms: ${ttlMs}`);

    const reservations = await InventoryReservation.findAll({ where: { orderId: reloadedOrder.id } });
    assert.equal(reservations.length, 2);
    assert.equal(reservations.every((r) => r.state === 'HELD'), true);

    // Seller edits catalog product price/name & variant attributes AFTER checkout: historical snapshot stays untouched!
    await jsonRequest(srv.baseUrl, 'PUT', `/products/${legacy.id}`, {
      token: seller.token,
      body: { name: 'Renamed Coaster', price: '999.00' },
    });

    const statusRes = await jsonRequest(
      srv.baseUrl,
      'GET',
      `/payments/orders/${reloadedOrder.id}/status`,
      { token: customerA.token }
    );
    assert.equal(statusRes.status, 200);
    const snapLegacyItem = statusRes.data.items.find((i) => i.productId === legacy.id);
    assert.equal(snapLegacyItem.priceAtPurchase, '299.50');
    assert.equal(snapLegacyItem.name, 'Woven Coaster Set');

    // Cross-user access to status / recover rejected (404 avoids leaking existence)
    assert.equal(
      (
        await jsonRequest(srv.baseUrl, 'GET', `/payments/orders/${reloadedOrder.id}/status`, {
          token: customerB.token,
        })
      ).status,
      404
    );
    assert.equal(
      (
        await jsonRequest(srv.baseUrl, 'POST', `/payments/checkout/${reloadedOrder.id}/recover`, {
          token: customerB.token,
        })
      ).status,
      404
    );

    // Active checkout session visible only to owner customerA
    const activeA = await jsonRequest(srv.baseUrl, 'GET', '/payments/checkout/active', {
      token: customerA.token,
    });
    assert.equal(activeA.status, 200);
    assert.equal(activeA.data.activeOrder?.orderId, reloadedOrder.id);

    const activeB = await jsonRequest(srv.baseUrl, 'GET', '/payments/checkout/active', {
      token: customerB.token,
    });
    assert.equal(activeB.status, 200);
    assert.equal(activeB.data.activeOrder, null);
  });

  it('enforces idempotency reuse vs conflict semantics, quote drift 409, pre-order & unavailable variant rejection', async () => {
    const legacy = await createLegacyProduct({
      sellerId: seller.user.id,
      status: 'ACTIVE',
      price: '400.00',
      pStock: 4,
    });

    await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      token: customerA.token,
      body: { productId: legacy.id, quantity: 1 },
    });

    // Quote drift check when expectedQuote disagrees with current DB price (e.g. seller updated price)
    const staleQuoteRes = await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
      token: customerA.token,
      body: {
        idempotencyKey: crypto.randomUUID(),
        shippingAddress: BASE_ADDRESS,
        expectedQuote: {
          subtotalPaise: 30000,
          shippingPaise: 5000,
          totalPaise: 35000,
          lines: [
            {
              cartItemId: (await CartItem.findOne()).id,
              productId: legacy.id,
              variantId: null,
              quantity: 1,
              unitPricePaise: 30000,
            },
          ],
        },
      },
    });
    assert.equal(staleQuoteRes.status, 409);
    assert.equal(await Order.count(), 0);

    // Same idempotencyKey + same payload returns same Razorpay/Local order without duplicate gateway calls
    const key1 = 'idem-same-key-000001';
    const r1 = await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
      token: customerA.token,
      body: { idempotencyKey: key1, shippingAddress: BASE_ADDRESS },
    });
    assert.equal(r1.status, 200);
    const r2 = await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
      token: customerA.token,
      body: { idempotencyKey: key1, shippingAddress: BASE_ADDRESS },
    });
    assert.equal(r2.status, 200);
    assert.equal(r2.data.orderId, r1.data.orderId);
    assert.equal(r2.data.rzpOrderId, r1.data.rzpOrderId);
    assert.equal(razorpayMockState.createOrderCalls.length, 1);

    // Same idempotencyKey + different shipping address rejected with 409
    const rDiffAddr = await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
      token: customerA.token,
      body: {
        idempotencyKey: key1,
        shippingAddress: { ...BASE_ADDRESS, flat: '999Z' },
      },
    });
    assert.equal(rDiffAddr.status, 409);

    // Same key string used by a DIFFERENT user works independently
    await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      token: customerB.token,
      body: { productId: legacy.id, quantity: 1 },
    });
    const rOtherUser = await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
      token: customerB.token,
      body: { idempotencyKey: key1, shippingAddress: BASE_ADDRESS },
    });
    assert.equal(rOtherUser.status, 200);
    assert.notEqual(rOtherUser.data.orderId, r1.data.orderId);

    // Pre-order and disabled-variant items already in cart must fail atomically before creating Order
    const preOrderProd = await createLegacyProduct({
      sellerId: seller.user.id,
      status: 'ACTIVE',
      isPre: true,
      price: '500.00',
      pStock: 5,
    });
    const preUser = await createTestUser({ role: 'CUSTOMER' });
    const preCart = await Cart.create({ userId: preUser.user.id });
    await CartItem.create({ cartId: preCart.id, productId: preOrderProd.id, variantId: null, quantity: 1 });
    const preCheckout = await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
      token: preUser.token,
      body: { idempotencyKey: crypto.randomUUID(), shippingAddress: BASE_ADDRESS },
    });
    assert.equal(preCheckout.status, 409);

    const varProd = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: {
        name: 'Bowl',
        category: 'Tableware',
        variants: [
          { attributes: { color: 'Ash' }, price: '300.00', stock: 3, isActive: true },
          { attributes: { color: 'Coal' }, price: '300.00', stock: 3, isActive: false },
        ],
      },
    });
    await Product.update({ status: 'ACTIVE' }, { where: { id: varProd.id } });
    const disabledVariant = varProd.variants.find((v) => v.isActive === false);
    const disUser = await createTestUser({ role: 'CUSTOMER' });
    const disCart = await Cart.create({ userId: disUser.user.id });
    await CartItem.create({
      cartId: disCart.id,
      productId: varProd.id,
      variantId: disabledVariant.id,
      quantity: 1,
    });
    const disCheckout = await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
      token: disUser.token,
      body: { idempotencyKey: crypto.randomUUID(), shippingAddress: BASE_ADDRESS },
    });
    assert.equal(disCheckout.status, 409);
  });
});
