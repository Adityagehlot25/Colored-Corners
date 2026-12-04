const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const {
  RESERVATION_STATES,
  DEFAULT_RESERVATION_TTL_SECONDS,
  DEFAULT_FIXED_SHIPPING_INR,
  DEFAULT_FIXED_SHIPPING_PAISE,
  getReservationTtlSeconds,
  getFixedShippingConfig,
} = require('../../src/constants/commerceConstants');
const {
  paiseToDecimalString,
  buildOrderItemSnapshot,
  formatOrderItemDisplay,
  calculateOrderTotals,
} = require('../../src/services/orderFinancialService');

describe('Phase 4A Unit Tests: Commerce Constants, Financial Math & Order Snapshots', () => {
  const originalTtlEnv = process.env.CHECKOUT_RESERVATION_TTL_SECONDS;
  const originalShippingEnv = process.env.COMMERCE_FIXED_SHIPPING_INR;

  afterEach(() => {
    if (originalTtlEnv === undefined) {
      delete process.env.CHECKOUT_RESERVATION_TTL_SECONDS;
    } else {
      process.env.CHECKOUT_RESERVATION_TTL_SECONDS = originalTtlEnv;
    }

    if (originalShippingEnv === undefined) {
      delete process.env.COMMERCE_FIXED_SHIPPING_INR;
    } else {
      process.env.COMMERCE_FIXED_SHIPPING_INR = originalShippingEnv;
    }
  });

  it('defaults reservation TTL to 900 seconds and enforces positive integer bounds', () => {
    delete process.env.CHECKOUT_RESERVATION_TTL_SECONDS;
    assert.equal(getReservationTtlSeconds(), DEFAULT_RESERVATION_TTL_SECONDS);
    assert.equal(getReservationTtlSeconds(300), 300);

    process.env.CHECKOUT_RESERVATION_TTL_SECONDS = '1800';
    assert.equal(getReservationTtlSeconds(), 1800);

    for (const badOverride of [0, -10, 1.5, NaN, '900']) {
      assert.throws(() => getReservationTtlSeconds(badOverride), /Reservation TTL/);
    }

    for (const badEnv of ['0', '-5', '12.5', 'abc', '999999']) {
      process.env.CHECKOUT_RESERVATION_TTL_SECONDS = badEnv;
      assert.throws(() => getReservationTtlSeconds(), /CHECKOUT_RESERVATION_TTL_SECONDS/);
    }
  });

  it('defaults fixed shipping to 50.00 INR (5000 paise) and computes exact integer-paise totals', () => {
    delete process.env.COMMERCE_FIXED_SHIPPING_INR;
    assert.deepEqual(getFixedShippingConfig(), {
      amountInr: DEFAULT_FIXED_SHIPPING_INR,
      amountPaise: DEFAULT_FIXED_SHIPPING_PAISE,
    });

    // Floating-point edge cases: 19.99 * 3 + 0.10 * 2 + 50.00 = 110.17
    const totals = calculateOrderTotals({
      items: [
        { unitPrice: '19.99', quantity: 3 },
        { unitPrice: '0.10', quantity: 2 },
      ],
    });
    assert.deepEqual(totals, {
      subtotalPaise: 6017,
      shippingPaise: 5000,
      totalPaise: 11017,
      subtotal: '60.17',
      shippingAmount: '50.00',
      amount: '110.17',
    });

    assert.equal(paiseToDecimalString(0), '0.00');
    assert.equal(paiseToDecimalString(5005), '50.05');

    assert.throws(() => calculateOrderTotals({ items: [] }), /at least one line item/);
    assert.throws(
      () => calculateOrderTotals({ items: [{ unitPrice: '10.00', quantity: 0 }] }),
      /positive integer/
    );
    assert.throws(
      () => calculateOrderTotals({ items: [{ unitPrice: '99999999.99', quantity: 1 }] }),
      /monetary limit/
    );
  });

  it('builds server-authoritative OrderItem snapshots and honestly formats legacy fallback displays', () => {
    const variantProduct = {
      id: '11111111-1111-4111-8111-111111111111',
      inventoryMode: 'VARIANT',
      name: 'Block Printed Cushion Cover',
      category: 'Beddings',
      sku: 'PRD-BD-ABC12345',
      imgs: ['https://res.cloudinary.com/demo/image/upload/v1/coloured-corners/test/products/a.png'],
    };
    const variant = {
      id: '22222222-2222-4222-8222-222222222222',
      productId: variantProduct.id,
      sku: 'BD-ABC123-IND-16',
      attributes: { color: 'Indigo', size: '16x16' },
      price: '699.50',
    };

    const snap = buildOrderItemSnapshot({
      product: variantProduct,
      variant,
      quantity: 2,
      // Even if extra/tampered fields were somehow forwarded, they are ignored
      priceAtPurchase: '1.00',
      productNameAtPurchase: 'Hacked',
    });

    assert.deepEqual(snap, {
      productId: variantProduct.id,
      variantId: variant.id,
      quantity: 2,
      priceAtPurchase: '699.50',
      productNameAtPurchase: 'Block Printed Cushion Cover',
      variantSkuAtPurchase: 'BD-ABC123-IND-16',
      variantAttributesAtPurchase: { color: 'Indigo', size: '16x16' },
      categoryAtPurchase: 'Beddings',
      productImageUrlAtPurchase:
        'https://res.cloudinary.com/demo/image/upload/v1/coloured-corners/test/products/a.png',
    });

    // Rejects mismatched variant parent or missing variant on VARIANT product
    assert.throws(
      () =>
        buildOrderItemSnapshot({
          product: variantProduct,
          variant: { ...variant, productId: '99999999-9999-4999-8999-999999999999' },
          quantity: 1,
        }),
      /does not belong/
    );
    assert.throws(
      () => buildOrderItemSnapshot({ product: variantProduct, variant: null, quantity: 1 }),
      /ProductVariant record is required/
    );

    // Rejects variant supplied for LEGACY product
    const legacyProduct = {
      id: '33333333-3333-4333-8333-333333333333',
      inventoryMode: 'LEGACY',
      name: 'Legacy Terracotta Vase',
      category: 'Tableware',
      sku: 'LEG-VASE-01',
      price: '450.00',
      imgs: ['/vase.jpg'],
    };
    assert.throws(
      () => buildOrderItemSnapshot({ product: legacyProduct, variant, quantity: 1 }),
      /Legacy products cannot include a variantId/
    );

    const legacySnap = buildOrderItemSnapshot({ product: legacyProduct, quantity: 3 });
    assert.equal(legacySnap.variantId, null);
    assert.deepEqual(legacySnap.variantAttributesAtPurchase, {});
    assert.equal(legacySnap.variantSkuAtPurchase, 'LEG-VASE-01');

    // Legacy historical OrderItem (NULL snapshot fields) must report hasPurchaseSnapshot: false
    const legacyDisplay = formatOrderItemDisplay({
      id: '44444444-4444-4444-8444-444444444444',
      orderId: '55555555-5555-4555-8555-555555555555',
      productId: legacyProduct.id,
      variantId: null,
      quantity: 1,
      priceAtPurchase: '450.00',
      productNameAtPurchase: null,
      variantSkuAtPurchase: null,
      variantAttributesAtPurchase: null,
      categoryAtPurchase: null,
      productImageUrlAtPurchase: null,
      product: legacyProduct,
    });
    assert.equal(legacyDisplay.hasPurchaseSnapshot, false);
    assert.equal(legacyDisplay.name, 'Legacy Terracotta Vase');
    assert.equal(legacyDisplay.attributes, null);
  });

  it('exposes exact reservation lifecycle states', () => {
    assert.deepEqual(RESERVATION_STATES, {
      HELD: 'HELD',
      CONSUMED: 'CONSUMED',
      RELEASED: 'RELEASED',
      EXPIRED: 'EXPIRED',
    });
  });
});
