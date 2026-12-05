/**
 * Pure domain helpers for Phase 3A Seller Inventory presentation, filtering,
 * derived variant metrics, and safe legacy update payloads.
 */

export const APPROVED_CATEGORIES = Object.freeze([
  'Tableware',
  'Bags & Pouches',
  'Beddings',
]);

export const PRODUCT_STATUS_LABELS = Object.freeze({
  DRAFT: 'Draft',
  ACTIVE: 'Active',
  OUT_OF_STOCK: 'Out of Stock',
});

/**
 * Parses a decimal money string or number into integer paise without floating-point drift.
 * Returns null when input is missing or non-numeric.
 */
export function parsePriceToPaise(value) {
  if (value === undefined || value === null || value === '') return null;
  const raw = typeof value === 'number' ? (Number.isFinite(value) ? String(value) : '') : String(value).trim();
  if (!/^\d+(?:\.\d+)?$/.test(raw)) return null;

  const [wholePart, fracPart = ''] = raw.split('.');
  const paddedFrac = fracPart.slice(0, 2).padEnd(2, '0');
  const whole = Number(wholePart);
  const frac = Number(paddedFrac);
  if (!Number.isSafeInteger(whole) || !Number.isSafeInteger(frac)) return null;
  return whole * 100 + frac;
}

/**
 * Formats integer paise (or decimal string/number) into consistent Indian Rupee currency.
 * Preserves non-zero paise decimals (e.g., ₹1,499.50) while formatting whole rupees cleanly (₹1,499).
 */
export function formatInrPrice(value) {
  const paise = typeof value === 'number' && Number.isInteger(value) ? value : parsePriceToPaise(value);
  if (paise === null) {
    const fallback = Number(value || 0);
    return `₹${(Number.isFinite(fallback) ? fallback : 0).toLocaleString('en-IN')}`;
  }

  const hasFractionalPaise = paise % 100 !== 0;
  const rupees = paise / 100;
  return `₹${rupees.toLocaleString('en-IN', {
    minimumFractionDigits: hasFractionalPaise ? 2 : 0,
    maximumFractionDigits: 2,
  })}`;
}

/**
 * Formats a variant's attributes into a human-readable label.
 * Simple attribute-free variants display "Default Variant".
 */
export function formatVariantLabel(variant) {
  const attrs = variant?.attributes;
  if (!attrs || typeof attrs !== 'object' || Array.isArray(attrs)) {
    return 'Default Variant';
  }
  const entries = Object.entries(attrs).filter(([, val]) => val !== undefined && val !== null && String(val).trim() !== '');
  if (entries.length === 0) {
    return 'Default Variant';
  }
  return entries
    .map(([key, val]) => {
      const label = key.charAt(0).toUpperCase() + key.slice(1);
      return `${label}: ${val}`;
    })
    .join(' · ');
}

/**
 * Extracts the product cover URL (first non-empty item in ordered imgs array).
 */
export function getProductCoverUrl(product) {
  if (!product || !Array.isArray(product.imgs)) return '';
  for (const img of product.imgs) {
    if (typeof img === 'string' && img.trim().length > 0) {
      return img.trim();
    }
  }
  return '';
}

/**
 * Computes price range and available stock metrics aligned with backend
 * `computeDerivedParentMetrics()` semantics:
 * - LEGACY: uses product.price and product.pStock directly.
 * - VARIANT: sums stock only across enabled (`isActive !== false`) variants,
 *   and derives min/max price across enabled variants (or all variants if none are enabled).
 */
export function getVariantDisplayMetrics(product) {
  const isVariantManaged = product?.inventoryMode === 'VARIANT';

  if (!isVariantManaged) {
    const legacyStock = Number(product?.pStock ?? 0);
    const physicalStock = Number.isFinite(legacyStock) ? Math.max(0, legacyStock) : 0;
    const reservedStock = Number.isFinite(Number(product?.reservedStock))
      ? Math.max(0, Number(product.reservedStock))
      : 0;
    const availableStock = Number.isFinite(Number(product?.availableStock))
      ? Math.max(0, Number(product.availableStock))
      : Math.max(0, physicalStock - reservedStock);
    const pricePaise = parsePriceToPaise(product?.price);
    return {
      isVariantManaged: false,
      physicalStock,
      reservedStock,
      availableStock,
      hasEnabledVariants: true,
      enabledVariantCount: 0,
      disabledVariantCount: 0,
      totalVariantCount: 0,
      isDefaultVariantOnly: false,
      priceText: formatInrPrice(pricePaise ?? product?.price ?? 0),
      minPricePaise: pricePaise,
      maxPricePaise: pricePaise,
    };
  }

  const variants = Array.isArray(product?.variants) ? product.variants : [];
  if (variants.length === 0) {
    const fallbackPaise = parsePriceToPaise(product?.price);
    return {
      isVariantManaged: true,
      physicalStock: 0,
      reservedStock: 0,
      availableStock: 0,
      hasEnabledVariants: false,
      enabledVariantCount: 0,
      disabledVariantCount: 0,
      totalVariantCount: 0,
      isDefaultVariantOnly: false,
      priceText: formatInrPrice(fallbackPaise ?? product?.price ?? 0),
      minPricePaise: fallbackPaise,
      maxPricePaise: fallbackPaise,
    };
  }

  const enabledVariants = variants.filter((v) => v.isActive !== false);
  const disabledVariants = variants.filter((v) => v.isActive === false);
  const pricePool = enabledVariants.length > 0 ? enabledVariants : variants;

  let minPaise = null;
  let maxPaise = null;
  for (const variant of pricePool) {
    const p = parsePriceToPaise(variant.price);
    if (p === null) continue;
    if (minPaise === null || p < minPaise) minPaise = p;
    if (maxPaise === null || p > maxPaise) maxPaise = p;
  }

  let physicalStock = 0;
  let reservedStock = 0;
  let availableStock = 0;
  for (const variant of enabledVariants) {
    const stock = Number(variant.stock ?? 0);
    const vPhysical = Number.isFinite(stock) && stock > 0 ? stock : 0;
    const vReserved = Number.isFinite(Number(variant.reservedStock))
      ? Math.max(0, Number(variant.reservedStock))
      : 0;
    const vAvailable = Number.isFinite(Number(variant.availableStock))
      ? Math.max(0, Number(variant.availableStock))
      : Math.max(0, vPhysical - vReserved);
    physicalStock += vPhysical;
    reservedStock += vReserved;
    availableStock += vAvailable;
  }

  const priceText =
    minPaise === null
      ? formatInrPrice(product?.price ?? 0)
      : minPaise === maxPaise
        ? formatInrPrice(minPaise)
        : `${formatInrPrice(minPaise)} – ${formatInrPrice(maxPaise)}`;

  const firstAttrs = variants[0]?.attributes;
  const isDefaultVariantOnly =
    variants.length === 1 &&
    (!firstAttrs || typeof firstAttrs !== 'object' || Object.keys(firstAttrs).length === 0);

  return {
    isVariantManaged: true,
    physicalStock,
    reservedStock,
    availableStock,
    hasEnabledVariants: enabledVariants.length > 0,
    enabledVariantCount: enabledVariants.length,
    disabledVariantCount: disabledVariants.length,
    totalVariantCount: variants.length,
    isDefaultVariantOnly,
    priceText,
    minPricePaise: minPaise,
    maxPricePaise: maxPaise,
  };
}

/**
 * Returns approved launch categories plus any historical categories present in the inventory
 * so legacy products remain discoverable in the Category filter.
 */
export function getCategoryFilterOptions(products) {
  const approvedSet = new Set(APPROVED_CATEGORIES);
  const extraCategories = new Set();

  if (Array.isArray(products)) {
    for (const product of products) {
      const cat = typeof product?.category === 'string' ? product.category.trim() : '';
      if (cat && !approvedSet.has(cat)) {
        extraCategories.add(cat);
      }
    }
  }

  return [...APPROVED_CATEGORIES, ...Array.from(extraCategories).sort((a, b) => a.localeCompare(b))];
}

/**
 * Computes whole-inventory summary counts directly from the authoritative inventory array.
 */
export function computeInventorySummary(products) {
  if (!Array.isArray(products) || products.length === 0) {
    return {
      total: 0,
      draft: 0,
      active: 0,
      noAvailableStock: 0,
    };
  }

  let draft = 0;
  let active = 0;
  let noAvailableStock = 0;

  for (const product of products) {
    if (product.status === 'DRAFT') draft += 1;
    if (product.status === 'ACTIVE') active += 1;
    const metrics = getVariantDisplayMetrics(product);
    if (metrics.availableStock <= 0) {
      noAvailableStock += 1;
    }
  }

  return {
    total: products.length,
    draft,
    active,
    noAvailableStock,
  };
}

/**
 * Filters seller products client-side using combined search, category, status,
 * and stock availability criteria while preserving newest-first sort order.
 */
export function filterSellerProducts(
  products,
  { query = '', category = 'ALL', status = 'ALL', stockAvailability = 'ALL' } = {}
) {
  if (!Array.isArray(products)) return [];

  const trimmedQuery = typeof query === 'string' ? query.trim().toLowerCase() : '';

  const filtered = products.filter((product) => {
    if (category !== 'ALL' && product.category !== category) {
      return false;
    }

    if (status !== 'ALL' && product.status !== status) {
      return false;
    }

    if (stockAvailability !== 'ALL') {
      const metrics = getVariantDisplayMetrics(product);
      if (stockAvailability === 'IN_STOCK' && metrics.availableStock <= 0) {
        return false;
      }
      if (stockAvailability === 'OUT_OF_STOCK' && metrics.availableStock > 0) {
        return false;
      }
    }

    if (trimmedQuery) {
      const nameMatch = typeof product.name === 'string' && product.name.toLowerCase().includes(trimmedQuery);
      const parentSkuMatch = typeof product.sku === 'string' && product.sku.toLowerCase().includes(trimmedQuery);
      const variantSkuMatch =
        Array.isArray(product.variants) &&
        product.variants.some(
          (v) => typeof v.sku === 'string' && v.sku.toLowerCase().includes(trimmedQuery)
        );
      if (!nameMatch && !parentSkuMatch && !variantSkuMatch) {
        return false;
      }
    }

    return true;
  });

  // Preserve newest-first order deterministically if createdAt is present
  return filtered.slice().sort((a, b) => {
    const timeA = a?.createdAt ? Date.parse(a.createdAt) : 0;
    const timeB = b?.createdAt ? Date.parse(b.createdAt) : 0;
    if (Number.isFinite(timeA) && Number.isFinite(timeB) && timeA !== timeB) {
      return timeB - timeA;
    }
    return 0;
  });
}

/**
 * Builds a safe PUT /products/:id payload for legacy products:
 * - Never sends `imgs` on products with `imageMode === 'MANAGED'`.
 * - Preserves `imgs[1..]` when editing primary image on `imageMode === 'LEGACY'`.
 * - Only sends `isPre` when the legacy product already has `isPre === true`.
 * - Includes `expectedUpdatedAt` when available for optimistic concurrency checks.
 */
export function buildLegacyUpdatePayload(editingProduct, formData) {
  const payload = {
    name: formData.name.trim(),
    sku: formData.sku.trim(),
    price: formData.price,
    pStock: Number(formData.pStock),
    category: formData.category,
  };

  if (!editingProduct || formData.status !== editingProduct.status) {
    payload.status = formData.status;
  }

  if (editingProduct?.updatedAt) {
    payload.expectedUpdatedAt = editingProduct.updatedAt;
  }

  if (editingProduct?.isPre) {
    payload.isPre = Boolean(formData.isPre);
  }

  if (editingProduct?.imageMode !== 'MANAGED') {
    const existingImgs = Array.isArray(editingProduct?.imgs) ? editingProduct.imgs : [];
    const firstExistingImg = existingImgs[0] || '';
    const trimmedInputImg = typeof formData.imgs === 'string' ? formData.imgs.trim() : '';

    if (trimmedInputImg !== firstExistingImg) {
      payload.imgs = trimmedInputImg
        ? [trimmedInputImg, ...existingImgs.slice(1)]
        : existingImgs.slice(1);
    }
  }

  return payload;
}
