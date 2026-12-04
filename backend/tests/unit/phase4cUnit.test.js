const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const {
  validateShippingAddress,
  validateIdempotencyKey,
  validateExpectedQuote,
  validateCheckoutPayload,
  validateVerifyPaymentPayload,
} = require('../../src/validators/checkoutValidator');
const {
  INDIAN_STATES_AND_UTS,
  DEFAULT_FIXED_SHIPPING_INR,
  DEFAULT_FIXED_SHIPPING_PAISE,
  MIN_ORDER_PAISE,
  DEFAULT_RESERVATION_TTL_SECONDS,
} = require('../../src/constants/commerceConstants');
const paymentService = require('../../src/services/paymentService');
const razorpayGateway = require('../../src/services/razorpayGateway');

describe('Phase 4C Unit Tests: Validators, Security Redaction, Test-Mode Gate & HMAC', () => {
  const originalEnv = {
    RAZORPAY_KEY_ID: process.env.RAZORPAY_KEY_ID,
    RAZORPAY_KEY_SECRET: process.env.RAZORPAY_KEY_SECRET,
    RAZORPAY_WEBHOOK_SECRET: process.env.RAZORPAY_WEBHOOK_SECRET,
    RAZORPAY_PAYMENT_MODE: process.env.RAZORPAY_PAYMENT_MODE,
    COMMERCE_MAX_ORDER_PAISE: process.env.COMMERCE_MAX_ORDER_PAISE,
  };

  afterEach(() => {
    for (const [k, v] of Object.entries(originalEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('exposes Phase 4C financial and reservation defaults cleanly', () => {
    assert.equal(DEFAULT_FIXED_SHIPPING_INR, '50.00');
    assert.equal(DEFAULT_FIXED_SHIPPING_PAISE, 5000);
    assert.equal(MIN_ORDER_PAISE, 100);
    assert.equal(DEFAULT_RESERVATION_TTL_SECONDS, 900);
    assert.equal(INDIAN_STATES_AND_UTS.length, 36);
  });

  it('normalizes valid Indian shipping addresses across canonical states/UTs and rejects malformed/tampered inputs', () => {
    const valid = validateShippingAddress({
      recipientName: '  Aarav   Sharma ',
      phone: ' 9876543210 ',
      flat: ' 12B ',
      building: ' Emerald   Heights ',
      line2: ' Near   Park ',
      pin: '400001',
      city: ' Mumbai ',
      state: 'maharashtra',
      country: ' india ',
    });
    assert.equal(valid.ok, true);
    assert.equal(valid.value.recipientName, 'Aarav Sharma');
    assert.equal(valid.value.building, 'Emerald Heights');
    assert.equal(valid.value.line2, 'Near Park');
    assert.equal(valid.value.state, 'Maharashtra');
    assert.equal(valid.value.country, 'India');

    for (const st of ['Delhi', 'Ladakh', 'Tamil Nadu', 'Andaman and Nicobar Islands']) {
      const check = validateShippingAddress({
        recipientName: 'Rohan',
        phone: '9876543210',
        flat: '1',
        building: 'Lane',
        pin: '110001',
        city: 'City',
        state: st.toLowerCase(),
      });
      assert.equal(check.ok, true, `Expected state/UT ${st} to be valid`);
      assert.equal(check.value.state, st);
    }

    assert.equal(
      validateShippingAddress({
        phone: '9876543210',
        flat: '1',
        building: 'House',
        pin: '400001',
        city: 'Pune',
        state: 'Maharashtra',
      }).ok,
      false
    );
    assert.equal(
      validateShippingAddress({
        recipientName: 'Rohan',
        phone: '1234567890',
        flat: '1',
        building: 'House',
        pin: '400001',
        city: 'Pune',
        state: 'Maharashtra',
      }).ok,
      false
    );
    assert.equal(
      validateShippingAddress({
        recipientName: 'Rohan',
        phone: '9876543210',
        flat: '1',
        building: 'House',
        pin: '010001',
        city: 'Pune',
        state: 'Maharashtra',
      }).ok,
      false
    );
    assert.equal(
      validateShippingAddress({
        recipientName: 'Rohan',
        phone: '9876543210',
        flat: '1',
        building: 'House',
        pin: '400001',
        city: 'Pune',
        state: 'California',
      }).ok,
      false
    );
    assert.equal(
      validateShippingAddress({
        recipientName: 'Rohan\nInjected',
        phone: '9876543210',
        flat: '1',
        building: 'House',
        pin: '400001',
        city: 'Pune',
        state: 'Maharashtra',
      }).ok,
      false
    );
    assert.equal(
      validateShippingAddress({
        recipientName: 'Rohan',
        phone: '9876543210',
        flat: '1',
        building: 'House',
        pin: '400001',
        city: 'Pune',
        state: 'Maharashtra',
        unexpectedKey: true,
      }).ok,
      false
    );
  });

  it('rejects untrusted client checkout fields (cartItems, amount, status) and validates idempotencyKey + expectedQuote + verifyPayment', () => {
    const validAddr = {
      recipientName: 'Priya Patel',
      phone: '9876543210',
      flat: '12A',
      building: 'Lotus Residency',
      pin: '400001',
      city: 'Mumbai',
      state: 'Maharashtra',
    };

    assert.equal(
      validateCheckoutPayload({
        shippingAddress: validAddr,
        idempotencyKey: 'chk_1234567890abcdef',
        cartItems: [{ product: { id: 'evil' }, qty: 1 }],
      }).ok,
      false
    );
    assert.equal(
      validateCheckoutPayload({
        shippingAddress: validAddr,
        idempotencyKey: 'chk_1234567890abcdef',
        amount: 100,
      }).ok,
      false
    );

    assert.equal(validateIdempotencyKey('too-short').ok, false);
    assert.equal(validateIdempotencyKey('bad space key 123456').ok, false);
    assert.equal(validateIdempotencyKey('valid-idem-key_123456:abc').ok, true);

    assert.equal(
      validateExpectedQuote({
        subtotalPaise: 35000,
        shippingPaise: 5000,
        totalPaise: 40000,
        lines: [
          {
            cartItemId: crypto.randomUUID(),
            productId: crypto.randomUUID(),
            variantId: null,
            quantity: 1,
            unitPricePaise: 35000,
          },
        ],
      }).ok,
      true
    );

    assert.equal(
      validateExpectedQuote({
        subtotalPaise: 35000,
        shippingPaise: 0,
        totalPaise: 35000,
        lines: [],
      }).ok,
      false
    );

    const validVerify = validateVerifyPaymentPayload({
      orderId: crypto.randomUUID(),
      rzpOrderId: 'order_ABC123',
      rzpPaymentId: 'pay_XYZ789',
      rzpSig: 'A'.repeat(64),
    });
    assert.equal(validVerify.ok, true);
    assert.equal(validVerify.value.rzpSig, 'a'.repeat(64));
    assert.equal(
      validateVerifyPaymentPayload({
        orderId: crypto.randomUUID(),
        rzpOrderId: 'order_ABC123',
        rzpPaymentId: 'pay_XYZ789',
        rzpSig: 'not-hex-sig',
      }).ok,
      false
    );
  });

  it('strictly enforces Razorpay Test Mode credentials and redacts secrets in provider errors', async () => {
    process.env.RAZORPAY_KEY_ID = 'rzp_live_1234567890';
    process.env.RAZORPAY_KEY_SECRET = 'super_secret_live_value';
    assert.throws(() => paymentService.assertRazorpayTestModeConfig(), /Live Razorpay credentials/i);

    process.env.RAZORPAY_KEY_ID = 'rzp_test_unit_key';
    process.env.RAZORPAY_KEY_SECRET = 'unit_secret_token_999';
    process.env.RAZORPAY_PAYMENT_MODE = 'LIVE';
    assert.throws(() => paymentService.assertRazorpayTestModeConfig(), /Live payment mode is disabled/i);

    delete process.env.RAZORPAY_PAYMENT_MODE;
    delete process.env.RAZORPAY_WEBHOOK_SECRET;
    assert.throws(
      () => paymentService.assertRazorpayTestModeConfig({ requireWebhookSecret: true }),
      /webhook verification secret/i
    );

    process.env.RAZORPAY_WEBHOOK_SECRET = 'whsec_unit_secret_888';
    const config = paymentService.assertRazorpayTestModeConfig({ requireWebhookSecret: true });
    assert.equal(config.environment, 'TEST');

    const redacted = paymentService.sanitizePaymentProviderError(
      new Error(
        'Request failed with key_secret=unit_secret_token_999 for rzp_test_unit_key and whsec_unit_secret_888 and rzp_live_abc123'
      )
    );
    assert.equal(redacted.includes('unit_secret_token_999'), false);
    assert.equal(redacted.includes('whsec_unit_secret_888'), false);
    assert.equal(redacted.includes('rzp_test_unit_key'), false);
    assert.equal(redacted.includes('rzp_live_abc123'), false);

    // Rejects float/non-integer or excessive paise before touching gateway
    await assert.rejects(
      () => paymentService.createRzpOrder({ amountPaise: 400.5, receipt: 'rcpt_1' }),
      /at least 100 paise/i
    );
    process.env.COMMERCE_MAX_ORDER_PAISE = '100000';
    await assert.rejects(
      () => paymentService.createRzpOrder({ amountPaise: 200000, receipt: 'rcpt_1' }),
      /exceeds maximum/i
    );
  });

  it('verifies checkout and raw-body webhook HMAC signatures in constant time and classifies Razorpay errors', () => {
    process.env.RAZORPAY_KEY_ID = 'rzp_test_hmac_key';
    process.env.RAZORPAY_KEY_SECRET = 'hmac_secret_123456';
    process.env.RAZORPAY_WEBHOOK_SECRET = 'webhook_secret_654321';

    const rzpOrderId = 'order_test_99';
    const rzpPaymentId = 'pay_test_88';
    const goodSig = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(`${rzpOrderId}|${rzpPaymentId}`)
      .digest('hex');

    assert.equal(
      paymentService.verifyCheckoutSignature({ rzpOrderId, rzpPaymentId, rzpSignature: goodSig }),
      true
    );
    assert.equal(
      paymentService.verifyCheckoutSignature({
        rzpOrderId,
        rzpPaymentId: 'pay_test_tampered',
        rzpSignature: goodSig,
      }),
      false
    );
    assert.equal(
      paymentService.verifyCheckoutSignature({ rzpOrderId, rzpPaymentId, rzpSignature: 'bad' }),
      false
    );

    const exactRawJson = Buffer.from('{"event":"payment.captured", "payload":{"payment":{"entity":{"id":"pay_1"}}}}', 'utf8');
    const compactJson = Buffer.from(JSON.stringify(JSON.parse(exactRawJson.toString('utf8'))), 'utf8');
    const webhookSig = crypto
      .createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET)
      .update(exactRawJson)
      .digest('hex');

    assert.equal(
      paymentService.verifyWebhookSignature({ rawBodyBuffer: exactRawJson, signature: webhookSig }),
      true
    );
    // Changing whitespace (re-serializing JSON instead of raw bytes) MUST fail verification!
    assert.equal(
      paymentService.verifyWebhookSignature({ rawBodyBuffer: compactJson, signature: webhookSig }),
      false
    );

    const clientErr = razorpayGateway.normalizeRazorpaySdkError({
      statusCode: 400,
      error: { code: 'BAD_REQUEST_ERROR', description: 'Invalid amount' },
    });
    assert.equal(clientErr.isDefinitiveClientError, true);
    assert.equal(clientErr.isUncertain, false);

    const rateLimitErr = razorpayGateway.normalizeRazorpaySdkError({
      statusCode: 429,
      error: { code: 'GATEWAY_ERROR', description: 'Too many requests' },
    });
    assert.equal(rateLimitErr.isDefinitiveClientError, false);
    assert.equal(rateLimitErr.isUncertain, true);

    const netErr = razorpayGateway.normalizeRazorpaySdkError(new Error('ETIMEDOUT socket hang up'));
    assert.equal(netErr.isDefinitiveClientError, false);
    assert.equal(netErr.isUncertain, true);
  });
});
