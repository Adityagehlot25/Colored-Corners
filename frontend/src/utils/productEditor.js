import {
  APPROVED_CATEGORIES,
  formatInrPrice,
  parsePriceToPaise,
} from './sellerInventory.js';

export const EDITOR_MODES = Object.freeze({
  SIMPLE: 'SIMPLE',
  CONFIGURABLE: 'CONFIGURABLE',
});

export const MAX_VARIANTS_PER_PRODUCT = 50;
export const MAX_IMAGES_PER_PRODUCT = 10;
export const MAX_UPLOAD_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_NAME_LENGTH = 200;
export const MAX_DESC_LENGTH = 5000;
export const MAX_ATTRIBUTE_VALUE_LENGTH = 60;
export const MAX_FACET_VALUE_LENGTH = 200;
export const MAX_SKU_LENGTH = 64;
export const MIN_SKU_LENGTH = 3;
export const MAX_PG_INT = 2147483647;
export const MAX_DECIMAL_PAISE = 9999999999;

export const ALLOWED_IMAGE_MIME_TYPES = Object.freeze([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

export const DETAIL_FACET_FIELDS = Object.freeze([
  { key: 'material', label: 'Material', placeholder: 'e.g., 100% Handloom Cotton' },
  { key: 'dimensions', label: 'Dimensions', placeholder: 'e.g., 90 × 100 inches' },
  { key: 'careInstructions', label: 'Care Instructions', placeholder: 'e.g., Gentle machine wash. Dry in shade.' },
  { key: 'countryOfOrigin', label: 'Country of Origin', placeholder: 'e.g., India' },
]);

const DECIMAL_MONEY_REGEX = /^\d{1,8}(?:\.\d{1,2})?$/;
const INTEGER_STRING_REGEX = /^\d+$/;
const SKU_FORMAT_REGEX = /^[A-Z0-9]+(?:[._-][A-Z0-9]+)*$/;
const RESERVED_PARENT_SKU_PREFIX = 'PRD-';
const DEFAULT_VARIANT_COMBINATION_KEY = 'DEFAULT';

function hasControlChar(value) {
  if (typeof value !== 'string') return false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

export function collapseAttributeLabel(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim().replace(/\s+/g, ' ');
}

export function validateOptionLabel(raw) {
  if (typeof raw !== 'string' || hasControlChar(raw)) {
    return { ok: false, message: 'Option label contains invalid characters.' };
  }
  const collapsed = collapseAttributeLabel(raw);
  if (!collapsed) {
    return { ok: false, message: 'Option label cannot be empty.' };
  }
  if (collapsed.length > MAX_ATTRIBUTE_VALUE_LENGTH) {
    return {
      ok: false,
      message: `Option label cannot exceed ${MAX_ATTRIBUTE_VALUE_LENGTH} characters.`,
    };
  }
  return { ok: true, value: collapsed };
}

export function normalizeOptionList(rawLabels) {
  if (!Array.isArray(rawLabels)) return [];
  const seen = new Set();
  const result = [];
  for (const raw of rawLabels) {
    const res = validateOptionLabel(raw);
    if (!res.ok) continue;
    const lower = res.value.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      result.push(res.value);
    }
  }
  return result;
}

export function buildCombinationKey(attributes) {
  if (!attributes || typeof attributes !== 'object' || Array.isArray(attributes)) {
    return DEFAULT_VARIANT_COMBINATION_KEY;
  }
  const sortedKeys = Object.keys(attributes)
    .filter((k) => attributes[k] !== undefined && attributes[k] !== null && String(attributes[k]).trim() !== '')
    .sort();

  if (sortedKeys.length === 0) {
    return DEFAULT_VARIANT_COMBINATION_KEY;
  }

  return JSON.stringify(sortedKeys.map((k) => [k, collapseAttributeLabel(String(attributes[k])).toLowerCase()]));
}

export function validateDecimalMoneyInput(rawValue) {
  if (rawValue === undefined || rawValue === null || typeof rawValue === 'boolean') {
    return { ok: false, message: 'Enter a valid selling price.' };
  }
  const raw = typeof rawValue === 'number'
    ? (Number.isFinite(rawValue) ? String(rawValue) : '')
    : String(rawValue).trim();

  if (!raw || !DECIMAL_MONEY_REGEX.test(raw)) {
    return {
      ok: false,
      message: 'Price must be a valid amount with up to 2 decimal places.',
    };
  }

  const [wholePart, fracPart = ''] = raw.split('.');
  const whole = Number(wholePart);
  const frac = Number(fracPart.padEnd(2, '0'));
  const paise = whole * 100 + frac;

  if (paise <= 0) {
    return { ok: false, message: 'Selling price must be greater than zero.' };
  }
  if (paise > MAX_DECIMAL_PAISE) {
    return { ok: false, message: 'Price exceeds maximum allowed amount (99,999,999.99).' };
  }

  return {
    ok: true,
    formatted: `${String(whole)}.${String(frac).padStart(2, '0')}`,
    paise,
  };
}

export function validateWholeStockInput(rawValue) {
  if (rawValue === undefined || rawValue === null || typeof rawValue === 'boolean') {
    return { ok: false, message: 'Enter a valid stock count.' };
  }

  let parsed;
  if (typeof rawValue === 'number') {
    if (!Number.isInteger(rawValue)) {
      return { ok: false, message: 'Stock must be a whole integer.' };
    }
    parsed = rawValue;
  } else {
    const trimmed = String(rawValue).trim();
    if (!trimmed || !INTEGER_STRING_REGEX.test(trimmed)) {
      return { ok: false, message: 'Stock must be a non-negative whole number.' };
    }
    parsed = Number(trimmed);
  }

  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > MAX_PG_INT) {
    return {
      ok: false,
      message: `Stock must be between 0 and ${MAX_PG_INT}.`,
    };
  }

  return { ok: true, value: parsed };
}

export function validateCustomSkuInput(rawSku, { required = false } = {}) {
  const raw = typeof rawSku === 'string' ? rawSku.trim().toUpperCase() : '';
  if (!raw) {
    if (required) {
      return {
        ok: false,
        message: 'Existing variant SKU cannot be cleared. Keep or enter a valid SKU.',
      };
    }
    return { ok: true, value: null };
  }

  if (raw.length < MIN_SKU_LENGTH || raw.length > MAX_SKU_LENGTH) {
    return {
      ok: false,
      message: `SKU must be ${MIN_SKU_LENGTH}–${MAX_SKU_LENGTH} characters.`,
    };
  }

  if (!SKU_FORMAT_REGEX.test(raw)) {
    return {
      ok: false,
      message: 'SKU may only contain letters, numbers, and single internal ".", "_", or "-" separators.',
    };
  }

  if (raw.startsWith(RESERVED_PARENT_SKU_PREFIX)) {
    return {
      ok: false,
      message: `Variant SKUs cannot start with reserved prefix "${RESERVED_PARENT_SKU_PREFIX}".`,
    };
  }

  return { ok: true, value: raw };
}

export function validateImageFileForUpload(file) {
  if (!file || typeof file !== 'object') {
    return { ok: false, message: 'Invalid image file.' };
  }
  const type = typeof file.type === 'string' ? file.type.toLowerCase() : '';
  const name = typeof file.name === 'string' ? file.name.toLowerCase() : '';
  const hasValidMime = ALLOWED_IMAGE_MIME_TYPES.includes(type);
  const hasValidExt = /\.(?:jpe?g|png|webp)$/i.test(name);

  if (!hasValidMime && !(type === '' && hasValidExt)) {
    return {
      ok: false,
      message: `"${file.name || 'File'}" is not a supported image format (use JPEG, PNG, or WebP).`,
    };
  }

  if (typeof file.size !== 'number' || file.size <= 0) {
    return { ok: false, message: `"${file.name || 'File'}" is empty.` };
  }

  if (file.size > MAX_UPLOAD_FILE_BYTES) {
    return {
      ok: false,
      message: `"${file.name || 'File'}" exceeds the 5 MiB upload limit.`,
    };
  }

  return { ok: true };
}

/**
 * Generates configurable variant combinations for color and/or size options while:
 * - Preventing excessive Cartesian-product allocations beyond MAX_VARIANTS_PER_PRODUCT (50).
 * - Preserving edits, UUIDs, SKUs, and inclusion state for unchanged combinations.
 * - Restoring persisted variant metadata if an option label is re-added.
 * - Identifying orphaned persisted variants whose combinations no longer exist in the matrix.
 */
export function generateConfigurableMatrix({
  colors = [],
  sizes = [],
  existingRows = [],
  persistedVariants = [],
  defaultPrice = '',
  defaultStock = '0',
} = {}) {
  const normColors = normalizeOptionList(colors);
  const normSizes = normalizeOptionList(sizes);

  if (normColors.length === 0 && normSizes.length === 0) {
    const persistedNonDefault = (Array.isArray(persistedVariants) ? persistedVariants : []).filter(
      (v) => v.id && buildCombinationKey(v.attributes) !== DEFAULT_VARIANT_COMBINATION_KEY
    );
    return {
      ok: true,
      rows: [],
      orphanedPersistedVariants: persistedNonDefault,
    };
  }

  const totalCombinations =
    normColors.length > 0 && normSizes.length > 0
      ? normColors.length * normSizes.length
      : normColors.length + normSizes.length;

  if (totalCombinations > MAX_VARIANTS_PER_PRODUCT) {
    return {
      ok: false,
      error: `Selected options would generate ${totalCombinations} combinations, exceeding the ${MAX_VARIANTS_PER_PRODUCT}-variant limit per product.`,
      rows: existingRows,
      orphanedPersistedVariants: [],
    };
  }

  const existingByKey = new Map();
  for (const row of Array.isArray(existingRows) ? existingRows : []) {
    if (row?.combinationKey && row.combinationKey !== DEFAULT_VARIANT_COMBINATION_KEY) {
      existingByKey.set(row.combinationKey, row);
    }
  }

  const persistedByKey = new Map();
  for (const pv of Array.isArray(persistedVariants) ? persistedVariants : []) {
    if (pv?.id) {
      const key = buildCombinationKey(pv.attributes);
      if (key !== DEFAULT_VARIANT_COMBINATION_KEY) {
        persistedByKey.set(key, pv);
      }
    }
  }

  const combos = [];
  if (normColors.length > 0 && normSizes.length > 0) {
    for (const color of normColors) {
      for (const size of normSizes) {
        combos.push({ color, size });
      }
    }
  } else if (normColors.length > 0) {
    for (const color of normColors) {
      combos.push({ color });
    }
  } else {
    for (const size of normSizes) {
      combos.push({ size });
    }
  }

  const nextKeys = new Set();
  const rows = combos.map((attributes) => {
    const combinationKey = buildCombinationKey(attributes);
    nextKeys.add(combinationKey);

    const existing = existingByKey.get(combinationKey);
    if (existing) {
      return {
        ...existing,
        attributes,
        combinationKey,
      };
    }

    const persisted = persistedByKey.get(combinationKey);
    if (persisted) {
      return {
        localKey: combinationKey,
        id: persisted.id,
        attributes,
        combinationKey,
        price: persisted.price !== undefined && persisted.price !== null ? String(persisted.price) : '',
        stock: persisted.stock !== undefined && persisted.stock !== null ? String(persisted.stock) : '0',
        skuInput: persisted.sku || '',
        existingSku: persisted.sku || null,
        isActive: persisted.isActive !== false,
        included: true,
        isPreviouslyExcluded: false,
        selectedForBulk: false,
      };
    }

    return {
      localKey: combinationKey,
      id: null,
      attributes,
      combinationKey,
      price: defaultPrice,
      stock: defaultStock,
      skuInput: '',
      existingSku: null,
      isActive: true,
      included: true,
      isPreviouslyExcluded: false,
      selectedForBulk: false,
    };
  });

  const orphanedPersistedVariants = [];
  for (const [key, pv] of persistedByKey.entries()) {
    if (!nextKeys.has(key)) {
      orphanedPersistedVariants.push(pv);
    }
  }

  return {
    ok: true,
    rows,
    orphanedPersistedVariants,
  };
}

export function applyBulkPriceToSelected(rows, rawPrice) {
  const priceCheck = validateDecimalMoneyInput(rawPrice);
  if (!priceCheck.ok) {
    return { ok: false, message: priceCheck.message, rows };
  }

  let updatedCount = 0;
  const nextRows = rows.map((row) => {
    if (row.included && row.selectedForBulk) {
      updatedCount += 1;
      return { ...row, price: priceCheck.formatted };
    }
    return row;
  });

  if (updatedCount === 0) {
    return { ok: false, message: 'Select at least one included variant to apply bulk price.', rows };
  }

  return { ok: true, updatedCount, rows: nextRows };
}

export function applyBulkStockToSelected(rows, rawStock) {
  const stockCheck = validateWholeStockInput(rawStock);
  if (!stockCheck.ok) {
    return { ok: false, message: stockCheck.message, rows };
  }

  let updatedCount = 0;
  const nextRows = rows.map((row) => {
    if (row.included && row.selectedForBulk) {
      updatedCount += 1;
      return { ...row, stock: String(stockCheck.value) };
    }
    return row;
  });

  if (updatedCount === 0) {
    return { ok: false, message: 'Select at least one included variant to apply bulk stock.', rows };
  }

  return { ok: true, updatedCount, rows: nextRows };
}

export function computeEditorVariantSummary({ mode, simple, configurableRows }) {
  if (mode === EDITOR_MODES.SIMPLE) {
    const isEnabled = simple?.isActive !== false;
    const priceRes = validateDecimalMoneyInput(simple?.price);
    const stockRes = validateWholeStockInput(simple?.stock);
    const stockVal = stockRes.ok ? stockRes.value : 0;

    return {
      includedCount: 1,
      enabledCount: isEnabled ? 1 : 0,
      disabledCount: isEnabled ? 0 : 1,
      totalAvailableStock: isEnabled ? stockVal : 0,
      priceRangeText: priceRes.ok ? formatInrPrice(priceRes.paise) : '—',
      allDisabled: !isEnabled,
      stockOverflow: false,
    };
  }

  const included = (Array.isArray(configurableRows) ? configurableRows : []).filter((r) => r.included);
  if (included.length === 0) {
    return {
      includedCount: 0,
      enabledCount: 0,
      disabledCount: 0,
      totalAvailableStock: 0,
      priceRangeText: '—',
      allDisabled: false,
      stockOverflow: false,
    };
  }

  const enabled = included.filter((r) => r.isActive !== false);
  const disabledCount = included.length - enabled.length;
  const pricePool = enabled.length > 0 ? enabled : included;

  let minPaise = null;
  let maxPaise = null;
  for (const row of pricePool) {
    const res = validateDecimalMoneyInput(row.price);
    const p = res.ok ? res.paise : parsePriceToPaise(row.price);
    if (p === null || p <= 0) continue;
    if (minPaise === null || p < minPaise) minPaise = p;
    if (maxPaise === null || p > maxPaise) maxPaise = p;
  }

  let totalAvailableStock = 0;
  let stockOverflow = false;
  for (const row of enabled) {
    const sRes = validateWholeStockInput(row.stock);
    if (sRes.ok) {
      totalAvailableStock += sRes.value;
      if (totalAvailableStock > MAX_PG_INT) {
        stockOverflow = true;
      }
    }
  }

  const priceRangeText =
    minPaise === null
      ? '—'
      : minPaise === maxPaise
        ? formatInrPrice(minPaise)
        : `${formatInrPrice(minPaise)} – ${formatInrPrice(maxPaise)}`;

  return {
    includedCount: included.length,
    enabledCount: enabled.length,
    disabledCount,
    totalAvailableStock,
    priceRangeText,
    allDisabled: included.length > 0 && enabled.length === 0,
    stockOverflow,
  };
}

export function hydrateEditorStateFromProduct(product) {
  const variants = Array.isArray(product?.variants) ? product.variants : [];
  const isDefaultOnly =
    variants.length === 1 &&
    buildCombinationKey(variants[0]?.attributes) === DEFAULT_VARIANT_COMBINATION_KEY;

  const mode = isDefaultOnly || variants.length === 0
    ? EDITOR_MODES.SIMPLE
    : EDITOR_MODES.CONFIGURABLE;

  const defaultVariant = isDefaultOnly ? variants[0] : null;
  const simple = {
    id: defaultVariant?.id || null,
    price: defaultVariant?.price !== undefined ? String(defaultVariant.price) : '',
    stock: defaultVariant?.stock !== undefined ? String(defaultVariant.stock) : '0',
    skuInput: defaultVariant?.sku || '',
    existingSku: defaultVariant?.sku || null,
    isActive: defaultVariant ? defaultVariant.isActive !== false : true,
  };

  const rawColorList = [];
  const rawSizeList = [];
  const persistedByKey = new Map();

  if (mode === EDITOR_MODES.CONFIGURABLE) {
    for (const v of variants) {
      if (v.attributes?.color) rawColorList.push(v.attributes.color);
      if (v.attributes?.size) rawSizeList.push(v.attributes.size);
      persistedByKey.set(buildCombinationKey(v.attributes), v);
    }
  }

  const normColors = normalizeOptionList(rawColorList);
  const normSizes = normalizeOptionList(rawSizeList);
  let configurableRows = [];

  if (mode === EDITOR_MODES.CONFIGURABLE) {
    // Reconstruct the full sparse matrix from saved option axes so previously excluded
    // combinations stay explicitly excluded (`included: false`) across later edits/regenerations.
    const combos = [];
    if (normColors.length > 0 && normSizes.length > 0) {
      for (const color of normColors) {
        for (const size of normSizes) {
          combos.push({ color, size });
        }
      }
    } else if (normColors.length > 0) {
      for (const color of normColors) {
        combos.push({ color });
      }
    } else if (normSizes.length > 0) {
      for (const size of normSizes) {
        combos.push({ size });
      }
    }

    const seenKeys = new Set();
    if (combos.length > 0 && combos.length <= MAX_VARIANTS_PER_PRODUCT) {
      for (const attributes of combos) {
        const combinationKey = buildCombinationKey(attributes);
        seenKeys.add(combinationKey);
        const persisted = persistedByKey.get(combinationKey);
        if (persisted) {
          configurableRows.push({
            localKey: combinationKey,
            id: persisted.id,
            attributes: persisted.attributes || attributes,
            combinationKey,
            price: persisted.price !== undefined ? String(persisted.price) : '',
            stock: persisted.stock !== undefined ? String(persisted.stock) : '0',
            skuInput: persisted.sku || '',
            existingSku: persisted.sku || null,
            isActive: persisted.isActive !== false,
            included: true,
            isPreviouslyExcluded: false,
            selectedForBulk: false,
          });
        } else {
          configurableRows.push({
            localKey: combinationKey,
            id: null,
            attributes,
            combinationKey,
            price: '',
            stock: '0',
            skuInput: '',
            existingSku: null,
            isActive: true,
            included: false,
            isPreviouslyExcluded: true,
            selectedForBulk: false,
          });
        }
      }
    }

    for (const v of variants) {
      const combinationKey = buildCombinationKey(v.attributes);
      if (seenKeys.has(combinationKey)) continue;
      configurableRows.push({
        localKey: combinationKey,
        id: v.id,
        attributes: v.attributes || {},
        combinationKey,
        price: v.price !== undefined ? String(v.price) : '',
        stock: v.stock !== undefined ? String(v.stock) : '0',
        skuInput: v.sku || '',
        existingSku: v.sku || null,
        isActive: v.isActive !== false,
        included: true,
        isPreviouslyExcluded: false,
        selectedForBulk: false,
      });
    }
  }

  const rawFacets =
    product?.facets && typeof product.facets === 'object' && !Array.isArray(product.facets)
      ? product.facets
      : {};

  const details = {};
  for (const field of DETAIL_FACET_FIELDS) {
    details[field.key] = typeof rawFacets[field.key] === 'string' ? rawFacets[field.key] : '';
  }

  const attachedImages = Array.isArray(product?.images) ? product.images : [];
  const galleryItems = [];
  const attachedUrlSet = new Set();

  for (const img of attachedImages) {
    if (!img?.id) continue;
    if (img.secureUrl) attachedUrlSet.add(img.secureUrl);
    galleryItems.push({
      localId: `attached_${img.id}`,
      kind: 'ATTACHED',
      assetId: img.id,
      secureUrl: img.secureUrl,
      deliveryUrls: img.deliveryUrls || null,
      previewUrl: img.deliveryUrls?.galleryThumbnail || img.secureUrl,
      status: 'uploaded',
      progress: 100,
      errorMessage: '',
    });
  }

  const legacyUrls = (Array.isArray(product?.imgs) ? product.imgs : []).filter(
    (url) => typeof url === 'string' && url.trim() && !attachedUrlSet.has(url)
  );

  return {
    name: product?.name || '',
    category: product?.category || '',
    desc: product?.desc || '',
    mode,
    simple,
    colors: normColors,
    sizes: normSizes,
    configurableRows,
    details,
    galleryItems,
    removedAttachedItems: [],
    legacyUrls,
    legacyGalleryAction: legacyUrls.length > 0 ? 'keep' : 'none',
    confirmLegacyReplace: false,
    confirmVariantRemovals: false,
  };
}

export function getRetainedLegacyCount({ legacyUrls = [], legacyGalleryAction = 'none' } = {}) {
  if (!Array.isArray(legacyUrls) || legacyUrls.length === 0) return 0;
  return legacyGalleryAction === 'keep' ? legacyUrls.length : 0;
}

export function validateEditorForm({
  isEditMode = false,
  initialProduct = null,
  state,
  intent = 'save',
}) {
  const fieldErrors = {};
  const variantErrors = {};
  const summaryErrors = [];

  const isPublishingOrPublished =
    intent === 'publish' ||
    (intent !== 'unpublish' &&
      isEditMode &&
      initialProduct &&
      (initialProduct.status === 'ACTIVE' || initialProduct.status === 'OUT_OF_STOCK'));

  const trimmedName = typeof state.name === 'string' ? state.name.trim() : '';
  if (!trimmedName || hasControlChar(state.name || '')) {
    fieldErrors.name = 'Product name is required and cannot contain control characters.';
  } else if (trimmedName.length > MAX_NAME_LENGTH) {
    fieldErrors.name = `Product name cannot exceed ${MAX_NAME_LENGTH} characters.`;
  }

  if (!APPROVED_CATEGORIES.includes(state.category)) {
    fieldErrors.category = `Select one of the approved categories: ${APPROVED_CATEGORIES.join(', ')}.`;
  }

  const trimmedDesc = typeof state.desc === 'string' ? state.desc.trim() : '';
  if (trimmedDesc.length > MAX_DESC_LENGTH) {
    fieldErrors.desc = `Description cannot exceed ${MAX_DESC_LENGTH} characters.`;
  } else if (isPublishingOrPublished && !trimmedDesc) {
    fieldErrors.desc =
      'A product description is required for published products. Add a description or unpublish to Draft first.';
  }

  // Optional detail facets
  for (const field of DETAIL_FACET_FIELDS) {
    const val = state.details?.[field.key] ?? '';
    if (typeof val !== 'string' || hasControlChar(val)) {
      fieldErrors[`facet_${field.key}`] = `${field.label} must be single-line text without control characters.`;
    } else if (val.trim().length > MAX_FACET_VALUE_LENGTH) {
      fieldErrors[`facet_${field.key}`] = `${field.label} cannot exceed ${MAX_FACET_VALUE_LENGTH} characters.`;
    }
  }

  // Gallery upload completeness & combined limits
  const galleryItems = Array.isArray(state.galleryItems) ? state.galleryItems : [];
  const retainedLegacyCount = getRetainedLegacyCount({
    legacyUrls: state.legacyUrls,
    legacyGalleryAction: state.legacyGalleryAction,
  });
  const totalCombinedImages = galleryItems.length + retainedLegacyCount;

  if (totalCombinedImages > MAX_IMAGES_PER_PRODUCT) {
    fieldErrors.gallery = `Total product gallery cannot exceed ${MAX_IMAGES_PER_PRODUCT} images (including ${retainedLegacyCount} retained legacy image URL${retainedLegacyCount === 1 ? '' : 's'}).`;
  } else if (galleryItems.some((item) => item.status === 'queued' || item.status === 'uploading' || item.status === 'removing')) {
    fieldErrors.gallery = 'Wait for active image operations to finish before saving.';
  } else if (galleryItems.some((item) => item.status === 'failed')) {
    fieldErrors.gallery = 'Retry or remove failed image uploads before saving.';
  } else if (isPublishingOrPublished && totalCombinedImages < 1) {
    fieldErrors.gallery =
      'At least one saved product photograph is required for published products.';
  }

  if (
    isEditMode &&
    Array.isArray(state.legacyUrls) &&
    state.legacyUrls.length > 0
  ) {
    const hasManagedAssets = galleryItems.some(
      (i) => (i.kind === 'ATTACHED' || i.kind === 'UPLOADED') && i.assetId
    );
    if (hasManagedAssets && !['keep', 'replace'].includes(state.legacyGalleryAction)) {
      fieldErrors.gallery = 'Choose whether to keep or replace existing legacy image URLs.';
    }
    if (state.legacyGalleryAction === 'replace' && !state.confirmLegacyReplace) {
      fieldErrors.confirmLegacyReplace = `Confirm replacing all ${state.legacyUrls.length} existing legacy image URL${state.legacyUrls.length === 1 ? '' : 's'} before saving.`;
    }
  }

  // Variants
  if (state.mode === EDITOR_MODES.SIMPLE) {
    const pRes = validateDecimalMoneyInput(state.simple?.price);
    if (!pRes.ok) fieldErrors.simplePrice = pRes.message;

    const sRes = validateWholeStockInput(state.simple?.stock);
    if (!sRes.ok) fieldErrors.simpleStock = sRes.message;

    const skuRes = validateCustomSkuInput(state.simple?.skuInput, {
      required: Boolean(state.simple?.id && state.simple?.existingSku),
    });
    if (!skuRes.ok) fieldErrors.simpleSku = skuRes.message;
  } else {
    const includedRows = (Array.isArray(state.configurableRows) ? state.configurableRows : []).filter(
      (r) => r.included
    );

    if (includedRows.length === 0) {
      fieldErrors.variants = 'Include at least one variant combination before saving.';
    } else if (includedRows.length > MAX_VARIANTS_PER_PRODUCT) {
      fieldErrors.variants = `A product cannot exceed ${MAX_VARIANTS_PER_PRODUCT} variants.`;
    } else {
      const seenSkus = new Map();
      let aggregateEnabledStock = 0;

      for (const row of includedRows) {
        const rowErr = {};
        const pRes = validateDecimalMoneyInput(row.price);
        if (!pRes.ok) rowErr.price = pRes.message;

        const sRes = validateWholeStockInput(row.stock);
        if (!sRes.ok) {
          rowErr.stock = sRes.message;
        } else if (row.isActive !== false) {
          aggregateEnabledStock += sRes.value;
        }

        const skuRes = validateCustomSkuInput(row.skuInput, {
          required: Boolean(row.id && row.existingSku),
        });
        if (!skuRes.ok) {
          rowErr.sku = skuRes.message;
        } else if (skuRes.value) {
          if (seenSkus.has(skuRes.value)) {
            rowErr.sku = `Duplicate SKU "${skuRes.value}" in variants.`;
            const prevKey = seenSkus.get(skuRes.value);
            variantErrors[prevKey] = {
              ...(variantErrors[prevKey] || {}),
              sku: `Duplicate SKU "${skuRes.value}" in variants.`,
            };
          } else {
            seenSkus.set(skuRes.value, row.localKey);
          }
        }

        if (Object.keys(rowErr).length > 0) {
          variantErrors[row.localKey] = rowErr;
        }
      }

      if (aggregateEnabledStock > MAX_PG_INT) {
        fieldErrors.variants = `Total available stock across enabled variants cannot exceed ${MAX_PG_INT}.`;
      }
    }
  }

  // Destructive variant removal confirmation check on edit
  if (isEditMode && initialProduct) {
    const removedIds = computeRemovedVariantIds(initialProduct, state);
    if (removedIds.length > 0 && !state.confirmVariantRemovals) {
      fieldErrors.confirmVariantRemovals = `Confirm removal of ${removedIds.length} existing variant(s) before saving.`;
    }
  }

  if (intent === 'publish') {
    if (state.mode === EDITOR_MODES.SIMPLE) {
      const sRes = validateWholeStockInput(state.simple?.stock);
      if (state.simple?.isActive === false || (sRes.ok && sRes.value <= 0)) {
        fieldErrors.simpleStock =
          'Publishing requires at least one enabled variant with positive available stock.';
      }
    } else {
      const includedRows = (Array.isArray(state.configurableRows) ? state.configurableRows : []).filter(
        (r) => r.included
      );
      const hasEnabledInStock = includedRows.some((row) => {
        if (row.isActive === false) return false;
        const sRes = validateWholeStockInput(row.stock);
        return sRes.ok && sRes.value > 0;
      });
      if (!hasEnabledInStock && !fieldErrors.variants) {
        fieldErrors.variants =
          'Publishing requires at least one enabled variant with positive available stock.';
      }
    }
  }

  Object.values(fieldErrors).forEach((msg) => summaryErrors.push(msg));
  if (Object.keys(variantErrors).length > 0 && !fieldErrors.variants) {
    summaryErrors.push('Fix highlighted price, stock, or SKU errors in the variants list.');
  }

  return {
    ok: Object.keys(fieldErrors).length === 0 && Object.keys(variantErrors).length === 0,
    fieldErrors,
    variantErrors,
    summaryErrors,
  };
}

export function computeRemovedVariantIds(initialProduct, state) {
  const initialVariants = Array.isArray(initialProduct?.variants) ? initialProduct.variants : [];
  if (initialVariants.length === 0) return [];

  const retainedIds = new Set();
  if (state.mode === EDITOR_MODES.SIMPLE) {
    if (state.simple?.id) {
      retainedIds.add(state.simple.id);
    }
  } else {
    for (const row of Array.isArray(state.configurableRows) ? state.configurableRows : []) {
      if (row.included && row.id) {
        retainedIds.add(row.id);
      }
    }
  }

  return initialVariants
    .map((v) => v.id)
    .filter((id) => id && !retainedIds.has(id));
}

export function buildCreateProductPayload(state) {
  const payload = {
    name: state.name.trim(),
    category: state.category,
    status: 'DRAFT',
  };

  const trimmedDesc = typeof state.desc === 'string' ? state.desc.trim() : '';
  if (trimmedDesc) {
    payload.desc = trimmedDesc;
  }

  const facets = {};
  for (const field of DETAIL_FACET_FIELDS) {
    const val = (state.details?.[field.key] || '').trim();
    if (val) {
      facets[field.key] = val;
    }
  }
  if (Object.keys(facets).length > 0) {
    payload.facets = facets;
  }

  const imageAssetIds = (Array.isArray(state.galleryItems) ? state.galleryItems : [])
    .filter((item) => (item.kind === 'UPLOADED' || item.kind === 'ATTACHED') && item.assetId)
    .map((item) => item.assetId);

  if (imageAssetIds.length > 0) {
    payload.imageAssetIds = imageAssetIds;
  }

  if (state.mode === EDITOR_MODES.SIMPLE) {
    const formattedPrice = validateDecimalMoneyInput(state.simple.price).formatted;
    const stockVal = validateWholeStockInput(state.simple.stock).value;
    const skuRes = validateCustomSkuInput(state.simple.skuInput);

    if (state.simple.isActive === false) {
      const variantEntry = {
        attributes: {},
        price: formattedPrice,
        stock: stockVal,
        isActive: false,
      };
      if (skuRes.ok && skuRes.value) {
        variantEntry.sku = skuRes.value;
      }
      payload.variants = [variantEntry];
    } else {
      payload.price = formattedPrice;
      payload.stock = stockVal;
      if (skuRes.ok && skuRes.value) {
        payload.sku = skuRes.value;
      }
    }
  } else {
    payload.variants = state.configurableRows
      .filter((row) => row.included)
      .map((row) => {
        const entry = {
          attributes: row.attributes,
          price: validateDecimalMoneyInput(row.price).formatted,
          stock: validateWholeStockInput(row.stock).value,
          isActive: row.isActive !== false,
        };
        const skuRes = validateCustomSkuInput(row.skuInput);
        if (skuRes.ok && skuRes.value) {
          entry.sku = skuRes.value;
        }
        return entry;
      });
  }

  return payload;
}

/**
 * Captures an immutable snapshot of a new draft creation payload so uncertain
 * network/gateway failures can reconcile against GET /products/seller before retrying.
 */
export function createDraftSubmissionSnapshot({ payload, submittedAtMs = Date.now() }) {
  const safePayload = payload && typeof payload === 'object' ? payload : {};
  const variants = Array.isArray(safePayload.variants) ? safePayload.variants : [];
  const customSkus = variants
    .map((v) => (typeof v?.sku === 'string' ? v.sku.trim().toUpperCase() : ''))
    .filter(Boolean);
  const imageAssetIds = Array.isArray(safePayload.imageAssetIds)
    ? safePayload.imageAssetIds.filter(Boolean)
    : [];

  return {
    name: typeof safePayload.name === 'string' ? safePayload.name.trim() : '',
    category: typeof safePayload.category === 'string' ? safePayload.category : '',
    desc: typeof safePayload.desc === 'string' ? safePayload.desc.trim() : '',
    customSkus,
    imageAssetIds,
    submittedAtMs,
  };
}

/**
 * Reconciles a submitted draft snapshot against fresh seller inventory fetched from PostgreSQL.
 * Covers both drafts with uploaded images/custom SKUs and image-free auto-SKU drafts.
 */
export function findMatchingPersistedProductForDraft(inventoryList, snapshot) {
  if (!Array.isArray(inventoryList) || !snapshot) return null;

  const customSkuSet = new Set(snapshot.customSkus || []);
  const imageIdSet = new Set(snapshot.imageAssetIds || []);
  const normalizedName = (snapshot.name || '').trim().toLowerCase();
  const minCreatedMs =
    typeof snapshot.submittedAtMs === 'number' ? snapshot.submittedAtMs - 15000 : null;

  const variantManaged = inventoryList.filter(
    (p) => p && typeof p === 'object' && p.inventoryMode === 'VARIANT'
  );

  // 1. Exact custom SKU match
  if (customSkuSet.size > 0) {
    for (const product of variantManaged) {
      const variants = Array.isArray(product.variants) ? product.variants : [];
      if (
        variants.some(
          (v) => typeof v?.sku === 'string' && customSkuSet.has(v.sku.trim().toUpperCase())
        )
      ) {
        return { product, matchReason: 'custom_sku' };
      }
    }
  }

  // 2. Attached managed image asset ID match
  if (imageIdSet.size > 0) {
    for (const product of variantManaged) {
      const images = Array.isArray(product.images) ? product.images : [];
      if (images.some((img) => img?.id && imageIdSet.has(img.id))) {
        return { product, matchReason: 'image_asset' };
      }
    }
  }

  // 3. Name + category + recent creation time match (supports drafts without uploaded images or custom SKUs)
  if (normalizedName && snapshot.category) {
    const candidates = variantManaged
      .filter((product) => {
        const prodName = (product.name || '').trim().toLowerCase();
        if (prodName !== normalizedName || product.category !== snapshot.category) {
          return false;
        }
        if (minCreatedMs !== null && product.createdAt) {
          const createdMs = new Date(product.createdAt).getTime();
          if (Number.isFinite(createdMs) && createdMs < minCreatedMs) {
            return false;
          }
        }
        return true;
      })
      .sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());

    if (candidates.length > 0) {
      return { product: candidates[0], matchReason: 'name_category_recent' };
    }
  }

  return null;
}

export function buildUpdateProductPayload({ initialProduct, state, targetStatus = null }) {
  const payload = {
    expectedUpdatedAt: initialProduct.updatedAt,
    name: state.name.trim(),
    category: state.category,
    desc: typeof state.desc === 'string' && state.desc.trim() ? state.desc.trim() : null,
  };

  if (targetStatus) {
    payload.status = targetStatus;
  }

  // Facets patch preserving unknown keys and using null to delete explicitly cleared keys
  const initialFacets =
    initialProduct.facets && typeof initialProduct.facets === 'object' && !Array.isArray(initialProduct.facets)
      ? initialProduct.facets
      : {};
  const facetsPatch = {};
  for (const field of DETAIL_FACET_FIELDS) {
    const nextVal = (state.details?.[field.key] || '').trim();
    const hadPrev = typeof initialFacets[field.key] === 'string' && initialFacets[field.key].trim() !== '';
    if (nextVal) {
      if (nextVal !== initialFacets[field.key]) {
        facetsPatch[field.key] = nextVal;
      }
    } else if (hadPrev) {
      facetsPatch[field.key] = null;
    }
  }
  if (Object.keys(facetsPatch).length > 0) {
    payload.facets = facetsPatch;
  }

  // Gallery asset updates
  const currentAssetIds = (Array.isArray(state.galleryItems) ? state.galleryItems : [])
    .filter((item) => (item.kind === 'ATTACHED' || item.kind === 'UPLOADED') && item.assetId)
    .map((item) => item.assetId);
  const initialAssetIds = (Array.isArray(initialProduct.images) ? initialProduct.images : [])
    .map((img) => img.id)
    .filter(Boolean);

  const galleryOrderOrMembershipChanged =
    currentAssetIds.length !== initialAssetIds.length ||
    currentAssetIds.some((id, idx) => id !== initialAssetIds[idx]);

  const hasLegacyUrls = Array.isArray(state.legacyUrls) && state.legacyUrls.length > 0;
  const wantsReplaceLegacy = hasLegacyUrls && state.legacyGalleryAction === 'replace';

  if (galleryOrderOrMembershipChanged || wantsReplaceLegacy) {
    if (initialProduct.imageMode === 'MANAGED') {
      payload.imageAssetIds = currentAssetIds;
      if (wantsReplaceLegacy) {
        payload.retainLegacyImgs = false;
      }
    } else if (currentAssetIds.length > 0 || wantsReplaceLegacy) {
      payload.imageAssetIds = currentAssetIds;
      if (hasLegacyUrls) {
        payload.retainLegacyImgs = state.legacyGalleryAction === 'keep';
      }
    }
  }

  // Variants update/addition/removal
  const removeVariantIds = computeRemovedVariantIds(initialProduct, state);
  if (removeVariantIds.length > 0) {
    payload.removeVariantIds = removeVariantIds;
  }

  if (state.mode === EDITOR_MODES.SIMPLE) {
    const price = validateDecimalMoneyInput(state.simple.price).formatted;
    const stock = validateWholeStockInput(state.simple.stock).value;
    const skuRes = validateCustomSkuInput(state.simple.skuInput, {
      required: Boolean(state.simple.id && state.simple.existingSku),
    });

    if (state.simple.id) {
      const patch = {
        id: state.simple.id,
        price,
        stock,
        isActive: state.simple.isActive !== false,
      };
      if (skuRes.ok && skuRes.value && skuRes.value !== state.simple.existingSku) {
        patch.sku = skuRes.value;
      }
      payload.variants = [patch];
    } else {
      const addition = {
        attributes: {},
        price,
        stock,
        isActive: state.simple.isActive !== false,
      };
      if (skuRes.ok && skuRes.value) {
        addition.sku = skuRes.value;
      }
      payload.variants = [addition];
    }
  } else {
    payload.variants = state.configurableRows
      .filter((row) => row.included)
      .map((row) => {
        const price = validateDecimalMoneyInput(row.price).formatted;
        const stock = validateWholeStockInput(row.stock).value;

        if (row.id) {
          const patch = {
            id: row.id,
            attributes: row.attributes,
            price,
            stock,
            isActive: row.isActive !== false,
          };
          const skuRes = validateCustomSkuInput(row.skuInput, {
            required: Boolean(row.existingSku),
          });
          if (skuRes.ok && skuRes.value && skuRes.value !== row.existingSku) {
            patch.sku = skuRes.value;
          }
          return patch;
        }

        const addition = {
          attributes: row.attributes,
          price,
          stock,
          isActive: row.isActive !== false,
        };
        const skuRes = validateCustomSkuInput(row.skuInput);
        if (skuRes.ok && skuRes.value) {
          addition.sku = skuRes.value;
        }
        return addition;
      });
  }

  return payload;
}
