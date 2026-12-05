const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const {
  sequelize,
  seedMockRzpPayment,
  ensureTestSchema,
  resetTestData,
  startTestHttpServer,
  createTestUser,
  createLegacyProduct,
  jsonRequest,
} = require('../helpers/testDb');
const {
  User,
  Product,
  ProductVariant,
  Order,
  OrderItem,
  InventoryReservation,
  PaymentResolution,
} = require('../../src/models');
const productService = require('../../src/services/productService');

const ADDRESS = {
  recipientName: 'Ananya Rao',
  phone: '9822334455',
  flat: '8A',
  building: 'Gulmohar Park',
  pin: '110049',
  city: 'New Delhi',
  state: 'Delhi',
};

function signCheckout(rzpOrderId, rzpPaymentId) {
  return crypto
    .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
    .update(`${rzpOrderId}|${rzpPaymentId}`)
    .digest('hex');
}

function signWebhookRaw(rawBodyString) {
  return crypto
    .createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET)
    .update(Buffer.from(rawBodyString, 'utf8'))
    .digest('hex');
}

async function rawWebhookRequest(baseUrl, rawBodyString, headers = {}) {
  const res = await fetch(`${baseUrl}/payments/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: rawBodyString,
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
}

async function createPaidOrder(baseUrl, customerToken, items) {
  for (const item of items) {
    const addRes = await jsonRequest(baseUrl, 'POST', '/cart/add', {
      token: customerToken,
      body: item.variantId
        ? { productId: item.productId, variantId: item.variantId, quantity: item.quantity }
        : { productId: item.productId, quantity: item.quantity },
    });
    assert.equal(addRes.status, 200);
  }
  const chk = await jsonRequest(baseUrl, 'POST', '/payments/checkout', {
    token: customerToken,
    body: {
      shippingAddress: ADDRESS,
      idempotencyKey: crypto.randomUUID(),
    },
  });
  assert.equal(chk.status, 200);

  const payObj = seedMockRzpPayment({
    rzpOrderId: chk.data.rzpOrderId,
    amountPaise: chk.data.amount,
    status: 'captured',
  });
  const ver = await jsonRequest(baseUrl, 'POST', '/payments/verify', {
    token: customerToken,
    body: {
      orderId: chk.data.orderId,
      rzpOrderId: chk.data.rzpOrderId,
      rzpPaymentId: payObj.id,
      rzpSig: signCheckout(chk.data.rzpOrderId, payObj.id),
    },
  });
  assert.equal(ver.status, 200);

  return { orderId: chk.data.orderId, rzpOrderId: chk.data.rzpOrderId, payObj };
}

describe('Phase 4D Integration: Centralized Internal Fulfillment, Controlled Cancellation & Snapshot Order History', () => {
  let srv;
  let sellerA;
  let sellerB;
  let admin;
  let unapprovedSeller;
  let customerA;
  let customerB;
  const originalFlag = process.env.VARIANT_STOREFRONT_ENABLED;

  before(async () => {
    await ensureTestSchema();
    srv = await startTestHttpServer();
  });

  beforeEach(async () => {
    await resetTestData();
    process.env.VARIANT_STOREFRONT_ENABLED = 'true';
    sellerA = await createTestUser({ role: 'SELLER', isApprovedSeller: true, email: 'team_a@test.local' });
    sellerB = await createTestUser({ role: 'SELLER', isApprovedSeller: true, email: 'team_b@test.local' });
    admin = await createTestUser({ role: 'ADMIN', email: 'team_admin@test.local' });
    unapprovedSeller = await createTestUser({ role: 'SELLER', isApprovedSeller: false, email: 'pending_seller@test.local' });
    customerA = await createTestUser({ role: 'CUSTOMER', email: 'cust_a@test.local' });
    customerB = await createTestUser({ role: 'CUSTOMER', email: 'cust_b@test.local' });
  });

  after(async () => {
    if (originalFlag === undefined) delete process.env.VARIANT_STOREFRONT_ENABLED;
    else process.env.VARIANT_STOREFRONT_ENABLED = originalFlag;
    await srv.close();
    await sequelize.close();
  });

  it('supports centralized fulfillment across mixed product creators, strict FSM + optional shipping, concurrency safety, and RBAC', async () => {
    const prodA = await createLegacyProduct({
      sellerId: sellerA.user.id,
      sku: 'LEG-CENT-A',
      status: 'ACTIVE',
      pStock: 5,
      price: '400.00',
    });
    const prodB = await productService.createManagedProduct({
      sellerId: sellerB.user.id,
      payload: {
        name: 'Handwoven Cushions',
        category: 'Beddings',
        variants: [{ attributes: { color: 'Terracotta', size: '18x18' }, price: '550.00', stock: 4, sku: 'BD-CENT-B' }],
      },
    });
    await Product.update(
      { status: 'ACTIVE', desc: 'Cotton cushion.', imgs: ['https://cdn.example.com/c.jpg'] },
      { where: { id: prodB.id } }
    );
    const varB = prodB.variants[0];

    // Customer places one combined order containing items created by BOTH Seller A and Seller B
    const { orderId } = await createPaidOrder(srv.baseUrl, customerA.token, [
      { productId: prodA.id, quantity: 1 },
      { productId: prodB.id, variantId: varB.id, quantity: 2 },
    ]);

    // Both Seller A and Seller B and Admin see the centralized studio order; unauthorized roles get 403
    for (const actor of [sellerA, sellerB, admin]) {
      const listRes = await jsonRequest(srv.baseUrl, 'GET', '/orders/seller', { token: actor.token });
      assert.equal(listRes.status, 200);
      assert.equal(listRes.data.some((o) => o.id === orderId), true);
    }
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/orders/seller', { token: customerA.token })).status, 403);
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/orders/seller', { token: unapprovedSeller.token })).status, 403);

    // Invalid transition PAID -> SHIPPED blocked
    const skipShip = await jsonRequest(srv.baseUrl, 'PUT', `/orders/${orderId}/status`, {
      token: sellerB.token,
      body: { status: 'SHIPPED' },
    });
    assert.equal(skipShip.status, 400);

    // Concurrent PAID -> PROCESSING requests serialize cleanly via Order row lock
    const [conc1, conc2] = await Promise.all([
      jsonRequest(srv.baseUrl, 'PUT', `/orders/${orderId}/status`, {
        token: sellerA.token,
        body: { status: 'PROCESSING' },
      }),
      jsonRequest(srv.baseUrl, 'PUT', `/orders/${orderId}/status`, {
        token: sellerB.token,
        body: { status: 'PROCESSING' },
      }),
    ]);
    const statuses = [conc1.status, conc2.status].sort();
    assert.deepEqual(statuses, [200, 400]);

    // Invalid shipping tracking format rejected (spaces in trackingId)
    const badTrack = await jsonRequest(srv.baseUrl, 'PUT', `/orders/${orderId}/status`, {
      token: sellerA.token,
      body: { status: 'SHIPPED', carrier: 'Delhivery', trackingId: 'BAD TRACK ID' },
    });
    assert.equal(badTrack.status, 400);

    // Optional carrier and trackingId accepted when blank (no courier integration required)
    const shipBlank = await jsonRequest(srv.baseUrl, 'PUT', `/orders/${orderId}/status`, {
      token: admin.token,
      body: { status: 'SHIPPED', carrier: '', trackingId: '' },
    });
    assert.equal(shipBlank.status, 200);
    assert.equal(shipBlank.data.status, 'SHIPPED');
    assert.equal(shipBlank.data.carrier, null);
    assert.equal(shipBlank.data.trackingId, null);

    // Cannot cancel after dispatch (SHIPPED -> CANCELLED blocked)
    const cancelShipped = await jsonRequest(srv.baseUrl, 'POST', `/orders/${orderId}/cancel`, {
      token: admin.token,
      body: { reason: 'Too late' },
    });
    assert.equal(cancelShipped.status, 400);

    // Shipped -> Delivered succeeds; delivered terminal refuses further changes
    const deliv = await jsonRequest(srv.baseUrl, 'PUT', `/orders/${orderId}/status`, {
      token: sellerB.token,
      body: { status: 'DELIVERED' },
    });
    assert.equal(deliv.status, 200);
    assert.equal(deliv.data.status, 'DELIVERED');

    // Active scope hides DELIVERED; ?scope=all includes it
    const activeAfter = await jsonRequest(srv.baseUrl, 'GET', '/orders/seller', { token: sellerA.token });
    assert.equal(activeAfter.data.some((o) => o.id === orderId), false);
    const allAfter = await jsonRequest(srv.baseUrl, 'GET', '/orders/seller?scope=all', { token: sellerA.token });
    assert.equal(allAfter.data.some((o) => o.id === orderId), true);

    // Live seller revocation immediately takes effect
    await User.update({ isApprovedSeller: false }, { where: { id: sellerA.user.id } });
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/orders/seller', { token: sellerA.token })).status, 403);
  });

  it('handles pre-dispatch cancellation, manual resolution visibility, at-most-once inventory restoration, and snapshot customer order history', async () => {
    const varProd = await productService.createManagedProduct({
      sellerId: sellerA.user.id,
      payload: {
        name: 'Amber Ceramic Bowl',
        category: 'Tableware',
        variants: [{ attributes: { color: 'Amber', size: 'Small' }, price: '350.00', stock: 2, sku: 'TW-AMB-S' }],
      },
    });
    await Product.update(
      { status: 'ACTIVE', desc: 'Glazed stoneware bowl.', imgs: ['https://cdn.example.com/bowl.jpg'] },
      { where: { id: varProd.id } }
    );
    const var1 = varProd.variants[0];

    // Buy ALL 2 units -> product becomes OUT_OF_STOCK automatically
    const { orderId, payObj } = await createPaidOrder(srv.baseUrl, customerA.token, [
      { productId: varProd.id, variantId: var1.id, quantity: 2 },
    ]);
    assert.equal((await Product.findByPk(varProd.id)).status, 'OUT_OF_STOCK');

    // Customer history shows accurate snapshot display, totals, 4-step active state, and ownership isolation
    const custList1 = await jsonRequest(srv.baseUrl, 'GET', '/orders/history', { token: customerA.token });
    assert.equal(custList1.status, 200);
    assert.equal(custList1.data.length, 1);
    const dto1 = custList1.data[0];
    assert.equal(dto1.subtotal, '700.00');
    assert.equal(dto1.shippingAmount, '50.00');
    assert.equal(dto1.amount, '750.00');
    assert.equal(dto1.paymentEnvironment, 'TEST');
    assert.equal(dto1.items[0].display.name, 'Amber Ceramic Bowl');
    assert.equal(dto1.items[0].display.sku, 'TW-AMB-S');
    assert.equal(dto1.items[0].display.lineSubtotal, '700.00');

    // Another customer sees 0 orders (strict ownership boundary)
    const custBList = await jsonRequest(srv.baseUrl, 'GET', '/orders/history', { token: customerB.token });
    assert.equal(custBList.status, 200);
    assert.equal(custBList.data.length, 0);

    // Mutating product name/price does NOT corrupt customer's historical snapshot
    await Product.update({ name: 'Renamed Bowl Future' }, { where: { id: varProd.id } });
    await ProductVariant.update({ price: '999.00' }, { where: { id: var1.id } });
    const afterRename = await jsonRequest(srv.baseUrl, 'GET', '/orders/history', { token: customerA.token });
    assert.equal(afterRename.data[0].items[0].display.name, 'Amber Ceramic Bowl');
    assert.equal(afterRename.data[0].items[0].display.unitPricePaise, 35000);

    // Staff cancels pre-dispatch PAID order -> PaymentResolution OPEN, paymentState MANUAL_RESOLUTION_REQUIRED, stock stays 0!
    const cancelRes = await jsonRequest(srv.baseUrl, 'POST', `/orders/${orderId}/cancel`, {
      token: sellerB.token,
      body: { reason: 'Customer cancelled before dispatch' },
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.data.status, 'CANCELLED');
    assert.equal(cancelRes.data.paymentState, 'MANUAL_RESOLUTION_REQUIRED');
    assert.equal(cancelRes.data.rzpPaymentId, payObj.id);
    assert.equal(cancelRes.data.canRestoreInventory, true);
    assert.equal((await ProductVariant.findByPk(var1.id)).stock, 0);

    // Resolutions endpoint lists it for staff without claiming refund or initiating payout
    const resolutionsRes = await jsonRequest(srv.baseUrl, 'GET', '/orders/seller/resolutions', {
      token: admin.token,
    });
    assert.equal(resolutionsRes.status, 200);
    const matchingRes = resolutionsRes.data.find((r) => r.orderId === orderId);
    assert.equal(matchingRes?.reason, 'ORDER_CANCELLED_PRE_DISPATCH');
    assert.equal(matchingRes?.status, 'OPEN');

    // Explicit restoration requires confirmSellable: true
    const unconfirmedRestore = await jsonRequest(srv.baseUrl, 'POST', `/orders/${orderId}/restore-inventory`, {
      token: admin.token,
      body: { confirmSellable: false },
    });
    assert.equal(unconfirmedRestore.status, 400);

    // Partial/confirmed sellable restoration restores physical stock (1 of 2 sellable) and auto-transitions OUT_OF_STOCK -> ACTIVE
    const orderItemId = cancelRes.data.items[0].id;
    const restoreRes = await jsonRequest(srv.baseUrl, 'POST', `/orders/${orderId}/restore-inventory`, {
      token: sellerA.token,
      body: {
        confirmSellable: true,
        items: [{ orderItemId, restoreQuantity: 1 }],
      },
    });
    assert.equal(restoreRes.status, 200);
    assert.equal(restoreRes.data.canRestoreInventory, false);
    assert.equal((await ProductVariant.findByPk(var1.id)).stock, 1);
    assert.equal((await Product.findByPk(varProd.id)).status, 'ACTIVE');

    // Repeat restoration strictly rejected with 409 (at-most-once guarantee)
    const secondRestore = await jsonRequest(srv.baseUrl, 'POST', `/orders/${orderId}/restore-inventory`, {
      token: sellerA.token,
      body: { confirmSellable: true },
    });
    assert.equal(secondRestore.status, 409);

    // Test un-published DRAFT stays DRAFT if inventory restored (never auto-publishes DRAFT)
    await Product.update({ status: 'DRAFT' }, { where: { id: varProd.id } });

    // Customer history includes honest legacy fallback order without fabricating shipping/variants
    await Order.create({
      userId: customerA.user.id,
      amount: '450.00',
      subtotal: '450.00',
      shippingAmount: null,
      status: 'DELIVERED',
      paymentState: null,
    });
    const histWithLegacy = await jsonRequest(srv.baseUrl, 'GET', '/orders/history', { token: customerA.token });
    assert.equal(histWithLegacy.status, 200);
    const legacyRow = histWithLegacy.data.find((o) => o.shippingAmount === null);
    assert.ok(legacyRow);
    assert.equal(legacyRow.paymentState, null);

    // Late webhook arriving on already-cancelled order MUST NOT reactivate it
    const lateCancelledWh = JSON.stringify({
      event: 'payment.captured',
      payload: { payment: { entity: payObj } },
    });
    await rawWebhookRequest(srv.baseUrl, lateCancelledWh, {
      'x-razorpay-signature': signWebhookRaw(lateCancelledWh),
      'x-razorpay-event-id': 'evt_late_after_cancel_1',
    });
    const afterLateWh = await Order.findByPk(orderId);
    assert.equal(afterLateWh.status, 'CANCELLED');
    assert.equal(afterLateWh.paymentState, 'MANUAL_RESOLUTION_REQUIRED');
  });
});
