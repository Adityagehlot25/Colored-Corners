const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const {
  sequelize,
  emailLog,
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
  CartItem,
  Order,
  InventoryReservation,
  PaymentAttempt,
  WebhookEvent,
} = require('../../src/models');
const productService = require('../../src/services/productService');

const ADDRESS = {
  recipientName: 'Meera Nair',
  phone: '9876543210',
  flat: '9B',
  building: 'Backwater Homes',
  pin: '682001',
  city: 'Kochi',
  state: 'Kerala',
};

function signCheckout(rzpOrderId, rzpPaymentId) {
  return crypto
    .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
    .update(`${rzpOrderId}|${rzpPaymentId}`)
    .digest('hex');
}

async function rawWebhookRequest(baseUrl, rawBodyString, headers = {}) {
  const res = await fetch(`${baseUrl}/payments/webhook`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    body: rawBodyString,
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
}

function signWebhookRaw(rawBodyString) {
  return crypto
    .createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET)
    .update(Buffer.from(rawBodyString, 'utf8'))
    .digest('hex');
}

describe('Phase 4C Integration: Payment Verification, Authorized Capture, Raw Webhooks & Exact Basket Reconciliation', () => {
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
    seller = await createTestUser({ role: 'SELLER', isApprovedSeller: true });
    customer = await createTestUser({ role: 'CUSTOMER', email: 'meera@test.local' });
  });

  after(async () => {
    if (originalFlag === undefined) delete process.env.VARIANT_STOREFRONT_ENABLED;
    else process.env.VARIANT_STOREFRONT_ENABLED = originalFlag;
    await srv.close();
    await sequelize.close();
  });

  it('finalizes verified captured payment, deducts legacy + variant stock once, sends one email, and precisely reconciles in-flight basket additions', async () => {
    const legacy = await createLegacyProduct({
      sellerId: seller.user.id,
      status: 'ACTIVE',
      price: '250.00',
      pStock: 5,
    });
    const varProd = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: {
        name: 'Linen Napkins',
        category: 'Tableware',
        variants: [{ attributes: { color: 'Ivory' }, price: '400.00', stock: 5, sku: 'NAP-IVR-1' }],
      },
    });
    await Product.update({ status: 'ACTIVE' }, { where: { id: varProd.id } });
    const vIvory = varProd.variants[0];

    const extraProd = await createLegacyProduct({
      sellerId: seller.user.id,
      status: 'ACTIVE',
      price: '150.00',
      pStock: 5,
    });

    await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      token: customer.token,
      body: { productId: legacy.id, quantity: 2 },
    });
    await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      token: customer.token,
      body: { productId: varProd.id, variantId: vIvory.id, quantity: 1 },
    });

    const chk = await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
      token: customer.token,
      body: { idempotencyKey: crypto.randomUUID(), shippingAddress: ADDRESS },
    });
    assert.equal(chk.status, 200);
    // 2*250 + 400 + 50 = 950 INR = 95000 paise
    assert.equal(chk.data.amount, 95000);

    // Customer modifies basket AFTER checkout initiation while Razorpay modal is open:
    // Increases legacy qty from 2 -> 3, and adds an unrelated item extraProd (qty 2)
    await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      token: customer.token,
      body: { productId: legacy.id, quantity: 1 },
    });
    await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      token: customer.token,
      body: { productId: extraProd.id, quantity: 2 },
    });

    const rzpPaymentId = 'pay_precise_reconcile_1';
    seedMockRzpPayment({
      rzpOrderId: chk.data.rzpOrderId,
      rzpPaymentId,
      amountPaise: 95000,
      status: 'captured',
    });

    const verRes = await jsonRequest(srv.baseUrl, 'POST', '/payments/verify', {
      token: customer.token,
      body: {
        orderId: chk.data.orderId,
        rzpOrderId: chk.data.rzpOrderId,
        rzpPaymentId,
        rzpSig: signCheckout(chk.data.rzpOrderId, rzpPaymentId),
      },
    });
    assert.equal(verRes.status, 200);
    assert.equal(verRes.data.finalized, true);
    assert.equal(verRes.data.status, 'PAID');
    assert.equal(verRes.data.paymentState, 'FINALIZED');

    // Physical stock deducted ONCE for checked-out quantities
    assert.equal((await Product.findByPk(legacy.id)).pStock, 3);
    assert.equal((await ProductVariant.findByPk(vIvory.id)).stock, 4);

    // Basket MUST keep legacy delta (3 - 2 = 1 left!) + extraProd (qty 2), and remove vIvory (1 - 1 = 0)
    const afterCart = await jsonRequest(srv.baseUrl, 'GET', '/cart', { token: customer.token });
    assert.equal(afterCart.status, 200);
    assert.equal(afterCart.data.items.length, 2);
    assert.equal(afterCart.data.items.find((i) => i.productId === legacy.id).quantity, 1);
    assert.equal(afterCart.data.items.find((i) => i.productId === extraProd.id).quantity, 2);
    assert.equal(afterCart.data.items.find((i) => i.variantId === vIvory.id), undefined);

    // Confirmation email sent exactly once; PaymentAttempt durable; duplicate /verify is safe idempotent no-op
    assert.equal(emailLog.length, 1);
    assert.equal(emailLog[0].email, 'meera@test.local');
    const attempt = await PaymentAttempt.findOne({ where: { rzpPaymentId } });
    assert.equal(attempt.status, 'CAPTURED');
    assert.equal(attempt.signatureVerified, true);
    assert.equal(attempt.providerVerified, true);

    const dupVer = await jsonRequest(srv.baseUrl, 'POST', '/payments/verify', {
      token: customer.token,
      body: {
        orderId: chk.data.orderId,
        rzpOrderId: chk.data.rzpOrderId,
        rzpPaymentId,
        rzpSig: signCheckout(chk.data.rzpOrderId, rzpPaymentId),
      },
    });
    assert.equal(dupVer.status, 200);
    assert.equal((await Product.findByPk(legacy.id)).pStock, 3);
    assert.equal(emailLog.length, 1);
  });

  it('rejects bad HMAC signatures / amount mismatch and keeps AUTHORIZED payments unfulfilled until CAPTURED', async () => {
    const prod = await createLegacyProduct({
      sellerId: seller.user.id,
      status: 'ACTIVE',
      price: '500.00',
      pStock: 3,
    });
    await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      token: customer.token,
      body: { productId: prod.id, quantity: 1 },
    });
    const chk = await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
      token: customer.token,
      body: { idempotencyKey: crypto.randomUUID(), shippingAddress: ADDRESS },
    });
    assert.equal(chk.status, 200);

    // 1. Bad signature rejected before finalization
    const badSigRes = await jsonRequest(srv.baseUrl, 'POST', '/payments/verify', {
      token: customer.token,
      body: {
        orderId: chk.data.orderId,
        rzpOrderId: chk.data.rzpOrderId,
        rzpPaymentId: 'pay_bad_sig_1',
        rzpSig: '0'.repeat(64),
      },
    });
    assert.equal(badSigRes.status, 400);
    assert.equal((await Order.findByPk(chk.data.orderId)).status, 'PENDING');

    // 2. Provider says payment is ONLY 'authorized' (not captured): returns 202 and holds stock without deducting or clearing cart!
    const authPayId = 'pay_auth_only_1';
    seedMockRzpPayment({
      rzpOrderId: chk.data.rzpOrderId,
      rzpPaymentId: authPayId,
      amountPaise: chk.data.amount,
      status: 'authorized',
      captured: false,
    });
    const authVerRes = await jsonRequest(srv.baseUrl, 'POST', '/payments/verify', {
      token: customer.token,
      body: {
        orderId: chk.data.orderId,
        rzpOrderId: chk.data.rzpOrderId,
        rzpPaymentId: authPayId,
        rzpSig: signCheckout(chk.data.rzpOrderId, authPayId),
      },
    });
    assert.equal(authVerRes.status, 202);
    assert.equal(authVerRes.data.finalized, false);
    assert.equal(authVerRes.data.pendingCapture, true);
    assert.equal(authVerRes.data.status, 'PENDING');
    assert.equal(authVerRes.data.paymentState, 'AUTHORIZED');
    assert.equal((await Product.findByPk(prod.id)).pStock, 3);
    assert.equal(emailLog.length, 0);
    assert.equal((await CartItem.count()), 1);

    // 3. Subsequent amount tamper test on another payment ID
    const underpaidId = 'pay_underpaid_1';
    seedMockRzpPayment({
      rzpOrderId: chk.data.rzpOrderId,
      rzpPaymentId: underpaidId,
      amountPaise: 10000, // much less than 55000
      status: 'captured',
      captured: true,
    });
    const underRes = await jsonRequest(srv.baseUrl, 'POST', '/payments/verify', {
      token: customer.token,
      body: {
        orderId: chk.data.orderId,
        rzpOrderId: chk.data.rzpOrderId,
        rzpPaymentId: underpaidId,
        rzpSig: signCheckout(chk.data.rzpOrderId, underpaidId),
      },
    });
    assert.equal(underRes.status, 409);
    assert.equal(underRes.data.manualResolutionRequired, true);
    const reloaded = await Order.findByPk(chk.data.orderId);
    assert.equal(reloaded.paymentState, 'MANUAL_RESOLUTION_REQUIRED');
    assert.equal(reloaded.status, 'PENDING');
  });

  it('verifies raw-body webhook signatures byte-for-byte, deduplicates event IDs, handles concurrent callback/webhook race, and resists out-of-order failed events', async () => {
    const prod = await createLegacyProduct({
      sellerId: seller.user.id,
      status: 'ACTIVE',
      price: '450.00',
      pStock: 5,
    });
    await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      token: customer.token,
      body: { productId: prod.id, quantity: 2 },
    });
    const chk = await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
      token: customer.token,
      body: { idempotencyKey: crypto.randomUUID(), shippingAddress: ADDRESS },
    });

    const payId = 'pay_wh_race_1';
    seedMockRzpPayment({
      rzpOrderId: chk.data.rzpOrderId,
      rzpPaymentId: payId,
      amountPaise: chk.data.amount,
      status: 'captured',
    });

    // Build payload with non-compact spacing to prove raw bytes are hashed rather than re-serialized JSON
    const rawCapturedBody = `{ "event" : "payment.captured" , "created_at": 1730000000, "payload": { "payment": { "entity": { "id": "${payId}", "order_id": "${chk.data.rzpOrderId}", "amount": ${chk.data.amount}, "currency": "INR", "status": "captured", "captured": true, "method": "upi" } } } }`;

    // Invalid signature rejected 401
    const badWh = await rawWebhookRequest(srv.baseUrl, rawCapturedBody, {
      'x-razorpay-signature': 'f'.repeat(64),
      'x-razorpay-event-id': 'evt_bad_1',
    });
    assert.equal(badWh.status, 401);

    // Race concurrent raw webhook AND browser callback verification simultaneously
    const validWhSig = signWebhookRaw(rawCapturedBody);
    const [whRes, cbRes] = await Promise.all([
      rawWebhookRequest(srv.baseUrl, rawCapturedBody, {
        'x-razorpay-signature': validWhSig,
        'x-razorpay-event-id': 'evt_cap_race_1',
      }),
      jsonRequest(srv.baseUrl, 'POST', '/payments/verify', {
        token: customer.token,
        body: {
          orderId: chk.data.orderId,
          rzpOrderId: chk.data.rzpOrderId,
          rzpPaymentId: payId,
          rzpSig: signCheckout(chk.data.rzpOrderId, payId),
        },
      }),
    ]);
    assert.equal(whRes.status, 200);
    assert.equal(cbRes.status, 200);

    // Deducted ONCE (5 - 2 = 3), email sent ONCE
    assert.equal((await Product.findByPk(prod.id)).pStock, 3);
    assert.equal(emailLog.length, 1);

    // Duplicate webhook replay with same x-razorpay-event-id deduplicates cleanly
    const dupWh = await rawWebhookRequest(srv.baseUrl, rawCapturedBody, {
      'x-razorpay-signature': validWhSig,
      'x-razorpay-event-id': 'evt_cap_race_1',
    });
    assert.equal(dupWh.status, 200);
    assert.equal(dupWh.data.deduplicated, true);

    // Out-of-order payment.failed for the same paymentId MUST NOT downgrade PAID/CAPTURED state
    const rawFailedBody = JSON.stringify({
      event: 'payment.failed',
      payload: {
        payment: {
          entity: {
            id: payId,
            order_id: chk.data.rzpOrderId,
            amount: chk.data.amount,
            currency: 'INR',
            status: 'failed',
            captured: false,
            error_code: 'BAD_REQUEST_ERROR',
          },
        },
      },
    });
    const failedWh = await rawWebhookRequest(srv.baseUrl, rawFailedBody, {
      'x-razorpay-signature': signWebhookRaw(rawFailedBody),
      'x-razorpay-event-id': 'evt_ooo_fail_1',
    });
    assert.equal(failedWh.status, 200);

    const finalOrder = await Order.findByPk(chk.data.orderId);
    const finalAttempt = await PaymentAttempt.findOne({ where: { rzpPaymentId: payId } });
    assert.equal(finalOrder.status, 'PAID');
    assert.equal(finalOrder.paymentState, 'FINALIZED');
    assert.equal(finalAttempt.status, 'CAPTURED');
    assert.equal(await WebhookEvent.count(), 2);
  });
});
