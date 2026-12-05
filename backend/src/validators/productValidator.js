const {
  APPROVED_CATEGORIES,
  PRODUCT_STATUSES,
  INVENTORY_MODES,
  ALLOWED_VARIANT_ATTRIBUTE_KEYS,
  VARIANT_ATTRIBUTE_KEY_ALIASES,
  PARENT_SKU_PREFIX,
  DEFAULT_VARIANT_COMBINATION_KEY,
  MAX_VARIANTS_PER_PRODUCT,
  MAX_IMAGES_PER_PRODUCT,
  MAX_IMAGE_URL_LENGTH,
  MAX_FACET_KEYS,
  MAX_FACET_KEY_LENGTH,
  MAX_FACET_VALUE_LENGTH,
  MAX_NAME_LENGTH,
  MAX_DESC_LENGTH,
  MAX_ATTRIBUTE_VALUE_LENGTH,
  MAX_SKU_LENGTH,
  MIN_SKU_LENGTH,
  MAX_PG_INT,
  MAX_DECIMAL_PAISE,
} = require('../constants/productConstants');
const { IMAGE_MODES } = require('../constants/mediaConstants');
const { isVariantStorefrontEnabled } = require('../config/featureFlags');
const { isTrustedManagedCloudinaryUrl } = require('../utils/mediaDelivery');

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DECIMAL_MONEY_REGEX = /^\d{1,8}(?:\.\d{1,2})?$/;
const INTEGER_STRING_REGEX = /^\d+$/;
const SKU_FORMAT_REGEX = /^[A-Z0-9]+(?:[._-][A-Z0-9]+)*$/;
const CONTROL_CHAR_REGEX = /[\x00-\x1F\x7F]/;
const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const CREATE_PRODUCT_ALLOWED_FIELDS = Object.freeze([
  'name',
  'desc',
  'category',
  'status',
  'imgs',
  'imageAssetIds',
  'facets',
  'isFinalSale',
  'isPre',
  'variants',
  'price',
  'stock',
  'sku',
]);

const CREATE_VARIANT_ALLOWED_FIELDS = Object.freeze([
  'attributes',
  'price',
  'stock',
  'sku',
  'isActive',
]);

const UPDATE_VARIANT_MANAGED_ALLOWED_FIELDS = Object.freeze([
  'name',
  'desc',
  'category',
  'imgs',
  'imageAssetIds',
  'retainLegacyImgs',
  'facets',
  'isFinalSale',
  'isPre',
  'status',
  'variants',
  'removeVariantIds',
  'expectedUpdatedAt',
]);

const UPDATE_VARIANT_ITEM_ALLOWED_FIELDS = Object.freeze([
  'id',
  'attributes',
  'price',
  'stock',
  'sku',
  'isActive',
]);

const UPDATE_LEGACY_ALLOWED_FIELDS = Object.freeze([
  'name',
  'desc',
  'sku',
  'price',
  'pStock',
  'category',
  'status',
  'isPre',
  'isFinalSale',
  'imgs',
  'imageAssetIds',
  'retainLegacyImgs',
  'facets',
  'expectedUpdatedAt',
]);

function isValidUuid(value) {
  return typeof value === 'string' && UUID_REGEX.test(value);
}

function isPlainObject(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return false;
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      return false;
    }
  }
  return true;
}

function findDisallowedFields(payload, allowedFields) {
  const allowed = new Set(allowedFields);
  const disallowed = [];
  for (const key of Object.keys(payload)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key) || !allowed.has(key)) {
      disallowed.push(key);
    }
  }
  return disallowed;
}

function pickAllowlistedFields(payload, allowedFields) {
  const result = {};
  for (const key of allowedFields) {
    if (Object.prototype.hasOwnProperty.call(payload, key)) {
      result[key] = payload[key];
    }
  }
  return result;
}

function validatePrice(value, { allowZero = false } = {}) {
  if (value === undefined || value === null || typeof value === 'boolean') {
    return { ok: false, message: 'Price must be a valid decimal amount.' };
  }

  let raw;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      return { ok: false, message: 'Price must be a finite number.' };
    }
    raw = String(value);
  } else if (typeof value === 'string') {
    raw = value.trim();
  } else {
    return { ok: false, message: 'Price must be a valid decimal string or number.' };
  }

  if (!DECIMAL_MONEY_REGEX.test(raw)) {
    return {
      ok: false,
      message: 'Price must be a non-negative decimal with at most 2 decimal places (up to 99999999.99).',
    };
  }

  const [wholePart, fracPart = ''] = raw.split('.');
  const whole = Number(wholePart);
  const frac = Number(fracPart.padEnd(2, '0'));
  const paise = whole * 100 + frac;

  if (!allowZero && paise <= 0) {
    return { ok: false, message: 'Selling price must be greater than zero.' };
  }
  if (paise > MAX_DECIMAL_PAISE) {
    return { ok: false, message: 'Price exceeds maximum DECIMAL(10, 2) range.' };
  }

  return {
    ok: true,
    value: `${String(whole)}.${String(frac).padStart(2, '0')}`,
    paise,
  };
}

function priceStringToPaise(priceStr) {
  const [wholePart, fracPart = ''] = String(priceStr).split('.');
  return Number(wholePart) * 100 + Number(fracPart.padEnd(2, '0'));
}

function comparePriceStrings(a, b) {
  return priceStringToPaise(a) - priceStringToPaise(b);
}

function validateStock(value) {
  if (value === undefined || value === null || typeof value === 'boolean') {
    return { ok: false, message: 'Stock must be a non-negative integer.' };
  }

  let parsed;
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) {
      return { ok: false, message: 'Stock must be a whole integer without fractional values.' };
    }
    parsed = value;
  } else if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!INTEGER_STRING_REGEX.test(trimmed)) {
      return { ok: false, message: 'Stock must be a non-negative whole integer.' };
    }
    parsed = Number(trimmed);
  } else {
    return { ok: false, message: 'Stock must be a non-negative integer.' };
  }

  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > MAX_PG_INT) {
    return {
      ok: false,
      message: `Stock must be an integer between 0 and ${MAX_PG_INT}.`,
    };
  }

  return { ok: true, value: parsed };
}

function normalizeCustomSku(rawSku, { allowParentPrefix = false } = {}) {
  if (typeof rawSku !== 'string') {
    return { ok: false, message: 'SKU must be a string.' };
  }

  const normalized = rawSku.trim().toUpperCase();
  if (normalized.length < MIN_SKU_LENGTH || normalized.length > MAX_SKU_LENGTH) {
    return {
      ok: false,
      message: `SKU must be between ${MIN_SKU_LENGTH} and ${MAX_SKU_LENGTH} characters.`,
    };
  }

  if (!SKU_FORMAT_REGEX.test(normalized)) {
    return {
      ok: false,
      message: 'SKU may only contain uppercase letters, numbers, and single internal ".", "_", or "-" separators.',
    };
  }

  if (!allowParentPrefix && normalized.startsWith(PARENT_SKU_PREFIX)) {
    return {
      ok: false,
      message: `Variant SKUs cannot start with reserved parent prefix "${PARENT_SKU_PREFIX}".`,
    };
  }

  return { ok: true, value: normalized };
}

function normalizeVariantAttributes(rawAttributes) {
  if (rawAttributes === undefined) {
    return {
      ok: true,
      attributes: {},
      combinationKey: DEFAULT_VARIANT_COMBINATION_KEY,
      keys: [],
    };
  }

  if (!isPlainObject(rawAttributes)) {
    return { ok: false, message: 'Variant attributes must be a plain JSON object.' };
  }

  const rawKeys = Object.keys(rawAttributes);
  if (rawKeys.length > ALLOWED_VARIANT_ATTRIBUTE_KEYS.length) {
    return {
      ok: false,
      message: `Too many attribute keys. Supported keys are: ${ALLOWED_VARIANT_ATTRIBUTE_KEYS.join(', ')}.`,
    };
  }

  const mapped = new Map();
  for (const rawKey of rawKeys) {
    const trimmedKey = rawKey.trim().toLowerCase();
    const canonicalKey = VARIANT_ATTRIBUTE_KEY_ALIASES[trimmedKey] || trimmedKey;

    if (!ALLOWED_VARIANT_ATTRIBUTE_KEYS.includes(canonicalKey)) {
      return {
        ok: false,
        message: `Unsupported attribute key "${rawKey}". Supported attribute keys are: ${ALLOWED_VARIANT_ATTRIBUTE_KEYS.join(', ')}.`,
      };
    }

    if (mapped.has(canonicalKey)) {
      return {
        ok: false,
        message: `Duplicate attribute key "${canonicalKey}" in variant attributes.`,
      };
    }

    const rawVal = rawAttributes[rawKey];
    if (typeof rawVal !== 'string') {
      return {
        ok: false,
        message: `Attribute value for "${canonicalKey}" must be a non-empty string.`,
      };
    }

    if (CONTROL_CHAR_REGEX.test(rawVal)) {
      return {
        ok: false,
        message: `Attribute value for "${canonicalKey}" contains invalid control characters.`,
      };
    }

    const collapsed = rawVal.trim().replace(/\s+/g, ' ');
    if (collapsed.length === 0 || collapsed.length > MAX_ATTRIBUTE_VALUE_LENGTH) {
      return {
        ok: false,
        message: `Attribute value for "${canonicalKey}" must be between 1 and ${MAX_ATTRIBUTE_VALUE_LENGTH} characters.`,
      };
    }

    mapped.set(canonicalKey, collapsed);
  }

  const sortedKeys = Array.from(mapped.keys()).sort();
  const attributes = {};
  for (const key of sortedKeys) {
    attributes[key] = mapped.get(key);
  }

  const combinationKey =
    sortedKeys.length === 0
      ? DEFAULT_VARIANT_COMBINATION_KEY
      : JSON.stringify(sortedKeys.map((k) => [k, attributes[k].toLowerCase()]));

  return {
    ok: true,
    attributes,
    combinationKey,
    keys: sortedKeys,
  };
}

function validateVariantAttributeConsistency(variants) {
  if (!Array.isArray(variants) || variants.length === 0) {
    return { ok: false, message: 'At least one variant is required.' };
  }

  const hasDefault = variants.some((v) => v.combinationKey === DEFAULT_VARIANT_COMBINATION_KEY);
  if (hasDefault && variants.length > 1) {
    return {
      ok: false,
      message: 'A product with a default (attribute-free) variant cannot also contain additional variants.',
    };
  }

  const seenCombinations = new Set();
  const expectedKeySignature = Object.keys(variants[0].attributes).sort().join('|');

  for (const variant of variants) {
    const keySig = Object.keys(variant.attributes).sort().join('|');
    if (keySig !== expectedKeySignature) {
      return {
        ok: false,
        message: 'All configurable variants of a product must define the same set of attribute keys.',
      };
    }

    if (seenCombinations.has(variant.combinationKey)) {
      return {
        ok: false,
        status: 409,
        message: 'Duplicate logical variant attribute combination detected for this product.',
      };
    }
    seenCombinations.add(variant.combinationKey);
  }

  return { ok: true };
}

function validateApprovedCategory(category) {
  if (typeof category !== 'string') {
    return { ok: false, message: `Category must be one of: ${APPROVED_CATEGORIES.join(', ')}.` };
  }
  const trimmed = category.trim();
  if (!APPROVED_CATEGORIES.includes(trimmed)) {
    return {
      ok: false,
      message: `Unsupported category "${category}". Approved categories are: ${APPROVED_CATEGORIES.join(', ')}.`,
    };
  }
  return { ok: true, value: trimmed };
}

function validateProductName(name) {
  if (typeof name !== 'string' || CONTROL_CHAR_REGEX.test(name)) {
    return { ok: false, message: 'Product name must be a valid string.' };
  }
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_NAME_LENGTH) {
    return {
      ok: false,
      message: `Product name must be between 1 and ${MAX_NAME_LENGTH} characters.`,
    };
  }
  return { ok: true, value: trimmed };
}

function validateProductDesc(desc) {
  if (desc === undefined || desc === null) {
    return { ok: true, value: null };
  }
  if (typeof desc !== 'string') {
    return { ok: false, message: 'Product description must be a string.' };
  }
  const trimmed = desc.trim();
  if (trimmed.length > MAX_DESC_LENGTH) {
    return {
      ok: false,
      message: `Product description cannot exceed ${MAX_DESC_LENGTH} characters.`,
    };
  }
  return { ok: true, value: trimmed.length === 0 ? null : trimmed };
}

function isValidImageUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_IMAGE_URL_LENGTH ||
    /\s/.test(trimmed) ||
    CONTROL_CHAR_REGEX.test(trimmed)
  ) {
    return false;
  }

  // Allow safe relative static image path (e.g. /TablewareThumbnail.jpg)
  if (trimmed.startsWith('/')) {
    return !trimmed.startsWith('//') && !trimmed.includes('..') && !/[<>"']/.test(trimmed);
  }

  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function validateImagesArray(imgs) {
  if (imgs === undefined) {
    return { ok: true, value: [] };
  }
  if (!Array.isArray(imgs)) {
    return { ok: false, message: 'Images (imgs) must be an array of valid URLs.' };
  }
  if (imgs.length > MAX_IMAGES_PER_PRODUCT) {
    return { ok: false, message: `A product cannot have more than ${MAX_IMAGES_PER_PRODUCT} images.` };
  }

  const normalized = [];
  for (const item of imgs) {
    if (!isValidImageUrl(item)) {
      return {
        ok: false,
        message: `Each image must be a valid HTTP(S) URL or safe relative path up to ${MAX_IMAGE_URL_LENGTH} characters.`,
      };
    }
    const trimmed = item.trim();
    if (isTrustedManagedCloudinaryUrl(trimmed)) {
      return {
        ok: false,
        message: 'Managed Cloudinary image URLs must be associated using imageAssetIds rather than raw imgs.',
      };
    }
    normalized.push(trimmed);
  }
  return { ok: true, value: normalized };
}

function validateImageAssetIds(imageAssetIds) {
  if (!Array.isArray(imageAssetIds)) {
    return { ok: false, message: 'imageAssetIds must be an array of image UUIDs.' };
  }
  if (imageAssetIds.length > MAX_IMAGES_PER_PRODUCT) {
    return { ok: false, message: `A product cannot have more than ${MAX_IMAGES_PER_PRODUCT} images.` };
  }

  const normalized = [];
  const seen = new Set();
  for (const rawId of imageAssetIds) {
    if (!isValidUuid(rawId)) {
      return { ok: false, message: `Invalid image asset UUID "${String(rawId)}".` };
    }
    const id = rawId.toLowerCase();
    if (seen.has(id)) {
      return { ok: false, message: `Duplicate image asset UUID "${id}" is not allowed in the same gallery.` };
    }
    seen.add(id);
    normalized.push(id);
  }

  return { ok: true, value: normalized };
}

function validateProductImageUpdateFields(body, existingProduct) {
  if (body.imgs !== undefined && body.imageAssetIds !== undefined) {
    return {
      ok: false,
      status: 400,
      message: 'Ambiguous request: do not provide both imgs and imageAssetIds in the same request.',
    };
  }

  let retainLegacyImgs;
  if (body.retainLegacyImgs !== undefined) {
    const retainRes = validateBooleanField(body.retainLegacyImgs, 'retainLegacyImgs');
    if (!retainRes.ok) {
      return { ok: false, status: 400, message: retainRes.message };
    }
    if (body.imageAssetIds === undefined) {
      return {
        ok: false,
        status: 400,
        message: 'retainLegacyImgs can only be used together with imageAssetIds.',
      };
    }
    retainLegacyImgs = retainRes.value;
  }

  if (body.imgs !== undefined) {
    if (existingProduct && existingProduct.imageMode === IMAGE_MODES.MANAGED) {
      return {
        ok: false,
        status: 409,
        message: 'This product uses managed Cloudinary images. Use imageAssetIds to add, reorder, replace, or remove images.',
      };
    }
    const imgsRes = validateImagesArray(body.imgs);
    if (!imgsRes.ok) {
      return { ok: false, status: 400, message: imgsRes.message };
    }
    return { ok: true, imgs: imgsRes.value };
  }

  if (body.imageAssetIds !== undefined) {
    const assetRes = validateImageAssetIds(body.imageAssetIds);
    if (!assetRes.ok) {
      return { ok: false, status: 400, message: assetRes.message };
    }
    return { ok: true, imageAssetIds: assetRes.value, retainLegacyImgs };
  }

  return { ok: true };
}

function validateFacetValue(val, { allowNullDelete = false } = {}) {
  if (val === null) {
    return allowNullDelete;
  }
  if (typeof val === 'string') {
    return !CONTROL_CHAR_REGEX.test(val) && val.trim().length <= MAX_FACET_VALUE_LENGTH;
  }
  if (typeof val === 'number') {
    return Number.isFinite(val);
  }
  if (typeof val === 'boolean') {
    return true;
  }
  if (Array.isArray(val)) {
    if (val.length > 20) return false;
    return val.every((entry) => {
      if (typeof entry === 'string') {
        return !CONTROL_CHAR_REGEX.test(entry) && entry.trim().length > 0 && entry.trim().length <= 100;
      }
      if (isPlainObject(entry)) {
        const keys = Object.keys(entry);
        return (
          keys.length > 0 &&
          keys.length <= 4 &&
          keys.every((k) => typeof entry[k] === 'string' && !CONTROL_CHAR_REGEX.test(entry[k]) && entry[k].length <= 100)
        );
      }
      return false;
    });
  }
  return false;
}

function validateFacetsObject(facets, { allowNullDelete = false } = {}) {
  if (facets === undefined) {
    return { ok: true, value: {} };
  }
  if (!isPlainObject(facets)) {
    return { ok: false, message: 'Facets must be a plain JSON object.' };
  }

  const keys = Object.keys(facets);
  if (keys.length > MAX_FACET_KEYS) {
    return { ok: false, message: `Facets cannot contain more than ${MAX_FACET_KEYS} keys.` };
  }

  const cleaned = {};
  for (const rawKey of keys) {
    const key = rawKey.trim();
    if (key.length === 0 || key.length > MAX_FACET_KEY_LENGTH || CONTROL_CHAR_REGEX.test(key)) {
      return { ok: false, message: `Invalid facet key "${rawKey}".` };
    }
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      return { ok: false, message: `Disallowed facet key "${rawKey}".` };
    }

    const val = facets[rawKey];
    if (!validateFacetValue(val, { allowNullDelete })) {
      return { ok: false, message: `Invalid facet value for "${key}".` };
    }

    cleaned[key] = typeof val === 'string' ? val.trim() : val;
  }

  return { ok: true, value: cleaned };
}

function validateBooleanField(value, fieldName) {
  if (typeof value !== 'boolean') {
    return { ok: false, message: `${fieldName} must be a boolean.` };
  }
  return { ok: true, value };
}

function validatePublishEligibility(product, nextState = {}) {
  const targetStatus = nextState.status !== undefined ? nextState.status : product.status;
  const targetStock = nextState.pStock !== undefined ? nextState.pStock : product.pStock;
  const targetIsPre = nextState.isPre !== undefined ? nextState.isPre : product.isPre;
  const explicitStatus = nextState.explicitStatus;

  if (!PRODUCT_STATUSES.includes(targetStatus)) {
    return { ok: false, status: 400, message: `Invalid status "${targetStatus}".` };
  }

  if (product.inventoryMode === INVENTORY_MODES.VARIANT) {
    if (targetStatus === 'DRAFT') {
      return { ok: true };
    }

    const requiresStorefrontRollout =
      product.status === 'DRAFT' || explicitStatus === 'ACTIVE';
    const storefrontEnabled =
      nextState.variantStorefrontEnabled !== undefined
        ? Boolean(nextState.variantStorefrontEnabled)
        : isVariantStorefrontEnabled();
    if (requiresStorefrontRollout && !storefrontEnabled) {
      return {
        ok: false,
        status: 409,
        message: 'Product publishing is currently disabled because VARIANT_STOREFRONT_ENABLED is off.',
      };
    }

    if (product.status === 'DRAFT' && targetStatus === 'OUT_OF_STOCK') {
      return {
        ok: false,
        status: 409,
        message: 'Cannot publish a draft directly as Out of Stock. Ensure at least one enabled variant has available inventory and publish as Active.',
      };
    }

    const targetName = nextState.name !== undefined ? nextState.name : product.name;
    const nameRes = validateProductName(targetName);
    if (!nameRes.ok) {
      return { ok: false, status: 400, message: nameRes.message };
    }

    const targetCategory = nextState.category !== undefined ? nextState.category : product.category;
    const catRes = validateApprovedCategory(targetCategory);
    if (!catRes.ok) {
      return { ok: false, status: 400, message: catRes.message };
    }

    const targetDesc = nextState.desc !== undefined ? nextState.desc : product.desc;
    if (typeof targetDesc !== 'string' || targetDesc.trim().length === 0) {
      return {
        ok: false,
        status: 400,
        message: 'A non-empty product description is required for published products. Add a description or unpublish to Draft first.',
      };
    }
    if (targetDesc.trim().length > MAX_DESC_LENGTH) {
      return {
        ok: false,
        status: 400,
        message: `Product description cannot exceed ${MAX_DESC_LENGTH} characters.`,
      };
    }

    const targetImageMode = nextState.imageMode !== undefined ? nextState.imageMode : product.imageMode;
    const targetImgs = nextState.imgs !== undefined ? nextState.imgs : product.imgs;
    const hasValidImgs = Array.isArray(targetImgs) && targetImgs.some((url) => isValidImageUrl(url));

    if (targetImageMode === IMAGE_MODES.MANAGED) {
      const attachedImages =
        nextState.attachedImages !== undefined ? nextState.attachedImages : product.images;
      const attachedCount =
        nextState.attachedImageCount !== undefined
          ? nextState.attachedImageCount
          : Array.isArray(attachedImages)
            ? attachedImages.length
            : 0;
      const attachedUrlsConsistent = Array.isArray(attachedImages)
        ? attachedImages.every(
            (img) =>
              img &&
              typeof img.secureUrl === 'string' &&
              Array.isArray(targetImgs) &&
              targetImgs.includes(img.secureUrl)
          )
        : true;
      if (attachedCount < 1 || !hasValidImgs || !attachedUrlsConsistent) {
        return {
          ok: false,
          status: 400,
          message: 'At least one saved product photograph is required for published products. Upload and save an image or unpublish to Draft first.',
        };
      }
    } else if (!hasValidImgs) {
      return {
        ok: false,
        status: 400,
        message: 'At least one valid product photograph is required for published products. Add an image or unpublish to Draft first.',
      };
    }

    const variants = Array.isArray(nextState.variants)
      ? nextState.variants
      : Array.isArray(product.variants)
        ? product.variants
        : [];
    if (variants.length === 0) {
      return {
        ok: false,
        status: 400,
        message: 'At least one valid variant is required for published products.',
      };
    }

    for (const v of variants) {
      const pRes = validatePrice(v.price, { allowZero: false });
      if (!pRes.ok) {
        return { ok: false, status: 400, message: `All variants must have valid pricing: ${pRes.message}` };
      }
      if (typeof v.sku !== 'string' || !v.sku.trim()) {
        return { ok: false, status: 400, message: 'All variants must have a valid SKU before publishing.' };
      }
    }

    const enabledVariants = variants.filter((v) => v.isActive !== false);
    const enabledPhysicalStock = enabledVariants.reduce(
      (sum, v) => sum + Number(v.stock || 0),
      0
    );
    const heldMap =
      nextState.heldQtyByVariantId instanceof Map ? nextState.heldQtyByVariantId : new Map();
    const hasPositiveAvailable = enabledVariants.some((v) => {
      const held = v.id ? heldMap.get(v.id) || 0 : 0;
      return Number(v.stock || 0) - held > 0;
    });

    if (explicitStatus === 'ACTIVE') {
      if (product.status === 'DRAFT' && !hasPositiveAvailable) {
        return {
          ok: false,
          status: 400,
          message: 'Cannot publish product: at least one enabled variant must have positive available inventory.',
        };
      }
      if (enabledPhysicalStock <= 0) {
        return {
          ok: false,
          status: 409,
          message: 'Cannot set product status to Active while all enabled variants have zero physical stock.',
        };
      }
    }

    if (explicitStatus === 'OUT_OF_STOCK' && enabledPhysicalStock > 0) {
      return {
        ok: false,
        status: 409,
        message: 'Cannot set product status to Out of Stock while enabled variants have physical stock.',
      };
    }

    return { ok: true };
  }

  // Legacy publishing gate (BR-CAT-02)
  if (targetStatus === 'ACTIVE' && Number(targetStock) === 0 && !targetIsPre) {
    return {
      ok: false,
      status: 400,
      message: 'Cannot activate an item with 0 stock unless it is a Pre-order.',
    };
  }

  if (explicitStatus === 'OUT_OF_STOCK' && Number(targetStock) > 0 && !targetIsPre) {
    return {
      ok: false,
      status: 409,
      message: 'Cannot set product status to Out of Stock while stock is greater than zero.',
    };
  }

  return { ok: true };
}

function validateCreateProductPayload(rawBody) {
  if (!isPlainObject(rawBody)) {
    return { ok: false, status: 400, message: 'Request body must be a JSON object.' };
  }

  const disallowed = findDisallowedFields(rawBody, CREATE_PRODUCT_ALLOWED_FIELDS);
  if (disallowed.length > 0) {
    return {
      ok: false,
      status: 400,
      message: `Unsupported or protected fields are not allowed: ${disallowed.join(', ')}.`,
    };
  }

  const body = pickAllowlistedFields(rawBody, CREATE_PRODUCT_ALLOWED_FIELDS);

  const nameRes = validateProductName(body.name);
  if (!nameRes.ok) return { ok: false, status: 400, message: nameRes.message };

  const descRes = validateProductDesc(body.desc);
  if (!descRes.ok) return { ok: false, status: 400, message: descRes.message };

  const catRes = validateApprovedCategory(body.category);
  if (!catRes.ok) return { ok: false, status: 400, message: catRes.message };

  if (body.status !== undefined) {
    if (typeof body.status !== 'string' || !PRODUCT_STATUSES.includes(body.status)) {
      return { ok: false, status: 400, message: `Invalid product status "${body.status}".` };
    }
    if (body.status !== 'DRAFT') {
      return {
        ok: false,
        status: 409,
        message: 'Newly created variant-managed products must remain in DRAFT status during Phase 1.',
      };
    }
  }

  if (body.isPre !== undefined) {
    const preRes = validateBooleanField(body.isPre, 'isPre');
    if (!preRes.ok) return { ok: false, status: 400, message: preRes.message };
    if (preRes.value === true) {
      return {
        ok: false,
        status: 400,
        message: 'Pre-orders are not supported for newly managed products.',
      };
    }
  }

  let isFinalSale = false;
  if (body.isFinalSale !== undefined) {
    const finalSaleRes = validateBooleanField(body.isFinalSale, 'isFinalSale');
    if (!finalSaleRes.ok) return { ok: false, status: 400, message: finalSaleRes.message };
    isFinalSale = finalSaleRes.value;
  }

  if (body.imgs !== undefined && body.imageAssetIds !== undefined) {
    return {
      ok: false,
      status: 400,
      message: 'Ambiguous request: do not provide both imgs and imageAssetIds in the same request.',
    };
  }

  const imgsRes = validateImagesArray(body.imgs);
  if (!imgsRes.ok) return { ok: false, status: 400, message: imgsRes.message };

  let imageAssetIds;
  if (body.imageAssetIds !== undefined) {
    const assetRes = validateImageAssetIds(body.imageAssetIds);
    if (!assetRes.ok) return { ok: false, status: 400, message: assetRes.message };
    imageAssetIds = assetRes.value;
  }

  const facetsRes = validateFacetsObject(body.facets);
  if (!facetsRes.ok) return { ok: false, status: 400, message: facetsRes.message };

  const hasVariantsArray = body.variants !== undefined;
  const hasTopLevelCommerceFields =
    body.price !== undefined || body.stock !== undefined || body.sku !== undefined;

  if (hasVariantsArray && hasTopLevelCommerceFields) {
    return {
      ok: false,
      status: 400,
      message: 'Ambiguous request: do not provide top-level price, stock, or sku alongside a variants array.',
    };
  }

  let normalizedVariants = [];

  if (hasVariantsArray) {
    if (!Array.isArray(body.variants) || body.variants.length === 0) {
      return {
        ok: false,
        status: 400,
        message: 'variants must be a non-empty array with at least one variant.',
      };
    }
    if (body.variants.length > MAX_VARIANTS_PER_PRODUCT) {
      return {
        ok: false,
        status: 400,
        message: `A product cannot exceed ${MAX_VARIANTS_PER_PRODUCT} variants.`,
      };
    }

    const customSkusInPayload = new Set();
    for (let i = 0; i < body.variants.length; i += 1) {
      const rawVar = body.variants[i];
      if (!isPlainObject(rawVar)) {
        return { ok: false, status: 400, message: `Variant at index ${i} must be an object.` };
      }

      const varDisallowed = findDisallowedFields(rawVar, CREATE_VARIANT_ALLOWED_FIELDS);
      if (varDisallowed.length > 0) {
        return {
          ok: false,
          status: 400,
          message: `Variant at index ${i} contains unsupported or protected fields: ${varDisallowed.join(', ')}.`,
        };
      }

      const v = pickAllowlistedFields(rawVar, CREATE_VARIANT_ALLOWED_FIELDS);
      const attrRes = normalizeVariantAttributes(v.attributes);
      if (!attrRes.ok) return { ok: false, status: 400, message: `Variant at index ${i}: ${attrRes.message}` };

      const priceRes = validatePrice(v.price, { allowZero: false });
      if (!priceRes.ok) return { ok: false, status: 400, message: `Variant at index ${i}: ${priceRes.message}` };

      const stockRes = validateStock(v.stock);
      if (!stockRes.ok) return { ok: false, status: 400, message: `Variant at index ${i}: ${stockRes.message}` };

      let isActive = true;
      if (v.isActive !== undefined) {
        const activeRes = validateBooleanField(v.isActive, 'isActive');
        if (!activeRes.ok) return { ok: false, status: 400, message: `Variant at index ${i}: ${activeRes.message}` };
        isActive = activeRes.value;
      }

      let customSku = null;
      if (v.sku !== undefined && v.sku !== null && v.sku !== '') {
        const skuRes = normalizeCustomSku(v.sku);
        if (!skuRes.ok) return { ok: false, status: 400, message: `Variant at index ${i}: ${skuRes.message}` };
        if (customSkusInPayload.has(skuRes.value)) {
          return {
            ok: false,
            status: 409,
            message: `Duplicate SKU "${skuRes.value}" within the same request.`,
          };
        }
        customSkusInPayload.add(skuRes.value);
        customSku = skuRes.value;
      }

      normalizedVariants.push({
        attributes: attrRes.attributes,
        combinationKey: attrRes.combinationKey,
        price: priceRes.value,
        stock: stockRes.value,
        isActive,
        customSku,
      });
    }

    const consistency = validateVariantAttributeConsistency(normalizedVariants);
    if (!consistency.ok) {
      return { ok: false, status: consistency.status || 400, message: consistency.message };
    }
  } else {
    // Simple product -> automatic 1 default variant
    if (body.price === undefined || body.stock === undefined) {
      return {
        ok: false,
        status: 400,
        message: 'Simple product creation requires both selling price and stock (or a variants array).',
      };
    }

    const priceRes = validatePrice(body.price, { allowZero: false });
    if (!priceRes.ok) return { ok: false, status: 400, message: priceRes.message };

    const stockRes = validateStock(body.stock);
    if (!stockRes.ok) return { ok: false, status: 400, message: stockRes.message };

    let customSku = null;
    if (body.sku !== undefined && body.sku !== null && body.sku !== '') {
      const skuRes = normalizeCustomSku(body.sku);
      if (!skuRes.ok) return { ok: false, status: 400, message: skuRes.message };
      customSku = skuRes.value;
    }

    normalizedVariants = [
      {
        attributes: {},
        combinationKey: DEFAULT_VARIANT_COMBINATION_KEY,
        price: priceRes.value,
        stock: stockRes.value,
        isActive: true,
        customSku,
      },
    ];
  }

  return {
    ok: true,
    value: {
      name: nameRes.value,
      desc: descRes.value,
      category: catRes.value,
      status: 'DRAFT',
      isPre: false,
      isFinalSale,
      imgs: imgsRes.value,
      imageAssetIds,
      facets: facetsRes.value,
      variants: normalizedVariants,
    },
  };
}

function validateUpdateVariantManagedProductPayload(rawBody, existingProduct) {
  if (!isPlainObject(rawBody)) {
    return { ok: false, status: 400, message: 'Request body must be a JSON object.' };
  }

  const disallowed = findDisallowedFields(rawBody, UPDATE_VARIANT_MANAGED_ALLOWED_FIELDS);
  if (disallowed.length > 0) {
    return {
      ok: false,
      status: 400,
      message: `Unsupported or protected fields cannot be modified directly: ${disallowed.join(', ')}.`,
    };
  }

  const body = pickAllowlistedFields(rawBody, UPDATE_VARIANT_MANAGED_ALLOWED_FIELDS);
  const parentUpdates = {};

  if (body.name !== undefined) {
    const nameRes = validateProductName(body.name);
    if (!nameRes.ok) return { ok: false, status: 400, message: nameRes.message };
    parentUpdates.name = nameRes.value;
  }

  if (body.desc !== undefined) {
    const descRes = validateProductDesc(body.desc);
    if (!descRes.ok) return { ok: false, status: 400, message: descRes.message };
    parentUpdates.desc = descRes.value;
  }

  if (body.category !== undefined) {
    const catRes = validateApprovedCategory(body.category);
    if (!catRes.ok) return { ok: false, status: 400, message: catRes.message };
    parentUpdates.category = catRes.value;
  }

  const imgUpdateRes = validateProductImageUpdateFields(body, existingProduct);
  if (!imgUpdateRes.ok) {
    return { ok: false, status: imgUpdateRes.status, message: imgUpdateRes.message };
  }
  if (imgUpdateRes.imgs !== undefined) {
    parentUpdates.imgs = imgUpdateRes.imgs;
  }
  if (imgUpdateRes.imageAssetIds !== undefined) {
    parentUpdates.imageAssetIds = imgUpdateRes.imageAssetIds;
    parentUpdates.retainLegacyImgs = imgUpdateRes.retainLegacyImgs;
  }

  if (body.facets !== undefined) {
    const facetsRes = validateFacetsObject(body.facets, { allowNullDelete: true });
    if (!facetsRes.ok) return { ok: false, status: 400, message: facetsRes.message };
    parentUpdates.facetsPatch = facetsRes.value;
  }

  if (body.isFinalSale !== undefined) {
    const finalSaleRes = validateBooleanField(body.isFinalSale, 'isFinalSale');
    if (!finalSaleRes.ok) return { ok: false, status: 400, message: finalSaleRes.message };
    parentUpdates.isFinalSale = finalSaleRes.value;
  }

  if (body.isPre !== undefined) {
    const preRes = validateBooleanField(body.isPre, 'isPre');
    if (!preRes.ok) return { ok: false, status: 400, message: preRes.message };
    if (preRes.value === true) {
      return { ok: false, status: 400, message: 'Pre-orders are disabled for variant-managed products.' };
    }
    parentUpdates.isPre = false;
  }

  if (body.status !== undefined) {
    if (typeof body.status !== 'string' || !PRODUCT_STATUSES.includes(body.status)) {
      return { ok: false, status: 400, message: `Invalid product status "${body.status}".` };
    }
    parentUpdates.status = body.status;
  }

  let expectedUpdatedAt = null;
  if (body.expectedUpdatedAt !== undefined) {
    if (typeof body.expectedUpdatedAt !== 'string' || Number.isNaN(Date.parse(body.expectedUpdatedAt))) {
      return { ok: false, status: 400, message: 'expectedUpdatedAt must be a valid ISO timestamp.' };
    }
    expectedUpdatedAt = body.expectedUpdatedAt;
  }

  let removeVariantIds = [];
  if (body.removeVariantIds !== undefined) {
    if (!Array.isArray(body.removeVariantIds)) {
      return { ok: false, status: 400, message: 'removeVariantIds must be an array of variant UUIDs.' };
    }
    const seenRemove = new Set();
    for (const rid of body.removeVariantIds) {
      if (!isValidUuid(rid)) {
        return { ok: false, status: 400, message: `Invalid variant UUID in removeVariantIds: "${rid}".` };
      }
      if (!seenRemove.has(rid)) {
        seenRemove.add(rid);
        removeVariantIds.push(rid);
      }
    }
  }

  const variantUpdates = [];
  const variantAdditions = [];

  if (body.variants !== undefined) {
    if (!Array.isArray(body.variants)) {
      return { ok: false, status: 400, message: 'variants must be an array.' };
    }
    if (body.variants.length > MAX_VARIANTS_PER_PRODUCT) {
      return {
        ok: false,
        status: 400,
        message: `Cannot submit more than ${MAX_VARIANTS_PER_PRODUCT} variants in one request.`,
      };
    }

    const seenUpdateIds = new Set();
    for (let i = 0; i < body.variants.length; i += 1) {
      const rawVar = body.variants[i];
      if (!isPlainObject(rawVar)) {
        return { ok: false, status: 400, message: `Variant at index ${i} must be an object.` };
      }

      const varDisallowed = findDisallowedFields(rawVar, UPDATE_VARIANT_ITEM_ALLOWED_FIELDS);
      if (varDisallowed.length > 0) {
        return {
          ok: false,
          status: 400,
          message: `Variant at index ${i} contains unsupported or protected fields: ${varDisallowed.join(', ')}.`,
        };
      }

      const v = pickAllowlistedFields(rawVar, UPDATE_VARIANT_ITEM_ALLOWED_FIELDS);

      if (v.id !== undefined) {
        if (!isValidUuid(v.id)) {
          return { ok: false, status: 400, message: `Variant at index ${i} has an invalid UUID id.` };
        }
        if (seenUpdateIds.has(v.id)) {
          return { ok: false, status: 400, message: `Duplicate variant id "${v.id}" in update payload.` };
        }
        if (removeVariantIds.includes(v.id)) {
          return {
            ok: false,
            status: 400,
            message: `Variant "${v.id}" cannot be updated and removed in the same request.`,
          };
        }
        seenUpdateIds.add(v.id);

        const patch = { id: v.id };
        if (v.attributes !== undefined) {
          const attrRes = normalizeVariantAttributes(v.attributes);
          if (!attrRes.ok) return { ok: false, status: 400, message: `Variant "${v.id}": ${attrRes.message}` };
          patch.attributes = attrRes.attributes;
          patch.combinationKey = attrRes.combinationKey;
        }
        if (v.price !== undefined) {
          const priceRes = validatePrice(v.price, { allowZero: false });
          if (!priceRes.ok) return { ok: false, status: 400, message: `Variant "${v.id}": ${priceRes.message}` };
          patch.price = priceRes.value;
        }
        if (v.stock !== undefined) {
          const stockRes = validateStock(v.stock);
          if (!stockRes.ok) return { ok: false, status: 400, message: `Variant "${v.id}": ${stockRes.message}` };
          patch.stock = stockRes.value;
        }
        if (v.isActive !== undefined) {
          const activeRes = validateBooleanField(v.isActive, 'isActive');
          if (!activeRes.ok) return { ok: false, status: 400, message: `Variant "${v.id}": ${activeRes.message}` };
          patch.isActive = activeRes.value;
        }
        if (v.sku !== undefined) {
          const skuRes = normalizeCustomSku(v.sku);
          if (!skuRes.ok) return { ok: false, status: 400, message: `Variant "${v.id}": ${skuRes.message}` };
          patch.sku = skuRes.value;
        }
        variantUpdates.push(patch);
      } else {
        // New variant addition
        const attrRes = normalizeVariantAttributes(v.attributes);
        if (!attrRes.ok) return { ok: false, status: 400, message: `New variant at index ${i}: ${attrRes.message}` };

        const priceRes = validatePrice(v.price, { allowZero: false });
        if (!priceRes.ok) return { ok: false, status: 400, message: `New variant at index ${i}: ${priceRes.message}` };

        const stockRes = validateStock(v.stock);
        if (!stockRes.ok) return { ok: false, status: 400, message: `New variant at index ${i}: ${stockRes.message}` };

        let isActive = true;
        if (v.isActive !== undefined) {
          const activeRes = validateBooleanField(v.isActive, 'isActive');
          if (!activeRes.ok) return { ok: false, status: 400, message: `New variant at index ${i}: ${activeRes.message}` };
          isActive = activeRes.value;
        }

        let customSku = null;
        if (v.sku !== undefined && v.sku !== null && v.sku !== '') {
          const skuRes = normalizeCustomSku(v.sku);
          if (!skuRes.ok) return { ok: false, status: 400, message: `New variant at index ${i}: ${skuRes.message}` };
          customSku = skuRes.value;
        }

        variantAdditions.push({
          attributes: attrRes.attributes,
          combinationKey: attrRes.combinationKey,
          price: priceRes.value,
          stock: stockRes.value,
          isActive,
          customSku,
        });
      }
    }
  }

  return {
    ok: true,
    value: {
      parentUpdates,
      variantUpdates,
      variantAdditions,
      removeVariantIds,
      expectedUpdatedAt,
    },
  };
}

function validateUpdateLegacyProductPayload(rawBody, existingProduct) {
  if (!isPlainObject(rawBody)) {
    return { ok: false, status: 400, message: 'Request body must be a JSON object.' };
  }

  const disallowed = findDisallowedFields(rawBody, UPDATE_LEGACY_ALLOWED_FIELDS);
  if (disallowed.length > 0) {
    return {
      ok: false,
      status: 400,
      message: `Unsupported or protected fields cannot be modified directly: ${disallowed.join(', ')}.`,
    };
  }

  const body = pickAllowlistedFields(rawBody, UPDATE_LEGACY_ALLOWED_FIELDS);
  const updates = {};

  if (body.name !== undefined) {
    const nameRes = validateProductName(body.name);
    if (!nameRes.ok) return { ok: false, status: 400, message: nameRes.message };
    updates.name = nameRes.value;
  }

  if (body.desc !== undefined) {
    const descRes = validateProductDesc(body.desc);
    if (!descRes.ok) return { ok: false, status: 400, message: descRes.message };
    updates.desc = descRes.value;
  }

  if (body.category !== undefined) {
    // Allow legacy category if unchanged; otherwise enforce approved categories
    if (typeof body.category !== 'string') {
      return { ok: false, status: 400, message: 'Category must be a string.' };
    }
    const trimmedCategory = body.category.trim();
    if (trimmedCategory !== existingProduct.category) {
      const catRes = validateApprovedCategory(trimmedCategory);
      if (!catRes.ok) return { ok: false, status: 400, message: catRes.message };
      updates.category = catRes.value;
    }
  }

  if (body.sku !== undefined) {
    const skuRes = normalizeCustomSku(body.sku, { allowParentPrefix: false });
    if (!skuRes.ok) return { ok: false, status: 400, message: skuRes.message };
    updates.sku = skuRes.value;
  }

  if (body.price !== undefined) {
    const priceRes = validatePrice(body.price, { allowZero: false });
    if (!priceRes.ok) return { ok: false, status: 400, message: priceRes.message };
    updates.price = priceRes.value;
  }

  if (body.pStock !== undefined) {
    const stockRes = validateStock(body.pStock);
    if (!stockRes.ok) return { ok: false, status: 400, message: stockRes.message };
    updates.pStock = stockRes.value;
  }

  if (body.isPre !== undefined) {
    const preRes = validateBooleanField(body.isPre, 'isPre');
    if (!preRes.ok) return { ok: false, status: 400, message: preRes.message };
    // Preserve already-true pre-order flag on historical legacy products, prevent enabling new ones
    if (preRes.value === true && existingProduct.isPre !== true) {
      return {
        ok: false,
        status: 400,
        message: 'Pre-orders cannot be newly enabled for initial launch.',
      };
    }
    updates.isPre = preRes.value;
  }

  if (body.isFinalSale !== undefined) {
    const finalSaleRes = validateBooleanField(body.isFinalSale, 'isFinalSale');
    if (!finalSaleRes.ok) return { ok: false, status: 400, message: finalSaleRes.message };
    updates.isFinalSale = finalSaleRes.value;
  }

  const imgUpdateRes = validateProductImageUpdateFields(body, existingProduct);
  if (!imgUpdateRes.ok) {
    return { ok: false, status: imgUpdateRes.status, message: imgUpdateRes.message };
  }
  if (imgUpdateRes.imgs !== undefined) {
    updates.imgs = imgUpdateRes.imgs;
  }
  if (imgUpdateRes.imageAssetIds !== undefined) {
    updates.imageAssetIds = imgUpdateRes.imageAssetIds;
    updates.retainLegacyImgs = imgUpdateRes.retainLegacyImgs;
  }

  if (body.facets !== undefined) {
    const facetsRes = validateFacetsObject(body.facets, { allowNullDelete: true });
    if (!facetsRes.ok) return { ok: false, status: 400, message: facetsRes.message };
    updates.facetsPatch = facetsRes.value;
  }

  if (body.status !== undefined) {
    if (typeof body.status !== 'string' || !PRODUCT_STATUSES.includes(body.status)) {
      return { ok: false, status: 400, message: `Invalid product status "${body.status}".` };
    }
    updates.status = body.status;
  }

  let expectedUpdatedAt = null;
  if (body.expectedUpdatedAt !== undefined) {
    if (typeof body.expectedUpdatedAt !== 'string' || Number.isNaN(Date.parse(body.expectedUpdatedAt))) {
      return { ok: false, status: 400, message: 'expectedUpdatedAt must be a valid ISO timestamp.' };
    }
    expectedUpdatedAt = body.expectedUpdatedAt;
  }

  const pubCheck = validatePublishEligibility(existingProduct, {
    status: updates.status,
    explicitStatus: updates.status,
    pStock: updates.pStock,
    isPre: updates.isPre,
  });
  if (!pubCheck.ok) {
    return { ok: false, status: pubCheck.status, message: pubCheck.message };
  }

  return {
    ok: true,
    value: {
      updates,
      expectedUpdatedAt,
    },
  };
}

module.exports = {
  CREATE_PRODUCT_ALLOWED_FIELDS,
  CREATE_VARIANT_ALLOWED_FIELDS,
  UPDATE_VARIANT_MANAGED_ALLOWED_FIELDS,
  UPDATE_VARIANT_ITEM_ALLOWED_FIELDS,
  UPDATE_LEGACY_ALLOWED_FIELDS,
  isValidUuid,
  isPlainObject,
  findDisallowedFields,
  pickAllowlistedFields,
  validatePrice,
  priceStringToPaise,
  comparePriceStrings,
  validateStock,
  normalizeCustomSku,
  normalizeVariantAttributes,
  validateVariantAttributeConsistency,
  validateApprovedCategory,
  validateProductName,
  validateProductDesc,
  isValidImageUrl,
  validateImagesArray,
  validateImageAssetIds,
  validateFacetsObject,
  validatePublishEligibility,
  validateCreateProductPayload,
  validateUpdateVariantManagedProductPayload,
  validateUpdateLegacyProductPayload,
};
