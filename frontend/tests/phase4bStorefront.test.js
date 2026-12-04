import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  classifyStorefrontProduct,
  deriveVariantOptions,
  extractAdditionalProductDetails,
  findInitialVariantSelection,
  getCardDisplayState,
  getOptionAvailabilityStatus,
  resolveSelectedVariant,
} from '../src/utils/storefrontVariants.js';
import {
  calculateCartTotalsPaise,
  createLineMutationCoordinator,
  findCartLineForTarget,
  formatPaiseToInr,
  formatVariantLabel,
  normalizeCartResponseItems,
  priceToPaise,
  shouldApplyAsyncCartResponse,
} from '../src/utils/cartHelpers.js';

describe('Phase 4B Frontend: Variant Classification, Sparse Selection & Card Display', () => {
  it('classifies legacy, simple, and configurable products (including 1-remaining-variant configurable)', () => {
    assert.equal(classifyStorefrontProduct({ id: '1', inventoryMode: 'LEGACY' }), 'LEGACY');
    assert.equal(
      classifyStorefrontProduct({
        id: '2',
        inventoryMode: 'VARIANT',
        productType: 'SIMPLE',
        defaultVariantId: 'v1',
        variants: [{ id: 'v1', attributes: {}, price: '450.00', availableStock: 5 }],
      }),
      'SIMPLE'
    );
    assert.equal(
      classifyStorefrontProduct({
        id: '3',
        inventoryMode: 'VARIANT',
        productType: 'CONFIGURABLE',
        optionKeys: ['color'],
        variants: [{ id: 'v2', attributes: { color: 'Terracotta' }, price: '750.00', availableStock: 3 }],
      }),
      'CONFIGURABLE'
    );
  });

  it('handles colour-only, size-only, sparse combinations, nonexistent combos, and sold-out states without silent fallback', () => {
    const colorOnly = {
      id: 'p-col',
      inventoryMode: 'VARIANT',
      productType: 'CONFIGURABLE',
      variants: [
        { id: 'c1', attributes: { color: 'Terracotta' }, price: '499.00', availableStock: 0, inStock: false },
        { id: 'c2', attributes: { color: 'Sage' }, price: '549.00', availableStock: 4, inStock: true },
      ],
    };
    const initCol = findInitialVariantSelection(colorOnly);
    assert.equal(initCol.selectedColor, 'Sage');
    assert.equal(initCol.matchedVariant.id, 'c2');

    const sizeOnly = {
      id: 'p-size',
      inventoryMode: 'VARIANT',
      productType: 'CONFIGURABLE',
      variants: [
        { id: 's1', attributes: { size: 'Set of 4' }, price: '899.00', availableStock: 2 },
        { id: 's2', attributes: { size: 'Set of 6' }, price: '1199.00', availableStock: 0 },
      ],
    };
    assert.deepEqual(deriveVariantOptions(sizeOnly).sizes, ['Set of 4', 'Set of 6']);
    assert.equal(resolveSelectedVariant(sizeOnly, { selectedSize: 'Set of 6' }).status, 'SOLD_OUT');

    // Sparse matrix: (Green, Single)=5, (Green, King)=3, (Pink, King)=0; (Pink, Single) does NOT exist!
    const sparseProduct = {
      id: 'p-sparse',
      inventoryMode: 'VARIANT',
      productType: 'CONFIGURABLE',
      variants: [
        { id: 'v-gs', attributes: { color: 'Green', size: 'Single' }, price: '1499.00', availableStock: 5 },
        { id: 'v-gk', attributes: { color: 'Green', size: 'King' }, price: '2199.00', availableStock: 3 },
        { id: 'v-pk', attributes: { color: 'Pink', size: 'King' }, price: '2199.00', availableStock: 0 },
      ],
    };

    const opts = deriveVariantOptions(sparseProduct);
    assert.deepEqual(opts.colors, ['Green', 'Pink']);
    assert.deepEqual(opts.sizes, ['Single', 'King']);

    const nonexistent = resolveSelectedVariant(sparseProduct, {
      selectedColor: 'Pink',
      selectedSize: 'Single',
    });
    assert.equal(nonexistent.matchedVariant, null);
    assert.equal(nonexistent.status, 'NONEXISTENT_COMBINATION');

    const sizeMetaInPink = getOptionAvailabilityStatus(sparseProduct, {
      axis: 'size',
      value: 'Single',
      selectedColor: 'Pink',
      selectedSize: 'King',
    });
    assert.equal(sizeMetaInPink.existsWithOtherSelection, false);

    const pinkKing = resolveSelectedVariant(sparseProduct, {
      selectedColor: 'Pink',
      selectedSize: 'King',
    });
    assert.equal(pinkKing.matchedVariant.id, 'v-pk');
    assert.equal(pinkKing.status, 'SOLD_OUT');

    const allDisabled = {
      id: 'p-disabled',
      inventoryMode: 'VARIANT',
      productType: 'CONFIGURABLE',
      variants: [],
    };
    assert.equal(resolveSelectedVariant(allDisabled, {}).status, 'ALL_DISABLED');
  });

  it('derives ProductCard pricing, Select Options vs Direct Add, and variant-isolated basket quantities', () => {
    const simpleCardProd = {
      id: 'p-simple',
      inventoryMode: 'VARIANT',
      productType: 'SIMPLE',
      defaultVariantId: 'v-def',
      price: '450.50',
      minPrice: '450.50',
      maxPrice: '450.50',
      hasPriceRange: false,
      availableStock: 6,
      hasEnabledVariants: true,
      isSoldOut: false,
    };

    const configRangeProd = {
      id: 'p-cfg',
      inventoryMode: 'VARIANT',
      productType: 'CONFIGURABLE',
      defaultVariantId: null,
      optionKeys: ['color', 'size'],
      price: '1299.00',
      minPrice: '1299.00',
      maxPrice: '1999.00',
      hasPriceRange: true,
      availableStock: 8,
      hasEnabledVariants: true,
      isSoldOut: false,
    };

    const soldOutConfig = {
      ...configRangeProd,
      id: 'p-oos',
      availableStock: 0,
      isSoldOut: true,
      status: 'OUT_OF_STOCK',
    };

    const cart = [
      { id: 'ci-1', cartItemId: 'ci-1', productId: 'p-simple', variantId: 'v-def', qty: 2 },
      { id: 'ci-2', cartItemId: 'ci-2', productId: 'p-cfg', variantId: 'v-other', qty: 3 },
    ];

    const simpleState = getCardDisplayState(simpleCardProd, cart);
    assert.equal(simpleState.actionMode, 'DIRECT_ADD');
    assert.equal(simpleState.priceDisplay, '₹450.50');
    assert.equal(simpleState.defaultVariantId, 'v-def');
    assert.equal(simpleState.matchingCartLine.cartItemId, 'ci-1');

    const configState = getCardDisplayState(configRangeProd, cart);
    assert.equal(configState.actionMode, 'SELECT_OPTIONS');
    assert.equal(configState.priceDisplay, 'From ₹1,299');
    assert.equal(configState.matchingCartLine, null);

    const oosState = getCardDisplayState(soldOutConfig, cart);
    assert.equal(oosState.actionMode, 'SOLD_OUT');
  });

  it('extracts optional product details while hiding empty facets', () => {
    const details = extractAdditionalProductDetails({
      facets: {
        material: ' 100% Cotton ',
        dimensions: '',
        careInstructions: 'Hand wash cold',
        countryOfOrigin: null,
        unknownKey: 'Ignored here',
      },
    });
    assert.deepEqual(details, [
      { key: 'material', label: 'Material', value: '100% Cotton' },
      { key: 'careInstructions', label: 'Care Instructions', value: 'Hand wash cold' },
    ]);
  });
});

describe('Phase 4B Frontend: Cart Line Identity, Paise Totals & Async Consistency', () => {
  it('preserves distinct variant lines, prevents quantity leakage, and computes exact paise subtotals', () => {
    const rawItems = [
      {
        id: 'line-1',
        cartItemId: 'line-1',
        productId: 'prod-1',
        variantId: 'var-a',
        quantity: 2,
        unitPrice: '19.99',
        unitPricePaise: 1999,
        lineTotalPaise: 3998,
        availableStock: 5,
        isAvailable: true,
        variant: { id: 'var-a', attributes: { color: 'Sage', size: 'Single' }, price: '19.99' },
        product: { id: 'prod-1', name: 'Bedsheet', inventoryMode: 'VARIANT' },
      },
      {
        id: 'line-2',
        cartItemId: 'line-2',
        productId: 'prod-1',
        variantId: 'var-b',
        quantity: 1,
        unitPrice: '25.50',
        unitPricePaise: 2550,
        lineTotalPaise: 2550,
        availableStock: 0,
        isAvailable: false,
        unavailableReason: 'Out of stock.',
        variant: { id: 'var-b', attributes: { color: 'Pink', size: 'Queen' }, price: '25.50' },
        product: { id: 'prod-1', name: 'Bedsheet', inventoryMode: 'VARIANT' },
      },
    ];

    const normalized = normalizeCartResponseItems(rawItems);
    assert.equal(normalized.length, 2);
    assert.equal(formatVariantLabel(normalized[0].variant), 'Sage · Single');

    // Variant switching resolves exact line without cross-variant quantity leakage
    assert.equal(findCartLineForTarget(normalized, { productId: 'prod-1', variantId: 'var-a' }).qty, 2);
    assert.equal(findCartLineForTarget(normalized, { productId: 'prod-1', variantId: 'var-b' }).qty, 1);
    assert.equal(findCartLineForTarget(normalized, { productId: 'prod-1', variantId: 'var-c' }), null);

    const summary = calculateCartTotalsPaise(normalized);
    assert.equal(summary.totalItems, 3);
    assert.equal(summary.subtotalPaise, 6548); // exact paise without float drift
    assert.equal(summary.subtotalFormatted, '₹65.48');
    assert.equal(summary.hasUnavailableItems, true);
    assert.equal(summary.hasVariantItems, true);
    assert.equal(priceToPaise('1299.50'), 129950);
    assert.equal(formatPaiseToInr(129900), '₹1,299');
  });

  it('rejects stale async cart responses and cross-session responses', () => {
    // Stale fetch sequence discarded
    assert.equal(
      shouldApplyAsyncCartResponse({
        requestEpoch: 1,
        currentEpoch: 1,
        requestSeq: 2,
        latestSeq: 3,
        requestSessionKey: 'guest:g1',
        currentSessionKey: 'guest:g1',
      }),
      false
    );

    // Previous session response discarded after login/logout switch
    assert.equal(
      shouldApplyAsyncCartResponse({
        requestEpoch: 1,
        currentEpoch: 2,
        requestSeq: 3,
        latestSeq: 3,
        requestSessionKey: 'guest:g1',
        currentSessionKey: 'user:jwt1',
      }),
      false
    );

    // Current latest response accepted
    assert.equal(
      shouldApplyAsyncCartResponse({
        requestEpoch: 2,
        currentEpoch: 2,
        requestSeq: 4,
        latestSeq: 4,
        requestSessionKey: 'user:jwt1',
        currentSessionKey: 'user:jwt1',
      }),
      true
    );
  });

  it('coalesces rapid quantity updates per line so only the latest intended quantity executes after in-flight completion', async () => {
    const coordinator = createLineMutationCoordinator();
    const sent = [];
    let releaseFirst;
    const firstGate = new Promise((resolve) => {
      releaseFirst = resolve;
    });

    const p1 = coordinator.enqueue('line-1', 2, async (qty) => {
      sent.push(qty);
      if (qty === 2) {
        await firstGate;
      }
    });
    // Rapid subsequent updates while qty=2 is in-flight
    const p2 = coordinator.enqueue('line-1', 3, async (qty) => sent.push(qty));
    const p3 = coordinator.enqueue('line-1', 4, async (qty) => sent.push(qty));

    assert.deepEqual(sent, [2]);
    releaseFirst();
    await Promise.all([p1, p2, p3]);

    // Intermediate qty=3 was coalesced; latest intended qty=4 ran cleanly next!
    assert.deepEqual(sent, [2, 4]);
  });
});
