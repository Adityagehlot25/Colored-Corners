const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const {
  sequelize,
  razorpayMockState,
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
} = require('../../src/models');
const razorpayGateway = require('../../src/services/razorpayGateway');
const { REFUND_CHECK_PAGE_SIZE, REFUND_CHECK_MAX_PAGES } = require('../../src/services/refundCheckService');

const ADDRESS = {
  recipientName: 'Meera Kulkarni',
  phone: '9820011223',
  flat: '12B',
  building: 'Banyan Heights',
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

async function createCancelledOrderWithResolution(baseUrl, customerToken, staffToken, productId, qty = 1) {
  const addRes = await jsonRequest(baseUrl, 'POST', '/cart/add', {
    token: customerToken,
    body: { productId, quantity: qty },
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
    body: { reason: 'Owner cancelled prior to dispatch' },
  });
  assert.equal(cancelRes.status, 200);

  const resolution = await PaymentResolution.findOne({ where: { orderId: chk.data.orderId } });
  assert.ok(resolution);
  return {
    orderId: chk.data.orderId,
    rzpOrderId: chk.data.rzpOrderId,
    payObj,
    amountPaise: chk.data.amount,
    resolution,
  };
}

describe('Batch 03 Checkpoint 2: Staff-Triggered Read-Only External Refund Verification', () => {
  let srv;
  let admin;
  let approvedSeller;
  let unapprovedSeller;
  let unverifiedSeller;
  let customer;
  let prod1000;
  const origEnv = {};

  before(async () => {
    origEnv.RAZORPAY_KEY_ID = process.env.RAZORPAY_KEY_ID;
    origEnv.RAZORPAY_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET;
    origEnv.RAZORPAY_PAYMENT_MODE = process.env.RAZORPAY_PAYMENT_MODE;
    origEnv.RAZORPAY_API_TIMEOUT_MS = process.env.RAZORPAY_API_TIMEOUT_MS;
    await ensureTestSchema();
    srv = await startTestHttpServer();
  });

  beforeEach(async () => {
    await resetTestData();
    process.env.RAZORPAY_KEY_ID = origEnv.RAZORPAY_KEY_ID;
    process.env.RAZORPAY_KEY_SECRET = origEnv.RAZORPAY_KEY_SECRET;
    if (origEnv.RAZORPAY_PAYMENT_MODE === undefined) delete process.env.RAZORPAY_PAYMENT_MODE;
    else process.env.RAZORPAY_PAYMENT_MODE = origEnv.RAZORPAY_PAYMENT_MODE;
    if (origEnv.RAZORPAY_API_TIMEOUT_MS === undefined) delete process.env.RAZORPAY_API_TIMEOUT_MS;
    else process.env.RAZORPAY_API_TIMEOUT_MS = origEnv.RAZORPAY_API_TIMEOUT_MS;

    admin = await createTestUser({ role: 'ADMIN', email: 'rf_admin@test.local' });
    approvedSeller = await createTestUser({ role: 'SELLER', isApprovedSeller: true, email: 'rf_seller@test.local' });
    unapprovedSeller = await createTestUser({ role: 'SELLER', isApprovedSeller: false, email: 'rf_unapp@test.local' });
    unverifiedSeller = await createTestUser({
      role: 'SELLER',
      isApprovedSeller: true,
      emailStatus: 'UNVERIFIED',
      email: 'rf_unver@test.local',
    });
    customer = await createTestUser({ role: 'CUSTOMER', email: 'rf_cust@test.local' });

    // Price ₹950 + fixed ₹50 shipping = exact ₹1,000.00 (100000 paise) payment
    prod1000 = await createLegacyProduct({
      sellerId: approvedSeller.user.id,
      sku: 'RF-ITEM-950',
      price: '950.00',
      pStock: 10,
      status: 'ACTIVE',
    });
  });

  after(async () => {
    process.env.RAZORPAY_KEY_ID = origEnv.RAZORPAY_KEY_ID;
    process.env.RAZORPAY_KEY_SECRET = origEnv.RAZORPAY_KEY_SECRET;
    if (origEnv.RAZORPAY_PAYMENT_MODE === undefined) delete process.env.RAZORPAY_PAYMENT_MODE;
    else process.env.RAZORPAY_PAYMENT_MODE = origEnv.RAZORPAY_PAYMENT_MODE;
    if (origEnv.RAZORPAY_API_TIMEOUT_MS === undefined) delete process.env.RAZORPAY_API_TIMEOUT_MS;
    else process.env.RAZORPAY_API_TIMEOUT_MS = origEnv.RAZORPAY_API_TIMEOUT_MS;
    await srv.close();
    await sequelize.close();
  });

  it('exposes strictly read-only gateway methods and enforces auth, RBAC, UUID, body allowlist, and non-test guards', async () => {
    // Assert NO provider write method exists on the gateway abstraction
    for (const forbidden of ['paymentsRefund', 'refund', 'paymentsCapture', 'capture', 'paymentsEdit', 'transfer']) {
      assert.equal(razorpayGateway[forbidden], undefined, `Gateway must not expose ${forbidden}`);
    }

    const { resolution } = await createCancelledOrderWithResolution(
      srv.baseUrl,
      customer.token,
      approvedSeller.token,
      prod1000.id
    );

    const callsBefore = razorpayMockState.fetchPaymentsCalls.length;
    const refundCallsBefore = razorpayMockState.fetchPaymentRefundsCalls.length;
    const endpoint = `/orders/seller/resolutions/${resolution.id}/check-refund`;

    // Unauthenticated -> 401
    assert.equal((await jsonRequest(srv.baseUrl, 'POST', endpoint, { body: {} })).status, 401);
    // Forbidden roles -> 403
    assert.equal((await jsonRequest(srv.baseUrl, 'POST', endpoint, { token: customer.token, body: {} })).status, 403);
    assert.equal((await jsonRequest(srv.baseUrl, 'POST', endpoint, { token: unapprovedSeller.token, body: {} })).status, 403);
    assert.equal((await jsonRequest(srv.baseUrl, 'POST', endpoint, { token: unverifiedSeller.token, body: {} })).status, 403);

    // Invalid UUID -> 400
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'POST', '/orders/seller/resolutions/not-a-uuid/check-refund', {
        token: admin.token,
        body: {},
      })).status,
      400
    );

    // Missing UUID -> 404
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'POST', `/orders/seller/resolutions/${crypto.randomUUID()}/check-refund`, {
        token: admin.token,
        body: {},
      })).status,
      404
    );

    // Client-controlled financial fields rejected -> 400
    for (const badBody of [
      { amountPaise: 100000 },
      { status: 'EXTERNALLY_REFUNDED' },
      { rzpPaymentId: 'pay_injected' },
    ]) {
      const rej = await jsonRequest(srv.baseUrl, 'POST', endpoint, { token: admin.token, body: badBody });
      assert.equal(rej.status, 400);
    }

    // No provider calls happened for any unauthorized/invalid request
    assert.equal(razorpayMockState.fetchPaymentsCalls.length, callsBefore);
    assert.equal(razorpayMockState.fetchPaymentRefundsCalls.length, refundCallsBefore);

    // Non-test configuration (live key / LIVE mode) rejected with 503 and ZERO provider calls
    process.env.RAZORPAY_KEY_ID = 'rzp_live_blocked';
    const liveKeyRes = await jsonRequest(srv.baseUrl, 'POST', endpoint, { token: admin.token, body: {} });
    assert.equal(liveKeyRes.status, 503);
    assert.equal(razorpayMockState.fetchPaymentsCalls.length, callsBefore);

    process.env.RAZORPAY_KEY_ID = origEnv.RAZORPAY_KEY_ID;
    process.env.RAZORPAY_PAYMENT_MODE = 'LIVE';
    const liveModeRes = await jsonRequest(srv.baseUrl, 'POST', endpoint, { token: admin.token, body: {} });
    assert.equal(liveModeRes.status, 503);
    assert.equal(razorpayMockState.fetchPaymentsCalls.length, callsBefore);
    delete process.env.RAZORPAY_PAYMENT_MODE;

    // Non-test resolution row rejected with 409 and ZERO provider calls
    await PaymentResolution.update({ environment: 'LIVE' }, { where: { id: resolution.id } });
    const liveRowRes = await jsonRequest(srv.baseUrl, 'POST', endpoint, { token: admin.token, body: {} });
    assert.equal(liveRowRes.status, 409);
    assert.equal(razorpayMockState.fetchPaymentsCalls.length, callsBefore);
    await PaymentResolution.update({ environment: 'TEST' }, { where: { id: resolution.id } });

    // Permitted call returns private no-store headers
    const okRes = await jsonRequest(srv.baseUrl, 'POST', endpoint, { token: approvedSeller.token, body: {} });
    assert.equal(okRes.status, 200);
    assert.match(okRes.headers.get('cache-control') || '', /no-store/i);
    assert.equal(okRes.data.checkResult.outcome, 'NO_REFUNDS_FOUND');
  });

  it('reconciles the ₹1,000 example accurately across empty, pending, failed, mixed partial, full, repeated, and webhook provenance flows', async () => {
    const { orderId, payObj, resolution } = await createCancelledOrderWithResolution(
      srv.baseUrl,
      customer.token,
      admin.token,
      prod1000.id
    );
    const endpoint = `/orders/seller/resolutions/${resolution.id}/check-refund`;

    const stockBefore = (await Product.findByPk(prod1000.id)).pStock;
    const resStatesBefore = (await InventoryReservation.findAll({ where: { orderId } })).map((r) => r.state);

    // 1. Empty refunds -> NO_REFUNDS_FOUND, stays OPEN, ₹0 verified, ₹1,000 outstanding
    const emptyCheck = await jsonRequest(srv.baseUrl, 'POST', endpoint, { token: admin.token, body: {} });
    assert.equal(emptyCheck.status, 200);
    assert.equal(emptyCheck.data.resolution.status, 'OPEN');
    assert.equal(emptyCheck.data.resolution.hasVerifiedRefund, false);
    assert.equal(emptyCheck.data.resolution.refundedAmountPaise, 0);
    assert.equal(emptyCheck.data.resolution.outstandingAmountPaise, 100000);
    assert.equal(emptyCheck.data.resolution.verifiedVia, null);

    // 2. Single pending ₹300 refund -> ₹0 verified, ₹1,000 remaining, pending clearly separated
    seedMockRzpRefund({
      rzpPaymentId: payObj.id,
      rzpRefundId: 'rfnd_ex_300',
      amountPaise: 30000,
      status: 'pending',
    });
    const pendingCheck = await jsonRequest(srv.baseUrl, 'POST', endpoint, { token: approvedSeller.token, body: {} });
    assert.equal(pendingCheck.status, 200);
    assert.equal(pendingCheck.data.checkResult.outcome, 'PENDING_ONLY');
    assert.equal(pendingCheck.data.resolution.hasVerifiedRefund, false);
    assert.equal(pendingCheck.data.resolution.refundedAmountPaise, 0);
    assert.equal(pendingCheck.data.resolution.outstandingAmountPaise, 100000);
    assert.equal(pendingCheck.data.resolution.pendingRefundPaise, 30000);
    assert.equal(pendingCheck.data.resolution.externalRefundId, null);
    assert.equal(pendingCheck.data.resolution.status, 'REFUND_INITIATED_EXTERNAL');
    assert.equal(pendingCheck.data.resolution.verifiedVia, 'STAFF_REFUND_CHECK');

    // Verify customer order history matches (NOT claimed as verified refund!)
    const custHistPending = await jsonRequest(srv.baseUrl, 'GET', '/orders/history', { token: customer.token });
    const oPending = custHistPending.data.find((o) => o.id === orderId);
    assert.equal(oPending.manualResolution.externalRefundVerified, false);
    assert.equal(oPending.manualResolution.refundedAmountPaise, 0);
    assert.equal(oPending.manualResolution.hasPendingRefund, true);
    assert.equal(oPending.manualResolution.pendingRefundPaise, 30000);

    // 3. Processed ₹300 + pending ₹700 -> ₹300 verified, ₹700 outstanding
    seedMockRzpRefund({
      rzpPaymentId: payObj.id,
      rzpRefundId: 'rfnd_ex_300',
      amountPaise: 30000,
      status: 'processed',
    });
    seedMockRzpRefund({
      rzpPaymentId: payObj.id,
      rzpRefundId: 'rfnd_ex_700',
      amountPaise: 70000,
      status: 'pending',
    });
    const mixedCheck = await jsonRequest(srv.baseUrl, 'POST', endpoint, { token: admin.token, body: {} });
    assert.equal(mixedCheck.status, 200);
    assert.equal(mixedCheck.data.checkResult.outcome, 'PARTIALLY_REFUNDED');
    assert.equal(mixedCheck.data.resolution.status, 'PARTIALLY_REFUNDED');
    assert.equal(mixedCheck.data.resolution.hasVerifiedRefund, true);
    assert.equal(mixedCheck.data.resolution.refundedAmountPaise, 30000);
    assert.equal(mixedCheck.data.resolution.pendingRefundPaise, 70000);
    assert.equal(mixedCheck.data.resolution.outstandingAmountPaise, 70000);

    // 4. Add a failed ₹200 attempt -> never subtracts previously processed ₹300
    seedMockRzpRefund({
      rzpPaymentId: payObj.id,
      rzpRefundId: 'rfnd_ex_fail_200',
      amountPaise: 20000,
      status: 'failed',
    });
    const withFailed = await jsonRequest(srv.baseUrl, 'POST', endpoint, { token: admin.token, body: {} });
    assert.equal(withFailed.status, 200);
    assert.equal(withFailed.data.resolution.refundedAmountPaise, 30000);
    assert.equal(withFailed.data.resolution.outstandingAmountPaise, 70000);
    assert.equal(withFailed.data.resolution.failedRefundPaise, 20000);

    // 5. Repeat identical check -> idempotent, changed=false
    const repeatCheck = await jsonRequest(srv.baseUrl, 'POST', endpoint, { token: admin.token, body: {} });
    assert.equal(repeatCheck.status, 200);
    assert.equal(repeatCheck.data.checkResult.changed, false);
    assert.equal(repeatCheck.data.resolution.refundedAmountPaise, 30000);
    assert.equal(repeatCheck.data.resolution.outstandingAmountPaise, 70000);

    // 6. Webhook completes ₹700 refund -> ₹1,000 verified once, verifiedVia='WEBHOOK'
    const fullWh = JSON.stringify({
      event: 'refund.processed',
      payload: {
        payment: { entity: { ...payObj, amount_refunded: 100000, refund_status: 'full' } },
        refund: { entity: { id: 'rfnd_ex_700', payment_id: payObj.id, amount: 70000, status: 'processed' } },
      },
    });
    const whRes = await rawWebhookRequest(srv.baseUrl, fullWh, {
      'x-razorpay-signature': signWebhookRaw(fullWh),
      'x-razorpay-event-id': 'evt_b03_wh_700',
    });
    assert.equal(whRes.status, 200);

    seedMockRzpRefund({
      rzpPaymentId: payObj.id,
      rzpRefundId: 'rfnd_ex_700',
      amountPaise: 70000,
      status: 'processed',
    });
    // Staff re-check on already-resolved webhook row -> NO-OP, verifiedVia MUST remain 'WEBHOOK'
    const noopAfterWh = await jsonRequest(srv.baseUrl, 'POST', endpoint, { token: admin.token, body: {} });
    assert.equal(noopAfterWh.status, 200);
    assert.equal(noopAfterWh.data.checkResult.outcome, 'FULLY_REFUNDED');
    assert.equal(noopAfterWh.data.checkResult.changed, false);
    assert.equal(noopAfterWh.data.resolution.refundedAmountPaise, 100000);
    assert.equal(noopAfterWh.data.resolution.outstandingAmountPaise, 0);
    assert.equal(noopAfterWh.data.resolution.status, 'EXTERNALLY_REFUNDED');
    assert.equal(noopAfterWh.data.resolution.verifiedVia, 'WEBHOOK');

    // Stock, order fulfillment status, and reservations MUST be completely unchanged
    assert.equal((await Product.findByPk(prod1000.id)).pStock, stockBefore);
    assert.equal((await Order.findByPk(orderId)).status, 'CANCELLED');
    assert.deepEqual(
      (await InventoryReservation.findAll({ where: { orderId } })).map((r) => r.state),
      resStatesBefore
    );

    // Ambiguous legacy row check: externalRefundId without refundedAmountPaise MUST report hasVerifiedRefund: false
    const legacyOrder = await Order.create({
      userId: customer.user.id,
      amount: '500.00',
      subtotal: '450.00',
      shippingAmount: '50.00',
      status: 'CANCELLED',
      paymentState: 'MANUAL_RESOLUTION_REQUIRED',
      paymentEnvironment: 'TEST',
      rzpOrderId: 'order_leg_ambig',
      rzpPaymentId: 'pay_leg_ambig',
    });
    const legacyRes = await PaymentResolution.create({
      orderId: legacyOrder.id,
      rzpOrderId: 'order_leg_ambig',
      rzpPaymentId: 'pay_leg_ambig',
      amountPaise: 50000,
      currency: 'INR',
      environment: 'TEST',
      reason: 'ORDER_CANCELLED_PRE_DISPATCH',
      status: 'REFUND_INITIATED_EXTERNAL',
      externalRefundId: 'rfnd_legacy_unknown_amt',
      refundedAmountPaise: null,
      refundRecords: {},
    });
    const staffList = await jsonRequest(srv.baseUrl, 'GET', '/orders/seller/resolutions', { token: admin.token });
    const legacyDto = staffList.data.find((r) => r.id === legacyRes.id);
    assert.equal(legacyDto.hasVerifiedRefund, false);
    assert.equal(legacyDto.hasAmbiguousLegacyRefund, true);
  });

  it('rejects provider mismatches, aggregate discrepancies, bad/duplicate/non-progressing/overflow pagination, and timeouts without mutating local balance', async () => {
    const { payObj, resolution } = await createCancelledOrderWithResolution(
      srv.baseUrl,
      customer.token,
      admin.token,
      prod1000.id
    );
    const endpoint = `/orders/seller/resolutions/${resolution.id}/check-refund`;

    // Wrong order_id on fetched payment
    setRazorpayOverrides({
      paymentsFetch: async () => ({ ...payObj, order_id: 'order_WRONG' }),
    });
    assert.equal((await jsonRequest(srv.baseUrl, 'POST', endpoint, { token: admin.token, body: {} })).status, 409);

    // Wrong currency
    setRazorpayOverrides({
      paymentsFetch: async () => ({ ...payObj, currency: 'USD' }),
    });
    assert.equal((await jsonRequest(srv.baseUrl, 'POST', endpoint, { token: admin.token, body: {} })).status, 409);

    // Wrong amount
    setRazorpayOverrides({
      paymentsFetch: async () => ({ ...payObj, amount: 50000 }),
    });
    assert.equal((await jsonRequest(srv.baseUrl, 'POST', endpoint, { token: admin.token, body: {} })).status, 409);

    // Aggregate amount_refunded > 0 while individual refunds list is empty -> 409 (never promotes or claims "no refund")
    setRazorpayOverrides({
      paymentsFetch: async () => ({ ...payObj, amount_refunded: 30000 }),
      paymentsFetchMultipleRefund: async () => ({ entity: 'collection', count: 0, items: [] }),
    });
    const aggDisc = await jsonRequest(srv.baseUrl, 'POST', endpoint, { token: admin.token, body: {} });
    assert.equal(aggDisc.status, 409);
    assert.equal((await PaymentResolution.findByPk(resolution.id)).refundedAmountPaise, null);

    // Malformed refund page count mismatch
    setRazorpayOverrides({
      paymentsFetchMultipleRefund: async () => ({ entity: 'collection', count: 99, items: [] }),
    });
    assert.equal((await jsonRequest(srv.baseUrl, 'POST', endpoint, { token: admin.token, body: {} })).status, 502);

    // Unknown refund status
    setRazorpayOverrides({
      paymentsFetchMultipleRefund: async () => ({
        entity: 'collection',
        count: 1,
        items: [{ id: 'rfnd_unk_1', payment_id: payObj.id, amount: 10000, currency: 'INR', status: 'mystery_status' }],
      }),
    });
    assert.equal((await jsonRequest(srv.baseUrl, 'POST', endpoint, { token: admin.token, body: {} })).status, 409);

    // Inconsistent duplicate refund across pages
    const page1Dup = Array.from({ length: REFUND_CHECK_PAGE_SIZE }, (_, idx) => ({
      id: `rfnd_pg1_${idx}`,
      payment_id: payObj.id,
      amount: 100,
      currency: 'INR',
      status: 'failed',
    }));
    setRazorpayOverrides({
      paymentsFetchMultipleRefund: async (_pid, { skip }) => {
        if (skip === 0) return { entity: 'collection', count: page1Dup.length, items: page1Dup };
        return {
          entity: 'collection',
          count: 1,
          items: [{ id: 'rfnd_pg1_0', payment_id: payObj.id, amount: 999, currency: 'INR', status: 'processed' }],
        };
      },
    });
    assert.equal((await jsonRequest(srv.baseUrl, 'POST', endpoint, { token: admin.token, body: {} })).status, 409);

    // Non-progressing pagination (same 100 IDs returned on page 2)
    setRazorpayOverrides({
      paymentsFetchMultipleRefund: async () => ({ entity: 'collection', count: page1Dup.length, items: page1Dup }),
    });
    assert.equal((await jsonRequest(srv.baseUrl, 'POST', endpoint, { token: admin.token, body: {} })).status, 502);

    // Too many pages (> MAX_PAGES)
    setRazorpayOverrides({
      paymentsFetchMultipleRefund: async (_pid, { skip }) => {
        const items = Array.from({ length: REFUND_CHECK_PAGE_SIZE }, (_, idx) => ({
          id: `rfnd_many_${skip + idx}`,
          payment_id: payObj.id,
          amount: 100,
          currency: 'INR',
          status: 'failed',
        }));
        return { entity: 'collection', count: items.length, items };
      },
    });
    const tooMany = await jsonRequest(srv.baseUrl, 'POST', endpoint, { token: admin.token, body: {} });
    assert.equal(tooMany.status, 502);
    assert.ok(REFUND_CHECK_MAX_PAGES >= 2);

    // Valid consistent duplicate across 2 pages -> deduplicated & recorded cleanly
    setRazorpayOverrides({
      paymentsFetchMultipleRefund: async (_pid, { skip }) => {
        if (skip === 0) {
          return {
            entity: 'collection',
            count: REFUND_CHECK_PAGE_SIZE,
            items: [
              ...page1Dup.slice(0, REFUND_CHECK_PAGE_SIZE - 1),
              { id: 'rfnd_dup_ok', payment_id: payObj.id, amount: 30000, currency: 'INR', status: 'processed' },
            ],
          };
        }
        return {
          entity: 'collection',
          count: 1,
          items: [{ id: 'rfnd_dup_ok', payment_id: payObj.id, amount: 30000, currency: 'INR', status: 'processed' }],
        };
      },
    });
    const dedupOk = await jsonRequest(srv.baseUrl, 'POST', endpoint, { token: admin.token, body: {} });
    assert.equal(dedupOk.status, 200);
    assert.equal(dedupOk.data.resolution.refundedAmountPaise, 30000);
    assert.equal(dedupOk.data.resolution.outstandingAmountPaise, 70000);

    // Provider timeout -> 504, preserves previous ₹300 balance!
    process.env.RAZORPAY_API_TIMEOUT_MS = '80';
    setRazorpayOverrides({
      paymentsFetch: async () => {
        await new Promise((r) => setTimeout(r, 250));
        return payObj;
      },
    });
    const timeoutRes = await jsonRequest(srv.baseUrl, 'POST', endpoint, { token: admin.token, body: {} });
    assert.equal(timeoutRes.status, 504);
    assert.match(timeoutRes.data.message, /preserved/i);
    assert.equal((await PaymentResolution.findByPk(resolution.id)).refundedAmountPaise, 30000);
  });

  it('handles concurrent webhook + staff check safely and isolates duplicate secondary captures on finalized orders', async () => {
    const { orderId, rzpOrderId, payObj, resolution } = await createCancelledOrderWithResolution(
      srv.baseUrl,
      customer.token,
      admin.token,
      prod1000.id
    );
    seedMockRzpRefund({
      rzpPaymentId: payObj.id,
      rzpRefundId: 'rfnd_conc_400',
      amountPaise: 40000,
      status: 'processed',
    });

    const whBody = JSON.stringify({
      event: 'refund.processed',
      payload: {
        payment: { entity: { ...payObj, amount_refunded: 40000, refund_status: 'partial' } },
        refund: { entity: { id: 'rfnd_conc_400', payment_id: payObj.id, amount: 40000, status: 'processed' } },
      },
    });

    const [checkRes, whRes] = await Promise.all([
      jsonRequest(srv.baseUrl, 'POST', `/orders/seller/resolutions/${resolution.id}/check-refund`, {
        token: admin.token,
        body: {},
      }),
      rawWebhookRequest(srv.baseUrl, whBody, {
        'x-razorpay-signature': signWebhookRaw(whBody),
        'x-razorpay-event-id': 'evt_b03_conc_1',
      }),
    ]);

    assert.equal(checkRes.status, 200);
    assert.equal(whRes.status, 200);
    const afterConc = await PaymentResolution.findByPk(resolution.id);
    assert.equal(afterConc.refundedAmountPaise, 40000); // Never double-counted!
    assert.equal(afterConc.status, 'PARTIALLY_REFUNDED');
    assert.equal((await Order.findByPk(orderId)).status, 'CANCELLED');

    // Duplicate secondary capture on a legitimately FINALIZED paid order
    const add2 = await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      token: customer.token,
      body: { productId: prod1000.id, quantity: 1 },
    });
    assert.equal(add2.status, 200);
    const chk2 = await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
      token: customer.token,
      body: { shippingAddress: ADDRESS, idempotencyKey: crypto.randomUUID() },
    });
    assert.equal(chk2.status, 200);
    const primary2 = seedMockRzpPayment({
      rzpOrderId: chk2.data.rzpOrderId,
      amountPaise: chk2.data.amount,
      status: 'captured',
    });
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'POST', '/payments/verify', {
        token: customer.token,
        body: {
          orderId: chk2.data.orderId,
          rzpOrderId: chk2.data.rzpOrderId,
          rzpPaymentId: primary2.id,
          rzpSig: signCheckout(chk2.data.rzpOrderId, primary2.id),
        },
      })).status,
      200
    );

    const dup2 = seedMockRzpPayment({
      rzpOrderId: chk2.data.rzpOrderId,
      rzpPaymentId: 'pay_b03_dup_secondary',
      amountPaise: chk2.data.amount,
      status: 'captured',
    });
    const dupWh = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: dup2 } } });
    await rawWebhookRequest(srv.baseUrl, dupWh, {
      'x-razorpay-signature': signWebhookRaw(dupWh),
      'x-razorpay-event-id': 'evt_b03_dup_cap_2',
    });

    const dupResolution = await PaymentResolution.findOne({ where: { rzpPaymentId: dup2.id } });
    assert.ok(dupResolution);
    assert.equal(dupResolution.reason, 'DUPLICATE_CAPTURED_PAYMENT');

    seedMockRzpRefund({
      rzpPaymentId: dup2.id,
      rzpRefundId: 'rfnd_b03_dup_full',
      amountPaise: chk2.data.amount,
      status: 'processed',
    });

    const dupCheck = await jsonRequest(
      srv.baseUrl,
      'POST',
      `/orders/seller/resolutions/${dupResolution.id}/check-refund`,
      { token: approvedSeller.token, body: {} }
    );
    assert.equal(dupCheck.status, 200);
    assert.equal(dupCheck.data.resolution.status, 'EXTERNALLY_REFUNDED');
    assert.equal(dupCheck.data.resolution.refundedAmountPaise, chk2.data.amount);

    // Primary order MUST remain PAID / FINALIZED and unaffected!
    const primaryOrderAfter = await Order.findByPk(chk2.data.orderId);
    assert.equal(primaryOrderAfter.status, 'PAID');
    assert.equal(primaryOrderAfter.paymentState, 'FINALIZED');

    // Customer history MUST NOT present resolved duplicate refund as a refund of the primary purchase
    const histRes = await jsonRequest(srv.baseUrl, 'GET', '/orders/history', { token: customer.token });
    const dto2 = histRes.data.find((o) => o.id === chk2.data.orderId);
    assert.equal(dto2.paymentState, 'FINALIZED');
    assert.equal(dto2.manualResolution.isDuplicatePayment, true);
    assert.equal(dto2.manualResolution.primaryOrderAffected, false);
    assert.equal(dto2.manualResolution.externalRefundVerified, false);
    assert.equal(dto2.manualResolution.duplicateRefundVerified, true);

    // Unrelated resolution from first order was untouched
    assert.equal((await PaymentResolution.findByPk(resolution.id)).refundedAmountPaise, 40000);
  });
});
