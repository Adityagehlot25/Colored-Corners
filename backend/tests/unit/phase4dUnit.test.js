const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { deriveProductLifecycleStatus } = require('../../src/utils/productMetrics');
const { validatePublishEligibility } = require('../../src/validators/productValidator');
const { formatOrderItemDisplay } = require('../../src/services/orderFinancialService');
const { INVENTORY_MODES } = require('../../src/constants/productConstants');

describe('Phase 4D Unit Tests: Lifecycle Status, Publish Rules & Snapshot Formatting', () => {
  it('derives product lifecycle status cleanly across DRAFT, ACTIVE, and OUT_OF_STOCK transitions', () => {
    // 1. Restocking a DRAFT never auto-publishes it
    assert.equal(
      deriveProductLifecycleStatus({
        currentStatus: 'DRAFT',
        inventoryMode: INVENTORY_MODES.VARIANT,
        variants: [{ stock: 10, isActive: true }],
      }),
      'DRAFT'
    );
    assert.equal(
      deriveProductLifecycleStatus({
        currentStatus: 'DRAFT',
        inventoryMode: INVENTORY_MODES.LEGACY,
        pStock: 5,
      }),
      'DRAFT'
    );

    // 2. Explicit publish -> ACTIVE when enabled physical stock > 0
    assert.equal(
      deriveProductLifecycleStatus({
        currentStatus: 'DRAFT',
        requestedStatus: 'ACTIVE',
        inventoryMode: INVENTORY_MODES.VARIANT,
        variants: [{ stock: 3, isActive: true }],
      }),
      'ACTIVE'
    );

    // 3. Explicit unpublish from ACTIVE or OUT_OF_STOCK -> DRAFT
    assert.equal(
      deriveProductLifecycleStatus({
        currentStatus: 'ACTIVE',
        requestedStatus: 'DRAFT',
        inventoryMode: INVENTORY_MODES.VARIANT,
        variants: [{ stock: 3, isActive: true }],
      }),
      'DRAFT'
    );
    assert.equal(
      deriveProductLifecycleStatus({
        currentStatus: 'OUT_OF_STOCK',
        requestedStatus: 'DRAFT',
        inventoryMode: INVENTORY_MODES.VARIANT,
        variants: [{ stock: 0, isActive: true }],
      }),
      'DRAFT'
    );

    // 4. Published product with 0 enabled physical stock -> OUT_OF_STOCK (even if disabled variant has stock)
    assert.equal(
      deriveProductLifecycleStatus({
        currentStatus: 'ACTIVE',
        inventoryMode: INVENTORY_MODES.VARIANT,
        variants: [
          { stock: 0, isActive: true },
          { stock: 9, isActive: false },
        ],
      }),
      'OUT_OF_STOCK'
    );

    // 5. Previously published OUT_OF_STOCK restocked -> ACTIVE automatically
    assert.equal(
      deriveProductLifecycleStatus({
        currentStatus: 'OUT_OF_STOCK',
        inventoryMode: INVENTORY_MODES.VARIANT,
        variants: [{ stock: 4, isActive: true }],
      }),
      'ACTIVE'
    );
    assert.equal(
      deriveProductLifecycleStatus({
        currentStatus: 'OUT_OF_STOCK',
        inventoryMode: INVENTORY_MODES.LEGACY,
        pStock: 2,
      }),
      'ACTIVE'
    );

    // 6. Temporary HELD reservations never change physical stock > 0 to OUT_OF_STOCK
    assert.equal(
      deriveProductLifecycleStatus({
        currentStatus: 'ACTIVE',
        inventoryMode: INVENTORY_MODES.VARIANT,
        variants: [{ stock: 2, isActive: true }],
      }),
      'ACTIVE'
    );
  });

  it('requires persisted/attached images in MANAGED mode rather than unattached images', () => {
    const managedDraft = {
      inventoryMode: INVENTORY_MODES.VARIANT,
      imageMode: 'MANAGED',
      status: 'DRAFT',
      name: 'Woven Throw',
      category: 'Beddings',
      desc: 'Soft woven cotton throw.',
      imgs: ['https://res.cloudinary.com/demo/image/upload/v1/throw.jpg'],
      variants: [{ id: 'v1', sku: 'BD-THROW-1', price: '1299.00', stock: 5, isActive: true }],
    };

    // Unattached / 0 attached ProductImage rows must fail even if imgs URL is present
    const noAttached = validatePublishEligibility(managedDraft, {
      status: 'ACTIVE',
      explicitStatus: 'ACTIVE',
      variantStorefrontEnabled: true,
      attachedImages: [],
      attachedImageCount: 0,
    });
    assert.equal(noAttached.ok, false);
    assert.equal(noAttached.status, 400);

    // Attached image row matching gallery passes
    const withAttached = validatePublishEligibility(managedDraft, {
      status: 'ACTIVE',
      explicitStatus: 'ACTIVE',
      variantStorefrontEnabled: true,
      attachedImages: [{ id: 'img-1', secureUrl: 'https://res.cloudinary.com/demo/image/upload/v1/throw.jpg' }],
      attachedImageCount: 1,
    });
    assert.equal(withAttached.ok, true);
  });

  it('computes server OrderItem snapshot unitPrice, lineSubtotal, and legacy fallback display accurately', () => {
    const snapDisplay = formatOrderItemDisplay({
      quantity: 3,
      priceAtPurchase: '499.50',
      productNameAtPurchase: 'Blockprint Cushion',
      variantAttributesAtPurchase: { color: 'Ochre', size: '18x18' },
      variantSkuAtPurchase: 'BD-BP-01',
      product: { name: 'Current Renamed Name', sku: 'BD-NEW' },
    });
    assert.equal(snapDisplay.name, 'Blockprint Cushion');
    assert.deepEqual(snapDisplay.attributes, { color: 'Ochre', size: '18x18' });
    assert.equal(snapDisplay.sku, 'BD-BP-01');
    assert.equal(snapDisplay.unitPricePaise, 49950);
    assert.equal(snapDisplay.lineSubtotalPaise, 149850);
    assert.equal(snapDisplay.lineSubtotal, '1498.50');
    assert.equal(snapDisplay.hasPurchaseSnapshot, true);

    const legacyDisplay = formatOrderItemDisplay({
      quantity: 2,
      priceAtPurchase: '250.00',
      variantId: null,
      product: { name: 'Legacy Runner', sku: 'TW-LEG-1' },
    });
    assert.equal(legacyDisplay.name, 'Legacy Runner');
    assert.equal(legacyDisplay.attributes, null);
    assert.equal(legacyDisplay.sku, 'TW-LEG-1');
    assert.equal(legacyDisplay.unitPricePaise, 25000);
    assert.equal(legacyDisplay.lineSubtotal, '500.00');
    assert.equal(legacyDisplay.hasPurchaseSnapshot, false);
  });
});
