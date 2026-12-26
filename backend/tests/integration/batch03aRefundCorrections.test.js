const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const {
  sequelize,
  seedMockRzpPayment,
  seedMockRzpRefund,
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
const razorpayGateway = require('../../src/services/razorpayGateway');
const { REFUND_CHECK_PAGE_SIZE } = require('../../src/services/refundCheckService');

const ADDRESS = {
  recipientName: 'Kavita Deshmukh',
  phone: '9820012345',
  flat: '3A',
  building: 'Jasmine Residency',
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
    body: { reason: 'Batch 03A regression fixture' },
  });
  assert.equal(cancelRes.status, 200);

  const resolution = await PaymentResolution.findOne({ where: { orderId: chk.data.orderId } });
  const attempt = await PaymentAttempt.findOne({ where: { rzpPaymentId: payObj.id } });
  assert.ok(resolution);
  assert.ok(attempt);
  return {
    orderId: chk.data.orderId,
    rzpOrderId: chk.data.rzpOrderId,
    payObj,
    amountPaise: chk.data.amount,
    resolution,
    attempt,
  };
}

describe('Batch 03A: Conflicting Refund Evidence & Pending-to-Failed Transition Corrections', () => {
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
    admin = await createTestUser({ role: 'ADMIN', email: 'b03a_admin@test.local' });
    staff = await createTestUser({ role: 'SELLER', isApprovedSeller: true, email: 'b03a_staff@test.local' });
    customer = await createTestUser({ role: 'CUSTOMER', email: 'b03a_cust@test.local' });
    prod1000 = await createLegacyProduct({
      sellerId: staff.user.id,
      sku: 'B03A-950',
      price: '950.00',
      pStock: 10,
      status: 'ACTIVE',
    });
  });

  after(async () => {
    await srv.close();
    await sequelize.close();
  });

  it('Case A: rejects replaced processed refund IDs (₹600 A->B and ₹300 A->B) before writing, preserves state, and allows valid retry & reordered pages', async () => {
    for (const forbidden of ['paymentsRefund', 'refund', 'paymentsCapture', 'capture']) {
      assert.equal(razorpayGateway[forbidden], undefined);
    }

    const stockBefore = (await Product.findByPk(prod1000.id)).pStock;
    const f1 = await createCancelledOrderWithResolution(srv.baseUrl, customer.token, admin.token, prod1000.id);
    const f2 = await createCancelledOrderWithResolution(srv.baseUrl, customer.token, admin.token, prod1000.id);
    const ep1 = `/orders/seller/resolutions/${f1.resolution.id}/check-refund`;
    const ep2 = `/orders/seller/resolutions/${f2.resolution.id}/check-refund`;

    // Auth still enforced
    assert.equal((await jsonRequest(srv.baseUrl, 'POST', ep1, { token: customer.token, body: {} })).status, 403);

    // 1. ₹600 rfnd_A processed
    setRazorpayOverrides({
      paymentsFetch: async () => ({ ...f1.payObj, amount_refunded: 60000, refund_status: 'partial' }),
      paymentsFetchMultipleRefund: async () => ({
        entity: 'collection',
        count: 1,
        items: [{ id: 'rfnd_A', payment_id: f1.payObj.id, amount: 60000, currency: 'INR', status: 'processed' }],
      }),
    });
    const first = await jsonRequest(srv.baseUrl, 'POST', ep1, { token: admin.token, body: {} });
    assert.equal(first.status, 200);
    assert.equal(first.data.resolution.refundedAmountPaise, 60000);
    assert.equal(first.data.resolution.status, 'PARTIALLY_REFUNDED');
    const savedBeforeConflict = await PaymentResolution.findByPk(f1.resolution.id);
    const attemptBeforeConflict = await PaymentAttempt.findByPk(f1.attempt.id);

    // 2. Contradictory snapshot: only rfnd_B ₹600 processed (rfnd_A missing!) -> MUST return 409 and preserve A!
    setRazorpayOverrides({
      paymentsFetch: async () => ({ ...f1.payObj, amount_refunded: 60000, refund_status: 'partial' }),
      paymentsFetchMultipleRefund: async () => ({
        entity: 'collection',
        count: 1,
        items: [{ id: 'rfnd_B', payment_id: f1.payObj.id, amount: 60000, currency: 'INR', status: 'processed' }],
      }),
    });
    const replaced600 = await jsonRequest(srv.baseUrl, 'POST', ep1, { token: staff.token, body: {} });
    assert.equal(replaced600.status, 409, `Expected 409 for replaced ₹600 processed ID, got ${replaced600.status}`);
    const afterConflict = await PaymentResolution.findByPk(f1.resolution.id);
    const attemptAfterConflict = await PaymentAttempt.findByPk(f1.attempt.id);
    assert.equal(afterConflict.refundedAmountPaise, 60000);
    assert.equal(afterConflict.status, 'PARTIALLY_REFUNDED');
    assert.deepEqual(Object.keys(afterConflict.refundRecords), ['rfnd_A']);
    assert.equal(afterConflict.verifiedVia, savedBeforeConflict.verifiedVia);
    assert.equal(afterConflict.updatedAt.toISOString(), savedBeforeConflict.updatedAt.toISOString());
    assert.equal(attemptAfterConflict.amountRefundedPaise, 60000);
    assert.equal(attemptAfterConflict.updatedAt.toISOString(), attemptBeforeConflict.updatedAt.toISOString());
    assert.equal((await Order.findByPk(f1.orderId)).paymentState, 'MANUAL_RESOLUTION_REQUIRED');
    // Unrelated resolution f2 untouched
    assert.equal((await PaymentResolution.findByPk(f2.resolution.id)).status, 'OPEN');

    // 3. Normal successful retry after conflict: complete list [rfnd_A ₹600, rfnd_B ₹400] -> ₹1,000 verified!
    setRazorpayOverrides({
      paymentsFetch: async () => ({ ...f1.payObj, amount_refunded: 100000, refund_status: 'full' }),
      paymentsFetchMultipleRefund: async () => ({
        entity: 'collection',
        count: 2,
        items: [
          { id: 'rfnd_B', payment_id: f1.payObj.id, amount: 40000, currency: 'INR', status: 'processed' },
          { id: 'rfnd_A', payment_id: f1.payObj.id, amount: 60000, currency: 'INR', status: 'processed' },
        ],
      }),
    });
    const retryOk = await jsonRequest(srv.baseUrl, 'POST', ep1, { token: admin.token, body: {} });
    assert.equal(retryOk.status, 200);
    assert.equal(retryOk.data.resolution.refundedAmountPaise, 100000);
    assert.equal(retryOk.data.resolution.outstandingAmountPaise, 0);
    assert.equal(retryOk.data.resolution.status, 'EXTERNALLY_REFUNDED');

    // 4. Replay with reordered pages -> 200, changed: false, totals preserved
    const fillers = Array.from({ length: REFUND_CHECK_PAGE_SIZE - 1 }, (_, i) => ({
      id: `rfnd_fail_pad_${i}`,
      payment_id: f1.payObj.id,
      amount: 100,
      currency: 'INR',
      status: 'failed',
    }));
    const fullWithReordered = [
      { id: 'rfnd_A', payment_id: f1.payObj.id, amount: 60000, currency: 'INR', status: 'processed' },
      ...fillers,
      { id: 'rfnd_B', payment_id: f1.payObj.id, amount: 40000, currency: 'INR', status: 'processed' },
    ];
    setRazorpayOverrides({
      paymentsFetch: async () => ({ ...f1.payObj, amount_refunded: 100000, refund_status: 'full' }),
      paymentsFetchMultipleRefund: async (_pid, { skip, count }) => {
        const slice = fullWithReordered.slice(skip, skip + count);
        return { entity: 'collection', count: slice.length, items: slice };
      },
    });
    const reordered = await jsonRequest(srv.baseUrl, 'POST', ep1, { token: admin.token, body: {} });
    assert.equal(reordered.status, 200);
    assert.equal(reordered.data.resolution.refundedAmountPaise, 100000);
    assert.equal(reordered.data.resolution.status, 'EXTERNALLY_REFUNDED');

    // 5. ₹300 rfnd_A2 replaced by ₹300 rfnd_B2 (proves cap check alone does not catch this!)
    setRazorpayOverrides({
      paymentsFetch: async () => ({ ...f2.payObj, amount_refunded: 30000, refund_status: 'partial' }),
      paymentsFetchMultipleRefund: async () => ({
        entity: 'collection',
        count: 1,
        items: [{ id: 'rfnd_A2', payment_id: f2.payObj.id, amount: 30000, currency: 'INR', status: 'processed' }],
      }),
    });
    assert.equal((await jsonRequest(srv.baseUrl, 'POST', ep2, { token: admin.token, body: {} })).status, 200);
    setRazorpayOverrides({
      paymentsFetch: async () => ({ ...f2.payObj, amount_refunded: 30000, refund_status: 'partial' }),
      paymentsFetchMultipleRefund: async () => ({
        entity: 'collection',
        count: 1,
        items: [{ id: 'rfnd_B2', payment_id: f2.payObj.id, amount: 30000, currency: 'INR', status: 'processed' }],
      }),
    });
    const replaced300 = await jsonRequest(srv.baseUrl, 'POST', ep2, { token: admin.token, body: {} });
    assert.equal(replaced300.status, 409, `Expected 409 for replaced ₹300 processed ID, got ${replaced300.status}`);
    const f2After = await PaymentResolution.findByPk(f2.resolution.id);
    assert.equal(f2After.refundedAmountPaise, 30000);
    assert.deepEqual(Object.keys(f2After.refundRecords), ['rfnd_A2']);

    // Stock & reservations completely untouched
    assert.equal((await Product.findByPk(prod1000.id)).pStock, stockBefore - 2);
    const resRows1 = await InventoryReservation.findAll({ where: { orderId: f1.orderId } });
    assert.equal(resRows1.every((r) => r.state === 'CONSUMED'), true);
  });

  it('Case A (race & ledger conflicts): rejects webhook-inserted missing processed ID during fetch-to-lock, conflicting attempt/resolution maps, and conflicting webhook amount', async () => {
    const f = await createCancelledOrderWithResolution(srv.baseUrl, customer.token, admin.token, prod1000.id);
    const ep = `/orders/seller/resolutions/${f.resolution.id}/check-refund`;

    // 1. Race: staff fetches [rfnd_race_B ₹600 processed]; between fetch and lock, webhook commits rfnd_race_A ₹600 processed!
    let releaseStaffFetch;
    const staffFetched = new Promise((res) => {
      setRazorpayOverrides({
        paymentsFetch: async () => ({ ...f.payObj, amount_refunded: 60000, refund_status: 'partial' }),
        paymentsFetchMultipleRefund: async () => {
          res();
          await new Promise((r) => {
            releaseStaffFetch = r;
          });
          return {
            entity: 'collection',
            count: 1,
            items: [{ id: 'rfnd_race_B', payment_id: f.payObj.id, amount: 60000, currency: 'INR', status: 'processed' }],
          };
        },
      });
    });

    const staffPromise = jsonRequest(srv.baseUrl, 'POST', ep, { token: admin.token, body: {} });
    await staffFetched;

    const whA = JSON.stringify({
      event: 'refund.processed',
      payload: {
        payment: { entity: { ...f.payObj, amount_refunded: 60000, refund_status: 'partial' } },
        refund: { entity: { id: 'rfnd_race_A', payment_id: f.payObj.id, amount: 60000, status: 'processed' } },
      },
    });
    const whARes = await rawWebhookRequest(srv.baseUrl, whA, {
      'x-razorpay-signature': signWebhookRaw(whA),
      'x-razorpay-event-id': 'evt_b03a_race_a',
    });
    assert.equal(whARes.status, 200);

    releaseStaffFetch();
    const staffRes = await staffPromise;
    assert.equal(staffRes.status, 409, `Expected 409 on fetch-to-lock missing processed ID, got ${staffRes.status}`);
    const afterRace = await PaymentResolution.findByPk(f.resolution.id);
    assert.equal(afterRace.refundedAmountPaise, 60000);
    assert.deepEqual(Object.keys(afterRace.refundRecords), ['rfnd_race_A']);
    assert.equal(afterRace.verifiedVia, 'WEBHOOK');

    // 2. Conflicting incremental webhook amount for existing rfnd_race_A -> leaves financial records unchanged!
    const whConflictAmt = JSON.stringify({
      event: 'refund.processed',
      payload: {
        payment: { entity: { ...f.payObj, amount_refunded: 70000, refund_status: 'partial' } },
        refund: { entity: { id: 'rfnd_race_A', payment_id: f.payObj.id, amount: 70000, status: 'processed' } },
      },
    });
    const whBad = await rawWebhookRequest(srv.baseUrl, whConflictAmt, {
      'x-razorpay-signature': signWebhookRaw(whConflictAmt),
      'x-razorpay-event-id': 'evt_b03a_conflict_amt',
    });
    assert.equal(whBad.status, 409);
    const badEvt = await WebhookEvent.findOne({ where: { providerEventId: 'evt_b03a_conflict_amt' } });
    assert.equal(badEvt.status, 'FAILED');
    const afterBadWh = await PaymentResolution.findByPk(f.resolution.id);
    assert.equal(afterBadWh.refundedAmountPaise, 60000);
    assert.equal(afterBadWh.refundRecords.rfnd_race_A.amountPaise, 60000);

    // 3. Conflicting processed fact between PaymentAttempt and PaymentResolution must NOT silently overwrite
    await PaymentAttempt.update(
      {
        refundRecords: {
          rfnd_race_A: { id: 'rfnd_race_A', amountPaise: 50000, status: 'processed', recordedAt: new Date().toISOString() },
        },
      },
      { where: { id: f.attempt.id } }
    );
    setRazorpayOverrides({
      paymentsFetch: async () => ({ ...f.payObj, amount_refunded: 60000, refund_status: 'partial' }),
      paymentsFetchMultipleRefund: async () => ({
        entity: 'collection',
        count: 1,
        items: [{ id: 'rfnd_race_A', payment_id: f.payObj.id, amount: 60000, currency: 'INR', status: 'processed' }],
      }),
    });
    const splitConflict = await jsonRequest(srv.baseUrl, 'POST', ep, { token: admin.token, body: {} });
    assert.equal(splitConflict.status, 409);
  });

  it('Case B: transitions pending-to-failed cleanly for staff checks and webhooks without losing failed evidence or marking payment failed', async () => {
    const fStaff = await createCancelledOrderWithResolution(srv.baseUrl, customer.token, admin.token, prod1000.id);
    const epStaff = `/orders/seller/resolutions/${fStaff.resolution.id}/check-refund`;

    // 1. Staff check: rfnd_C ₹300 pending
    seedMockRzpRefund({ rzpPaymentId: fStaff.payObj.id, rzpRefundId: 'rfnd_C', amountPaise: 30000, status: 'pending' });
    const pend = await jsonRequest(srv.baseUrl, 'POST', epStaff, { token: admin.token, body: {} });
    assert.equal(pend.status, 200);
    assert.equal(pend.data.resolution.status, 'REFUND_INITIATED_EXTERNAL');
    assert.equal((await PaymentAttempt.findByPk(fStaff.attempt.id)).refundStatus, 'pending');

    // 2. Staff check: rfnd_C ₹300 failed (last pending refund fails, ₹0 verified!)
    seedMockRzpRefund({ rzpPaymentId: fStaff.payObj.id, rzpRefundId: 'rfnd_C', amountPaise: 30000, status: 'failed' });
    const fail = await jsonRequest(srv.baseUrl, 'POST', epStaff, { token: admin.token, body: {} });
    assert.equal(fail.status, 200);
    assert.equal(fail.data.checkResult.outcome, 'FAILED_ONLY');
    assert.equal(fail.data.resolution.status, 'OPEN', 'Resolution MUST return to OPEN when last pending refund fails');
    assert.equal(fail.data.resolution.refundedAmountPaise, 0);
    assert.equal(fail.data.resolution.outstandingAmountPaise, 100000);
    assert.equal(fail.data.resolution.failedRefundPaise, 30000);
    assert.equal(fail.data.resolution.pendingRefundPaise, 0);

    const attAfterFail = await PaymentAttempt.findByPk(fStaff.attempt.id);
    assert.equal(attAfterFail.status, 'CAPTURED', 'Captured payment itself must NOT be marked failed');
    assert.equal(attAfterFail.refundStatus, null, 'Stale pending marker on PaymentAttempt must be cleared');
    assert.equal(attAfterFail.refundRecords.rfnd_C.status, 'failed');

    const resAfterFail = await PaymentResolution.findByPk(fStaff.resolution.id);
    assert.equal(resAfterFail.status, 'OPEN');
    assert.equal(resAfterFail.refundRecords.rfnd_C.status, 'failed');

    // Customer history clearly shows refund still owed (not processing) and no bank-credit promise
    const histRes = await jsonRequest(srv.baseUrl, 'GET', '/orders/history', { token: customer.token });
    const dtoStaff = histRes.data.find((o) => o.id === fStaff.orderId);
    assert.equal(dtoStaff.manualResolution.status, 'OPEN');
    assert.equal(dtoStaff.manualResolution.hasPendingRefund, false);
    assert.equal(dtoStaff.manualResolution.hasFailedRefund, true);
    assert.equal(dtoStaff.manualResolution.refundedAmountPaise, 0);

    // 3. Replaying same failed snapshot -> no-op, provenance & updatedAt unchanged
    const replayFail = await jsonRequest(srv.baseUrl, 'POST', epStaff, { token: admin.token, body: {} });
    assert.equal(replayFail.status, 200);
    assert.equal(replayFail.data.checkResult.changed, false);
    const resAfterReplay = await PaymentResolution.findByPk(fStaff.resolution.id);
    assert.equal(resAfterReplay.updatedAt.toISOString(), resAfterFail.updatedAt.toISOString());
    assert.equal(resAfterReplay.verifiedVia, resAfterFail.verifiedVia);

    // 4. Equivalent webhook flow: refund.created -> refund.failed
    const fWh = await createCancelledOrderWithResolution(srv.baseUrl, customer.token, admin.token, prod1000.id);
    const whCreate = JSON.stringify({
      event: 'refund.created',
      payload: { refund: { entity: { id: 'rfnd_D', payment_id: fWh.payObj.id, amount: 30000, status: 'pending' } } },
    });
    assert.equal(
      (await rawWebhookRequest(srv.baseUrl, whCreate, {
        'x-razorpay-signature': signWebhookRaw(whCreate),
        'x-razorpay-event-id': 'evt_b03a_d_create',
      })).status,
      200
    );
    assert.equal((await PaymentResolution.findByPk(fWh.resolution.id)).status, 'REFUND_INITIATED_EXTERNAL');
    assert.equal((await PaymentAttempt.findByPk(fWh.attempt.id)).refundStatus, 'pending');

    const whFail = JSON.stringify({
      event: 'refund.failed',
      payload: { refund: { entity: { id: 'rfnd_D', payment_id: fWh.payObj.id, amount: 30000, status: 'failed' } } },
    });
    assert.equal(
      (await rawWebhookRequest(srv.baseUrl, whFail, {
        'x-razorpay-signature': signWebhookRaw(whFail),
        'x-razorpay-event-id': 'evt_b03a_d_fail',
      })).status,
      200
    );
    assert.equal((await PaymentResolution.findByPk(fWh.resolution.id)).status, 'OPEN');
    const attWhFail = await PaymentAttempt.findByPk(fWh.attempt.id);
    assert.equal(attWhFail.status, 'CAPTURED');
    assert.equal(attWhFail.refundStatus, null);

    // 5. Failed + another pending stays pending (REFUND_INITIATED_EXTERNAL)
    const fMix = await createCancelledOrderWithResolution(srv.baseUrl, customer.token, admin.token, prod1000.id);
    const epMix = `/orders/seller/resolutions/${fMix.resolution.id}/check-refund`;
    seedMockRzpRefund({ rzpPaymentId: fMix.payObj.id, rzpRefundId: 'rfnd_m_fail', amountPaise: 30000, status: 'failed' });
    seedMockRzpRefund({ rzpPaymentId: fMix.payObj.id, rzpRefundId: 'rfnd_m_pend', amountPaise: 70000, status: 'pending' });
    const mixCheck = await jsonRequest(srv.baseUrl, 'POST', epMix, { token: admin.token, body: {} });
    assert.equal(mixCheck.status, 200);
    assert.equal(mixCheck.data.resolution.status, 'REFUND_INITIATED_EXTERNAL');
    assert.equal((await PaymentAttempt.findByPk(fMix.attempt.id)).refundStatus, 'pending');

    // 6. Processed ₹300 + failed ₹700 stays PARTIALLY_REFUNDED with ₹700 outstanding
    const fPart = await createCancelledOrderWithResolution(srv.baseUrl, customer.token, admin.token, prod1000.id);
    const epPart = `/orders/seller/resolutions/${fPart.resolution.id}/check-refund`;
    seedMockRzpRefund({ rzpPaymentId: fPart.payObj.id, rzpRefundId: 'rfnd_p_ok', amountPaise: 30000, status: 'processed' });
    seedMockRzpRefund({ rzpPaymentId: fPart.payObj.id, rzpRefundId: 'rfnd_p_fail', amountPaise: 70000, status: 'failed' });
    const partCheck = await jsonRequest(srv.baseUrl, 'POST', epPart, { token: admin.token, body: {} });
    assert.equal(partCheck.status, 200);
    assert.equal(partCheck.data.resolution.status, 'PARTIALLY_REFUNDED');
    assert.equal(partCheck.data.resolution.refundedAmountPaise, 30000);
    assert.equal(partCheck.data.resolution.outstandingAmountPaise, 70000);
    assert.equal((await PaymentAttempt.findByPk(fPart.attempt.id)).refundStatus, 'partial');
  });
});
