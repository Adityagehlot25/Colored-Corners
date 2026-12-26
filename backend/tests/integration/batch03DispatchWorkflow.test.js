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
const { Order } = require('../../src/models');

const ADDRESS = {
  recipientName: 'Rohan Joshi',
  phone: '9822001122',
  flat: '502',
  building: 'Silver Oak Residency',
  pin: '400703',
  city: 'Navi Mumbai',
  state: 'Maharashtra',
};

function signCheckout(rzpOrderId, rzpPaymentId) {
  return crypto
    .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
    .update(`${rzpOrderId}|${rzpPaymentId}`)
    .digest('hex');
}

async function createPaidOrder(baseUrl, customerToken, productId) {
  const addRes = await jsonRequest(baseUrl, 'POST', '/cart/add', {
    token: customerToken,
    body: { productId, quantity: 1 },
  });
  assert.equal(addRes.status, 200);

  const chk = await jsonRequest(baseUrl, 'POST', '/payments/checkout', {
    token: customerToken,
    body: { shippingAddress: ADDRESS, idempotencyKey: crypto.randomUUID() },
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
  return chk.data.orderId;
}

describe('Batch 03 Checkpoint 3: Manual Dispatch Workflow & Leading-Zero Tracking Preservation', () => {
  let srv;
  let staff;
  let unapproved;
  let customerA;
  let customerB;
  let product;

  before(async () => {
    await ensureTestSchema();
    srv = await startTestHttpServer();
  });

  beforeEach(async () => {
    await resetTestData();
    staff = await createTestUser({ role: 'SELLER', isApprovedSeller: true, email: 'disp_staff@test.local' });
    unapproved = await createTestUser({ role: 'SELLER', isApprovedSeller: false, email: 'disp_unapp@test.local' });
    customerA = await createTestUser({ role: 'CUSTOMER', email: 'disp_a@test.local' });
    customerB = await createTestUser({ role: 'CUSTOMER', email: 'disp_b@test.local' });
    product = await createLegacyProduct({
      sellerId: staff.user.id,
      sku: 'DISP-ITEM-1',
      price: '600.00',
      pStock: 10,
      status: 'ACTIVE',
    });
  });

  after(async () => {
    await srv.close();
    await sequelize.close();
  });

  it('progresses PAID -> PROCESSING -> SHIPPED (no tracking) -> DELIVERED and reflects status in customer history', async () => {
    const orderId = await createPaidOrder(srv.baseUrl, customerA.token, product.id);

    // Unauthorized updates blocked
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'PUT', `/orders/${orderId}/status`, {
        token: customerA.token,
        body: { status: 'PROCESSING' },
      })).status,
      403
    );
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'PUT', `/orders/${orderId}/status`, {
        token: unapproved.token,
        body: { status: 'PROCESSING' },
      })).status,
      403
    );
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'PUT', `/orders/${orderId}/status`, {
        body: { status: 'PROCESSING' },
      })).status,
      401
    );

    // Invalid skips blocked
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'PUT', `/orders/${orderId}/status`, {
        token: staff.token,
        body: { status: 'SHIPPED' },
      })).status,
      400
    );
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'PUT', `/orders/${orderId}/status`, {
        token: staff.token,
        body: { status: 'DELIVERED' },
      })).status,
      400
    );

    // PAID -> PROCESSING
    const proc = await jsonRequest(srv.baseUrl, 'PUT', `/orders/${orderId}/status`, {
      token: staff.token,
      body: { status: 'PROCESSING' },
    });
    assert.equal(proc.status, 200);
    assert.equal(proc.data.status, 'PROCESSING');

    // Manual local dispatch with NO carrier/tracking
    const shippedLocal = await jsonRequest(srv.baseUrl, 'PUT', `/orders/${orderId}/status`, {
      token: staff.token,
      body: { status: 'SHIPPED', carrier: '', trackingId: '' },
    });
    assert.equal(shippedLocal.status, 200);
    assert.equal(shippedLocal.data.status, 'SHIPPED');
    assert.equal(shippedLocal.data.carrier, null);
    assert.equal(shippedLocal.data.trackingId, null);

    // Customer A sees SHIPPED with null tracking; Customer B cannot see it
    const histA = await jsonRequest(srv.baseUrl, 'GET', '/orders/history', { token: customerA.token });
    assert.equal(histA.status, 200);
    assert.equal(histA.data[0].status, 'SHIPPED');
    assert.equal(histA.data[0].carrier, null);
    assert.equal(histA.data[0].trackingId, null);
    assert.equal(histA.data[0].paymentState, 'FINALIZED');

    const histB = await jsonRequest(srv.baseUrl, 'GET', '/orders/history', { token: customerB.token });
    assert.equal(histB.status, 200);
    assert.equal(histB.data.length, 0);

    // SHIPPED -> DELIVERED
    const deliv = await jsonRequest(srv.baseUrl, 'PUT', `/orders/${orderId}/status`, {
      token: staff.token,
      body: { status: 'DELIVERED' },
    });
    assert.equal(deliv.status, 200);
    assert.equal(deliv.data.status, 'DELIVERED');

    // Terminal DELIVERED rejects further transitions
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'PUT', `/orders/${orderId}/status`, {
        token: staff.token,
        body: { status: 'SHIPPED' },
      })).status,
      400
    );

    const histADeliv = await jsonRequest(srv.baseUrl, 'GET', '/orders/history', { token: customerA.token });
    assert.equal(histADeliv.data[0].status, 'DELIVERED');
  });

  it('preserves optional carrier and leading-zero tracking ID strings verbatim and blocks manual PENDING -> PAID', async () => {
    const orderId = await createPaidOrder(srv.baseUrl, customerA.token, product.id);
    const leadingZeroId = '000456789012';

    assert.equal(
      (await jsonRequest(srv.baseUrl, 'PUT', `/orders/${orderId}/status`, {
        token: staff.token,
        body: { status: 'PROCESSING' },
      })).status,
      200
    );

    const shipped = await jsonRequest(srv.baseUrl, 'PUT', `/orders/${orderId}/status`, {
      token: staff.token,
      body: {
        status: 'SHIPPED',
        carrier: 'Blue Dart Surface',
        trackingId: leadingZeroId,
      },
    });
    assert.equal(shipped.status, 200);
    assert.equal(shipped.data.carrier, 'Blue Dart Surface');
    assert.equal(shipped.data.trackingId, leadingZeroId);

    const persisted = await Order.findByPk(orderId);
    assert.equal(persisted.trackingId, leadingZeroId);

    const histA = await jsonRequest(srv.baseUrl, 'GET', '/orders/history', { token: customerA.token });
    assert.equal(histA.data[0].carrier, 'Blue Dart Surface');
    assert.equal(histA.data[0].trackingId, leadingZeroId);

    // Manual PENDING -> PAID remains strictly blocked
    const pendingOrder = await Order.create({
      userId: customerA.user.id,
      amount: '650.00',
      subtotal: '600.00',
      shippingAmount: '50.00',
      status: 'PENDING',
      paymentState: 'AWAITING_PAYMENT',
      paymentEnvironment: 'TEST',
    });
    const manualPaid = await jsonRequest(srv.baseUrl, 'PUT', `/orders/${pendingOrder.id}/status`, {
      token: staff.token,
      body: { status: 'PAID' },
    });
    assert.equal(manualPaid.status, 400);
  });
});
