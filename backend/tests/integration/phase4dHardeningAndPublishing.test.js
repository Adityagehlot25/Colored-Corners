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
  ProductImage,
  Order,
  CartItem,
  InventoryReservation,
  PaymentAttempt,
  PaymentResolution,
} = require('../../src/models');
const productService = require('../../src/services/productService');
const paymentFinalizationService = require('../../src/services/paymentFinalizationService');
const { reconcileExpiredAndPendingCheckouts } = require('../../src/services/reconciliationService');

const ADDRESS = {
  recipientName: 'Meera Nair',
  phone: '9876543210',
  flat: '22B',
  building: 'Lotus Residency',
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

async function addItemAndCheckout(baseUrl, token, productId, variantId = null, quantity = 1, key = null) {
  const addRes = await jsonRequest(baseUrl, 'POST', '/cart/add', {
    token,
    body: variantId ? { productId, variantId, quantity } : { productId, quantity },
  });
  assert.equal(addRes.status, 200);

  return jsonRequest(baseUrl, 'POST', '/payments/checkout', {
    token,
    body: {
      shippingAddress: ADDRESS,
      idempotencyKey: key || crypto.randomUUID(),
    },
  });
}

describe('Phase 4D Integration: Payment Hardening, Safe Publishing & Automatic Stock Status', () => {
  let srv;
  let seller;
  let otherSeller;
  let customer;
  let customerB;
  const originalFlag = process.env.VARIANT_STOREFRONT_ENABLED;

  before(async () => {
    await ensureTestSchema();
    srv = await startTestHttpServer();
  });

  beforeEach(async () => {
    await resetTestData();
    process.env.VARIANT_STOREFRONT_ENABLED = 'true';
    seller = await createTestUser({ role: 'SELLER', isApprovedSeller: true, email: 'pub_seller@test.local' });
    otherSeller = await createTestUser({ role: 'SELLER', isApprovedSeller: true, email: 'other_seller@test.local' });
    customer = await createTestUser({ role: 'CUSTOMER', email: 'pub_cust@test.local' });
    customerB = await createTestUser({ role: 'CUSTOMER', email: 'pub_cust_b@test.local' });
  });

  after(async () => {
    if (originalFlag === undefined) delete process.env.VARIANT_STOREFRONT_ENABLED;
    else process.env.VARIANT_STOREFRONT_ENABLED = originalFlag;
    await srv.close();
    await sequelize.close();
  });

  it('never creates duplicate Razorpay orders across lost responses, empty receipt lookups, and repeated recovery', async () => {
    const prod = await createLegacyProduct({
      sellerId: seller.user.id,
      sku: 'LEG-RECOV-01',
      status: 'ACTIVE',
      pStock: 5,
      price: '500.00',
    });

    const addRes = await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      token: customer.token,
      body: { productId: prod.id, quantity: 1 },
    });
    assert.equal(addRes.status, 200);

    // Provider created the order on Razorpay side, then response was lost (network ECONNRESET) AND receipt lookup lags empty
    let createdRzpOrder = null;
    setRazorpayOverrides({
      ordersCreate: async (options) => {
        createdRzpOrder = {
          id: 'order_lost_resp_1',
          entity: 'order',
          amount: options.amount,
          amount_paid: 0,
          amount_due: options.amount,
          currency: options.currency,
          receipt: options.receipt,
          status: 'created',
          notes: options.notes || {},
          created_at: Math.floor(Date.now() / 1000),
        };
        razorpayMockState.orders.set(createdRzpOrder.id, createdRzpOrder);
        const netErr = new Error('socket hang up');
        netErr.code = 'ECONNRESET';
        throw netErr;
      },
      ordersAllByReceipt: async () => ({ entity: 'collection', count: 0, items: [] }),
    });

    const uncertainKey1 = crypto.randomUUID();
    const chk = await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
      token: customer.token,
      body: {
        shippingAddress: ADDRESS,
        idempotencyKey: uncertainKey1,
      },
    });
    assert.equal(chk.status, 503);
    assert.equal(razorpayMockState.createOrderCalls.length, 1);

    const uncertainOrder = await Order.findOne({ where: { idempotencyKey: uncertainKey1 } });
    assert.equal(uncertainOrder.paymentState, 'PROVIDER_ORDER_UNCERTAIN');
    assert.equal(uncertainOrder.rzpOrderId, null);
    assert.equal(uncertainOrder.reconcilePendingCheck, true);

    // Repeated explicit recovery while receipt index still returns 0 items MUST NEVER call orders.create again
    for (let i = 0; i < 3; i += 1) {
      const rec = await jsonRequest(srv.baseUrl, 'POST', `/payments/checkout/${uncertainOrder.id}/recover`, {
        token: customer.token,
      });
      assert.equal(rec.status, 503);
      assert.equal(rec.data.providerOrderUnconfirmed, true);
      assert.equal(rec.data.recoverable, true);
      assert.equal(rec.data.paymentState, 'PROVIDER_ORDER_UNCERTAIN');
    }
    assert.equal(razorpayMockState.createOrderCalls.length, 1);

    // Once Razorpay receipt index catches up, recovery attaches the original rzpOrderId without issuing another create
    setRazorpayOverrides({});
    const resolvedRec = await jsonRequest(srv.baseUrl, 'POST', `/payments/checkout/${uncertainOrder.id}/recover`, {
      token: customer.token,
    });
    assert.equal(resolvedRec.status, 200);
    assert.equal(resolvedRec.data.rzpOrderId, 'order_lost_resp_1');
    assert.equal(resolvedRec.data.paymentState, 'AWAITING_PAYMENT');
    assert.equal(razorpayMockState.createOrderCalls.length, 1);

    // Test bounded expiry & late webhook resolution via providerReceipt when rzpOrderId remained null
    const add2 = await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      token: customerB.token,
      body: { productId: prod.id, quantity: 1 },
    });
    assert.equal(add2.status, 200);

    let lateHiddenOrderId = null;
    setRazorpayOverrides({
      ordersCreate: async (options) => {
        lateHiddenOrderId = 'order_late_uncertain_2';
        razorpayMockState.orders.set(lateHiddenOrderId, {
          id: lateHiddenOrderId,
          entity: 'order',
          amount: options.amount,
          amount_paid: 0,
          amount_due: options.amount,
          currency: options.currency,
          receipt: options.receipt,
          status: 'created',
          notes: options.notes || {},
          created_at: Math.floor(Date.now() / 1000),
        });
        const err = new Error('Gateway 502');
        err.statusCode = 502;
        throw err;
      },
      ordersAllByReceipt: async () => ({ entity: 'collection', count: 0, items: [] }),
    });

    const uncertainKey2 = crypto.randomUUID();
    const chk2 = await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
      token: customerB.token,
      body: {
        shippingAddress: ADDRESS,
        idempotencyKey: uncertainKey2,
      },
    });
    assert.equal(chk2.status, 503);

    const uncOrder2 = await Order.findOne({ where: { idempotencyKey: uncertainKey2 } });
    // Force past reservation TTL by 2 minutes (still within uncertain grace window) and reconcile -> EXPIRED while retaining reconcilePendingCheck=true
    await Order.update(
      { reservationExpiresAt: new Date(Date.now() - 2 * 60 * 1000) },
      { where: { id: uncOrder2.id } }
    );
    await InventoryReservation.update(
      { expiresAt: new Date(Date.now() - 2 * 60 * 1000) },
      { where: { orderId: uncOrder2.id } }
    );
    await reconcileExpiredAndPendingCheckouts({ limit: 50 });

    const expiredUnc = await Order.findByPk(uncOrder2.id);
    assert.equal(expiredUnc.paymentState, 'EXPIRED');
    assert.equal(expiredUnc.status, 'PENDING');
    assert.equal(expiredUnc.rzpOrderId, null);
    assert.equal(expiredUnc.reconcilePendingCheck, true);
    assert.equal(await InventoryReservation.count({ where: { orderId: uncOrder2.id, state: 'EXPIRED' } }), 1);

    // Later, a captured webhook arrives for `order_late_uncertain_2`; webhook fetches RzpOrder -> matches providerReceipt!
    setRazorpayOverrides({});
    const latePay = seedMockRzpPayment({
      rzpOrderId: 'order_late_uncertain_2',
      rzpPaymentId: 'pay_late_uncertain_2',
      amountPaise: 55000,
      status: 'captured',
    });
    const rawWh = JSON.stringify({
      event: 'payment.captured',
      payload: { payment: { entity: latePay } },
    });
    const whRes = await rawWebhookRequest(srv.baseUrl, rawWh, {
      'x-razorpay-signature': signWebhookRaw(rawWh),
      'x-razorpay-event-id': 'evt_late_unc_2',
    });
    assert.equal(whRes.status, 200);

    const fulfilledUnc = await Order.findByPk(uncOrder2.id);
    assert.equal(fulfilledUnc.rzpOrderId, 'order_late_uncertain_2');
    assert.equal(fulfilledUnc.paymentState, 'FINALIZED');
    assert.equal(fulfilledUnc.status, 'PAID');
  });

  it('distinguishes partial external refunds from complete refunds idempotently and resists out-of-order/concurrent events', async () => {
    const prod = await createLegacyProduct({
      sellerId: seller.user.id,
      sku: 'LEG-REFUND-01',
      status: 'ACTIVE',
      pStock: 5,
      price: '500.00',
    });

    const chk = await addItemAndCheckout(srv.baseUrl, customer.token, prod.id);
    assert.equal(chk.status, 200);
    const payObj = seedMockRzpPayment({
      rzpOrderId: chk.data.rzpOrderId,
      rzpPaymentId: 'pay_ref_seq_1',
      amountPaise: 55000,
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

    // Pre-dispatch cancellation creates OPEN PaymentResolution (55000 paise)
    const cancelRes = await jsonRequest(srv.baseUrl, 'POST', `/orders/${chk.data.orderId}/cancel`, {
      token: seller.token,
      body: { reason: 'Customer requested cancellation before packing' },
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.data.paymentState, 'MANUAL_RESOLUTION_REQUIRED');

    // 1. First partial refund (20000 paise) -> PARTIALLY_REFUNDED, still MANUAL_RESOLUTION_REQUIRED
    const wh1 = JSON.stringify({
      event: 'refund.processed',
      payload: {
        payment: { entity: { ...payObj, amount_refunded: 20000, refund_status: 'partial' } },
        refund: { entity: { id: 'rfnd_p1', payment_id: payObj.id, amount: 20000, status: 'processed' } },
      },
    });
    const r1 = await rawWebhookRequest(srv.baseUrl, wh1, {
      'x-razorpay-signature': signWebhookRaw(wh1),
      'x-razorpay-event-id': 'evt_rfnd_p1',
    });
    assert.equal(r1.status, 200);

    let resRow = await PaymentResolution.findOne({ where: { orderId: chk.data.orderId } });
    let orderRow = await Order.findByPk(chk.data.orderId);
    assert.equal(resRow.status, 'PARTIALLY_REFUNDED');
    assert.equal(resRow.refundedAmountPaise, 20000);
    assert.equal(orderRow.paymentState, 'MANUAL_RESOLUTION_REQUIRED');

    // 2. Duplicate webhook for rfnd_p1 with new event ID -> MUST NOT double count
    const whDup = JSON.stringify({
      event: 'refund.processed',
      payload: {
        payment: { entity: { ...payObj, amount_refunded: 20000, refund_status: 'partial' } },
        refund: { entity: { id: 'rfnd_p1', payment_id: payObj.id, amount: 20000, status: 'processed' } },
      },
    });
    await rawWebhookRequest(srv.baseUrl, whDup, {
      'x-razorpay-signature': signWebhookRaw(whDup),
      'x-razorpay-event-id': 'evt_rfnd_p1_replay',
    });
    resRow = await PaymentResolution.findOne({ where: { orderId: chk.data.orderId } });
    assert.equal(resRow.refundedAmountPaise, 20000);
    assert.equal(resRow.status, 'PARTIALLY_REFUNDED');

    // 3. Failed refund notification does NOT lose existing partial refund progress or advance refund total
    const whFail = JSON.stringify({
      event: 'refund.failed',
      payload: {
        payment: { entity: { ...payObj, amount_refunded: 20000, refund_status: 'partial' } },
        refund: { entity: { id: 'rfnd_fail', payment_id: payObj.id, amount: 35000, status: 'failed' } },
      },
    });
    await rawWebhookRequest(srv.baseUrl, whFail, {
      'x-razorpay-signature': signWebhookRaw(whFail),
      'x-razorpay-event-id': 'evt_rfnd_fail',
    });
    resRow = await PaymentResolution.findOne({ where: { orderId: chk.data.orderId } });
    assert.equal(resRow.refundedAmountPaise, 20000);
    assert.equal(resRow.status, 'PARTIALLY_REFUNDED');

    // 4. Second partial refund (35000 paise) completes full 55000 -> EXTERNALLY_REFUNDED + EXTERNALLY_RESOLVED
    const wh2 = JSON.stringify({
      event: 'refund.processed',
      payload: {
        payment: { entity: { ...payObj, amount_refunded: 55000, refund_status: 'full' } },
        refund: { entity: { id: 'rfnd_p2', payment_id: payObj.id, amount: 35000, status: 'processed' } },
      },
    });
    await rawWebhookRequest(srv.baseUrl, wh2, {
      'x-razorpay-signature': signWebhookRaw(wh2),
      'x-razorpay-event-id': 'evt_rfnd_p2',
    });
    resRow = await PaymentResolution.findOne({ where: { orderId: chk.data.orderId } });
    orderRow = await Order.findByPk(chk.data.orderId);
    assert.equal(resRow.status, 'EXTERNALLY_REFUNDED');
    assert.equal(resRow.refundedAmountPaise, 55000);
    assert.equal(orderRow.paymentState, 'EXTERNALLY_RESOLVED');
    assert.equal(Object.keys(resRow.refundRecords).sort().join(','), 'rfnd_fail,rfnd_p1,rfnd_p2');

    // 5. Out-of-order stale refund.created & concurrent finalize vs refund never downgrade completed refund
    const whOutOfOrder = JSON.stringify({
      event: 'refund.created',
      payload: {
        payment: { entity: { ...payObj, amount_refunded: 20000, refund_status: 'partial' } },
        refund: { entity: { id: 'rfnd_p1', payment_id: payObj.id, amount: 20000, status: 'pending' } },
      },
    });
    const concurrentOutcomes = await Promise.allSettled([
      rawWebhookRequest(srv.baseUrl, whOutOfOrder, {
        'x-razorpay-signature': signWebhookRaw(whOutOfOrder),
        'x-razorpay-event-id': 'evt_rfnd_ooo',
      }),
      paymentFinalizationService.recordAndFinalizeCapturedPayment({
        orderId: chk.data.orderId,
        paymentEntity: payObj,
        source: 'WEBHOOK',
      }),
    ]);
    assert.equal(concurrentOutcomes[0].status, 'fulfilled');

    resRow = await PaymentResolution.findOne({ where: { orderId: chk.data.orderId } });
    orderRow = await Order.findByPk(chk.data.orderId);
    assert.equal(resRow.status, 'EXTERNALLY_REFUNDED');
    assert.equal(resRow.refundedAmountPaise, 55000);
    assert.equal(orderRow.paymentState, 'EXTERNALLY_RESOLVED');
    assert.equal(orderRow.status, 'CANCELLED');
  });

  it('enforces safe variant publishing eligibility, automatic ACTIVE <-> OUT_OF_STOCK transitions, held holds, and unpublish safety', async () => {
    // 1. Creating a new product still starts strictly as DRAFT
    const createRes = await jsonRequest(srv.baseUrl, 'POST', '/products', {
      token: seller.token,
      body: {
        name: 'Indigo Runner',
        category: 'Tableware',
        variants: [
          { attributes: { color: 'Indigo', size: 'Medium' }, price: '600.00', stock: 1, sku: 'TW-IND-M' },
          { attributes: { color: 'Natural', size: 'Large' }, price: '750.00', stock: 0, sku: 'TW-NAT-L' },
        ],
      },
    });
    assert.equal(createRes.status, 201);
    assert.equal(createRes.data.status, 'DRAFT');

    // Create a MANAGED ProductImage row in READY state (unattached!) owned by seller
    const unattachedImg = await ProductImage.create({
      uploadedBy: seller.user.id,
      assetId: `asset_test_${Date.now()}`,
      publicId: `coloured-corners/test/runner-${Date.now()}`,
      secureUrl: `https://res.cloudinary.com/test-cloud/image/upload/v1/coloured-corners/test/runner-${Date.now()}.webp`,
      state: 'READY',
    });

    // 2. Missing desc or missing attached photo or flag off or non-owner rejected
    const missingDescRes = await jsonRequest(srv.baseUrl, 'PUT', `/products/${createRes.data.id}`, {
      token: seller.token,
      body: { status: 'ACTIVE', expectedUpdatedAt: createRes.data.updatedAt },
    });
    assert.equal(missingDescRes.status, 400);

    // Even if seller passes a raw unattached URL with READY asset left unattached, publishing fails
    const otherOwnerPublish = await jsonRequest(srv.baseUrl, 'PUT', `/products/${createRes.data.id}`, {
      token: otherSeller.token,
      body: { status: 'ACTIVE', desc: 'Trying hijack' },
    });
    assert.equal(otherOwnerPublish.status, 404);

    process.env.VARIANT_STOREFRONT_ENABLED = 'false';
    const flagOffRes = await jsonRequest(srv.baseUrl, 'PUT', `/products/${createRes.data.id}`, {
      token: seller.token,
      body: {
        desc: 'Blockprinted cotton table runner.',
        imageAssetIds: [unattachedImg.id],
        status: 'ACTIVE',
      },
    });
    assert.equal(flagOffRes.status, 409);
    process.env.VARIANT_STOREFRONT_ENABLED = 'true';

    // Stale expectedUpdatedAt rejected cleanly with 409
    const staleRes = await jsonRequest(srv.baseUrl, 'PUT', `/products/${createRes.data.id}`, {
      token: seller.token,
      body: {
        expectedUpdatedAt: '2020-01-01T00:00:00.000Z',
        desc: 'Blockprinted cotton table runner.',
        imageAssetIds: [unattachedImg.id],
        status: 'ACTIVE',
      },
    });
    assert.equal(staleRes.status, 409);

    // 3. Valid draft + attached image + desc + enabled stock > 0 -> publishes cleanly to ACTIVE
    const pubRes = await jsonRequest(srv.baseUrl, 'PUT', `/products/${createRes.data.id}`, {
      token: seller.token,
      body: {
        expectedUpdatedAt: createRes.data.updatedAt,
        desc: 'Blockprinted cotton table runner.',
        imageAssetIds: [unattachedImg.id],
        status: 'ACTIVE',
      },
    });
    assert.equal(pubRes.status, 200);
    assert.equal(pubRes.data.status, 'ACTIVE');
    assert.equal(pubRes.data.imageMode, 'MANAGED');

    // Removing description or last photo while published must fail
    const clearDescBlocked = await jsonRequest(srv.baseUrl, 'PUT', `/products/${createRes.data.id}`, {
      token: seller.token,
      body: { desc: '' },
    });
    assert.equal(clearDescBlocked.status, 400);

    const removeAllImgsBlocked = await jsonRequest(srv.baseUrl, 'PUT', `/products/${createRes.data.id}`, {
      token: seller.token,
      body: { imageAssetIds: [] },
    });
    assert.equal(removeAllImgsBlocked.status, 400);

    // Public catalog lists the newly published product
    const catalogBefore = await jsonRequest(srv.baseUrl, 'GET', '/products');
    const beforeList = Array.isArray(catalogBefore.data) ? catalogBefore.data : catalogBefore.data.products || [];
    assert.equal(beforeList.some((p) => p.id === createRes.data.id), true);

    const indigoVar = pubRes.data.variants.find((v) => v.sku === 'TW-IND-M');

    // 4. Temporary HELD checkout reservation leaves published product ACTIVE (not OUT_OF_STOCK) while availableStock = 0
    const chk = await addItemAndCheckout(srv.baseUrl, customer.token, createRes.data.id, indigoVar.id, 1);
    assert.equal(chk.status, 200);
    assert.equal((await Product.findByPk(createRes.data.id)).status, 'ACTIVE');

    const sellerHeldView = await jsonRequest(srv.baseUrl, 'GET', `/products/seller/${createRes.data.id}`, {
      token: seller.token,
    });
    assert.equal(sellerHeldView.data.physicalStock, 1);
    assert.equal(sellerHeldView.data.reservedStock, 1);
    assert.equal(sellerHeldView.data.availableStock, 0);

    // 5. Completing payment consumes the last unit -> automatically flips published product ACTIVE -> OUT_OF_STOCK (still visible in catalogue!)
    const payObj = seedMockRzpPayment({
      rzpOrderId: chk.data.rzpOrderId,
      rzpPaymentId: 'pay_last_unit_1',
      amountPaise: 65000,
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
    assert.equal((await Product.findByPk(createRes.data.id)).status, 'OUT_OF_STOCK');

    const catalogSoldOut = await jsonRequest(srv.baseUrl, 'GET', '/products');
    const soldOutList = Array.isArray(catalogSoldOut.data) ? catalogSoldOut.data : catalogSoldOut.data.products || [];
    const soldOutItem = soldOutList.find((p) => p.id === createRes.data.id);
    assert.equal(soldOutItem?.status, 'OUT_OF_STOCK');

    // 6. Restocking OUT_OF_STOCK product automatically transitions back to ACTIVE
    const restockRes = await jsonRequest(srv.baseUrl, 'PUT', `/products/${createRes.data.id}`, {
      token: seller.token,
      body: { variants: [{ id: indigoVar.id, stock: 2 }] },
    });
    assert.equal(restockRes.status, 200);
    assert.equal(restockRes.data.status, 'ACTIVE');

    // 7. Unpublishing while a new buyer holds a reservation preserves media/history & blocks late capture cleanly
    const chkHold2 = await addItemAndCheckout(srv.baseUrl, customerB.token, createRes.data.id, indigoVar.id, 1);
    assert.equal(chkHold2.status, 200);

    const unpubRes = await jsonRequest(srv.baseUrl, 'PUT', `/products/${createRes.data.id}`, {
      token: seller.token,
      body: { status: 'DRAFT' },
    });
    assert.equal(unpubRes.status, 200);
    assert.equal(unpubRes.data.status, 'DRAFT');

    // Restocking a DRAFT must NEVER implicitly publish it
    const restockDraftRes = await jsonRequest(srv.baseUrl, 'PUT', `/products/${createRes.data.id}`, {
      token: seller.token,
      body: { variants: [{ id: indigoVar.id, stock: 5 }] },
    });
    assert.equal(restockDraftRes.status, 200);
    assert.equal(restockDraftRes.data.status, 'DRAFT');

    // Public catalog excludes DRAFT while buyer 1's historical order remains readable
    const catalogAfterUnpub = await jsonRequest(srv.baseUrl, 'GET', '/products');
    const afterList = Array.isArray(catalogAfterUnpub.data) ? catalogAfterUnpub.data : catalogAfterUnpub.data.products || [];
    assert.equal(afterList.some((p) => p.id === createRes.data.id), false);

    const histOrders = await jsonRequest(srv.baseUrl, 'GET', '/orders/history', { token: customer.token });
    assert.equal(histOrders.status, 200);
    assert.equal(histOrders.data[0].items[0].display.name, 'Indigo Runner');

    // Late webhook on the now-unpublished product cannot fulfill stock -> lands safely in MANUAL_RESOLUTION_REQUIRED
    await Order.update({ reservationExpiresAt: new Date(Date.now() - 60_000) }, { where: { id: chkHold2.data.orderId } });
    await InventoryReservation.update({ expiresAt: new Date(Date.now() - 60_000) }, { where: { orderId: chkHold2.data.orderId } });
    await reconcileExpiredAndPendingCheckouts({ limit: 50 });

    const latePay2 = seedMockRzpPayment({
      rzpOrderId: chkHold2.data.rzpOrderId,
      rzpPaymentId: 'pay_unpub_late_2',
      amountPaise: 65000,
      status: 'captured',
    });
    const rawLate2 = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: latePay2 } } });
    await rawWebhookRequest(srv.baseUrl, rawLate2, {
      'x-razorpay-signature': signWebhookRaw(rawLate2),
      'x-razorpay-event-id': 'evt_unpub_late_2',
    });
    const lateOrder2 = await Order.findByPk(chkHold2.data.orderId);
    assert.equal(lateOrder2.paymentState, 'MANUAL_RESOLUTION_REQUIRED');
    assert.equal(lateOrder2.status, 'CANCELLED');
  });
});
