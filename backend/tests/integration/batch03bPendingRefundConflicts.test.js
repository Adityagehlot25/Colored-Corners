const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const {
  sequelize,
  seedMockRzpPayment,
  setRazorpayOverrides,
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
  InventoryReservation,
  PaymentAttempt,
  PaymentResolution,
  WebhookEvent,
} = require('../../src/models');
const paymentFinalizationService = require('../../src/services/paymentFinalizationService');

const ADDRESS = {
  recipientName: 'Neha Deshpande',
  phone: '9822445566',
  flat: '6B',
  building: 'Cedar Park',
  pin: '411004',
  city: 'Pune',
  state: 'Maharashtra',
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

async function createCancelledOrderWithResolution(baseUrl, customerToken, staffToken, productId) {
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

  const cancelRes = await jsonRequest(baseUrl, 'POST', `/orders/${chk.data.orderId}/cancel`, {
    token: staffToken,
    body: { reason: 'Batch 03B pending refund fixture' },
  });
  assert.equal(cancelRes.status, 200);

  const resolution = await PaymentResolution.findOne({ where: { orderId: chk.data.orderId } });
  const attempt = await PaymentAttempt.findOne({ where: { rzpPaymentId: payObj.id } });
  return {
    orderId: chk.data.orderId,
    payObj,
    resolution,
    attempt,
  };
}

describe('Batch 03B Checkpoint 1: Pending Refund Evidence Conflicts & Combined Exposure Guards', () => {
  let srv;
  let admin;
  let staff;
  let customer;
  let prod1000;

  before(async () => {
    await ensureTestSchema();
    srv = await startTestHttpServer();
  });

  beforeEach(async () => {
    await resetTestData();
    admin = await createTestUser({ role: 'ADMIN', email: 'b03b_admin@test.local' });
    staff = await createTestUser({ role: 'SELLER', isApprovedSeller: true, email: 'b03b_staff@test.local' });
    customer = await createTestUser({ role: 'CUSTOMER', email: 'b03b_cust@test.local' });
    prod1000 = await createLegacyProduct({
      sellerId: staff.user.id,
      sku: 'B03B-950',
      price: '950.00',
      pStock: 10,
      status: 'ACTIVE',
    });
  });

  after(async () => {
    await srv.close();
    await sequelize.close();
  });

  it('rejects replaced pending IDs (₹600 pending -> ₹600 pending, ₹600 pending -> ₹600 processed, and ₹300 -> ₹300) without mutating records', async () => {
    const f1 = await createCancelledOrderWithResolution(srv.baseUrl, customer.token, admin.token, prod1000.id);
    const f2 = await createCancelledOrderWithResolution(srv.baseUrl, customer.token, admin.token, prod1000.id);
    const f3 = await createCancelledOrderWithResolution(srv.baseUrl, customer.token, admin.token, prod1000.id);
    const ep1 = `/orders/seller/resolutions/${f1.resolution.id}/check-refund`;
    const ep2 = `/orders/seller/resolutions/${f2.resolution.id}/check-refund`;
    const ep3 = `/orders/seller/resolutions/${f3.resolution.id}/check-refund`;

    // Sequence 1: rfnd_D pending ₹600 -> rfnd_E pending ₹600 (D absent)
    setRazorpayOverrides({
      paymentsFetch: async () => ({ ...f1.payObj, amount_refunded: 0 }),
      paymentsFetchMultipleRefund: async () => ({
        entity: 'collection',
        count: 1,
        items: [{ id: 'rfnd_D', payment_id: f1.payObj.id, amount: 60000, currency: 'INR', status: 'pending' }],
      }),
    });
    assert.equal((await jsonRequest(srv.baseUrl, 'POST', ep1, { token: admin.token, body: {} })).status, 200);
    const f1ResBefore = await PaymentResolution.findByPk(f1.resolution.id);
    const f1AttBefore = await PaymentAttempt.findByPk(f1.attempt.id);

    setRazorpayOverrides({
      paymentsFetch: async () => ({ ...f1.payObj, amount_refunded: 0 }),
      paymentsFetchMultipleRefund: async () => ({
        entity: 'collection',
        count: 1,
        items: [{ id: 'rfnd_E', payment_id: f1.payObj.id, amount: 60000, currency: 'INR', status: 'pending' }],
      }),
    });
    const r1 = await jsonRequest(srv.baseUrl, 'POST', ep1, { token: staff.token, body: {} });
    assert.equal(r1.status, 409, `Expected 409 for pending D->E replacement, got ${r1.status}`);
    const f1ResAfter = await PaymentResolution.findByPk(f1.resolution.id);
    const f1AttAfter = await PaymentAttempt.findByPk(f1.attempt.id);
    assert.deepEqual(Object.keys(f1ResAfter.refundRecords), ['rfnd_D']);
    assert.equal(f1ResAfter.status, 'REFUND_INITIATED_EXTERNAL');
    assert.equal(f1ResAfter.verifiedVia, f1ResBefore.verifiedVia);
    assert.equal(f1ResAfter.updatedAt.toISOString(), f1ResBefore.updatedAt.toISOString());
    assert.equal(f1AttAfter.refundStatus, 'pending');
    assert.equal(f1AttAfter.updatedAt.toISOString(), f1AttBefore.updatedAt.toISOString());

    // Sequence 2: rfnd_D2 pending ₹600 -> rfnd_E2 processed ₹600 (D2 absent)
    setRazorpayOverrides({
      paymentsFetch: async () => ({ ...f2.payObj, amount_refunded: 0 }),
      paymentsFetchMultipleRefund: async () => ({
        entity: 'collection',
        count: 1,
        items: [{ id: 'rfnd_D2', payment_id: f2.payObj.id, amount: 60000, currency: 'INR', status: 'pending' }],
      }),
    });
    assert.equal((await jsonRequest(srv.baseUrl, 'POST', ep2, { token: admin.token, body: {} })).status, 200);
    const f2ResBefore = await PaymentResolution.findByPk(f2.resolution.id);

    setRazorpayOverrides({
      paymentsFetch: async () => ({ ...f2.payObj, amount_refunded: 60000, refund_status: 'partial' }),
      paymentsFetchMultipleRefund: async () => ({
        entity: 'collection',
        count: 1,
        items: [{ id: 'rfnd_E2', payment_id: f2.payObj.id, amount: 60000, currency: 'INR', status: 'processed' }],
      }),
    });
    const r2 = await jsonRequest(srv.baseUrl, 'POST', ep2, { token: admin.token, body: {} });
    assert.equal(r2.status, 409, `Expected 409 for pending D2 -> processed E2 replacement, got ${r2.status}`);
    const f2ResAfter = await PaymentResolution.findByPk(f2.resolution.id);
    assert.deepEqual(Object.keys(f2ResAfter.refundRecords), ['rfnd_D2']);
    assert.equal(f2ResAfter.refundedAmountPaise, null);
    assert.equal(f2ResAfter.status, 'REFUND_INITIATED_EXTERNAL');
    assert.equal(f2ResAfter.updatedAt.toISOString(), f2ResBefore.updatedAt.toISOString());

    // Sequence 3 (below capture cap): rfnd_A pending ₹300 -> rfnd_B pending ₹300 (A absent)
    setRazorpayOverrides({
      paymentsFetch: async () => ({ ...f3.payObj, amount_refunded: 0 }),
      paymentsFetchMultipleRefund: async () => ({
        entity: 'collection',
        count: 1,
        items: [{ id: 'rfnd_A3', payment_id: f3.payObj.id, amount: 30000, currency: 'INR', status: 'pending' }],
      }),
    });
    assert.equal((await jsonRequest(srv.baseUrl, 'POST', ep3, { token: admin.token, body: {} })).status, 200);
    setRazorpayOverrides({
      paymentsFetch: async () => ({ ...f3.payObj, amount_refunded: 0 }),
      paymentsFetchMultipleRefund: async () => ({
        entity: 'collection',
        count: 1,
        items: [{ id: 'rfnd_B3', payment_id: f3.payObj.id, amount: 30000, currency: 'INR', status: 'pending' }],
      }),
    });
    const r3 = await jsonRequest(srv.baseUrl, 'POST', ep3, { token: admin.token, body: {} });
    assert.equal(r3.status, 409, `Expected 409 for below-cap pending ₹300 A->B replacement, got ${r3.status}`);
    assert.deepEqual(Object.keys((await PaymentResolution.findByPk(f3.resolution.id)).refundRecords), ['rfnd_A3']);

    // Customer history retains last confirmed state cleanly (₹0 verified, ₹300 pending on f3)
    const hist = await jsonRequest(srv.baseUrl, 'GET', '/orders/history', { token: customer.token });
    const dtoF1 = hist.data.find((o) => o.id === f1.orderId);
    assert.equal(dtoF1.manualResolution.refundedAmountPaise, 0);
    assert.equal(dtoF1.manualResolution.pendingRefundPaise, 60000);
    assert.equal(dtoF1.manualResolution.outstandingAmountPaise, 100000);
    assert.equal(dtoF1.manualResolution.hasPendingRefund, true);

    // Successful retry on f1: D failed + E processed ₹600 -> ₹600 verified, ₹400 outstanding
    setRazorpayOverrides({
      paymentsFetch: async () => ({ ...f1.payObj, amount_refunded: 60000, refund_status: 'partial' }),
      paymentsFetchMultipleRefund: async () => ({
        entity: 'collection',
        count: 2,
        items: [
          { id: 'rfnd_E', payment_id: f1.payObj.id, amount: 60000, currency: 'INR', status: 'processed' },
          { id: 'rfnd_D', payment_id: f1.payObj.id, amount: 60000, currency: 'INR', status: 'failed' },
        ],
      }),
    });
    const retryF1 = await jsonRequest(srv.baseUrl, 'POST', ep1, { token: admin.token, body: {} });
    assert.equal(retryF1.status, 200);
    assert.equal(retryF1.data.resolution.refundedAmountPaise, 60000);
    assert.equal(retryF1.data.resolution.pendingRefundPaise, 0);
    assert.equal(retryF1.data.resolution.failedRefundPaise, 60000);
    assert.equal(retryF1.data.resolution.outstandingAmountPaise, 40000);
    assert.equal(retryF1.data.resolution.status, 'PARTIALLY_REFUNDED');

    // Legitimate progression on f2: D2 processed ₹600 + E2 pending ₹400 -> then E2 processed ₹400
    setRazorpayOverrides({
      paymentsFetch: async () => ({ ...f2.payObj, amount_refunded: 60000, refund_status: 'partial' }),
      paymentsFetchMultipleRefund: async () => ({
        entity: 'collection',
        count: 2,
        items: [
          { id: 'rfnd_D2', payment_id: f2.payObj.id, amount: 60000, currency: 'INR', status: 'processed' },
          { id: 'rfnd_E2', payment_id: f2.payObj.id, amount: 40000, currency: 'INR', status: 'pending' },
        ],
      }),
    });
    const prog1 = await jsonRequest(srv.baseUrl, 'POST', ep2, { token: admin.token, body: {} });
    assert.equal(prog1.status, 200);
    assert.equal(prog1.data.resolution.refundedAmountPaise, 60000);
    assert.equal(prog1.data.resolution.pendingRefundPaise, 40000);
    assert.equal(prog1.data.resolution.outstandingAmountPaise, 40000);

    setRazorpayOverrides({
      paymentsFetch: async () => ({ ...f2.payObj, amount_refunded: 100000, refund_status: 'full' }),
      paymentsFetchMultipleRefund: async () => ({
        entity: 'collection',
        count: 2,
        items: [
          { id: 'rfnd_E2', payment_id: f2.payObj.id, amount: 40000, currency: 'INR', status: 'processed' },
          { id: 'rfnd_D2', payment_id: f2.payObj.id, amount: 60000, currency: 'INR', status: 'processed' },
        ],
      }),
    });
    const prog2 = await jsonRequest(srv.baseUrl, 'POST', ep2, { token: admin.token, body: {} });
    assert.equal(prog2.status, 200);
    assert.equal(prog2.data.resolution.refundedAmountPaise, 100000);
    assert.equal(prog2.data.resolution.pendingRefundPaise, 0);
    assert.equal(prog2.data.resolution.outstandingAmountPaise, 0);
    assert.equal(prog2.data.resolution.status, 'EXTERNALLY_REFUNDED');

    // Replay same order twice (reordered) -> no-op, provenance & timestamps untouched
    const beforeReplay = await PaymentResolution.findByPk(f2.resolution.id);
    const replay = await jsonRequest(srv.baseUrl, 'POST', ep2, { token: admin.token, body: {} });
    assert.equal(replay.status, 200);
    assert.equal(replay.data.checkResult.changed, false);
    const afterReplay = await PaymentResolution.findByPk(f2.resolution.id);
    assert.equal(afterReplay.updatedAt.toISOString(), beforeReplay.updatedAt.toISOString());

    // Stock & reservations unchanged
    assert.equal((await Product.findByPk(prod1000.id)).pStock, 7);
    assert.equal(
      (await InventoryReservation.findAll({ where: { orderId: f1.orderId } })).every((r) => r.state === 'CONSUMED'),
      true
    );
  });

  it('rejects fetch-to-lock webhook pending race and guards shared accounting against over-cap pending+processed exposure via webhook', async () => {
    const f = await createCancelledOrderWithResolution(srv.baseUrl, customer.token, admin.token, prod1000.id);
    const ep = `/orders/seller/resolutions/${f.resolution.id}/check-refund`;

    // 1. Webhook commits rfnd_wh_pend ₹600 between staff fetch ([rfnd_staff_pend ₹600]) and DB lock -> 409!
    let releaseStaff;
    const entered = new Promise((res) => {
      setRazorpayOverrides({
        paymentsFetch: async () => ({ ...f.payObj, amount_refunded: 0 }),
        paymentsFetchMultipleRefund: async () => {
          res();
          await new Promise((r) => {
            releaseStaff = r;
          });
          return {
            entity: 'collection',
            count: 1,
            items: [{ id: 'rfnd_staff_pend', payment_id: f.payObj.id, amount: 60000, currency: 'INR', status: 'pending' }],
          };
        },
      });
    });

    const staffPromise = jsonRequest(srv.baseUrl, 'POST', ep, { token: admin.token, body: {} });
    await entered;

    const whPend = JSON.stringify({
      event: 'refund.created',
      payload: { refund: { entity: { id: 'rfnd_wh_pend', payment_id: f.payObj.id, amount: 60000, status: 'pending' } } },
    });
    const whRes = await rawWebhookRequest(srv.baseUrl, whPend, {
      'x-razorpay-signature': signWebhookRaw(whPend),
      'x-razorpay-event-id': 'evt_b03b_race_pend',
    });
    assert.equal(whRes.status, 200);

    releaseStaff();
    const staffOut = await staffPromise;
    assert.equal(staffOut.status, 409, `Expected 409 on fetch-to-lock pending race, got ${staffOut.status}`);
    const afterRace = await PaymentResolution.findByPk(f.resolution.id);
    assert.deepEqual(Object.keys(afterRace.refundRecords), ['rfnd_wh_pend']);
    assert.equal(afterRace.verifiedVia, 'WEBHOOK');

    // 2. Duplicate delivery of same webhook event -> deduplicated 200
    const whDup = await rawWebhookRequest(srv.baseUrl, whPend, {
      'x-razorpay-signature': signWebhookRaw(whPend),
      'x-razorpay-event-id': 'evt_b03b_race_pend',
    });
    assert.equal(whDup.status, 200);
    assert.equal(whDup.data.deduplicated, true);

    // 3. Direct shared accounting guard via webhook: second pending ₹600 pushes pending exposure to ₹1,200 > ₹1,000 -> 409 FAILED!
    const whOver = JSON.stringify({
      event: 'refund.created',
      payload: { refund: { entity: { id: 'rfnd_wh_over', payment_id: f.payObj.id, amount: 60000, status: 'pending' } } },
    });
    const whOverRes = await rawWebhookRequest(srv.baseUrl, whOver, {
      'x-razorpay-signature': signWebhookRaw(whOver),
      'x-razorpay-event-id': 'evt_b03b_over_pending',
    });
    assert.equal(whOverRes.status, 409, `Expected 409 for over-cap combined pending exposure via webhook, got ${whOverRes.status}`);
    assert.equal((await WebhookEvent.findOne({ where: { providerEventId: 'evt_b03b_over_pending' } })).status, 'FAILED');
    assert.deepEqual(Object.keys((await PaymentResolution.findByPk(f.resolution.id)).refundRecords), ['rfnd_wh_pend']);

    // 4. Incremental valid webhook for a DIFFERENT ₹400 pending refund still succeeds (total ₹1,000 <= ₹1,000)!
    const whValid400 = JSON.stringify({
      event: 'refund.created',
      payload: { refund: { entity: { id: 'rfnd_wh_ok400', payment_id: f.payObj.id, amount: 40000, status: 'pending' } } },
    });
    const whOkRes = await rawWebhookRequest(srv.baseUrl, whValid400, {
      'x-razorpay-signature': signWebhookRaw(whValid400),
      'x-razorpay-event-id': 'evt_b03b_ok400',
    });
    assert.equal(whOkRes.status, 200);
    assert.deepEqual(
      Object.keys((await PaymentResolution.findByPk(f.resolution.id)).refundRecords).sort(),
      ['rfnd_wh_ok400', 'rfnd_wh_pend']
    );

    // 5. Direct recordExternalRefund guard: processed ₹500 while ₹1,000 pending already exists -> 409!
    await assert.rejects(
      () =>
        paymentFinalizationService.recordExternalRefund({
          refundEntity: { id: 'rfnd_direct_conflict', payment_id: f.payObj.id, amount: 50000, status: 'processed' },
          isProcessed: true,
          source: 'WEBHOOK',
        }),
      (err) => err && err.status === 409
    );
    assert.equal((await PaymentResolution.findByPk(f.resolution.id)).refundedAmountPaise, null);
  });
});
