import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  APPROVED_CATEGORIES,
  buildLegacyUpdatePayload,
  computeInventorySummary,
  filterSellerProducts,
  formatInrPrice,
  formatVariantLabel,
  getCategoryFilterOptions,
  getProductCoverUrl,
  getVariantDisplayMetrics,
  parsePriceToPaise,
} from '../src/utils/sellerInventory.js';
import { buildOptimizedImageUrl } from '../src/utils/mediaDelivery.js';

describe('Seller Inventory Helpers (Phase 3A)', () => {
  it('parses and formats Indian Rupee prices preserving non-zero decimal precision', () => {
    assert.equal(parsePriceToPaise('450.00'), 45000);
    assert.equal(parsePriceToPaise('1499.5'), 149950);
    assert.equal(formatInrPrice('450.00'), '₹450');
    assert.equal(formatInrPrice('1499.50'), '₹1,499.50');
    assert.equal(formatInrPrice('125000.05'), '₹1,25,000.05');
  });

  it('computes legacy product metrics without fabricating variants', () => {
    const legacy = {
      id: 'leg-1',
      inventoryMode: 'LEGACY',
      price: '799.00',
      pStock: 6,
      status: 'ACTIVE',
    };
    const metrics = getVariantDisplayMetrics(legacy);
    assert.equal(metrics.isVariantManaged, false);
    assert.equal(metrics.availableStock, 6);
    assert.equal(metrics.priceText, '₹799');
    assert.equal(metrics.totalVariantCount, 0);
    assert.equal(metrics.isDefaultVariantOnly, false);

    const legacyOos = { ...legacy, pStock: 0, status: 'OUT_OF_STOCK' };
    assert.equal(getVariantDisplayMetrics(legacyOos).availableStock, 0);
  });

  it('computes default-variant and multi-variant price ranges excluding disabled variants from stock', () => {
    const simpleVariant = {
      id: 'var-simple',
      inventoryMode: 'VARIANT',
      price: '450.00',
      pStock: 12,
      variants: [
        { id: 'v1', sku: 'TW-AAA-DEF', attributes: {}, price: '450.00', stock: 12, isActive: true },
      ],
    };
    const simpleMetrics = getVariantDisplayMetrics(simpleVariant);
    assert.equal(simpleMetrics.isDefaultVariantOnly, true);
    assert.equal(simpleMetrics.availableStock, 12);
    assert.equal(simpleMetrics.priceText, '₹450');
    assert.equal(formatVariantLabel(simpleVariant.variants[0]), 'Default Variant');

    const multiEqualPrice = {
      id: 'var-eq',
      inventoryMode: 'VARIANT',
      variants: [
        { id: 'v1', sku: 'BD-1', attributes: { color: 'Sage', size: 'Single' }, price: '1499.00', stock: 4, isActive: true },
        { id: 'v2', sku: 'BD-2', attributes: { color: 'Clay', size: 'Single' }, price: '1499.00', stock: 0, isActive: true },
        { id: 'v3', sku: 'BD-3', attributes: { color: 'Ink', size: 'Single' }, price: '1899.00', stock: 25, isActive: false },
      ],
    };
    const eqMetrics = getVariantDisplayMetrics(multiEqualPrice);
    assert.equal(eqMetrics.availableStock, 4);
    assert.equal(eqMetrics.disabledVariantCount, 1);
    assert.equal(eqMetrics.enabledVariantCount, 2);
    assert.equal(eqMetrics.priceText, '₹1,499');
    assert.equal(formatVariantLabel(multiEqualPrice.variants[0]), 'Color: Sage · Size: Single');

    const multiRange = {
      id: 'var-range',
      inventoryMode: 'VARIANT',
      variants: [
        { id: 'v1', sku: 'BP-1', attributes: { color: 'Natural' }, price: '650.00', stock: 3, isActive: true },
        { id: 'v2', sku: 'BP-2', attributes: { color: 'Indigo' }, price: '950.50', stock: 2, isActive: true },
      ],
    };
    const rangeMetrics = getVariantDisplayMetrics(multiRange);
    assert.equal(rangeMetrics.priceText, '₹650 – ₹950.50');
    assert.equal(rangeMetrics.availableStock, 5);
  });

  it('handles variant-managed products where all variants are disabled cleanly', () => {
    const allDisabled = {
      id: 'var-disabled',
      inventoryMode: 'VARIANT',
      status: 'DRAFT',
      variants: [
        { id: 'v1', sku: 'TW-D1', attributes: { color: 'Sand' }, price: '500.00', stock: 9, isActive: false },
        { id: 'v2', sku: 'TW-D2', attributes: { color: 'Clay' }, price: '750.00', stock: 4, isActive: false },
      ],
    };
    const metrics = getVariantDisplayMetrics(allDisabled);
    assert.equal(metrics.hasEnabledVariants, false);
    assert.equal(metrics.availableStock, 0);
    assert.equal(metrics.disabledVariantCount, 2);
    assert.equal(metrics.priceText, '₹500 – ₹750');
  });

  it('renders managed Cloudinary thumbnails, legacy URLs, relative paths, and missing-image fallback', () => {
    const cloudUrl = 'https://res.cloudinary.com/demo/image/upload/v1700/coloured-corners/dev/products/img1.png';
    const relativeUrl = '/TablewareThumbnail.jpg';
    const externalUrl = 'https://example.com/item.jpg';

    assert.equal(getProductCoverUrl({ imgs: [cloudUrl, relativeUrl] }), cloudUrl);
    assert.equal(
      buildOptimizedImageUrl(cloudUrl, 'INVENTORY_THUMBNAIL'),
      'https://res.cloudinary.com/demo/image/upload/c_limit,w_200,f_auto,q_auto/v1700/coloured-corners/dev/products/img1.png'
    );
    assert.equal(buildOptimizedImageUrl(relativeUrl, 'INVENTORY_THUMBNAIL'), relativeUrl);
    assert.equal(buildOptimizedImageUrl(externalUrl, 'INVENTORY_THUMBNAIL'), externalUrl);
    assert.equal(getProductCoverUrl({ imgs: [] }), '');
    assert.equal(getProductCoverUrl({ imgs: ['   '] }), '');
  });

  it('computes whole-inventory summaries and preserves historical categories in filters', () => {
    const sampleProducts = [
      {
        id: '1',
        name: 'Handpainted Ceramic Mug',
        sku: 'LEG-MUG-01',
        category: 'Ceramics',
        status: 'ACTIVE',
        inventoryMode: 'LEGACY',
        price: '399.00',
        pStock: 5,
        createdAt: '2026-12-01T10:00:00.000Z',
      },
      {
        id: '2',
        name: 'Jute Market Tote',
        sku: 'PRD-BP-11111111',
        category: 'Bags & Pouches',
        status: 'DRAFT',
        inventoryMode: 'VARIANT',
        createdAt: '2026-12-02T10:00:00.000Z',
        variants: [
          { id: 'v2a', sku: 'BP-111-NAT', attributes: { color: 'Natural' }, price: '699.00', stock: 0, isActive: true },
        ],
      },
      {
        id: '3',
        name: 'Disabled Set',
        sku: 'PRD-TW-22222222',
        category: 'Tableware',
        status: 'DRAFT',
        inventoryMode: 'VARIANT',
        createdAt: '2026-12-03T10:00:00.000Z',
        variants: [
          { id: 'v3a', sku: 'TW-222-CLY', attributes: { color: 'Clay' }, price: '899.00', stock: 10, isActive: false },
        ],
      },
    ];

    const summary = computeInventorySummary(sampleProducts);
    assert.deepEqual(summary, {
      total: 3,
      draft: 2,
      active: 1,
      noAvailableStock: 2,
    });

    const cats = getCategoryFilterOptions(sampleProducts);
    assert.deepEqual(cats, [...APPROVED_CATEGORIES, 'Ceramics']);

    // Search by variant SKU with whitespace trimming
    const byVariantSku = filterSellerProducts(sampleProducts, { query: '  bp-111-nat  ' });
    assert.deepEqual(byVariantSku.map((p) => p.id), ['2']);

    // Search by parent SKU
    const byParentSku = filterSellerProducts(sampleProducts, { query: 'LEG-MUG' });
    assert.deepEqual(byParentSku.map((p) => p.id), ['1']);

    // Combined filters + newest-first order
    const combinedDraftNoStock = filterSellerProducts(sampleProducts, {
      status: 'DRAFT',
      stockAvailability: 'OUT_OF_STOCK',
    });
    assert.deepEqual(combinedDraftNoStock.map((p) => p.id), ['3', '2']);

    // Historical category remains filterable
    const historicalOnly = filterSellerProducts(sampleProducts, { category: 'Ceramics' });
    assert.deepEqual(historicalOnly.map((p) => p.id), ['1']);
  });

  it('builds safe legacy update payloads respecting imageMode and preserving gallery URLs', () => {
    const legacyUnmanaged = {
      id: 'leg-1',
      imageMode: 'LEGACY',
      isPre: false,
      imgs: ['https://example.com/1.jpg', 'https://example.com/2.jpg'],
      updatedAt: '2026-12-03T00:00:00.000Z',
    };

    const unchangedImgPayload = buildLegacyUpdatePayload(legacyUnmanaged, {
      name: ' Updated Mug ',
      sku: 'MUG-01',
      price: '499.00',
      pStock: 4,
      category: 'Tableware',
      status: 'ACTIVE',
      isPre: true,
      imgs: 'https://example.com/1.jpg',
    });
    assert.equal('imgs' in unchangedImgPayload, false);
    assert.equal('isPre' in unchangedImgPayload, false);
    assert.equal(unchangedImgPayload.expectedUpdatedAt, '2026-12-03T00:00:00.000Z');

    const changedImgPayload = buildLegacyUpdatePayload(legacyUnmanaged, {
      name: 'Updated Mug',
      sku: 'MUG-01',
      price: '499.00',
      pStock: 4,
      category: 'Tableware',
      status: 'ACTIVE',
      isPre: false,
      imgs: '/new-cover.jpg',
    });
    assert.deepEqual(changedImgPayload.imgs, ['/new-cover.jpg', 'https://example.com/2.jpg']);

    const legacyManaged = {
      id: 'leg-2',
      imageMode: 'MANAGED',
      isPre: true,
      imgs: ['https://res.cloudinary.com/demo/image/upload/v1/coloured-corners/dev/products/a.png'],
      updatedAt: '2026-12-03T00:00:00.000Z',
    };
    const managedPayload = buildLegacyUpdatePayload(legacyManaged, {
      name: 'Managed Legacy Item',
      sku: 'MGD-01',
      price: '899.00',
      pStock: 2,
      category: 'Tableware',
      status: 'DRAFT',
      isPre: true,
      imgs: 'https://evil.example.com/overwrite.jpg',
    });
    assert.equal('imgs' in managedPayload, false);
    assert.equal(managedPayload.isPre, true);
  });
});
