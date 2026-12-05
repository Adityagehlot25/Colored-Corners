const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const {
  APPROVED_CATEGORIES,
  INVENTORY_MODES,
} = require('../../src/constants/productConstants');
const {
  validateApprovedCategory,
  validatePrice,
  validateStock,
  normalizeCustomSku,
  normalizeVariantAttributes,
  validateVariantAttributeConsistency,
  validateCreateProductPayload,
  validateUpdateVariantManagedProductPayload,
  validateUpdateLegacyProductPayload,
  validatePublishEligibility,
  findDisallowedFields,
  pickAllowlistedFields,
} = require('../../src/validators/productValidator');
const {
  generateParentReferenceSku,
  generateBaseVariantCode,
  generateVariantSku,
} = require('../../src/utils/skuGenerator');

describe('Unit Tests: Categories, Money, Stock, Attributes, SKUs & Allowlists', () => {
  it('validates only the 3 approved launch categories', () => {
    for (const cat of APPROVED_CATEGORIES) {
      assert.equal(validateApprovedCategory(cat).ok, true);
    }
    assert.equal(validateApprovedCategory('  Beddings  ').value, 'Beddings');
    for (const bad of ['Apparel', 'Electronics', 'Home & Kitchen', '', '   ', null, 123]) {
      assert.equal(validateApprovedCategory(bad).ok, false);
    }
  });

  it('validates decimal money strictly without silent rounding or float coercion', () => {
    assert.deepEqual(validatePrice('899'), { ok: true, value: '899.00', paise: 89900 });
    assert.deepEqual(validatePrice('899.5'), { ok: true, value: '899.50', paise: 89950 });
    assert.deepEqual(validatePrice(1499.99), { ok: true, value: '1499.99', paise: 149999 });
    assert.deepEqual(validatePrice('0.01'), { ok: true, value: '0.01', paise: 1 });
    assert.deepEqual(validatePrice('99999999.99'), {
      ok: true,
      value: '99999999.99',
      paise: 9999999999,
    });

    for (const bad of [
      0,
      '0',
      '0.00',
      -10,
      '-10.00',
      '10.999',
      10.123,
      '10.',
      '.50',
      '1,000.00',
      '1e2',
      '100000000.00',
      NaN,
      Infinity,
      true,
      null,
      undefined,
      '',
    ]) {
      assert.equal(validatePrice(bad).ok, false, `Expected price ${String(bad)} to be rejected`);
    }
  });

  it('validates integer stock strictly within PostgreSQL INT4 bounds', () => {
    assert.deepEqual(validateStock(0), { ok: true, value: 0 });
    assert.deepEqual(validateStock('25'), { ok: true, value: 25 });
    assert.deepEqual(validateStock(2147483647), { ok: true, value: 2147483647 });

    for (const bad of [
      -1,
      '-1',
      1.5,
      '1.5',
      '10.0',
      '10 0',
      '+10',
      2147483648,
      NaN,
      Infinity,
      true,
      null,
      undefined,
      '',
      {},
    ]) {
      assert.equal(validateStock(bad).ok, false, `Expected stock ${String(bad)} to be rejected`);
    }
  });

  it('normalizes and validates custom SKUs and enforces reserved parent namespace', () => {
    assert.deepEqual(normalizeCustomSku(' bd-block_01.a '), { ok: true, value: 'BD-BLOCK_01.A' });
    assert.equal(normalizeCustomSku('PRD-BD-1234').ok, false);
    assert.equal(normalizeCustomSku('prd-bd-1234').ok, false);
    assert.equal(normalizeCustomSku('AB').ok, false);
    assert.equal(normalizeCustomSku('A'.repeat(65)).ok, false);
    assert.equal(normalizeCustomSku('BD 001').ok, false);
    assert.equal(normalizeCustomSku('-BD-001').ok, false);
    assert.equal(normalizeCustomSku('BD--001').ok, false);
    assert.equal(normalizeCustomSku("BD';DROP--").ok, false);
  });

  it('generates collision-resistant category-prefixed SKUs and disambiguates batch collisions', () => {
    const parentSku = generateParentReferenceSku('Beddings');
    assert.match(parentSku, /^PRD-BD-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/);

    const base = generateBaseVariantCode('Tableware');
    assert.match(base, /^TW-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/);

    const used = new Set();
    const s1 = generateVariantSku({ baseCode: base, attributes: { color: 'Green' }, usedSkus: used });
    const s2 = generateVariantSku({ baseCode: base, attributes: { color: 'Grey' }, usedSkus: used });
    assert.equal(s1, `${base}-GRE`);
    assert.equal(s2, `${base}-GRE-2`);
    assert.notEqual(s1, s2);
  });

  it('normalizes variant attributes deterministically and catches cosmetic duplicates', () => {
    const empty = normalizeVariantAttributes(undefined);
    assert.equal(empty.ok, true);
    assert.deepEqual(empty.attributes, {});
    assert.equal(empty.combinationKey, 'DEFAULT');

    const a1 = normalizeVariantAttributes({ ' Color ': '  Sage   Green ', SIZE: 'Queen' });
    const a2 = normalizeVariantAttributes({ size: 'queen', colour: 'sage green' });
    assert.equal(a1.ok, true);
    assert.equal(a2.ok, true);
    assert.deepEqual(a1.attributes, { color: 'Sage Green', size: 'Queen' });
    assert.equal(a1.combinationKey, a2.combinationKey);

    assert.equal(normalizeVariantAttributes({ color: 'Red', colour: 'Blue' }).ok, false);
    assert.equal(normalizeVariantAttributes({ material: 'Cotton' }).ok, false);
    assert.equal(normalizeVariantAttributes({ color: '   ' }).ok, false);
    assert.equal(normalizeVariantAttributes({ color: 123 }).ok, false);
    assert.equal(normalizeVariantAttributes([]).ok, false);
  });

  it('prevents mixing default and configurable variants or duplicate combinations', () => {
    const mixed = validateVariantAttributeConsistency([
      { attributes: {}, combinationKey: 'DEFAULT' },
      { attributes: { color: 'Red' }, combinationKey: '[["color","red"]]' },
    ]);
    assert.equal(mixed.ok, false);

    const inconsistentAxes = validateVariantAttributeConsistency([
      { attributes: { color: 'Red' }, combinationKey: '[["color","red"]]' },
      { attributes: { color: 'Blue', size: 'L' }, combinationKey: '[["color","blue"],["size","l"]]' },
    ]);
    assert.equal(inconsistentAxes.ok, false);

    const dupes = validateVariantAttributeConsistency([
      { attributes: { color: 'Sage Green' }, combinationKey: '[["color","sage green"]]' },
      { attributes: { color: 'sage green' }, combinationKey: '[["color","sage green"]]' },
    ]);
    assert.equal(dupes.ok, false);
    assert.equal(dupes.status, 409);
  });

  it('constructs default variant for simple product and rejects ambiguous payloads', () => {
    const simple = validateCreateProductPayload({
      name: 'Ceramic Cup',
      category: 'Tableware',
      price: '399.00',
      stock: 15,
    });
    assert.equal(simple.ok, true);
    assert.equal(simple.value.variants.length, 1);
    assert.deepEqual(simple.value.variants[0].attributes, {});
    assert.equal(simple.value.variants[0].combinationKey, 'DEFAULT');
    assert.equal(simple.value.variants[0].price, '399.00');
    assert.equal(simple.value.variants[0].stock, 15);

    const ambiguous = validateCreateProductPayload({
      name: 'Ceramic Cup',
      category: 'Tableware',
      price: '399.00',
      stock: 15,
      variants: [{ attributes: { color: 'White' }, price: '399.00', stock: 15 }],
    });
    assert.equal(ambiguous.ok, false);
    assert.equal(ambiguous.status, 400);
  });

  it('enforces editable-field allowlists and rejects protected or prototype keys', () => {
    const raw = JSON.parse(
      '{"name":"Safe","category":"Tableware","price":"100","stock":5,"sellerId":"00000000-0000-0000-0000-000000000000","averageRating":5,"inventoryMode":"LEGACY","__proto__":{"polluted":true}}'
    );
    const disallowed = findDisallowedFields(raw, ['name', 'category', 'price', 'stock']);
    assert.deepEqual(disallowed.sort(), ['__proto__', 'averageRating', 'inventoryMode', 'sellerId']);

    const picked = pickAllowlistedFields({ name: 'Safe', extra: 'bad' }, ['name']);
    assert.deepEqual(picked, { name: 'Safe' });

    const createRejected = validateCreateProductPayload({
      name: 'Cup',
      category: 'Tableware',
      price: '200',
      stock: 5,
      averageRating: 4.9,
    });
    assert.equal(createRejected.ok, false);

    const legacyParent = { inventoryMode: INVENTORY_MODES.LEGACY, category: 'Apparel', status: 'ACTIVE', pStock: 5, isPre: false };
    const legacyUpdateRejected = validateUpdateLegacyProductPayload({ sellerId: '123' }, legacyParent);
    assert.equal(legacyUpdateRejected.ok, false);

    const variantParent = { inventoryMode: INVENTORY_MODES.VARIANT, category: 'Beddings', status: 'DRAFT', pStock: 5, isPre: false };
    const variantUpdateRejected = validateUpdateVariantManagedProductPayload({ pStock: 99 }, variantParent);
    assert.equal(variantUpdateRejected.ok, false);
  });

  it('enforces centralized publishing eligibility per compatibility mode', () => {
    const variantDraft = {
      inventoryMode: INVENTORY_MODES.VARIANT,
      imageMode: 'LEGACY',
      status: 'DRAFT',
      name: 'Cotton Cushion Cover',
      category: 'Beddings',
      desc: 'Hand-loomed cotton cushion cover.',
      imgs: ['https://cdn.example.com/cushion.jpg'],
      variants: [{ sku: 'BD-TEST-1', price: '499.00', stock: 10, isActive: true }],
      pStock: 10,
      isPre: false,
    };

    assert.equal(validatePublishEligibility(variantDraft, { status: 'DRAFT' }).ok, true);
    // Blocked when VARIANT_STOREFRONT_ENABLED rollout flag is off
    assert.equal(
      validatePublishEligibility(variantDraft, {
        status: 'ACTIVE',
        explicitStatus: 'ACTIVE',
        variantStorefrontEnabled: false,
      }).status,
      409
    );
    // Allowed when rollout flag is enabled and all requirements hold
    assert.equal(
      validatePublishEligibility(variantDraft, {
        status: 'ACTIVE',
        explicitStatus: 'ACTIVE',
        variantStorefrontEnabled: true,
      }).ok,
      true
    );
    // Blocked if description missing, no photo, or zero positive available stock
    assert.equal(
      validatePublishEligibility(variantDraft, {
        status: 'ACTIVE',
        explicitStatus: 'ACTIVE',
        variantStorefrontEnabled: true,
        desc: '   ',
      }).ok,
      false
    );
    assert.equal(
      validatePublishEligibility(variantDraft, {
        status: 'ACTIVE',
        explicitStatus: 'ACTIVE',
        variantStorefrontEnabled: true,
        imgs: [],
      }).ok,
      false
    );
    assert.equal(
      validatePublishEligibility(variantDraft, {
        status: 'ACTIVE',
        explicitStatus: 'ACTIVE',
        variantStorefrontEnabled: true,
        variants: [{ id: 'v1', sku: 'CC-TEST-1', price: '499.00', stock: 2, isActive: true }],
        heldQtyByVariantId: new Map([['v1', 2]]),
      }).ok,
      false
    );
    assert.equal(
      validatePublishEligibility(variantDraft, {
        status: 'OUT_OF_STOCK',
        variantStorefrontEnabled: true,
      }).ok,
      false
    );

    const legacyZero = { inventoryMode: INVENTORY_MODES.LEGACY, status: 'DRAFT', pStock: 0, isPre: false };
    assert.equal(validatePublishEligibility(legacyZero, { status: 'ACTIVE' }).ok, false);
    assert.equal(validatePublishEligibility(legacyZero, { status: 'ACTIVE', pStock: 2 }).ok, true);
    assert.equal(validatePublishEligibility(legacyZero, { status: 'ACTIVE', isPre: true }).ok, true);
  });
});
