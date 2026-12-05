const { Op } = require('sequelize');
const {
  sequelize,
  Product,
  ProductVariant,
  ProductImage,
  OrderItem,
  CartItem,
  Review,
  InventoryReservation,
} = require('../models');
const {
  INVENTORY_MODES,
  MAX_VARIANTS_PER_PRODUCT,
  MAX_IMAGES_PER_PRODUCT,
  MAX_IMAGE_URL_LENGTH,
} = require('../constants/productConstants');
const {
  IMAGE_STATES,
  IMAGE_MODES,
} = require('../constants/mediaConstants');
const { RESERVATION_STATES } = require('../constants/commerceConstants');
const { safelyDeletePendingImages } = require('./mediaService');
const { getHeldReservedQuantityMap } = require('./inventoryReservationService');
const {
  isValidUuid,
  validateVariantAttributeConsistency,
  validateCreateProductPayload,
  validateUpdateVariantManagedProductPayload,
  validateUpdateLegacyProductPayload,
  validatePublishEligibility,
} = require('../validators/productValidator');
const {
  generateParentReferenceSku,
  generateBaseVariantCode,
  extractBaseCodeFromParentSku,
  generateVariantSku,
} = require('../utils/skuGenerator');
const { AppError } = require('../utils/appError');
const { computeDerivedParentMetrics, deriveProductLifecycleStatus } = require('../utils/productMetrics');

const MAX_AUTO_SKU_RETRIES = 5;

function areVariantAttributesIdentical(a, b) {
  const objA = a && typeof a === 'object' && !Array.isArray(a) ? a : {};
  const objB = b && typeof b === 'object' && !Array.isArray(b) ? b : {};
  const keysA = Object.keys(objA).sort();
  const keysB = Object.keys(objB).sort();
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key, idx) => key === keysB[idx] && objA[key] === objB[key]);
}

async function assertVariantsDeletableInTransaction({ variantIds, transaction }) {
  if (!Array.isArray(variantIds) || variantIds.length === 0) return;

  const heldReservationCount = await InventoryReservation.count({
    where: {
      variantId: { [Op.in]: variantIds },
      state: RESERVATION_STATES.HELD,
    },
    transaction,
  });
  if (heldReservationCount > 0) {
    throw new AppError(
      409,
      'Cannot permanently delete one or more variants because they have active checkout inventory reservations. Wait for checkout to finish or expire, or disable the variant instead.'
    );
  }

  const orderCount = await OrderItem.count({
    where: { variantId: { [Op.in]: variantIds } },
    transaction,
  });
  const totalReservationCount = await InventoryReservation.count({
    where: { variantId: { [Op.in]: variantIds } },
    transaction,
  });
  if (orderCount > 0 || totalReservationCount > 0) {
    throw new AppError(
      409,
      'Cannot permanently delete one or more variants because they are referenced by existing orders. Disable the variant instead to preserve order history.'
    );
  }

  const cartCount = await CartItem.count({
    where: { variantId: { [Op.in]: variantIds } },
    transaction,
  });
  if (cartCount > 0) {
    throw new AppError(
      409,
      'Cannot permanently delete one or more variants because they are currently in customer baskets. Disable the variant instead so existing basket lines are not broken.'
    );
  }
}

function mergeFacetsSafely(existingFacets, facetsPatch) {
  const base =
    existingFacets && typeof existingFacets === 'object' && !Array.isArray(existingFacets)
      ? { ...existingFacets }
      : {};
  for (const [key, val] of Object.entries(facetsPatch)) {
    if (val === null) {
      delete base[key];
    } else {
      base[key] = val;
    }
  }
  return base;
}

async function ensureSkusNotInUseAcrossTables(skus, { transaction, excludeVariantIds = [], excludeProductId = null } = {}) {
  if (!skus || skus.length === 0) return;

  const productWhere = { sku: { [Op.in]: skus } };
  if (excludeProductId) {
    productWhere.id = { [Op.ne]: excludeProductId };
  }
  const collidingProduct = await Product.findOne({
    where: productWhere,
    attributes: ['id', 'sku'],
    transaction,
  });
  if (collidingProduct) {
    throw new AppError(409, `SKU "${collidingProduct.sku}" is already in use.`);
  }

  const variantWhere = { sku: { [Op.in]: skus } };
  if (excludeVariantIds.length > 0) {
    variantWhere.id = { [Op.notIn]: excludeVariantIds };
  }
  const collidingVariant = await ProductVariant.findOne({
    where: variantWhere,
    attributes: ['id', 'sku'],
    transaction,
  });
  if (collidingVariant) {
    throw new AppError(409, `SKU "${collidingVariant.sku}" is already in use.`);
  }
}

async function attachSellerAvailabilityMetrics(productsInput) {
  const isSingle = !Array.isArray(productsInput);
  const products = isSingle ? (productsInput ? [productsInput] : []) : productsInput;
  if (products.length === 0) return isSingle ? null : [];

  const legacyProductIds = [];
  const variantIds = [];

  for (const product of products) {
    if (!product) continue;
    if (product.inventoryMode === INVENTORY_MODES.LEGACY) {
      legacyProductIds.push(product.id);
    } else if (Array.isArray(product.variants)) {
      for (const variant of product.variants) {
        if (variant && variant.id) {
          variantIds.push(variant.id);
        }
      }
    }
  }

  const heldMap = await getHeldReservedQuantityMap({ legacyProductIds, variantIds });

  for (const product of products) {
    if (!product) continue;
    if (product.inventoryMode === INVENTORY_MODES.LEGACY) {
      const physicalStock = Number(product.pStock || 0);
      const reservedStock = heldMap.byLegacyProductId.get(product.id) || 0;
      const availableStock = Math.max(0, physicalStock - reservedStock);
      product.setDataValue('physicalStock', physicalStock);
      product.setDataValue('reservedStock', reservedStock);
      product.setDataValue('availableStock', availableStock);
    } else {
      const variants = Array.isArray(product.variants) ? product.variants : [];
      let totalReservedEnabled = 0;
      let totalAvailableEnabled = 0;
      for (const variant of variants) {
        const vPhysical = Number(variant.stock || 0);
        const vReserved = heldMap.byVariantId.get(variant.id) || 0;
        const vAvailable = Math.max(0, vPhysical - vReserved);
        if (typeof variant.setDataValue === 'function') {
          variant.setDataValue('physicalStock', vPhysical);
          variant.setDataValue('reservedStock', vReserved);
          variant.setDataValue('availableStock', vAvailable);
        }
        if (variant.isActive !== false) {
          totalReservedEnabled += vReserved;
          totalAvailableEnabled += vAvailable;
        }
      }
      product.setDataValue('physicalStock', Number(product.pStock || 0));
      product.setDataValue('reservedStock', totalReservedEnabled);
      product.setDataValue('availableStock', totalAvailableEnabled);
    }
  }

  return isSingle ? products[0] : products;
}

async function getSellerProductById({ productId, sellerId }) {
  if (!isValidUuid(productId)) {
    throw new AppError(400, 'Invalid product ID format.');
  }

  const product = await Product.findOne({
    where: { id: productId, sellerId },
    include: [
      {
        model: ProductVariant,
        as: 'variants',
        required: false,
      },
      {
        model: ProductImage,
        as: 'images',
        where: { state: IMAGE_STATES.ATTACHED },
        required: false,
      },
    ],
    order: [
      [{ model: ProductVariant, as: 'variants' }, 'createdAt', 'ASC'],
      [{ model: ProductVariant, as: 'variants' }, 'id', 'ASC'],
      [{ model: ProductImage, as: 'images' }, 'sortOrder', 'ASC'],
      [{ model: ProductImage, as: 'images' }, 'id', 'ASC'],
    ],
  });

  if (!product) {
    throw new AppError(404, 'Product not found or unauthorized.');
  }

  return attachSellerAvailabilityMetrics(product);
}

async function reconcileProductImagesInTransaction({
  product,
  imageAssetIds,
  sellerId,
  retainLegacyImgs,
  transaction,
  isNewProduct = false,
}) {
  const currentlyAttached = isNewProduct
    ? []
    : await ProductImage.findAll({
        where: {
          productId: product.id,
          state: IMAGE_STATES.ATTACHED,
        },
        order: [['id', 'ASC']],
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

  const allInvolvedIdSet = new Set(imageAssetIds);
  for (const img of currentlyAttached) {
    allInvolvedIdSet.add(img.id);
  }
  const sortedInvolvedIds = Array.from(allInvolvedIdSet).sort();

  const lockedRows = sortedInvolvedIds.length > 0
    ? await ProductImage.findAll({
        where: { id: { [Op.in]: sortedInvolvedIds } },
        order: [['id', 'ASC']],
        transaction,
        lock: transaction.LOCK.UPDATE,
      })
    : [];

  const rowById = new Map(lockedRows.map((r) => [r.id, r]));
  const targetImages = [];

  for (const reqId of imageAssetIds) {
    const imgRow = rowById.get(reqId);
    if (!imgRow || imgRow.uploadedBy !== sellerId) {
      throw new AppError(404, 'Image asset not found or unauthorized.');
    }

    const isAlreadyAttachedToThisProduct =
      imgRow.state === IMAGE_STATES.ATTACHED && imgRow.productId === product.id;
    const isReadyUnattached =
      imgRow.state === IMAGE_STATES.READY && imgRow.productId === null;

    if (!isAlreadyAttachedToThisProduct && !isReadyUnattached) {
      if (imgRow.state === IMAGE_STATES.ATTACHED && imgRow.productId !== product.id) {
        throw new AppError(409, 'One or more image assets are already attached to another product.');
      }
      throw new AppError(409, 'One or more image assets are not ready or have been deleted.');
    }

    if (!imgRow.secureUrl || imgRow.secureUrl.length > MAX_IMAGE_URL_LENGTH) {
      throw new AppError(400, 'Image asset URL is missing or exceeds maximum URL length.');
    }

    targetImages.push(imgRow);
  }

  let preservedLegacyUrls = [];
  if (!isNewProduct) {
    const existingImgs = Array.isArray(product.imgs) ? product.imgs : [];
    if (product.imageMode === IMAGE_MODES.LEGACY) {
      if (existingImgs.length > 0 && retainLegacyImgs === undefined) {
        throw new AppError(
          409,
          'This product has existing legacy image URLs. Specify retainLegacyImgs: true to keep them alongside managed images, or retainLegacyImgs: false to replace them.'
        );
      }
      preservedLegacyUrls = retainLegacyImgs === true ? existingImgs : [];
    } else {
      const currentlyAttachedUrls = new Set(currentlyAttached.map((img) => img.secureUrl));
      const existingUnmanaged = existingImgs.filter((url) => !currentlyAttachedUrls.has(url));
      preservedLegacyUrls = retainLegacyImgs === false ? [] : existingUnmanaged;
    }
  }

  const managedUrls = targetImages.map((img) => img.secureUrl);
  const nextImgs = [...managedUrls, ...preservedLegacyUrls];

  if (nextImgs.length > MAX_IMAGES_PER_PRODUCT) {
    throw new AppError(
      400,
      `A product cannot exceed ${MAX_IMAGES_PER_PRODUCT} total gallery images.`
    );
  }

  const targetIdSet = new Set(imageAssetIds);
  const detachedImageIds = [];
  const detachTime = new Date();

  // Pass 1: Detach removed images cleanly
  for (const existing of currentlyAttached) {
    if (!targetIdSet.has(existing.id)) {
      existing.state = IMAGE_STATES.DELETE_PENDING;
      existing.productId = null;
      existing.sortOrder = null;
      existing.deleteRequestedAt = existing.deleteRequestedAt || detachTime;
      await existing.save({ transaction });
      detachedImageIds.push(existing.id);
    }
  }

  // Pass 2: Move retained images with changing indices to temporary non-colliding slots (>= 1000)
  // to avoid transient unique violations on (productId, sortOrder) during swaps.
  const targetIndexById = new Map(imageAssetIds.map((id, idx) => [id, idx]));
  let tempOffset = 1000;
  for (const existing of currentlyAttached) {
    if (!targetIdSet.has(existing.id)) continue;
    const targetIdx = targetIndexById.get(existing.id);
    if (existing.sortOrder !== targetIdx) {
      existing.sortOrder = tempOffset;
      tempOffset += 1;
      await existing.save({ transaction });
    }
  }

  // Pass 3: Assign final ordered gallery positions 0..N-1 and ATTACHED state
  for (let idx = 0; idx < targetImages.length; idx += 1) {
    const imgRow = targetImages[idx];
    if (
      imgRow.productId !== product.id ||
      imgRow.state !== IMAGE_STATES.ATTACHED ||
      imgRow.sortOrder !== idx
    ) {
      imgRow.productId = product.id;
      imgRow.state = IMAGE_STATES.ATTACHED;
      imgRow.sortOrder = idx;
      await imgRow.save({ transaction });
    }
  }

  product.imgs = nextImgs;
  product.imageMode = IMAGE_MODES.MANAGED;

  return { detachedImageIds, attachedImages: targetImages };
}

async function createManagedProduct({
  sellerId,
  payload,
  skuGenerator = {},
  retrieveProduct = getSellerProductById,
}) {
  const validation = validateCreateProductPayload(payload);
  if (!validation.ok) {
    throw new AppError(validation.status, validation.message);
  }

  const validated = validation.value;
  const customSkus = validated.variants
    .map((v) => v.customSku)
    .filter(Boolean);
  const hasAutoSkus = validated.variants.some((v) => !v.customSku);

  const genParentRef = skuGenerator.generateParentReferenceSku || generateParentReferenceSku;
  const genBaseCode = skuGenerator.generateBaseVariantCode || generateBaseVariantCode;
  const genVarSku = skuGenerator.generateVariantSku || generateVariantSku;

  let committedResult = null;

  for (let attempt = 1; attempt <= MAX_AUTO_SKU_RETRIES; attempt += 1) {
    const transaction = await sequelize.transaction();
    let hasCommitted = false;
    try {
      // Explicit cross-table pre-check for user-provided custom SKUs
      if (customSkus.length > 0) {
        await ensureSkusNotInUseAcrossTables(customSkus, { transaction });
      }

      const parentRefSku = genParentRef(validated.category, attempt);
      const baseCode = genBaseCode(validated.category, attempt);
      const usedSkus = new Set(customSkus);
      usedSkus.add(parentRefSku);

      const variantRows = validated.variants.map((v) => {
        const finalSku = v.customSku
          ? v.customSku
          : genVarSku({
              baseCode,
              attributes: v.attributes,
              usedSkus,
            });

        return {
          sku: finalSku,
          attributes: v.attributes,
          combinationKey: v.combinationKey,
          price: v.price,
          stock: v.stock,
          isActive: v.isActive,
        };
      });

      const derived = computeDerivedParentMetrics(variantRows);

      const createdProduct = await Product.create(
        {
          sellerId,
          sku: parentRefSku,
          name: validated.name,
          desc: validated.desc,
          category: validated.category,
          status: 'DRAFT',
          isPre: false,
          isFinalSale: validated.isFinalSale,
          imgs: validated.imgs,
          facets: validated.facets,
          inventoryMode: INVENTORY_MODES.VARIANT,
          imageMode: validated.imageAssetIds !== undefined ? IMAGE_MODES.MANAGED : IMAGE_MODES.LEGACY,
          price: derived.price,
          pStock: derived.pStock,
        },
        { transaction }
      );

      let attachedImages = [];
      if (validated.imageAssetIds !== undefined) {
        const imgResult = await reconcileProductImagesInTransaction({
          product: createdProduct,
          imageAssetIds: validated.imageAssetIds,
          sellerId,
          retainLegacyImgs: false,
          transaction,
          isNewProduct: true,
        });
        attachedImages = imgResult.attachedImages || [];
        await createdProduct.save({ transaction });
      }

      const batchTimestamp = Date.now();
      const createdVariants = await ProductVariant.bulkCreate(
        variantRows.map((v, idx) => ({
          ...v,
          productId: createdProduct.id,
          createdAt: new Date(batchTimestamp + idx),
          updatedAt: new Date(batchTimestamp + idx),
        })),
        { transaction, returning: true }
      );

      await transaction.commit();
      hasCommitted = true;

      createdProduct.setDataValue('variants', createdVariants);
      createdProduct.setDataValue('images', attachedImages);
      committedResult = createdProduct;
      break;
    } catch (error) {
      if (!hasCommitted && !transaction.finished) {
        await transaction.rollback();
      }

      if (error.isAppError) {
        throw error;
      }

      if (error.name === 'SequelizeUniqueConstraintError') {
        const constraint = error.parent?.constraint || '';
        if (constraint === 'product_variants_product_id_combination_key_key') {
          throw new AppError(409, 'Duplicate variant attribute combination for this product.');
        }

        // If the collision involved an auto-generated SKU (or parent ref SKU), retry boundedly
        const collidedValue = error.errors?.[0]?.value;
        const collidedCustom = collidedValue && customSkus.includes(collidedValue);
        if (!collidedCustom && (hasAutoSkus || constraint === 'products_sku_key') && attempt < MAX_AUTO_SKU_RETRIES) {
          continue;
        }

        throw new AppError(409, 'A product or variant with this SKU already exists.');
      }

      throw error;
    }
  }

  if (!committedResult) {
    throw new AppError(409, 'Unable to allocate unique SKUs after multiple attempts. Please retry.');
  }

  try {
    return await retrieveProduct({ productId: committedResult.id, sellerId });
  } catch (readErr) {
    console.warn(
      `Post-commit retrieval failed for created product ${committedResult.id}:`,
      readErr.message
    );
    if (committedResult && committedResult.id) {
      return committedResult;
    }
    throw new AppError(
      503,
      'Product was created, but the saved record could not be loaded right now. Check My Products before retrying.',
      { committed: true }
    );
  }
}

async function updateManagedProduct({
  productId,
  sellerId,
  payload,
  retrieveProduct = getSellerProductById,
}) {
  if (!isValidUuid(productId)) {
    throw new AppError(400, 'Invalid product ID format.');
  }

  const transaction = await sequelize.transaction();
  let hasCommitted = false;
  let committedProductId = null;
  let postCommitDetachedIds = [];
  let fallbackSnapshot = null;

  try {
    const product = await Product.findOne({
      where: { id: productId, sellerId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    if (!product) {
      await transaction.rollback();
      throw new AppError(404, 'Product not found or unauthorized.');
    }

    if (product.inventoryMode === INVENTORY_MODES.VARIANT) {
      const validation = validateUpdateVariantManagedProductPayload(payload, product);
      if (!validation.ok) {
        await transaction.rollback();
        throw new AppError(validation.status, validation.message);
      }

      const {
        parentUpdates,
        variantUpdates,
        variantAdditions,
        removeVariantIds,
        expectedUpdatedAt,
      } = validation.value;

      if (expectedUpdatedAt !== null) {
        if (new Date(expectedUpdatedAt).getTime() !== new Date(product.updatedAt).getTime()) {
          await transaction.rollback();
          throw new AppError(409, 'Product has been modified since it was loaded. Please refresh and try again.');
        }
      }

      const existingVariants = await ProductVariant.findAll({
        where: { productId: product.id },
        transaction,
        lock: transaction.LOCK.UPDATE,
        order: [['id', 'ASC']],
      });

      const heldReservations = await InventoryReservation.findAll({
        where: {
          productId: product.id,
          state: RESERVATION_STATES.HELD,
        },
        order: [['id', 'ASC']],
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      const heldQtyByVariantId = new Map();
      for (const reservation of heldReservations) {
        if (reservation.variantId) {
          heldQtyByVariantId.set(
            reservation.variantId,
            (heldQtyByVariantId.get(reservation.variantId) || 0) + Number(reservation.quantity)
          );
        }
      }

      const existingById = new Map(existingVariants.map((v) => [v.id, v]));
      const removeSet = new Set(removeVariantIds);

      for (const removeId of removeSet) {
        if (!existingById.has(removeId)) {
          await transaction.rollback();
          throw new AppError(404, 'Variant not found for this product.');
        }
      }

      if (removeSet.size > 0) {
        try {
          await assertVariantsDeletableInTransaction({
            variantIds: Array.from(removeSet),
            transaction,
          });
        } catch (conflictErr) {
          await transaction.rollback();
          throw conflictErr;
        }
      }

      const updateMap = new Map();
      for (const patch of variantUpdates) {
        if (!existingById.has(patch.id)) {
          await transaction.rollback();
          throw new AppError(404, 'Variant not found for this product.');
        }
        updateMap.set(patch.id, patch);
      }

      // Compute projected final variant set (preserving untouched variants)
      const projectedExisting = [];
      const customSkusToVerify = [];
      const retainedIds = [];

      for (const existing of existingVariants) {
        if (removeSet.has(existing.id)) continue;

        retainedIds.push(existing.id);
        const patch = updateMap.get(existing.id);
        const nextAttrs = patch && patch.attributes !== undefined ? patch.attributes : existing.attributes;
        const nextCombo = patch && patch.combinationKey !== undefined ? patch.combinationKey : existing.combinationKey;
        const nextPrice = patch && patch.price !== undefined ? patch.price : String(existing.price);
        const nextStock = patch && patch.stock !== undefined ? patch.stock : existing.stock;
        const nextIsActive = patch && patch.isActive !== undefined ? patch.isActive : existing.isActive;
        const nextSku = patch && patch.sku !== undefined ? patch.sku : existing.sku;

        const heldQty = heldQtyByVariantId.get(existing.id) || 0;
        if (heldQty > 0) {
          if (Number(nextStock) < heldQty) {
            await transaction.rollback();
            throw new AppError(
              409,
              `Cannot reduce stock for variant "${existing.sku}" to ${nextStock} because ${heldQty} unit(s) are currently reserved in active checkouts.`
            );
          }

          const attrsChanged =
            patch &&
            patch.attributes !== undefined &&
            (patch.combinationKey !== existing.combinationKey ||
              !areVariantAttributesIdentical(patch.attributes, existing.attributes));
          const skuChanged = patch && patch.sku !== undefined && patch.sku !== existing.sku;
          if (attrsChanged || skuChanged) {
            await transaction.rollback();
            throw new AppError(
              409,
              `Cannot change attributes or SKU of variant "${existing.sku}" while ${heldQty} unit(s) are currently reserved in active checkouts.`
            );
          }
        }

        if (patch && patch.sku !== undefined && patch.sku !== existing.sku) {
          customSkusToVerify.push(patch.sku);
        }

        projectedExisting.push({
          id: existing.id,
          attributes: nextAttrs,
          combinationKey: nextCombo,
          price: nextPrice,
          stock: nextStock,
          isActive: nextIsActive,
          sku: nextSku,
        });
      }

      for (const addition of variantAdditions) {
        if (addition.customSku) {
          customSkusToVerify.push(addition.customSku);
        }
      }

      const projectedAll = [
        ...projectedExisting,
        ...variantAdditions.map((a) => ({
          id: null,
          attributes: a.attributes,
          combinationKey: a.combinationKey,
          price: a.price,
          stock: a.stock,
          isActive: a.isActive,
          sku: a.customSku,
        })),
      ];

      if (projectedAll.length === 0) {
        await transaction.rollback();
        throw new AppError(409, 'A product must retain at least one variant.');
      }

      if (projectedAll.length > MAX_VARIANTS_PER_PRODUCT) {
        await transaction.rollback();
        throw new AppError(400, `A product cannot exceed ${MAX_VARIANTS_PER_PRODUCT} variants.`);
      }

      const consistency = validateVariantAttributeConsistency(projectedAll);
      if (!consistency.ok) {
        await transaction.rollback();
        throw new AppError(consistency.status || 400, consistency.message);
      }

      // Validate derived aggregate stock bounds before writing any variant mutations
      const derived = computeDerivedParentMetrics(projectedAll);

      // Verify no duplicate SKUs within the projected set itself
      const seenSkusInProduct = new Set();
      for (const v of projectedAll) {
        if (v.sku) {
          if (seenSkusInProduct.has(v.sku)) {
            await transaction.rollback();
            throw new AppError(409, `Duplicate SKU "${v.sku}" within product variants.`);
          }
          seenSkusInProduct.add(v.sku);
        }
      }

      if (customSkusToVerify.length > 0) {
        await ensureSkusNotInUseAcrossTables(customSkusToVerify, {
          transaction,
          excludeVariantIds: retainedIds,
          excludeProductId: product.id,
        });
      }

      // Generate SKUs for new variants without custom SKUs
      const usedSkus = new Set(seenSkusInProduct);
      usedSkus.add(product.sku);
      const baseCode = extractBaseCodeFromParentSku(product.sku, parentUpdates.category || product.category);

      const rowsToInsert = [];
      for (const addition of variantAdditions) {
        let finalSku = addition.customSku;
        if (!finalSku) {
          for (let attempt = 0; attempt < MAX_AUTO_SKU_RETRIES; attempt += 1) {
            const candidate = generateVariantSku({
              baseCode: attempt === 0 ? baseCode : generateBaseVariantCode(parentUpdates.category || product.category),
              attributes: addition.attributes,
              usedSkus,
            });
            const existingInVar = await ProductVariant.findOne({
              where: { sku: candidate },
              attributes: ['id'],
              transaction,
            });
            const existingInProd = existingInVar
              ? null
              : await Product.findOne({
                  where: { sku: candidate },
                  attributes: ['id'],
                  transaction,
                });
            if (!existingInVar && !existingInProd) {
              finalSku = candidate;
              break;
            }
          }
          if (!finalSku) {
            await transaction.rollback();
            throw new AppError(409, 'Failed to allocate unique SKU for new variant. Please retry.');
          }
        }

        rowsToInsert.push({
          productId: product.id,
          sku: finalSku,
          attributes: addition.attributes,
          combinationKey: addition.combinationKey,
          price: addition.price,
          stock: addition.stock,
          isActive: addition.isActive,
        });
      }

      // Apply variant deletions, updates, and additions atomically
      if (removeSet.size > 0) {
        await ProductVariant.destroy({
          where: {
            id: { [Op.in]: Array.from(removeSet) },
            productId: product.id,
          },
          transaction,
        });
      }

      for (const patch of variantUpdates) {
        const variantRecord = existingById.get(patch.id);
        if (patch.attributes !== undefined) variantRecord.attributes = patch.attributes;
        if (patch.combinationKey !== undefined) variantRecord.combinationKey = patch.combinationKey;
        if (patch.price !== undefined) variantRecord.price = patch.price;
        if (patch.stock !== undefined) variantRecord.stock = patch.stock;
        if (patch.isActive !== undefined) variantRecord.isActive = patch.isActive;
        if (patch.sku !== undefined) variantRecord.sku = patch.sku;
        await variantRecord.save({ transaction });
      }

      const insertedVariants =
        rowsToInsert.length > 0
          ? await ProductVariant.bulkCreate(rowsToInsert, { transaction, returning: true })
          : [];

      // Update allowed parent fields & derived compatibility columns
      if (parentUpdates.name !== undefined) product.name = parentUpdates.name;
      if (parentUpdates.desc !== undefined) product.desc = parentUpdates.desc;
      if (parentUpdates.category !== undefined) product.category = parentUpdates.category;
      if (parentUpdates.imgs !== undefined) product.imgs = parentUpdates.imgs;
      if (parentUpdates.facetsPatch !== undefined) {
        product.facets = mergeFacetsSafely(product.facets, parentUpdates.facetsPatch);
      }
      if (parentUpdates.isFinalSale !== undefined) product.isFinalSale = parentUpdates.isFinalSale;
      if (parentUpdates.isPre !== undefined) product.isPre = parentUpdates.isPre;

      let detachedImageIds = [];
      let attachedImages =
        product.imageMode === IMAGE_MODES.LEGACY && parentUpdates.imageAssetIds === undefined
          ? []
          : null;
      if (parentUpdates.imageAssetIds !== undefined) {
        const imgResult = await reconcileProductImagesInTransaction({
          product,
          imageAssetIds: parentUpdates.imageAssetIds,
          sellerId,
          retainLegacyImgs: parentUpdates.retainLegacyImgs,
          transaction,
        });
        detachedImageIds = imgResult.detachedImageIds;
        attachedImages = imgResult.attachedImages || [];
      }

      const finalVariants = [
        ...existingVariants.filter((v) => !removeSet.has(v.id)),
        ...insertedVariants,
      ];

      const attachedImagesInTx =
        attachedImages !== null
          ? attachedImages
          : product.imageMode === IMAGE_MODES.MANAGED
            ? await ProductImage.findAll({
                where: { productId: product.id, state: IMAGE_STATES.ATTACHED },
                order: [['sortOrder', 'ASC'], ['id', 'ASC']],
                transaction,
              })
            : [];

      const requestedStatus = parentUpdates.status;
      const nextStatus = deriveProductLifecycleStatus({
        currentStatus: product.status,
        requestedStatus,
        inventoryMode: INVENTORY_MODES.VARIANT,
        variants: finalVariants,
      });

      const pubCheck = validatePublishEligibility(product, {
        status: nextStatus,
        explicitStatus: requestedStatus,
        name: product.name,
        desc: product.desc,
        category: product.category,
        imgs: product.imgs,
        imageMode: product.imageMode,
        attachedImages: attachedImagesInTx,
        attachedImageCount: attachedImagesInTx.length,
        variants: finalVariants,
        heldQtyByVariantId,
      });

      if (!pubCheck.ok) {
        await transaction.rollback();
        throw new AppError(pubCheck.status, pubCheck.message);
      }

      product.status = nextStatus;
      product.price = derived.price;
      product.pStock = derived.pStock;
      product.changed('updatedAt', true);

      await product.save({ transaction });
      await transaction.commit();
      hasCommitted = true;

      committedProductId = product.id;
      postCommitDetachedIds = detachedImageIds;
      if (attachedImages !== null) {
        const committedVariants = [
          ...existingVariants.filter((v) => !removeSet.has(v.id)),
          ...insertedVariants,
        ].sort(
          (a, b) =>
            new Date(a.createdAt) - new Date(b.createdAt) ||
            String(a.id).localeCompare(String(b.id))
        );
        product.setDataValue('variants', committedVariants);
        product.setDataValue('images', attachedImages);
        fallbackSnapshot = product;
      }
    } else {
      // --- LEGACY PRODUCT UPDATE PATH ---
      const validation = validateUpdateLegacyProductPayload(payload, product);
      if (!validation.ok) {
        await transaction.rollback();
        throw new AppError(validation.status, validation.message);
      }

      const { updates, expectedUpdatedAt } = validation.value;

      if (expectedUpdatedAt !== null) {
        if (new Date(expectedUpdatedAt).getTime() !== new Date(product.updatedAt).getTime()) {
          await transaction.rollback();
          throw new AppError(409, 'Product has been modified since it was loaded. Please refresh and try again.');
        }
      }

      if (updates.sku !== undefined && updates.sku !== product.sku) {
        await ensureSkusNotInUseAcrossTables([updates.sku], {
          transaction,
          excludeProductId: product.id,
        });
      }

      const heldLegacyReservations = await InventoryReservation.findAll({
        where: {
          productId: product.id,
          variantId: null,
          state: RESERVATION_STATES.HELD,
        },
        order: [['id', 'ASC']],
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      const heldLegacyQty = heldLegacyReservations.reduce(
        (sum, r) => sum + Number(r.quantity),
        0
      );

      if (heldLegacyQty > 0) {
        if (updates.pStock !== undefined && Number(updates.pStock) < heldLegacyQty) {
          await transaction.rollback();
          throw new AppError(
            409,
            `Cannot reduce stock to ${updates.pStock} because ${heldLegacyQty} unit(s) are currently reserved in active checkouts.`
          );
        }
        if (updates.sku !== undefined && updates.sku !== product.sku) {
          await transaction.rollback();
          throw new AppError(
            409,
            `Cannot change SKU while ${heldLegacyQty} unit(s) are currently reserved in active checkouts.`
          );
        }
      }

      if (updates.name !== undefined) product.name = updates.name;
      if (updates.desc !== undefined) product.desc = updates.desc;
      if (updates.sku !== undefined) product.sku = updates.sku;
      if (updates.price !== undefined) product.price = updates.price;
      if (updates.pStock !== undefined) product.pStock = updates.pStock;
      if (updates.category !== undefined) product.category = updates.category;
      if (updates.isPre !== undefined) product.isPre = updates.isPre;
      if (updates.isFinalSale !== undefined) product.isFinalSale = updates.isFinalSale;
      if (updates.imgs !== undefined) product.imgs = updates.imgs;
      if (updates.facetsPatch !== undefined) {
        product.facets = mergeFacetsSafely(product.facets, updates.facetsPatch);
      }

      product.status = deriveProductLifecycleStatus({
        currentStatus: product.status,
        requestedStatus: updates.status,
        inventoryMode: INVENTORY_MODES.LEGACY,
        pStock: product.pStock,
        isPre: product.isPre,
      });

      let legacyDetachedImageIds = [];
      let legacyAttachedImages =
        product.imageMode === IMAGE_MODES.LEGACY && updates.imageAssetIds === undefined ? [] : null;
      if (updates.imageAssetIds !== undefined) {
        const imgResult = await reconcileProductImagesInTransaction({
          product,
          imageAssetIds: updates.imageAssetIds,
          sellerId,
          retainLegacyImgs: updates.retainLegacyImgs,
          transaction,
        });
        legacyDetachedImageIds = imgResult.detachedImageIds;
        legacyAttachedImages = imgResult.attachedImages || [];
      }

      await product.save({ transaction });
      await transaction.commit();
      hasCommitted = true;

      committedProductId = product.id;
      postCommitDetachedIds = legacyDetachedImageIds;
      if (legacyAttachedImages !== null) {
        product.setDataValue('variants', []);
        product.setDataValue('images', legacyAttachedImages);
        fallbackSnapshot = product;
      }
    }
  } catch (error) {
    if (!hasCommitted && !transaction.finished) {
      await transaction.rollback();
    }

    if (error.isAppError) {
      throw error;
    }

    if (error.name === 'SequelizeUniqueConstraintError') {
      const constraint = error.parent?.constraint || '';
      if (constraint === 'product_variants_product_id_combination_key_key') {
        throw new AppError(409, 'Duplicate variant attribute combination for this product.');
      }
      throw new AppError(409, 'A product or variant with this SKU already exists.');
    }

    if (
      error.name === 'SequelizeForeignKeyConstraintError' ||
      error.parent?.code === '23503' ||
      error.parent?.code === '23001'
    ) {
      throw new AppError(
        409,
        'Cannot permanently delete one or more variants because they are referenced by cart, order, or reservation records. Disable the variant instead.'
      );
    }

    throw error;
  }

  if (postCommitDetachedIds.length > 0) {
    await safelyDeletePendingImages(postCommitDetachedIds).catch(() => {});
  }

  try {
    return await retrieveProduct({ productId: committedProductId, sellerId });
  } catch (readErr) {
    console.warn(
      `Post-commit retrieval failed for updated product ${committedProductId}:`,
      readErr.message
    );
    if (fallbackSnapshot) {
      return fallbackSnapshot;
    }
    throw new AppError(
      503,
      'Product changes were saved, but the updated record could not be loaded right now. Check My Products to verify.',
      { committed: true }
    );
  }
}

async function deleteManagedProduct({ productId, sellerId }) {
  if (!isValidUuid(productId)) {
    throw new AppError(400, 'Invalid product ID format.');
  }

  const transaction = await sequelize.transaction();
  try {
    const product = await Product.findOne({
      where: { id: productId, sellerId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    if (!product) {
      await transaction.rollback();
      throw new AppError(404, 'Product not found or unauthorized.');
    }

    if (product.status !== 'DRAFT') {
      await transaction.rollback();
      throw new AppError(
        409,
        'Only DRAFT products can be permanently deleted. Please unpublish the product to DRAFT instead.'
      );
    }

    // Lock variants in deterministic id ASC order before checking protected dependencies
    await ProductVariant.findAll({
      where: { productId: product.id },
      order: [['id', 'ASC']],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    // With ON DELETE RESTRICT foreign keys and FOR UPDATE on the parent product & variants,
    // concurrent inserts into order_items/cart_items/reviews/inventory_reservations block until commit/rollback.
    const orderCount = await OrderItem.count({ where: { productId: product.id }, transaction });
    const cartCount = await CartItem.count({ where: { productId: product.id }, transaction });
    const reviewCount = await Review.count({ where: { productId: product.id }, transaction });
    const reservationCount = await InventoryReservation.count({
      where: { productId: product.id },
      transaction,
    });

    if (orderCount > 0 || cartCount > 0 || reviewCount > 0 || reservationCount > 0) {
      await transaction.rollback();
      throw new AppError(
        409,
        'Cannot permanently delete product because it has protected order, reservation, cart, or review records. Keep it unpublished as DRAFT instead.'
      );
    }

    const attachedImages = await ProductImage.findAll({
      where: { productId: product.id },
      order: [['id', 'ASC']],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    const detachedImageIds = [];
    const detachTime = new Date();
    for (const img of attachedImages) {
      img.state = IMAGE_STATES.DELETE_PENDING;
      img.productId = null;
      img.sortOrder = null;
      img.deleteRequestedAt = img.deleteRequestedAt || detachTime;
      await img.save({ transaction });
      detachedImageIds.push(img.id);
    }

    await ProductVariant.destroy({
      where: { productId: product.id },
      transaction,
    });

    await product.destroy({ transaction });
    await transaction.commit();

    if (detachedImageIds.length > 0) {
      await safelyDeletePendingImages(detachedImageIds).catch(() => {});
    }

    return { id: product.id, deleted: true };
  } catch (error) {
    if (!transaction.finished) {
      await transaction.rollback();
    }

    if (error.isAppError) {
      throw error;
    }

    if (
      error.name === 'SequelizeForeignKeyConstraintError' ||
      error.parent?.code === '23503' ||
      error.parent?.code === '23001'
    ) {
      throw new AppError(
        409,
        'Cannot permanently delete product because it is referenced by protected records. Unpublish to DRAFT instead.'
      );
    }

    throw error;
  }
}

module.exports = {
  AppError,
  computeDerivedParentMetrics,
  mergeFacetsSafely,
  attachSellerAvailabilityMetrics,
  getSellerProductById,
  createManagedProduct,
  updateManagedProduct,
  deleteManagedProduct,
};
