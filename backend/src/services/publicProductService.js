const { Op } = require('sequelize');
const { Product, ProductVariant } = require('../models');
const { INVENTORY_MODES, ALLOWED_VARIANT_ATTRIBUTE_KEYS } = require('../constants/productConstants');
const { isVariantStorefrontEnabled } = require('../config/featureFlags');
const { isValidUuid, priceStringToPaise } = require('../validators/productValidator');
const { getHeldReservedQuantityMap } = require('./inventoryReservationService');

const PUBLIC_PRODUCT_ATTRIBUTES = Object.freeze([
  'id',
  'sku',
  'name',
  'desc',
  'price',
  'pStock',
  'status',
  'isFinalSale',
  'category',
  'isPre',
  'inventoryMode',
  'imgs',
  'facets',
  'averageRating',
  'totalReviews',
  'average_rating',
  'review_count',
  'createdAt',
  'updatedAt',
]);

function normalizePublicRatings(raw) {
  const rawAvg =
    raw.averageRating !== undefined && raw.averageRating !== null
      ? raw.averageRating
      : raw.average_rating;
  const avg =
    rawAvg !== undefined && rawAvg !== null ? parseFloat(Number(rawAvg).toFixed(1)) : 0.0;

  const rawCount =
    raw.totalReviews !== undefined && raw.totalReviews !== null
      ? raw.totalReviews
      : raw.review_count;
  const count = rawCount !== undefined && rawCount !== null ? parseInt(rawCount, 10) : 0;

  return {
    averageRating: avg,
    average_rating: avg,
    totalReviews: count,
    review_count: count,
  };
}

function sanitizePublicFacets(rawFacets) {
  if (!rawFacets || typeof rawFacets !== 'object' || Array.isArray(rawFacets)) {
    return {};
  }
  const clean = {};
  for (const [key, val] of Object.entries(rawFacets)) {
    if (typeof val === 'string' && val.trim()) {
      clean[key] = val.trim();
    }
  }
  return clean;
}

function deriveOptionKeysAndLists(enabledVariantDtos) {
  const presentKeys = new Set();
  const colors = [];
  const seenColors = new Set();
  const sizes = [];
  const seenSizes = new Set();

  for (const variant of enabledVariantDtos) {
    const attrs = variant.attributes || {};
    if (typeof attrs.color === 'string' && attrs.color) {
      presentKeys.add('color');
      if (!seenColors.has(attrs.color)) {
        seenColors.add(attrs.color);
        colors.push(attrs.color);
      }
    }
    if (typeof attrs.size === 'string' && attrs.size) {
      presentKeys.add('size');
      if (!seenSizes.has(attrs.size)) {
        seenSizes.add(attrs.size);
        sizes.push(attrs.size);
      }
    }
  }

  const optionKeys = ALLOWED_VARIANT_ATTRIBUTE_KEYS.filter((k) => presentKeys.has(k));
  return {
    optionKeys,
    availableOptions: {
      colors,
      sizes,
    },
  };
}

function buildPublicProductDto(
  product,
  {
    variants = [],
    heldMap = { byVariantId: new Map(), byLegacyProductId: new Map() },
    includeVariants = false,
  } = {}
) {
  const raw = typeof product.get === 'function' ? product.get({ plain: true }) : { ...product };
  const ratings = normalizePublicRatings(raw);
  const baseFields = {
    id: raw.id,
    sku: raw.sku,
    name: raw.name,
    desc: raw.desc ?? null,
    status: raw.status,
    isFinalSale: Boolean(raw.isFinalSale),
    category: raw.category,
    isPre: Boolean(raw.isPre),
    inventoryMode: raw.inventoryMode,
    imgs: Array.isArray(raw.imgs) ? [...raw.imgs] : [],
    facets: sanitizePublicFacets(raw.facets),
    ...ratings,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  };

  if (raw.inventoryMode === INVENTORY_MODES.LEGACY) {
    const physicalStock = Number(raw.pStock || 0);
    const heldQty = heldMap.byLegacyProductId.get(raw.id) || 0;
    const availableStock =
      raw.status === 'ACTIVE' ? Math.max(0, physicalStock - heldQty) : 0;
    const isPurchasable =
      raw.status === 'ACTIVE' && (Boolean(raw.isPre) || availableStock > 0);
    const isSoldOut = !isPurchasable;
    const priceStr = String(raw.price);

    return {
      ...baseFields,
      price: priceStr,
      minPrice: priceStr,
      maxPrice: priceStr,
      hasPriceRange: false,
      pStock: availableStock,
      availableStock,
      isPurchasable,
      isSoldOut,
      productType: 'LEGACY',
      defaultVariantId: null,
      optionKeys: [],
      hasEnabledVariants: false,
      ...(includeVariants
        ? {
            variants: [],
            availableOptions: { colors: [], sizes: [] },
          }
        : {}),
    };
  }

  const allVariants = Array.isArray(variants) ? variants : [];
  const enabledVariants = allVariants.filter((v) => v.isActive !== false);

  const hasAttributeKeys = (variantList) =>
    variantList.some((v) => {
      const attrs = v.attributes;
      return attrs && typeof attrs === 'object' && Object.keys(attrs).length > 0;
    });

  const isConfigurable =
    enabledVariants.length > 0
      ? hasAttributeKeys(enabledVariants)
      : hasAttributeKeys(allVariants);
  const productType = isConfigurable ? 'CONFIGURABLE' : 'SIMPLE';

  const isProductActive = raw.status === 'ACTIVE';
  const enabledVariantDtos = enabledVariants.map((variant) => {
    const physical = Number(variant.stock || 0);
    const held = heldMap.byVariantId.get(variant.id) || 0;
    const availableStock = isProductActive ? Math.max(0, physical - held) : 0;
    const attrs =
      variant.attributes &&
      typeof variant.attributes === 'object' &&
      !Array.isArray(variant.attributes)
        ? { ...variant.attributes }
        : {};

    return {
      id: variant.id,
      attributes: attrs,
      price: String(variant.price),
      availableStock,
      inStock: availableStock > 0,
    };
  });

  let minPrice = String(raw.price);
  let maxPrice = String(raw.price);
  if (enabledVariantDtos.length > 0) {
    minPrice = enabledVariantDtos[0].price;
    maxPrice = enabledVariantDtos[0].price;
    let minPaise = priceStringToPaise(minPrice);
    let maxPaise = minPaise;
    for (const vDto of enabledVariantDtos) {
      const paise = priceStringToPaise(vDto.price);
      if (paise < minPaise) {
        minPaise = paise;
        minPrice = vDto.price;
      }
      if (paise > maxPaise) {
        maxPaise = paise;
        maxPrice = vDto.price;
      }
    }
  }

  const hasPriceRange =
    enabledVariantDtos.length > 1 && priceStringToPaise(minPrice) !== priceStringToPaise(maxPrice);
  const totalAvailableStock = enabledVariantDtos.reduce(
    (sum, vDto) => sum + vDto.availableStock,
    0
  );
  const defaultVariantId =
    productType === 'SIMPLE' && enabledVariantDtos.length === 1
      ? enabledVariantDtos[0].id
      : null;

  const isPurchasable =
    isProductActive && enabledVariantDtos.length > 0 && totalAvailableStock > 0;
  const isSoldOut = !isPurchasable;

  const { optionKeys, availableOptions } = deriveOptionKeysAndLists(enabledVariantDtos);

  return {
    ...baseFields,
    price: minPrice,
    minPrice,
    maxPrice,
    hasPriceRange,
    availableStock: totalAvailableStock,
    isPurchasable,
    isSoldOut,
    productType,
    defaultVariantId,
    optionKeys,
    hasEnabledVariants: enabledVariantDtos.length > 0,
    ...(includeVariants
      ? {
          variants: enabledVariantDtos,
          availableOptions,
        }
      : {}),
  };
}

async function listPublicProducts({ q, category } = {}) {
  const variantEnabled = isVariantStorefrontEnabled();

  const whereClause = variantEnabled
    ? {
        status: { [Op.in]: ['ACTIVE', 'OUT_OF_STOCK'] },
        inventoryMode: { [Op.in]: [INVENTORY_MODES.LEGACY, INVENTORY_MODES.VARIANT] },
      }
    : {
        status: 'ACTIVE',
        inventoryMode: INVENTORY_MODES.LEGACY,
      };

  if (typeof category === 'string' && category && category !== 'All') {
    whereClause.category = category;
  }

  if (typeof q === 'string' && q.trim()) {
    const sanitizedQuery = q.trim().slice(0, 100);
    whereClause[Op.or] = [
      { name: { [Op.iLike]: `%${sanitizedQuery}%` } },
      { desc: { [Op.iLike]: `%${sanitizedQuery}%` } },
      { sku: { [Op.iLike]: `%${sanitizedQuery}%` } },
    ];
  }

  const products = await Product.findAll({
    where: whereClause,
    attributes: PUBLIC_PRODUCT_ATTRIBUTES,
    order: [
      ['createdAt', 'DESC'],
      ['id', 'ASC'],
    ],
  });

  if (products.length === 0) {
    return [];
  }

  const legacyProductIds = [];
  const variantProductIds = [];
  for (const product of products) {
    if (product.inventoryMode === INVENTORY_MODES.VARIANT) {
      variantProductIds.push(product.id);
    } else {
      legacyProductIds.push(product.id);
    }
  }

  const variantsByProductId = new Map();
  const activeVariantIds = [];

  if (variantEnabled && variantProductIds.length > 0) {
    const allVariants = await ProductVariant.findAll({
      where: { productId: { [Op.in]: variantProductIds } },
      attributes: ['id', 'productId', 'attributes', 'price', 'stock', 'isActive', 'createdAt'],
      order: [
        ['createdAt', 'ASC'],
        ['id', 'ASC'],
      ],
    });

    for (const variant of allVariants) {
      if (!variantsByProductId.has(variant.productId)) {
        variantsByProductId.set(variant.productId, []);
      }
      variantsByProductId.get(variant.productId).push(variant);
      if (variant.isActive !== false) {
        activeVariantIds.push(variant.id);
      }
    }
  }

  const heldMap = await getHeldReservedQuantityMap({
    legacyProductIds,
    variantIds: activeVariantIds,
  });

  const dtos = products.map((product) =>
    buildPublicProductDto(product, {
      variants: variantsByProductId.get(product.id) || [],
      heldMap,
      includeVariants: false,
    })
  );

  // Deterministic sort: purchasable products before sold-out, preserving newest-first secondary order
  dtos.sort((a, b) => {
    if (a.isPurchasable !== b.isPurchasable) {
      return a.isPurchasable ? -1 : 1;
    }
    const timeA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const timeB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    if (timeA !== timeB) {
      return timeB - timeA;
    }
    return String(a.id).localeCompare(String(b.id));
  });

  return dtos;
}

async function getPublicProductById(productId) {
  if (!isValidUuid(productId)) {
    return null;
  }

  const variantEnabled = isVariantStorefrontEnabled();

  const product = await Product.findOne({
    where: {
      id: productId,
      status: { [Op.ne]: 'DRAFT' },
      inventoryMode: variantEnabled
        ? { [Op.in]: [INVENTORY_MODES.LEGACY, INVENTORY_MODES.VARIANT] }
        : INVENTORY_MODES.LEGACY,
    },
    attributes: PUBLIC_PRODUCT_ATTRIBUTES,
  });

  if (!product) {
    return null;
  }

  let variants = [];
  if (product.inventoryMode === INVENTORY_MODES.VARIANT) {
    variants = await ProductVariant.findAll({
      where: { productId: product.id },
      attributes: ['id', 'productId', 'attributes', 'price', 'stock', 'isActive', 'createdAt'],
      order: [
        ['createdAt', 'ASC'],
        ['id', 'ASC'],
      ],
    });
  }

  const activeVariantIds = variants
    .filter((v) => v.isActive !== false)
    .map((v) => v.id);

  const heldMap = await getHeldReservedQuantityMap({
    legacyProductIds: product.inventoryMode === INVENTORY_MODES.LEGACY ? [product.id] : [],
    variantIds: activeVariantIds,
  });

  return buildPublicProductDto(product, {
    variants,
    heldMap,
    includeVariants: true,
  });
}

module.exports = {
  PUBLIC_PRODUCT_ATTRIBUTES,
  buildPublicProductDto,
  listPublicProducts,
  getPublicProductById,
};
