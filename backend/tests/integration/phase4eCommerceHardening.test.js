const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const {
  sequelize,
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
  ProductVariant,
  Order,
  OrderItem,
  InventoryReservation,
  PaymentAttempt,
  PaymentResolution,
} = require('../../src/models');
const { reconcileSingleOrder } = require('../../src/services/reconciliationService');
const paymentFinalizationService = require('../../src/services/paymentFinalizationService');

const ADDRESS = {
  recipientName: 'Devika Sen',
  phone: '9811223344',
  flat: '4B',
  building: 'Banyan Court',
  pin: '400001',
  city: 'Mumbai',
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

async function createAndFinalizeOrder(baseUrl, token, productId, quantity = 1) {
  const addRes = await jsonRequest(baseUrl, 'POST', '/cart/add', {
    token,
    body: { productId, quantity },
  });
  assert.equal(addRes.status, 200);

  const chk = await jsonRequest(baseUrl, 'POST', '/payments/checkout', {
    token,
    body: { shippingAddress: ADDRESS, idempotencyKey: crypto.randomUUID() },
  });
  assert.equal(chk.status, 200);

  const payObj = seedMockRzpPayment({
    rzpOrderId: chk.data.rzpOrderId,
    amountPaise: chk.data.amount,
    status: 'captured',
  });
  const ver = await jsonRequest(baseUrl, 'POST', '/payments/verify', {
    token,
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

describe('Phase 4E Integration: Financial & Inventory Hardening Regressions', () => {
  let srv;
  let seller;
  let customer;
  const originalFlag = process.env.VARIANT_STOREFRONT_ENABLED;

  before(async () => {
    await ensureTestSchema();
    srv = await startTestHttpServer();
  });

  beforeEach(async () => {
    await resetTestData();
    process.env.VARIANT_STOREFRONT_ENABLED = 'true';
    seller = await createTestUser({ role: 'SELLER', isApprovedSeller: true, email: 'p4e_seller@test.local' });
    customer = await createTestUser({ role: 'CUSTOMER', email: 'p4e_cust@test.local' });
  });

  after(async () => {
    if (originalFlag === undefined) delete process.env.VARIANT_STOREFRONT_ENABLED;
    else process.env.VARIANT_STOREFRONT_ENABLED = originalFlag;
    await srv.close();
    await sequelize.close();
  });

  it('blocks fulfillment on refunded/partially-refunded primary payments, preserves post-dispatch history, and isolates duplicate payment refunds', async () => {
    const prod = await createLegacyProduct({
      sellerId: seller.user.id,
      sku: 'P4E-REF-01',
      status: 'ACTIVE',
      pStock: 10,
      price: '450.00',
    });

    // 1. Pre-dispatch PARTIAL refund on primary payment -> requires manual review, blocks PROCESSING
    const o1 = await createAndFinalizeOrder(srv.baseUrl, customer.token, prod.id, 1);
    const partialWh = JSON.stringify({
      event: 'refund.processed',
      payload: {
        payment: { entity: { ...o1.payObj, amount_refunded: 20000, refund_status: 'partial' } },
        refund: { entity: { id: 'rfnd_prim_part_1', payment_id: o1.payObj.id, amount: 20000, status: 'processed' } },
      },
    });
    const rPart = await rawWebhookRequest(srv.baseUrl, partialWh, {
      'x-razorpay-signature': signWebhookRaw(partialWh),
      'x-razorpay-event-id': 'evt_p4e_part_1',
    });
    assert.equal(rPart.status, 200);

    const o1AfterPart = await Order.findByPk(o1.orderId);
    assert.equal(o1AfterPart.status, 'PAID');
    assert.equal(o1AfterPart.paymentState, 'MANUAL_RESOLUTION_REQUIRED');
    assert.equal((await Product.findByPk(prod.id)).pStock, 9); // Stock NEVER auto-restored on refund

    const tryProcPart = await jsonRequest(srv.baseUrl, 'PUT', `/orders/${o1.orderId}/status`, {
      token: seller.token,
      body: { status: 'PROCESSING' },
    });
    assert.equal(tryProcPart.status, 409);

    // 2. Completing external refund on o1 moves it to EXTERNALLY_RESOLVED; ordinary fulfillment remains blocked, pre-dispatch cancel allowed
    const fullWh = JSON.stringify({
      event: 'refund.processed',
      payload: {
        payment: { entity: { ...o1.payObj, amount_refunded: 50000, refund_status: 'full' } },
        refund: { entity: { id: 'rfnd_prim_part_2', payment_id: o1.payObj.id, amount: 30000, status: 'processed' } },
      },
    });
    await rawWebhookRequest(srv.baseUrl, fullWh, {
      'x-razorpay-signature': signWebhookRaw(fullWh),
      'x-razorpay-event-id': 'evt_p4e_full_1',
    });
    const tryProcFull = await jsonRequest(srv.baseUrl, 'PUT', `/orders/${o1.orderId}/status`, {
      token: seller.token,
      body: { status: 'PROCESSING' },
    });
    assert.equal(tryProcFull.status, 409);
    const cancelAfterFullRefund = await jsonRequest(srv.baseUrl, 'POST', `/orders/${o1.orderId}/cancel`, {
      token: seller.token,
      body: { reason: 'External full refund verified before dispatch' },
    });
    assert.equal(cancelAfterFullRefund.status, 200);
    assert.equal(cancelAfterFullRefund.data.paymentState, 'EXTERNALLY_RESOLVED');

    // 3. Refunding a DUPLICATE secondary payment does NOT block a legitimately FINALIZED order
    const o2 = await createAndFinalizeOrder(srv.baseUrl, customer.token, prod.id, 1);
    const dupPay = seedMockRzpPayment({
      rzpOrderId: o2.rzpOrderId,
      rzpPaymentId: 'pay_p4e_dup_2',
      amountPaise: 50000,
      status: 'captured',
    });
    const dupWh = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: dupPay } } });
    await rawWebhookRequest(srv.baseUrl, dupWh, {
      'x-razorpay-signature': signWebhookRaw(dupWh),
      'x-razorpay-event-id': 'evt_p4e_dup_cap',
    });
    const dupRefWh = JSON.stringify({
      event: 'refund.processed',
      payload: {
        payment: { entity: { ...dupPay, amount_refunded: 50000, refund_status: 'full' } },
        refund: { entity: { id: 'rfnd_dup_2', payment_id: dupPay.id, amount: 50000, status: 'processed' } },
      },
    });
    await rawWebhookRequest(srv.baseUrl, dupRefWh, {
      'x-razorpay-signature': signWebhookRaw(dupRefWh),
      'x-razorpay-event-id': 'evt_p4e_dup_ref',
    });
    const o2Reloaded = await Order.findByPk(o2.orderId);
    assert.equal(o2Reloaded.paymentState, 'FINALIZED');
    const o2Ship = await jsonRequest(srv.baseUrl, 'PUT', `/orders/${o2.orderId}/status`, {
      token: seller.token,
      body: { status: 'PROCESSING' },
    });
    assert.equal(o2Ship.status, 200);
    assert.equal((await jsonRequest(srv.baseUrl, 'PUT', `/orders/${o2.orderId}/status`, {
      token: seller.token,
      body: { status: 'SHIPPED' },
    })).status, 200);

    // 4. Refund AFTER dispatch preserves SHIPPED status and distinguishes customer & staff DTOs cleanly
    const postDispatchWh = JSON.stringify({
      event: 'refund.processed',
      payload: {
        payment: { entity: { ...o2.payObj, amount_refunded: 50000, refund_status: 'full' } },
        refund: { entity: { id: 'rfnd_post_disp_2', payment_id: o2.payObj.id, amount: 50000, status: 'processed' } },
      },
    });
    await rawWebhookRequest(srv.baseUrl, postDispatchWh, {
      'x-razorpay-signature': signWebhookRaw(postDispatchWh),
      'x-razorpay-event-id': 'evt_p4e_post_disp',
    });
    const o2PostDisp = await Order.findByPk(o2.orderId);
    assert.equal(o2PostDisp.status, 'SHIPPED');
    assert.equal(o2PostDisp.paymentState, 'EXTERNALLY_RESOLVED');
    const histRes = await jsonRequest(srv.baseUrl, 'GET', '/orders/history', { token: customer.token });
    const o2Dto = histRes.data.find((o) => o.id === o2.orderId);
    assert.equal(o2Dto.status, 'SHIPPED');
    assert.equal(o2Dto.paymentState, 'EXTERNALLY_RESOLVED');
    assert.equal(o2Dto.manualResolution?.externalRefundVerified, true);
  });

  it('tracks additional captured payments after EXTERNALLY_RESOLVED, prevents replay reopening, and inherits attempt refund progress', async () => {
    const prod = await createLegacyProduct({
      sellerId: seller.user.id,
      sku: 'P4E-ADD-01',
      status: 'ACTIVE',
      pStock: 5,
      price: '400.00',
    });

    const { orderId, rzpOrderId, payObj } = await createAndFinalizeOrder(srv.baseUrl, customer.token, prod.id, 1);
    assert.equal((await Product.findByPk(prod.id)).pStock, 4);

    // Cancel + fully refund first payment -> CANCELLED + EXTERNALLY_RESOLVED
    assert.equal((await jsonRequest(srv.baseUrl, 'POST', `/orders/${orderId}/cancel`, {
      token: seller.token,
      body: { reason: 'Customer asked to cancel' },
    })).status, 200);

    const ref1Wh = JSON.stringify({
      event: 'refund.processed',
      payload: {
        payment: { entity: { ...payObj, amount_refunded: 45000, refund_status: 'full' } },
        refund: { entity: { id: 'rfnd_orig_1', payment_id: payObj.id, amount: 45000, status: 'processed' } },
      },
    });
    await rawWebhookRequest(srv.baseUrl, ref1Wh, {
      'x-razorpay-signature': signWebhookRaw(ref1Wh),
      'x-razorpay-event-id': 'evt_p4e_orig_ref',
    });
    assert.equal((await Order.findByPk(orderId)).paymentState, 'EXTERNALLY_RESOLVED');

    // Replay of pay_1 MUST NOT reopen resolution or downgrade EXTERNALLY_RESOLVED
    const replayPay1 = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: payObj } } });
    await rawWebhookRequest(srv.baseUrl, replayPay1, {
      'x-razorpay-signature': signWebhookRaw(replayPay1),
      'x-razorpay-event-id': 'evt_p4e_replay_p1',
    });
    assert.equal((await Order.findByPk(orderId)).paymentState, 'EXTERNALLY_RESOLVED');

    // Genuinely NEW captured payment pay_2 arrives -> MUST open resolution & move order back to MANUAL_RESOLUTION_REQUIRED!
    const pay2 = seedMockRzpPayment({
      rzpOrderId,
      rzpPaymentId: 'pay_p4e_late_new_2',
      amountPaise: 45000,
      status: 'captured',
    });
    const newPay2Wh = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: pay2 } } });
    await rawWebhookRequest(srv.baseUrl, newPay2Wh, {
      'x-razorpay-signature': signWebhookRaw(newPay2Wh),
      'x-razorpay-event-id': 'evt_p4e_new_p2',
    });

    const afterPay2 = await Order.findByPk(orderId);
    assert.equal(afterPay2.status, 'CANCELLED');
    assert.equal(afterPay2.paymentState, 'MANUAL_RESOLUTION_REQUIRED');
    assert.equal((await Product.findByPk(prod.id)).pStock, 4); // Stock never deducted twice!

    const pay2Res = await PaymentResolution.findOne({ where: { rzpPaymentId: pay2.id } });
    assert.equal(pay2Res.status, 'OPEN');

    // Customer DTO prioritizes the OPEN resolution and must NOT claim externalRefundVerified=true while pay_2 is unresolved
    const custHist = await jsonRequest(srv.baseUrl, 'GET', '/orders/history', { token: customer.token });
    const dto = custHist.data.find((o) => o.id === orderId);
    assert.equal(dto.manualResolution.required, true);
    assert.equal(dto.manualResolution.externalRefundVerified, false);

    // Inherit attempt refund progress: if an attempt already recorded a partial refund before resolution creation
    const attemptWithRefund = await PaymentAttempt.create({
      orderId,
      userId: customer.user.id,
      rzpOrderId,
      rzpPaymentId: 'pay_p4e_prerefunded_3',
      environment: 'TEST',
      status: 'CAPTURED',
      captured: true,
      amountPaise: 45000,
      currency: 'INR',
      amountRefundedPaise: 15000,
      refundStatus: 'partial',
      refundRecords: {
        rfnd_pre_3: { id: 'rfnd_pre_3', amountPaise: 15000, status: 'processed', recordedAt: new Date().toISOString() },
      },
      source: 'WEBHOOK',
    });
    const finPre = await paymentFinalizationService.recordAndFinalizeCapturedPayment({
      orderId,
      paymentEntity: {
        id: attemptWithRefund.rzpPaymentId,
        order_id: rzpOrderId,
        amount: 45000,
        currency: 'INR',
        status: 'captured',
        captured: true,
      },
      source: 'WEBHOOK',
    });
    assert.equal(finPre.resolution.status, 'PARTIALLY_REFUNDED');
    assert.equal(finPre.resolution.refundedAmountPaise, 15000);
  });

  it('refuses historical inventory restoration without durable reservation records and enforces complete consumed reservations on fulfillment', async () => {
    const prod = await createLegacyProduct({
      sellerId: seller.user.id,
      sku: 'P4E-HIST-01',
      status: 'ACTIVE',
      pStock: 5,
      price: '300.00',
    });

    // 1. Historical cancelled order with rzpPaymentId + paidAt but ZERO InventoryReservations
    const histOrder = await Order.create({
      userId: customer.user.id,
      amount: '300.00',
      subtotal: '300.00',
      shippingAmount: null,
      status: 'CANCELLED',
      paymentState: null,
      rzpPaymentId: 'pay_legacy_unverified_stock',
      paidAt: new Date(),
    });
    await OrderItem.create({
      orderId: histOrder.id,
      productId: prod.id,
      quantity: 2,
      priceAtPurchase: '300.00',
      productNameAtPurchase: prod.name,
    });

    const staffList = await jsonRequest(srv.baseUrl, 'GET', '/orders/seller?scope=all', { token: seller.token });
    const histDto = staffList.data.find((o) => o.id === histOrder.id);
    assert.equal(histDto.canRestoreInventory, false);
    assert.match(histDto.inventoryRestorationBlockedReason, /without durable inventory reservation records/i);

    const restoreBlocked = await jsonRequest(srv.baseUrl, 'POST', `/orders/${histOrder.id}/restore-inventory`, {
      token: seller.token,
      body: { confirmSellable: true },
    });
    assert.equal(restoreBlocked.status, 409);
    assert.equal((await Product.findByPk(prod.id)).pStock, 5);

    // 2. Managed FINALIZED order with 0 reservations or incomplete reservations CANNOT progress fulfillment
    const brokenFinalized = await Order.create({
      userId: customer.user.id,
      amount: '350.00',
      subtotal: '300.00',
      shippingAmount: '50.00',
      status: 'PAID',
      paymentState: 'FINALIZED',
      paymentEnvironment: 'TEST',
      rzpOrderId: 'order_broken_res',
      rzpPaymentId: 'pay_broken_res',
      paidAt: new Date(),
    });
    await OrderItem.create({
      orderId: brokenFinalized.id,
      productId: prod.id,
      quantity: 1,
      priceAtPurchase: '300.00',
      productNameAtPurchase: prod.name,
    });

    const brokenList = await jsonRequest(srv.baseUrl, 'GET', '/orders/seller', { token: seller.token });
    const brokenDto = brokenList.data.find((o) => o.id === brokenFinalized.id);
    assert.equal(brokenDto.allowedTransitions.includes('PROCESSING'), false);

    const brokenTransition = await jsonRequest(srv.baseUrl, 'PUT', `/orders/${brokenFinalized.id}/status`, {
      token: seller.token,
      body: { status: 'PROCESSING' },
    });
    assert.equal(brokenTransition.status, 409);

    // Pending checkout order is NEVER labeled VERIFIED_PHASE_4C
    const pendingOrder = await Order.create({
      userId: customer.user.id,
      amount: '350.00',
      subtotal: '300.00',
      shippingAmount: '50.00',
      status: 'PENDING',
      paymentState: 'AWAITING_PAYMENT',
      paymentEnvironment: 'TEST',
    });
    // Verify verification classification logic directly via CANCELLED/AWAITING_PAYMENT on scope=all or Order reload
    await Order.update({ status: 'PAID', paymentState: 'MANUAL_RESOLUTION_REQUIRED' }, { where: { id: pendingOrder.id } });
    const allOrders = await jsonRequest(srv.baseUrl, 'GET', '/orders/seller?scope=all', { token: seller.token });
    const unresolvedDto = allOrders.data.find((o) => o.id === pendingOrder.id);
    assert.equal(unresolvedDto.verificationStatus, 'PENDING_OR_UNRESOLVED');
  });

  it('prevents delayed reconciliation from overwriting concurrent finalization and reconciles multiple captured payments', async () => {
    const prod = await createLegacyProduct({
      sellerId: seller.user.id,
      sku: 'P4E-REC-01',
      status: 'ACTIVE',
      pStock: 5,
      price: '400.00',
    });

    // 1. Concurrent race: reconciliation lookup stalls while checkout verifyPayment finalizes order
    const addRes = await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      token: customer.token,
      body: { productId: prod.id, quantity: 1 },
    });
    assert.equal(addRes.status, 200);
    const chk = await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
      token: customer.token,
      body: { shippingAddress: ADDRESS, idempotencyKey: crypto.randomUUID() },
    });
    assert.equal(chk.status, 200);

    await Order.update(
      { reservationExpiresAt: new Date(Date.now() - 60_000), reconcilePendingCheck: true },
      { where: { id: chk.data.orderId } }
    );

    let releaseStalledReconcile;
    const stalledEntered = new Promise((resEntered) => {
      setRazorpayOverrides({
        ordersFetchPayments: async () => {
          resEntered();
          await new Promise((r) => {
            releaseStalledReconcile = r;
          });
          // Delayed provider snapshot returning no payments (as if polled right before capture)
          return { entity: 'collection', count: 0, items: [] };
        },
      });
    });

    const reconcilePromise = reconcileSingleOrder({
      orderId: chk.data.orderId,
      effectiveAsOf: new Date(),
      graceSeconds: 300,
    });
    await stalledEntered;

    // While reconciliation was stalled in provider call, legitimate payment verifies!
    const payObj = seedMockRzpPayment({
      rzpOrderId: chk.data.rzpOrderId,
      rzpPaymentId: 'pay_race_winner_1',
      amountPaise: chk.data.amount,
      status: 'captured',
    });
    const ver = await jsonRequest(srv.baseUrl, 'POST', '/payments/verify', {
      token: customer.token,
      body: {
        orderId: chk.data.orderId,
        rzpOrderId: chk.data.rzpOrderId,
        rzpPaymentId: payObj.id,
        rzpSig: signCheckout(chk.data.rzpOrderId, payObj.id),
      },
    });
    assert.equal(ver.status, 200);

    releaseStalledReconcile();
    const recResult = await reconcilePromise;
    assert.equal(recResult.action, 'SKIPPED_RACE');
    const winnerOrder = await Order.findByPk(chk.data.orderId);
    assert.equal(winnerOrder.status, 'PAID');
    assert.equal(winnerOrder.paymentState, 'FINALIZED');
    assert.equal((await Product.findByPk(prod.id)).pStock, 4);

    // 2. Reconciliation discovering MULTIPLE captured payments records & flags duplicate cleanly
    setRazorpayOverrides({});
    const add2 = await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      token: customer.token,
      body: { productId: prod.id, quantity: 1 },
    });
    assert.equal(add2.status, 200);
    const chk2 = await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
      token: customer.token,
      body: { shippingAddress: ADDRESS, idempotencyKey: crypto.randomUUID() },
    });
    assert.equal(chk2.status, 200);

    seedMockRzpPayment({
      rzpOrderId: chk2.data.rzpOrderId,
      rzpPaymentId: 'pay_multi_cap_1',
      amountPaise: chk2.data.amount,
      status: 'captured',
    });
    seedMockRzpPayment({
      rzpOrderId: chk2.data.rzpOrderId,
      rzpPaymentId: 'pay_multi_cap_2',
      amountPaise: chk2.data.amount,
      status: 'captured',
    });
    await Order.update(
      { paymentState: 'CAPTURED_PENDING_FINALIZATION', reconcilePendingCheck: true },
      { where: { id: chk2.data.orderId } }
    );

    const multiRec = await reconcileSingleOrder({
      orderId: chk2.data.orderId,
      effectiveAsOf: new Date(),
      graceSeconds: 300,
    });
    assert.equal((await Order.findByPk(chk2.data.orderId)).paymentState, 'FINALIZED');
    assert.equal((await Product.findByPk(prod.id)).pStock, 3);
    const dupResolution = await PaymentResolution.findOne({ where: { orderId: chk2.data.orderId } });
    assert.ok(dupResolution);
    assert.equal(dupResolution.reason, 'DUPLICATE_CAPTURED_PAYMENT');
    assert.equal(dupResolution.status, 'OPEN');
    assert.ok(multiRec.action);
  });
});
