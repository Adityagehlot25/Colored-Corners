import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  FIXED_SHIPPING_PAISE,
  INDIAN_STATES_AND_UTS,
  buildCheckoutQuoteFromCart,
  classifyOrderStatusResult,
  sanitizeShippingAddressInput,
  validateShippingAddressForm,
} from '../src/utils/cartHelpers.js';

describe('Phase 4C Frontend: Checkout Quotes, Address Validation & Order Result Classification', () => {
  it('computes exact integer-paise quotes with fixed ₹50 shipping and expectedQuote lines', () => {
    const emptyQuote = buildCheckoutQuoteFromCart([]);
    assert.equal(emptyQuote.subtotalPaise, 0);
    assert.equal(emptyQuote.shippingPaise, 0);
    assert.equal(emptyQuote.totalPaise, 0);

    const mixedQuote = buildCheckoutQuoteFromCart([
      {
        cartItemId: 'ci-1',
        productId: 'p-1',
        variantId: null,
        quantity: 2,
        unitPricePaise: 29950,
        isAvailable: true,
      },
      {
        cartItemId: 'ci-2',
        productId: 'p-2',
        variantId: 'v-2',
        quantity: 1,
        unitPricePaise: 145025,
        isAvailable: true,
      },
    ]);

    assert.equal(FIXED_SHIPPING_PAISE, 5000);
    assert.equal(mixedQuote.subtotalPaise, 204925);
    assert.equal(mixedQuote.shippingPaise, 5000);
    assert.equal(mixedQuote.totalPaise, 209925);
    assert.equal(mixedQuote.totalItems, 3);
    assert.equal(mixedQuote.expectedQuote.lines.length, 2);
    assert.equal(mixedQuote.expectedQuote.totalPaise, 209925);
  });

  it('validates and sanitizes Indian shipping addresses across all 36 states/UTs', () => {
    assert.equal(INDIAN_STATES_AND_UTS.length, 36);

    const sanitized = sanitizeShippingAddressInput({
      recipientName: '  Riya   Mehta  ',
      phone: '98 7654 3210',
      flat: ' 12A ',
      building: ' Lotus   Court ',
      line2: ' Opposite   Park ',
      pin: ' 400001 ',
      city: ' Mumbai ',
      state: 'Maharashtra',
    });
    assert.equal(sanitized.recipientName, 'Riya Mehta');
    assert.equal(sanitized.phone, '9876543210');
    assert.equal(sanitized.pin, '400001');

    const validRes = validateShippingAddressForm(sanitized);
    assert.equal(validRes.isValid, true);
    assert.deepEqual(validRes.errors, {});

    const badRes = validateShippingAddressForm({
      recipientName: 'A',
      phone: '1234567890',
      flat: '',
      building: 'X',
      pin: '012345',
      city: 'M',
      state: 'Atlantis',
    });
    assert.equal(badRes.isValid, false);
    assert.ok(badRes.errors.recipientName);
    assert.ok(badRes.errors.phone);
    assert.ok(badRes.errors.flat);
    assert.ok(badRes.errors.building);
    assert.ok(badRes.errors.pin);
    assert.ok(badRes.errors.city);
    assert.ok(badRes.errors.state);
  });

  it('classifies confirmed, authorized pending-capture, expired, manual-resolution, externally-resolved, and cancelled orders honestly', () => {
    assert.equal(
      classifyOrderStatusResult({ status: 'PAID', paymentState: 'FINALIZED' }).kind,
      'confirmed'
    );
    assert.equal(
      classifyOrderStatusResult({ status: 'PAID', paymentState: 'FINALIZED' }).isConfirmed,
      true
    );
    assert.equal(
      classifyOrderStatusResult({ status: 'PAID', paymentState: null }).kind,
      'confirmed'
    );

    const authPending = classifyOrderStatusResult({
      status: 'PENDING',
      paymentState: 'AUTHORIZED',
    });
    assert.equal(authPending.kind, 'verification_pending');
    assert.equal(authPending.isConfirmed, false);

    const capPending = classifyOrderStatusResult({
      status: 'PENDING',
      paymentState: 'CAPTURED_PENDING_FINALIZATION',
    });
    assert.equal(capPending.kind, 'verification_pending');
    assert.equal(capPending.isConfirmed, false);

    const expired = classifyOrderStatusResult({
      status: 'PENDING',
      paymentState: 'EXPIRED',
    });
    assert.equal(expired.kind, 'expired');
    assert.equal(expired.isConfirmed, false);

    const manual = classifyOrderStatusResult({
      status: 'CANCELLED',
      paymentState: 'MANUAL_RESOLUTION_REQUIRED',
      manualResolution: { userMessage: 'Custom resolution guidance.' },
    });
    assert.equal(manual.kind, 'manual_resolution');
    assert.equal(manual.isConfirmed, false);
    assert.equal(manual.description, 'Custom resolution guidance.');

    const extRefund = classifyOrderStatusResult({
      status: 'CANCELLED',
      paymentState: 'EXTERNALLY_RESOLVED',
    });
    assert.equal(extRefund.kind, 'externally_resolved');
    assert.equal(extRefund.isConfirmed, false);

    assert.equal(
      classifyOrderStatusResult({ status: 'PENDING', paymentState: 'AWAITING_PAYMENT' }).kind,
      'awaiting_payment'
    );
    assert.equal(
      classifyOrderStatusResult({ status: 'CANCELLED', paymentState: 'CANCELLED' }).kind,
      'cancelled'
    );
  });
});
