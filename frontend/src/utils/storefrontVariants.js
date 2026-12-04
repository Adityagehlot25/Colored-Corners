import { findCartLineForTarget, formatInrPrice } from './cartHelpers.js';

export const ADDITIONAL_DETAIL_FIELDS = Object.freeze([
  { key: 'material', label: 'Material' },
  { key: 'dimensions', label: 'Dimensions' },
  { key: 'careInstructions', label: 'Care Instructions' },
  { key: 'countryOfOrigin', label: 'Country of Origin' },
]);

export function classifyStorefrontProduct(product) {
  if (!product || product.inventoryMode !== 'VARIANT') {
    return 'LEGACY';
  }
  if (product.productType === 'CONFIGURABLE') {
    return 'CONFIGURABLE';
  }
  if (Array.isArray(product.optionKeys) && product.optionKeys.length > 0) {
    return 'CONFIGURABLE';
  }
  const variants = Array.isArray(product.variants) ? product.variants : [];
  const hasOptionAttrs = variants.some(
    (v) => v?.attributes && typeof v.attributes === 'object' && Object.keys(v.attributes).length > 0
  );
  if (hasOptionAttrs) {
    return 'CONFIGURABLE';
  }
  return 'SIMPLE';
}

export function getEnabledVariants(product) {
  if (!product || !Array.isArray(product.variants)) return [];
  return product.variants.filter((v) => v && v.isActive !== false);
}

export function deriveVariantOptions(product) {
  const variants = getEnabledVariants(product);
  const colors = [];
  const seenColors = new Set();
  const sizes = [];
  const seenSizes = new Set();

  for (const variant of variants) {
    const attrs = variant.attributes || {};
    if (typeof attrs.color === 'string' && attrs.color.trim()) {
      const val = attrs.color.trim();
      if (!seenColors.has(val)) {
        seenColors.add(val);
        colors.push(val);
      }
    }
    if (typeof attrs.size === 'string' && attrs.size.trim()) {
      const val = attrs.size.trim();
      if (!seenSizes.has(val)) {
        seenSizes.add(val);
        sizes.push(val);
      }
    }
  }

  return {
    colors,
    sizes,
    hasColorAxis: colors.length > 0,
    hasSizeAxis: sizes.length > 0,
  };
}

export function findInitialVariantSelection(product) {
  const productType = classifyStorefrontProduct(product);
  if (productType === 'LEGACY') {
    return { selectedColor: '', selectedSize: '', matchedVariant: null };
  }

  const variants = getEnabledVariants(product);
  if (variants.length === 0) {
    return { selectedColor: '', selectedSize: '', matchedVariant: null };
  }

  if (productType === 'SIMPLE') {
    return { selectedColor: '', selectedSize: '', matchedVariant: variants[0] };
  }

  const preferred =
    variants.find((v) => Number(v.availableStock ?? 0) > 0 && v.inStock !== false) ||
    variants[0];

  return {
    selectedColor: preferred.attributes?.color || '',
    selectedSize: preferred.attributes?.size || '',
    matchedVariant: preferred,
  };
}

export function resolveSelectedVariant(product, { selectedColor = '', selectedSize = '' } = {}) {
  const productType = classifyStorefrontProduct(product);
  if (productType === 'LEGACY') {
    const stock = Number(product?.availableStock ?? product?.pStock ?? product?.stock ?? 0);
    const isSoldOut =
      Boolean(product?.isSoldOut) ||
      product?.status === 'OUT_OF_STOCK' ||
      (!product?.isPre && stock <= 0);
    return {
      productType,
      matchedVariant: null,
      status: isSoldOut ? 'SOLD_OUT' : 'IN_STOCK',
    };
  }

  const variants = getEnabledVariants(product);
  if (variants.length === 0) {
    return {
      productType,
      matchedVariant: null,
      status: 'ALL_DISABLED',
    };
  }

  if (productType === 'SIMPLE') {
    const simpleVariant = variants[0];
    const avail = Number(simpleVariant.availableStock ?? 0);
    return {
      productType,
      matchedVariant: simpleVariant,
      status: avail > 0 && product?.status !== 'OUT_OF_STOCK' ? 'IN_STOCK' : 'SOLD_OUT',
    };
  }

  const { hasColorAxis, hasSizeAxis } = deriveVariantOptions(product);
  if ((hasColorAxis && !selectedColor) || (hasSizeAxis && !selectedSize)) {
    return {
      productType,
      matchedVariant: null,
      status: 'INCOMPLETE_SELECTION',
    };
  }

  const match =
    variants.find((v) => {
      const attrs = v.attributes || {};
      const colorOk = !hasColorAxis || attrs.color === selectedColor;
      const sizeOk = !hasSizeAxis || attrs.size === selectedSize;
      return colorOk && sizeOk;
    }) || null;

  if (!match) {
    return {
      productType,
      matchedVariant: null,
      status: 'NONEXISTENT_COMBINATION',
    };
  }

  const avail = Number(match.availableStock ?? 0);
  return {
    productType,
    matchedVariant: match,
    status: avail > 0 && product?.status !== 'OUT_OF_STOCK' ? 'IN_STOCK' : 'SOLD_OUT',
  };
}

export function getOptionAvailabilityStatus(
  product,
  { axis, value, selectedColor = '', selectedSize = '' } = {}
) {
  const variants = getEnabledVariants(product);
  const { hasColorAxis, hasSizeAxis } = deriveVariantOptions(product);

  const anyInStockForOption = variants.some(
    (v) => v.attributes?.[axis] === value && Number(v.availableStock ?? 0) > 0
  );

  let exactMatch = null;
  if (axis === 'color') {
    exactMatch =
      variants.find(
        (v) =>
          v.attributes?.color === value &&
          (!hasSizeAxis || !selectedSize || v.attributes?.size === selectedSize)
      ) || null;
  } else if (axis === 'size') {
    exactMatch =
      variants.find(
        (v) =>
          v.attributes?.size === value &&
          (!hasColorAxis || !selectedColor || v.attributes?.color === selectedColor)
      ) || null;
  }

  return {
    anyInStockForOption,
    existsWithOtherSelection: Boolean(exactMatch),
    inStockWithOtherSelection: Boolean(exactMatch && Number(exactMatch.availableStock ?? 0) > 0),
  };
}

export function extractAdditionalProductDetails(product) {
  const facets = product?.facets;
  if (!facets || typeof facets !== 'object' || Array.isArray(facets)) {
    return [];
  }

  const rows = [];
  for (const field of ADDITIONAL_DETAIL_FIELDS) {
    const rawVal = facets[field.key];
    if (typeof rawVal === 'string' && rawVal.trim()) {
      rows.push({
        key: field.key,
        label: field.label,
        value: rawVal.trim(),
      });
    }
  }
  return rows;
}

export function getCardDisplayState(product, cartItems = []) {
  const productType = classifyStorefrontProduct(product);
  const id = product?.id ?? product?._id;
  const isVariantMode = product?.inventoryMode === 'VARIANT';

  const hasPriceRange = Boolean(
    isVariantMode &&
      product?.hasPriceRange &&
      product?.minPrice !== undefined &&
      product?.maxPrice !== undefined &&
      product.minPrice !== product.maxPrice
  );
  const displayPriceValue = hasPriceRange ? product.minPrice : product?.price ?? 0;
  const priceDisplay = hasPriceRange
    ? `From ${formatInrPrice(displayPriceValue)}`
    : formatInrPrice(displayPriceValue);

  const stock = isVariantMode
    ? Number(product?.availableStock ?? 0)
    : Number(product?.availableStock ?? product?.pStock ?? product?.stock ?? 999);

  const defaultVariantId =
    productType === 'SIMPLE'
      ? product?.defaultVariantId || getEnabledVariants(product)[0]?.id || null
      : null;

  const isOutOfStock = isVariantMode
    ? Boolean(product?.isSoldOut) ||
      product?.status === 'OUT_OF_STOCK' ||
      product?.hasEnabledVariants === false ||
      stock <= 0 ||
      (productType === 'SIMPLE' && !defaultVariantId)
    : Boolean(product?.isSoldOut) ||
      product?.status === 'OUT_OF_STOCK' ||
      (!product?.isPre && stock <= 0);

  const actionMode = isOutOfStock
    ? 'SOLD_OUT'
    : productType === 'CONFIGURABLE'
      ? 'SELECT_OPTIONS'
      : 'DIRECT_ADD';

  const matchingCartLine =
    actionMode === 'DIRECT_ADD'
      ? findCartLineForTarget(cartItems, {
          productId: id,
          variantId: defaultVariantId,
        })
      : null;

  return {
    productType,
    priceDisplay,
    stock,
    isOutOfStock,
    actionMode,
    defaultVariantId,
    matchingCartLine,
  };
}
