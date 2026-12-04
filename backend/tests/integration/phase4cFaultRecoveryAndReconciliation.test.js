const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const {
  sequelize,
  emailLog,
  setSendEmailHandler,
  razorpayMockState,
  setRazorpayOverrides,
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
  Order,
  CartItem,
  InventoryReservation,
  PaymentAttempt,
  PaymentResolution,
} = require('../../src/models');
const paymentFinalizationService = require('../../src/services/paymentFinalizationService');
const { reconcileExpiredAndPendingCheckouts } = require('../../src/services/reconciliationService');

const ADDRESS = {
  recipientName: 'Kabir Bedi',
  phone: '9876543210',
  flat: '15C',
  building: 'Handloom Plaza',
  pin: '302001',
  city: 'Jaipur',
  state: 'Rajasthan',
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

describe('Phase 4C Integration: Fault Injection, Crash Recovery, Late Captures, Manual Resolutions & Reconciliation', () => {
  let srv;
  let seller;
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
    seller = await createTestUser({ role: 'SELLER', isApprovedSeller: true });
    customerA = await createTestUser({ role: 'CUSTOMER', email: 'kabir@test.local' });
    customerB = await createTestUser({ role: 'CUSTOMER', email: 'rival@test.local' });
  });

  after(async () => {
    if (originalFlag === undefined) delete process.env.VARIANT_STOREFRONT_ENABLED;
    else process.env.VARIANT_STOREFRONT_ENABLED = originalFlag;
    await srv.close();
    await sequelize.close();
  });

  it('recovers lost-response Razorpay order creation without creating duplicate provider orders, and releases immediately on 4xx rejection', async () => {
    const prod = await createLegacyProduct({
      sellerId: seller.user.id,
      status: 'ACTIVE',
      price: '400.00',
      pStock: 4,
    });

    await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      token: customerA.token,
      body: { productId: prod.id, quantity: 1 },
    });

    // 1. Definitive 4xx error on Razorpay order creation releases HELD reservations & marks CANCELLED cleanly
    setRazorpayOverrides({
      ordersCreate: async () => {
        const err = new Error('Currency mismatch');
        err.statusCode = 400;
        err.error = { code: 'BAD_REQUEST_ERROR', description: 'Invalid input' };
        throw err;
      },
    });

    const fail4xx = await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
      token: customerA.token,
      body: { idempotencyKey: crypto.randomUUID(), shippingAddress: ADDRESS },
    });
    assert.equal(fail4xx.status, 400);
    assert.equal(await InventoryReservation.count({ where: { state: 'HELD' } }), 0);
    assert.equal(await InventoryReservation.count({ where: { state: 'RELEASED' } }), 1);

    // 2. Simulated lost response: provider creates Razorpay order, response times out before backend saves rzpOrderId
    setRazorpayOverrides({
      ordersCreate: async (options, _creds, state) => {
        const id = `order_lost_resp_${state.orderCounter++}`;
        state.orders.set(id, {
          id,
          entity: 'order',
          amount: options.amount,
          amount_paid: 0,
          amount_due: options.amount,
          currency: options.currency,
          receipt: options.receipt,
          status: 'created',
          created_at: Math.floor(Date.now() / 1000),
        });
        const netErr = new Error('ETIMEDOUT lost response after Razorpay persisted order');
        netErr.code = 'ETIMEDOUT';
        throw netErr;
      },
    });

    const uncertainRes = await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
      token: customerA.token,
      body: { idempotencyKey: crypto.randomUUID(), shippingAddress: ADDRESS },
    });
    assert.equal(uncertainRes.status, 503);
    assert.equal(uncertainRes.data.recoverable, true);
    assert.equal(uncertainRes.data.paymentState, 'PROVIDER_ORDER_UNCERTAIN');
    const uncertainOrderId = uncertainRes.data.orderId;
    assert.equal(await InventoryReservation.count({ where: { orderId: uncertainOrderId, state: 'HELD' } }), 1);

    // Restore normal mock (and verify recovery finds the existing receipt order without creating a second one)
    setRazorpayOverrides({});
    const beforeCalls = razorpayMockState.createOrderCalls.length;
    const recoverRes = await jsonRequest(
      srv.baseUrl,
      'POST',
      `/payments/checkout/${uncertainOrderId}/recover`,
      { token: customerA.token }
    );
    assert.equal(recoverRes.status, 200);
    assert.equal(recoverRes.data.paymentState, 'AWAITING_PAYMENT');
    assert.equal(recoverRes.data.rzpOrderId.startsWith('order_lost_resp_'), true);
    assert.equal(razorpayMockState.createOrderCalls.length, beforeCalls);
  });

  it('keeps Tx A captured payment durable across Tx B crash, heals via reconciliation worker, and flags duplicate captures without losing first or second payment', async () => {
    const prod = await createLegacyProduct({
      sellerId: seller.user.id,
      status: 'ACTIVE',
      price: '500.00',
      pStock: 5,
    });
    await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      token: customerA.token,
      body: { productId: prod.id, quantity: 2 },
    });

    const chk = await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
      token: customerA.token,
      body: { idempotencyKey: crypto.randomUUID(), shippingAddress: ADDRESS },
    });
    assert.equal(chk.status, 200);

    const pay1 = seedMockRzpPayment({
      rzpOrderId: chk.data.rzpOrderId,
      rzpPaymentId: 'pay_txa_crash_1',
      amountPaise: chk.data.amount,
      status: 'captured',
    });

    // Inject fault inside Tx B (after Tx A committed CAPTURED PaymentAttempt & CAPTURED_PENDING_FINALIZATION)
    InventoryReservation.addHook('beforeUpdate', 'simTxBCrash', () => {
      throw new Error('Simulated process crash between Tx A and Tx B');
    });
    try {
      await assert.rejects(
        () =>
          paymentFinalizationService.recordAndFinalizeCapturedPayment({
            orderId: chk.data.orderId,
            paymentEntity: pay1,
            signatureVerified: true,
            source: 'CALLBACK',
          }),
        /Simulated process crash/
      );
    } finally {
      InventoryReservation.removeHook('beforeUpdate', 'simTxBCrash');
    }

    // Captured payment evidence MUST remain durably saved in CAPTURED_PENDING_FINALIZATION
    const stuckOrder = await Order.findByPk(chk.data.orderId);
    assert.equal(stuckOrder.paymentState, 'CAPTURED_PENDING_FINALIZATION');
    assert.equal(stuckOrder.status, 'PENDING');
    assert.equal((await PaymentAttempt.findOne({ where: { rzpPaymentId: pay1.id } })).status, 'CAPTURED');

    // Reconciliation heals Tx B -> finalizes order, consumes HELD inventory, clears exact cart, emits 1 email!
    const reconSummary = await reconcileExpiredAndPendingCheckouts({ limit: 10 });
    assert.equal(reconSummary.finalized, 1);

    const healedOrder = await Order.findByPk(chk.data.orderId);
    assert.equal(healedOrder.status, 'PAID');
    assert.equal(healedOrder.paymentState, 'FINALIZED');
    assert.equal((await Product.findByPk(prod.id)).pStock, 3);
    assert.equal(await CartItem.count(), 0);
    assert.equal(emailLog.length, 1);

    // Now simulate a SECOND captured payment arriving on the same rzpOrderId via webhook
    const pay2 = seedMockRzpPayment({
      rzpOrderId: chk.data.rzpOrderId,
      rzpPaymentId: 'pay_duplicate_cap_2',
      amountPaise: chk.data.amount,
      status: 'captured',
    });
    const rawDupCap = JSON.stringify({
      event: 'payment.captured',
      payload: { payment: { entity: pay2 } },
    });
    const dupWh = await rawWebhookRequest(srv.baseUrl, rawDupCap, {
      'x-razorpay-signature': signWebhookRaw(rawDupCap),
      'x-razorpay-event-id': 'evt_dup_cap_2',
    });
    assert.equal(dupWh.status, 200);

    // Stock STILL 3 (never deducted twice!), BOTH PaymentAttempts kept, PaymentResolution OPEN for manual external refund!
    assert.equal((await Product.findByPk(prod.id)).pStock, 3);
    assert.equal(await PaymentAttempt.count({ where: { orderId: chk.data.orderId } }), 2);
    const resRecord = await PaymentResolution.findOne({
      where: { rzpPaymentId: 'pay_duplicate_cap_2' },
    });
    assert.equal(resRecord.reason, 'DUPLICATE_CAPTURED_PAYMENT');
    assert.equal(resRecord.status, 'OPEN');
  });

  it('handles late capture after expiry (both fulfillable and unfulfillable -> manual resolution -> external refund webhook) plus SMTP hang resilience', async () => {
    const prod = await createLegacyProduct({
      sellerId: seller.user.id,
      status: 'ACTIVE',
      price: '600.00',
      pStock: 1,
    });

    await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      token: customerA.token,
      body: { productId: prod.id, quantity: 1 },
    });
    const chkA = await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
      token: customerA.token,
      body: { idempotencyKey: crypto.randomUUID(), shippingAddress: ADDRESS },
    });
    assert.equal(chkA.status, 200);

    // Simulate checkout expiry at DB level + run reconciliation worker in future clock to release HELD reservation
    await reconcileExpiredAndPendingCheckouts({
      asOf: new Date(Date.now() + 20 * 60 * 1000),
      limit: 10,
    });
    assert.equal((await Order.findByPk(chkA.data.orderId)).paymentState, 'EXPIRED');
    assert.equal(
      (await InventoryReservation.findOne({ where: { orderId: chkA.data.orderId } })).state,
      'EXPIRED'
    );

    // Another buyer B now legitimately buys and finalizes the last 1 unit!
    await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      token: customerB.token,
      body: { productId: prod.id, quantity: 1 },
    });
    const chkB = await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
      token: customerB.token,
      body: { idempotencyKey: crypto.randomUUID(), shippingAddress: ADDRESS },
    });
    assert.equal(chkB.status, 200);
    const payB = seedMockRzpPayment({
      rzpOrderId: chkB.data.rzpOrderId,
      rzpPaymentId: 'pay_rival_b_1',
      amountPaise: chkB.data.amount,
      status: 'captured',
    });

    // Delay SMTP for 5s — verify MUST still return quickly (< 1.5s) and finalize B cleanly
    setSendEmailHandler(
      () => new Promise((resolve) => setTimeout(() => resolve({ ok: true }), 5000))
    );
    const t0 = Date.now();
    const verB = await jsonRequest(srv.baseUrl, 'POST', '/payments/verify', {
      token: customerB.token,
      body: {
        orderId: chkB.data.orderId,
        rzpOrderId: chkB.data.rzpOrderId,
        rzpPaymentId: payB.id,
        rzpSig: signCheckout(chkB.data.rzpOrderId, payB.id),
      },
    });
    const elapsedMs = Date.now() - t0;
    assert.equal(verB.status, 200);
    assert.ok(elapsedMs < 1500, `Expected non-blocking verification under delayed SMTP, took ${elapsedMs}ms`);
    setSendEmailHandler(null);
    assert.equal((await Product.findByPk(prod.id)).pStock, 0);

    // Now Buyer A's late captured payment arrives via webhook for the already-sold-out SKU!
    const latePayA = seedMockRzpPayment({
      rzpOrderId: chkA.data.rzpOrderId,
      rzpPaymentId: 'pay_late_soldout_a',
      amountPaise: chkA.data.amount,
      status: 'captured',
    });
    const rawLate = JSON.stringify({
      event: 'payment.captured',
      payload: { payment: { entity: latePayA } },
    });
    const lateWh = await rawWebhookRequest(srv.baseUrl, rawLate, {
      'x-razorpay-signature': signWebhookRaw(rawLate),
      'x-razorpay-event-id': 'evt_late_soldout_a',
    });
    assert.equal(lateWh.status, 200);

    // Physical stock MUST NOT go negative; PaymentAttempt + PaymentResolution recorded durably
    assert.equal((await Product.findByPk(prod.id)).pStock, 0);
    const lateOrder = await Order.findByPk(chkA.data.orderId);
    assert.equal(lateOrder.paymentState, 'MANUAL_RESOLUTION_REQUIRED');
    assert.equal(lateOrder.status, 'CANCELLED');
    const resA = await PaymentResolution.findOne({ where: { rzpPaymentId: latePayA.id } });
    assert.equal(resA.reason, 'LATE_PAYMENT_OUT_OF_STOCK');
    assert.equal(resA.status, 'OPEN');

    // Owner later refunds externally via Razorpay Dashboard -> refund.processed webhook arrives -> transitions to EXTERNALLY_RESOLVED + CANCELLED
    const rawRefund = JSON.stringify({
      event: 'refund.processed',
      payload: {
        payment: {
          entity: {
            ...latePayA,
            amount_refunded: chkA.data.amount,
            refund_status: 'full',
          },
        },
        refund: {
          entity: {
            id: 'rfnd_ext_1',
            payment_id: latePayA.id,
            amount: chkA.data.amount,
            status: 'processed',
          },
        },
      },
    });
    const refundWh = await rawWebhookRequest(srv.baseUrl, rawRefund, {
      'x-razorpay-signature': signWebhookRaw(rawRefund),
      'x-razorpay-event-id': 'evt_rfnd_a_1',
    });
    assert.equal(refundWh.status, 200);

    const resolvedOrder = await Order.findByPk(chkA.data.orderId);
    const resolvedAttempt = await PaymentAttempt.findOne({ where: { rzpPaymentId: latePayA.id } });
    const resolvedRes = await PaymentResolution.findOne({ where: { rzpPaymentId: latePayA.id } });
    assert.equal(resolvedOrder.paymentState, 'EXTERNALLY_RESOLVED');
    assert.equal(resolvedOrder.status, 'CANCELLED');
    assert.equal(resolvedAttempt.status, 'REFUNDED');
    assert.equal(resolvedAttempt.amountRefundedPaise, chkA.data.amount);
    assert.equal(resolvedRes.status, 'EXTERNALLY_REFUNDED');
    assert.equal(resolvedRes.externalRefundId, 'rfnd_ext_1');
  });

  it('fulfills a late captured payment after reservation expiry atomically when physical stock is still available', async () => {
    const prod = await createLegacyProduct({
      sellerId: seller.user.id,
      status: 'ACTIVE',
      price: '320.00',
      pStock: 3,
    });

    await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      token: customerA.token,
      body: { productId: prod.id, quantity: 2 },
    });
    const chk = await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
      token: customerA.token,
      body: { idempotencyKey: crypto.randomUUID(), shippingAddress: ADDRESS },
    });
    assert.equal(chk.status, 200);

    await reconcileExpiredAndPendingCheckouts({
      asOf: new Date(Date.now() + 20 * 60 * 1000),
      limit: 10,
    });
    assert.equal((await Order.findByPk(chk.data.orderId)).paymentState, 'EXPIRED');

    const lateFulfillPay = seedMockRzpPayment({
      rzpOrderId: chk.data.rzpOrderId,
      rzpPaymentId: 'pay_late_fulfill_ok',
      amountPaise: chk.data.amount,
      status: 'captured',
    });
    const rawLateOk = JSON.stringify({
      event: 'payment.captured',
      payload: { payment: { entity: lateFulfillPay } },
    });
    const whOk = await rawWebhookRequest(srv.baseUrl, rawLateOk, {
      'x-razorpay-signature': signWebhookRaw(rawLateOk),
      'x-razorpay-event-id': 'evt_late_fulfill_ok',
    });
    assert.equal(whOk.status, 200);

    const finalized = await Order.findByPk(chk.data.orderId);
    assert.equal(finalized.status, 'PAID');
    assert.equal(finalized.paymentState, 'FINALIZED');
    assert.equal((await Product.findByPk(prod.id)).pStock, 1);
    assert.equal(
      (await InventoryReservation.findOne({ where: { orderId: chk.data.orderId } })).state,
      'CONSUMED'
    );
  });
});
