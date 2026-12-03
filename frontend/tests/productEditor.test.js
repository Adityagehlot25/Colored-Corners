import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  EDITOR_MODES,
  MAX_PG_INT,
  MAX_VARIANTS_PER_PRODUCT,
  applyBulkPriceToSelected,
  applyBulkStockToSelected,
  buildCombinationKey,
  buildCreateProductPayload,
  buildUpdateProductPayload,
  computeEditorVariantSummary,
  createDraftSubmissionSnapshot,
  findMatchingPersistedProductForDraft,
  generateConfigurableMatrix,
  getRetainedLegacyCount,
  hydrateEditorStateFromProduct,
  normalizeOptionList,
  validateCustomSkuInput,
  validateDecimalMoneyInput,
  validateEditorForm,
  validateWholeStockInput,
} from '../src/utils/productEditor.js';
import {
  collectUnattachedUploadedIds,
  createBoundedUploadRunner,
  makeCoverGalleryItem,
  prepareFilesForGallery,
  removeOrStageGalleryItem,
  reorderGalleryItems,
} from '../src/utils/galleryQueue.js';
import { classifySellerApiError } from '../src/utils/sellerApi.js';

describe('Phase 3B Variant Helpers & Validation', () => {
  it('validates decimal money, whole stock, and custom SKUs strictly', () => {
    assert.deepEqual(validateDecimalMoneyInput('1499.5'), {
      ok: true,
      formatted: '1499.50',
      paise: 149950,
    });
    assert.equal(validateDecimalMoneyInput('0').ok, false);
    assert.equal(validateDecimalMoneyInput('-10').ok, false);
    assert.equal(validateDecimalMoneyInput('10.999').ok, false);
    assert.equal(validateDecimalMoneyInput('abc').ok, false);

    assert.deepEqual(validateWholeStockInput('25'), { ok: true, value: 25 });
    assert.equal(validateWholeStockInput('1.5').ok, false);
    assert.equal(validateWholeStockInput('-1').ok, false);
    assert.equal(validateWholeStockInput(String(MAX_PG_INT + 1)).ok, false);

    assert.deepEqual(validateCustomSkuInput('  tw-mug-01  '), { ok: true, value: 'TW-MUG-01' });
    assert.equal(validateCustomSkuInput('PRD-TW-123').ok, false);
    assert.equal(validateCustomSkuInput('AB').ok, false);
    assert.equal(validateCustomSkuInput('', { required: true }).ok, false);
    assert.deepEqual(validateCustomSkuInput('', { required: false }), { ok: true, value: null });
  });

  it('normalizes options, generates color/size/combined matrices, enforces 50-variant cap, and preserves edits', () => {
    assert.deepEqual(normalizeOptionList([' Sage  Green ', 'sage green', 'Dusty Pink']), [
      'Sage Green',
      'Dusty Pink',
    ]);

    // Color-only
    const colorOnly = generateConfigurableMatrix({
      colors: ['Sage Green', 'Dusty Pink'],
      sizes: [],
      defaultPrice: '599.00',
      defaultStock: '5',
    });
    assert.equal(colorOnly.ok, true);
    assert.equal(colorOnly.rows.length, 2);
    assert.deepEqual(colorOnly.rows[0].attributes, { color: 'Sage Green' });

    // Size-only
    const sizeOnly = generateConfigurableMatrix({
      colors: [],
      sizes: ['Single', 'Queen'],
    });
    assert.equal(sizeOnly.ok, true);
    assert.equal(sizeOnly.rows.length, 2);
    assert.deepEqual(sizeOnly.rows[1].attributes, { size: 'Queen' });

    // 2x3 matrix = 6 combinations; edit one, exclude one, add another color, verify preserved!
    const initial = generateConfigurableMatrix({
      colors: ['Sage Green', 'Dusty Pink'],
      sizes: ['Single', 'Queen', 'King'],
      defaultPrice: '1499.00',
      defaultStock: '10',
    });
    assert.equal(initial.rows.length, 6);

    const editedRows = initial.rows.map((r) => {
      if (r.combinationKey === buildCombinationKey({ color: 'Sage Green', size: 'Queen' })) {
        return { ...r, price: '1899.00', stock: '3', id: 'var-uuid-1', existingSku: 'BD-SG-QN' };
      }
      if (r.combinationKey === buildCombinationKey({ color: 'Dusty Pink', size: 'Single' })) {
        return { ...r, included: false };
      }
      return r;
    });

    const regenerated = generateConfigurableMatrix({
      colors: ['Sage Green', 'Dusty Pink', 'Terracotta'],
      sizes: ['Single', 'Queen', 'King'],
      existingRows: editedRows,
    });
    assert.equal(regenerated.ok, true);
    assert.equal(regenerated.rows.length, 9);

    const keptEdited = regenerated.rows.find(
      (r) => r.combinationKey === buildCombinationKey({ color: 'Sage Green', size: 'Queen' })
    );
    assert.equal(keptEdited.price, '1899.00');
    assert.equal(keptEdited.stock, '3');
    assert.equal(keptEdited.id, 'var-uuid-1');

    const keptExcluded = regenerated.rows.find(
      (r) => r.combinationKey === buildCombinationKey({ color: 'Dusty Pink', size: 'Single' })
    );
    assert.equal(keptExcluded.included, false);

    // Removing a color detects orphaned persisted variant without silent deletion
    const afterRemoval = generateConfigurableMatrix({
      colors: ['Dusty Pink'],
      sizes: ['Single', 'Queen', 'King'],
      existingRows: regenerated.rows,
      persistedVariants: [{ id: 'var-uuid-1', attributes: { color: 'Sage Green', size: 'Queen' }, sku: 'BD-SG-QN' }],
    });
    assert.equal(afterRemoval.orphanedPersistedVariants.length, 1);
    assert.equal(afterRemoval.orphanedPersistedVariants[0].id, 'var-uuid-1');

    // Cartesian > 50 guard before allocating
    const tooManyColors = Array.from({ length: 11 }, (_, i) => `Color ${i + 1}`);
    const tooManySizes = Array.from({ length: 5 }, (_, i) => `Size ${i + 1}`);
    const overflow = generateConfigurableMatrix({ colors: tooManyColors, sizes: tooManySizes });
    assert.equal(overflow.ok, false);
    assert.match(overflow.error, new RegExp(String(MAX_VARIANTS_PER_PRODUCT)));
  });

  it('applies bulk price and stock only to selected included variants without overwriting SKUs', () => {
    const matrix = generateConfigurableMatrix({
      colors: ['Red', 'Blue', 'Green'],
      sizes: [],
      defaultPrice: '500.00',
      defaultStock: '2',
    }).rows;

    matrix[0].selectedForBulk = true;
    matrix[0].skuInput = 'TW-RED-CUSTOM';
    matrix[1].included = false;
    matrix[1].selectedForBulk = true; // excluded rows must not be modified
    matrix[2].selectedForBulk = false;
    matrix[2].skuInput = 'TW-GRN-CUSTOM';

    const priceRes = applyBulkPriceToSelected(matrix, '749.50');
    assert.equal(priceRes.ok, true);
    assert.equal(priceRes.updatedCount, 1);
    assert.equal(priceRes.rows[0].price, '749.50');
    assert.equal(priceRes.rows[0].skuInput, 'TW-RED-CUSTOM');
    assert.equal(priceRes.rows[1].price, '500.00');
    assert.equal(priceRes.rows[2].price, '500.00');

    const stockRes = applyBulkStockToSelected(priceRes.rows, '15');
    assert.equal(stockRes.ok, true);
    assert.equal(stockRes.updatedCount, 1);
    assert.equal(stockRes.rows[0].stock, '15');
    assert.equal(stockRes.rows[0].skuInput, 'TW-RED-CUSTOM');
  });

  it('computes variant summaries excluding disabled stock and detects aggregate stock overflow', () => {
    const rows = [
      { localKey: 'a', included: true, isActive: true, price: '499.00', stock: '10' },
      { localKey: 'b', included: true, isActive: false, price: '999.00', stock: String(MAX_PG_INT) },
      { localKey: 'c', included: false, isActive: true, price: '100.00', stock: '50' },
    ];
    const summary = computeEditorVariantSummary({
      mode: EDITOR_MODES.CONFIGURABLE,
      configurableRows: rows,
    });
    assert.equal(summary.includedCount, 2);
    assert.equal(summary.enabledCount, 1);
    assert.equal(summary.disabledCount, 1);
    assert.equal(summary.totalAvailableStock, 10);
    assert.equal(summary.priceRangeText, '₹499');
    assert.equal(summary.allDisabled, false);
    assert.equal(summary.stockOverflow, false);

    // All disabled
    const allDisabled = computeEditorVariantSummary({
      mode: EDITOR_MODES.CONFIGURABLE,
      configurableRows: [{ localKey: 'b', included: true, isActive: false, price: '999.00', stock: '5' }],
    });
    assert.equal(allDisabled.allDisabled, true);
    assert.equal(allDisabled.totalAvailableStock, 0);

    // Aggregate overflow across enabled variants
    const overflowRows = [
      { localKey: 'x', included: true, isActive: true, price: '100.00', stock: '2000000000' },
      { localKey: 'y', included: true, isActive: true, price: '100.00', stock: '200000000' },
    ];
    const overflowForm = validateEditorForm({
      state: {
        name: 'Overflow Item',
        category: 'Tableware',
        desc: '',
        mode: EDITOR_MODES.CONFIGURABLE,
        configurableRows: overflowRows.map((r) => ({ ...r, attributes: { color: r.localKey }, skuInput: '' })),
        details: {},
        galleryItems: [],
      },
    });
    assert.equal(overflowForm.ok, false);
    assert.match(overflowForm.fieldErrors.variants, new RegExp(String(MAX_PG_INT)));
  });
});

describe('Phase 3B Payload Construction & Facet Handling', () => {
  it('builds clean simple and configurable creation payloads without conflicting fields', () => {
    const simplePayload = buildCreateProductPayload({
      name: ' Ceramic Bowl ',
      category: 'Tableware',
      desc: ' Hand-thrown bowl ',
      mode: EDITOR_MODES.SIMPLE,
      simple: { price: '899', stock: '20', skuInput: '' },
      details: { material: 'Stoneware', dimensions: '', careInstructions: '', countryOfOrigin: 'India' },
      galleryItems: [{ kind: 'UPLOADED', assetId: 'img-1', status: 'uploaded' }],
    });
    assert.deepEqual(simplePayload, {
      name: 'Ceramic Bowl',
      category: 'Tableware',
      desc: 'Hand-thrown bowl',
      status: 'DRAFT',
      facets: { material: 'Stoneware', countryOfOrigin: 'India' },
      imageAssetIds: ['img-1'],
      price: '899.00',
      stock: 20,
    });
    assert.equal('variants' in simplePayload, false);

    const configPayload = buildCreateProductPayload({
      name: 'Cotton Bedsheet',
      category: 'Beddings',
      desc: '',
      mode: EDITOR_MODES.CONFIGURABLE,
      configurableRows: [
        { included: true, attributes: { color: 'Sage', size: 'Single' }, price: '1499', stock: '5', isActive: true, skuInput: '' },
        { included: false, attributes: { color: 'Sage', size: 'King' }, price: '1999', stock: '5', isActive: true, skuInput: '' },
      ],
      details: {},
      galleryItems: [],
    });
    assert.equal('price' in configPayload, false);
    assert.equal('stock' in configPayload, false);
    assert.equal(configPayload.variants.length, 1);
    assert.equal(configPayload.variants[0].price, '1499.00');
  });

  it('builds update payloads preserving IDs, SKUs, unknown facets, null-deleting cleared facets, and expectedUpdatedAt', () => {
    const persistedProduct = {
      id: 'prod-1',
      name: 'Linen Bedsheet',
      category: 'Beddings',
      desc: 'Old desc',
      imageMode: 'MANAGED',
      updatedAt: '2026-12-04T00:00:00.000Z',
      facets: {
        material: 'Linen',
        dimensions: '90 x 100 in',
        weave: 'Percale', // unknown existing facet must be preserved without null deletion!
      },
      images: [
        { id: 'img-a', secureUrl: 'https://res.cloudinary.com/demo/image/upload/v1/coloured-corners/dev/products/a.png' },
        { id: 'img-b', secureUrl: 'https://res.cloudinary.com/demo/image/upload/v1/coloured-corners/dev/products/b.png' },
      ],
      imgs: [
        'https://res.cloudinary.com/demo/image/upload/v1/coloured-corners/dev/products/a.png',
        'https://res.cloudinary.com/demo/image/upload/v1/coloured-corners/dev/products/b.png',
      ],
      variants: [
        { id: 'v-1', sku: 'BD-AAA-SAG', attributes: { color: 'Sage' }, price: '1200.00', stock: 5, isActive: true },
        { id: 'v-2', sku: 'BD-AAA-CLY', attributes: { color: 'Clay' }, price: '1300.00', stock: 3, isActive: true },
      ],
    };

    const state = hydrateEditorStateFromProduct(persistedProduct);
    // Reorder images (img-b becomes cover), clear dimensions, add new variant, exclude v-2
    state.galleryItems = makeCoverGalleryItem(state.galleryItems, 1);
    state.details.dimensions = '';
    state.details.countryOfOrigin = 'India';
    state.configurableRows[0].price = '1250.00';
    state.configurableRows[1].included = false;
    state.configurableRows.push({
      localKey: 'new-indigo',
      id: null,
      attributes: { color: 'Indigo' },
      combinationKey: buildCombinationKey({ color: 'Indigo' }),
      price: '1400.00',
      stock: '4',
      skuInput: '',
      existingSku: null,
      isActive: true,
      included: true,
      selectedForBulk: false,
    });
    state.confirmVariantRemovals = true;

    const updatePayload = buildUpdateProductPayload({ initialProduct: persistedProduct, state });
    assert.equal(updatePayload.expectedUpdatedAt, '2026-12-04T00:00:00.000Z');
    assert.deepEqual(updatePayload.imageAssetIds, ['img-b', 'img-a']);
    assert.deepEqual(updatePayload.facets, {
      dimensions: null,
      countryOfOrigin: 'India',
    });
    assert.equal('weave' in updatePayload.facets, false);
    assert.deepEqual(updatePayload.removeVariantIds, ['v-2']);
    assert.equal(updatePayload.variants.length, 2);
    assert.equal(updatePayload.variants[0].id, 'v-1');
    assert.equal('sku' in updatePayload.variants[0], false); // unchanged existing SKU omitted
    assert.equal(updatePayload.variants[1].id, undefined);
  });
});

describe('Phase 3B Image Manager Queue & Lifecycle Helpers', () => {
  it('enforces file validation, 10-image gallery cap, cover selection, reordering, and object URL tracking', () => {
    const revoked = [];
    const files = [
      { name: 'bad.svg', type: 'image/svg+xml', size: 1000 },
      { name: 'huge.png', type: 'image/png', size: 6 * 1024 * 1024 },
      ...Array.from({ length: 11 }, (_, i) => ({
        name: `photo-${i}.jpg`,
        type: 'image/jpeg',
        size: 1024 * 100,
      })),
    ];

    const prep = prepareFilesForGallery({
      existingCount: 0,
      files,
      createObjectUrl: (f) => `blob:${f.name}`,
    });

    assert.equal(prep.acceptedItems.length, 10);
    assert.equal(prep.rejectedMessages.length, 3); // svg + oversized + 1 excess file

    // Reorder and make cover without triggering uploads
    const reordered = reorderGalleryItems(prep.acceptedItems, 0, 2);
    assert.equal(reordered[2].fileName, 'photo-0.jpg');
    const covered = makeCoverGalleryItem(reordered, 4);
    assert.equal(covered[0].fileName, 'photo-4.jpg');

    // Removing LOCAL item returns objectUrlToRevoke
    const remLocal = removeOrStageGalleryItem(covered, covered[0].localId);
    assert.equal(remLocal.objectUrlToRevoke, 'blob:photo-4.jpg');
    if (remLocal.objectUrlToRevoke) revoked.push(remLocal.objectUrlToRevoke);
    assert.deepEqual(revoked, ['blob:photo-4.jpg']);
  });

  it('distinguishes attached staged removals from unattached uploaded removals and bounds concurrent runner', async () => {
    const items = [
      { localId: 'att-1', kind: 'ATTACHED', assetId: 'uuid-att-1', status: 'uploaded' },
      { localId: 'upl-1', kind: 'UPLOADED', assetId: 'uuid-upl-1', status: 'uploaded' },
    ];

    assert.deepEqual(collectUnattachedUploadedIds(items), ['uuid-upl-1']);

    const afterAttRemove = removeOrStageGalleryItem(items, 'att-1');
    assert.equal(afterAttRemove.stagedAttached.assetId, 'uuid-att-1');
    assert.equal(afterAttRemove.unattachedToDiscard, null);

    const afterUplRemove = removeOrStageGalleryItem(afterAttRemove.items, 'upl-1');
    assert.equal(afterUplRemove.unattachedToDiscard.assetId, 'uuid-upl-1');
    assert.equal(afterUplRemove.items[0].status, 'removing');

    // Bounded runner strictly caps concurrency at 2
    const runner = createBoundedUploadRunner({ maxConcurrent: 2 });
    let active = 0;
    let peak = 0;
    const runTask = () =>
      runner.enqueue(
        () =>
          new Promise((resolve) => {
            active += 1;
            if (active > peak) peak = active;
            setTimeout(() => {
              active -= 1;
              resolve('ok');
            }, 15);
          })
      ).promise;

    await Promise.all([runTask(), runTask(), runTask(), runTask(), runTask()]);
    assert.equal(peak, 2);
    runner.dispose();
  });
});

describe('Phase 3C Hardening Regressions', () => {
  it('preserves simple product isActive=false availability across hydrate, summary, create, and update', () => {
    const simpleDisabled = {
      id: 'prod-simple-off',
      name: 'Simple Draft',
      category: 'Cushion Covers',
      desc: 'Test description',
      imageMode: 'MANAGED',
      updatedAt: '2026-12-04T00:00:00.000Z',
      facets: {},
      images: [],
      variants: [
        {
          id: 'var-def-1',
          sku: 'CC-AAA-DEF',
          attributes: {},
          price: '499.00',
          stock: 18,
          isActive: false,
        },
      ],
    };

    const hydrated = hydrateEditorStateFromProduct(simpleDisabled);
    assert.equal(hydrated.mode, EDITOR_MODES.SIMPLE);
    assert.equal(hydrated.simple.isActive, false);

    const summary = computeEditorVariantSummary({
      mode: hydrated.mode,
      simple: hydrated.simple,
      configurableRows: [],
    });
    assert.equal(summary.totalAvailableStock, 0);
    assert.equal(summary.enabledCount, 0);
    assert.equal(summary.disabledCount, 1);
    assert.equal(summary.allDisabled, true);

    const createPayload = buildCreateProductPayload(hydrated);
    assert.deepEqual(createPayload.variants, [
      {
        attributes: {},
        price: '499.00',
        stock: 18,
        isActive: false,
        sku: 'CC-AAA-DEF',
      },
    ]);

    hydrated.simple.price = '525.00';
    const updatePayload = buildUpdateProductPayload({
      initialProduct: simpleDisabled,
      state: hydrated,
    });
    assert.deepEqual(updatePayload.variants, [
      {
        id: 'var-def-1',
        price: '525.00',
        stock: 18,
        isActive: false,
      },
    ]);
  });

  it('preserves sparse previously-excluded combinations across hydrate and option regeneration', () => {
    const sparseProduct = {
      id: 'prod-sparse',
      name: 'Sparse Pitcher',
      category: 'Tableware',
      imageMode: 'MANAGED',
      updatedAt: '2026-12-04T00:00:00.000Z',
      facets: {},
      images: [],
      variants: [
        { id: 'v-rs', sku: 'TW-1', attributes: { color: 'Red', size: 'S' }, price: '700.00', stock: 3, isActive: true },
        { id: 'v-rm', sku: 'TW-2', attributes: { color: 'Red', size: 'M' }, price: '900.00', stock: 2, isActive: true },
        { id: 'v-bs', sku: 'TW-3', attributes: { color: 'Blue', size: 'S' }, price: '750.00', stock: 5, isActive: true },
      ],
    };

    const hydrated = hydrateEditorStateFromProduct(sparseProduct);
    assert.deepEqual(hydrated.colors, ['Red', 'Blue']);
    assert.deepEqual(hydrated.sizes, ['S', 'M']);
    assert.equal(hydrated.configurableRows.length, 4);

    const blueMedium = hydrated.configurableRows.find(
      (r) => r.attributes.color === 'Blue' && r.attributes.size === 'M'
    );
    assert.ok(blueMedium);
    assert.equal(blueMedium.included, false);
    assert.equal(blueMedium.isPreviouslyExcluded, true);
    assert.equal(blueMedium.id, null);

    // Adding a third colour must keep Blue/M excluded while generating Green/S and Green/M as included
    const regenerated = generateConfigurableMatrix({
      colors: ['Red', 'Blue', 'Green'],
      sizes: hydrated.sizes,
      existingRows: hydrated.configurableRows,
      persistedVariants: sparseProduct.variants,
    });
    assert.equal(regenerated.ok, true);
    assert.equal(regenerated.rows.length, 6);

    const blueMedAfter = regenerated.rows.find(
      (r) => r.attributes.color === 'Blue' && r.attributes.size === 'M'
    );
    const greenSmallAfter = regenerated.rows.find(
      (r) => r.attributes.color === 'Green' && r.attributes.size === 'S'
    );
    assert.equal(blueMedAfter.included, false);
    assert.equal(blueMedAfter.isPreviouslyExcluded, true);
    assert.equal(greenSmallAfter.included, true);
    assert.equal(greenSmallAfter.isPreviouslyExcluded, false);
  });

  it('enforces combined legacy+managed 10-image cap and legacy replace confirmation', () => {
    const legacyUrls = ['https://example.com/1.jpg', 'https://example.com/2.jpg', 'https://example.com/3.jpg'];
    assert.equal(getRetainedLegacyCount({ legacyUrls, legacyGalleryAction: 'keep' }), 3);
    assert.equal(getRetainedLegacyCount({ legacyUrls, legacyGalleryAction: 'replace' }), 0);

    const baseState = hydrateEditorStateFromProduct({
      id: 'prod-legacy-mix',
      name: 'Legacy Mix Product',
      category: 'Tableware',
      imageMode: 'LEGACY_URLS',
      imgs: legacyUrls,
      images: [],
      variants: [{ id: 'v1', sku: 'TW-L1', attributes: {}, price: '500.00', stock: 5, isActive: true }],
    });

    // 8 uploaded images + 3 kept legacy URLs = 11 -> must fail client validation
    baseState.galleryItems = Array.from({ length: 8 }, (_, idx) => ({
      localId: `u-${idx}`,
      kind: 'UPLOADED',
      assetId: `asset-${idx}`,
      status: 'uploaded',
    }));
    baseState.legacyGalleryAction = 'keep';

    const overCapValidation = validateEditorForm({
      isEditMode: true,
      initialProduct: { variants: [{ id: 'v1' }] },
      state: baseState,
    });
    assert.equal(overCapValidation.ok, false);
    assert.match(overCapValidation.fieldErrors.gallery, /Total product gallery cannot exceed 10 images/);

    // Switching to 'replace' frees the 3 legacy slots, but requires explicit confirmLegacyReplace
    baseState.legacyGalleryAction = 'replace';
    baseState.confirmLegacyReplace = false;
    const unconfirmedReplace = validateEditorForm({
      isEditMode: true,
      initialProduct: { variants: [{ id: 'v1' }] },
      state: baseState,
    });
    assert.equal(unconfirmedReplace.ok, false);
    assert.ok(unconfirmedReplace.fieldErrors.confirmLegacyReplace);

    baseState.confirmLegacyReplace = true;
    const confirmedReplace = validateEditorForm({
      isEditMode: true,
      initialProduct: { variants: [{ id: 'v1' }] },
      state: baseState,
    });
    assert.equal(confirmedReplace.ok, true);
  });

  it('distinguishes stale_conflict 409 from generic conflict 409 in sellerApi', () => {
    const staleErr = classifySellerApiError({
      response: {
        status: 409,
        data: { message: 'This product was modified since it was loaded. Refresh and try again.' },
      },
    });
    assert.equal(staleErr.kind, 'stale_conflict');

    const skuConflictErr = classifySellerApiError({
      response: {
        status: 409,
        data: { message: 'Variant SKU "CC-001" already exists.' },
      },
    });
    assert.equal(skuConflictErr.kind, 'conflict');
  });

  it('classifies gateway, timeout, network loss, 500, and committed failures as uncertain while keeping validation retryable', () => {
    for (const status of [408, 500, 502, 503, 504]) {
      const classified = classifySellerApiError({
        response: { status, data: { message: `Status ${status} error` } },
      });
      assert.equal(classified.kind, 'uncertain');
    }

    assert.equal(classifySellerApiError({ code: 'ECONNABORTED' }).kind, 'uncertain');
    assert.equal(classifySellerApiError(new Error('Network Error')).kind, 'uncertain');
    assert.equal(
      classifySellerApiError({ response: { status: 400, data: { message: 'Invalid field' } } }).kind,
      'validation'
    );
    assert.equal(
      classifySellerApiError({ response: { status: 422, data: { message: 'Unprocessable' } } }).kind,
      'validation'
    );
  });

  it('reconciles uncertain creation snapshots against inventory even for image-free auto-SKU drafts', () => {
    const now = Date.now();
    const imageFreePayload = {
      name: 'Woven Cotton Throw',
      category: 'Beddings',
      variants: [{ attributes: {}, price: '1299.00', stock: 7 }],
    };
    const snapshot = createDraftSubmissionSnapshot({
      payload: imageFreePayload,
      submittedAtMs: now,
    });
    assert.deepEqual(snapshot.customSkus, []);
    assert.deepEqual(snapshot.imageAssetIds, []);

    const olderProduct = {
      id: 'prod-old',
      sku: 'PRD-BD-OLD1',
      name: 'Woven Cotton Throw',
      category: 'Beddings',
      inventoryMode: 'VARIANT',
      createdAt: new Date(now - 120000).toISOString(),
      variants: [],
      images: [],
    };
    const justCommitted = {
      id: 'prod-new',
      sku: 'PRD-BD-NEW1',
      name: 'Woven Cotton Throw',
      category: 'Beddings',
      inventoryMode: 'VARIANT',
      createdAt: new Date(now + 250).toISOString(),
      variants: [{ id: 'v-auto', sku: 'BD-NEW1-DEF' }],
      images: [],
    };
    const legacyMatch = {
      id: 'prod-leg',
      name: 'Woven Cotton Throw',
      category: 'Beddings',
      inventoryMode: 'LEGACY',
      createdAt: new Date(now + 100).toISOString(),
    };

    assert.equal(findMatchingPersistedProductForDraft([olderProduct, legacyMatch], snapshot), null);

    const matched = findMatchingPersistedProductForDraft(
      [olderProduct, legacyMatch, justCommitted],
      snapshot
    );
    assert.equal(matched?.product.id, 'prod-new');
    assert.equal(matched?.matchReason, 'name_category_recent');

    // Matches deterministically via custom SKU or image asset ID too
    const skuSnapshot = createDraftSubmissionSnapshot({
      payload: {
        name: 'Different Name',
        category: 'Tableware',
        variants: [{ attributes: {}, price: '500.00', stock: 2, sku: 'tw-cust-99' }],
      },
      submittedAtMs: now,
    });
    const skuProduct = {
      id: 'prod-sku',
      inventoryMode: 'VARIANT',
      name: 'Tableware Piece',
      category: 'Tableware',
      variants: [{ id: 'v-c', sku: 'TW-CUST-99' }],
      images: [],
    };
    assert.equal(findMatchingPersistedProductForDraft([skuProduct], skuSnapshot)?.matchReason, 'custom_sku');

    const imgSnapshot = createDraftSubmissionSnapshot({
      payload: {
        name: 'Photo Draft',
        category: 'Tableware',
        imageAssetIds: ['img-uuid-123'],
        variants: [{ attributes: {}, price: '500.00', stock: 2 }],
      },
      submittedAtMs: now,
    });
    const imgProduct = {
      id: 'prod-img',
      inventoryMode: 'VARIANT',
      name: 'Other Title',
      category: 'Tableware',
      variants: [],
      images: [{ id: 'img-uuid-123' }],
    };
    assert.equal(findMatchingPersistedProductForDraft([imgProduct], imgSnapshot)?.matchReason, 'image_asset');
  });
});
