const { Op } = require('sequelize');
const {
  sequelize,
  Product,
  ProductVariant,
  OrderItem,
  CartItem,
  Review,
} = require('../models');
const {
  INVENTORY_MODES,
  MAX_VARIANTS_PER_PRODUCT,
} = require('../constants/productConstants');
const {
  isValidUuid,
  comparePriceStrings,
  validateVariantAttributeConsistency,
  validateCreateProductPayload,
  validateUpdateVariantManagedProductPayload,
  validateUpdateLegacyProductPayload,
} = require('../validators/productValidator');
const {
  generateParentReferenceSku,
  generateBaseVariantCode,
  extractBaseCodeFromParentSku,
  generateVariantSku,
} = require('../utils/skuGenerator');

class AppError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.isAppError = true;
  }
}

const MAX_AUTO_SKU_RETRIES = 5;

function computeDerivedParentMetrics(variants) {
  const activeVariants = variants.filter((v) => v.isActive !== false);
  const pricePool = activeVariants.length > 0 ? activeVariants : variants;

  let minPrice = pricePool[0].price;
  for (const variant of pricePool) {
    if (comparePriceStrings(variant.price, minPrice) < 0) {
      minPrice = variant.price;
    }
  }

  let totalStock = 0;
  for (const variant of activeVariants) {
    totalStock += Number(variant.stock);
  }

  return {
    price: minPrice,
    pStock: totalStock,
  };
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
    ],
    order: [
      [{ model: ProductVariant, as: 'variants' }, 'createdAt', 'ASC'],
      [{ model: ProductVariant, as: 'variants' }, 'id', 'ASC'],
    ],
  });

  if (!product) {
    throw new AppError(404, 'Product not found or unauthorized.');
  }

  return product;
}

async function createManagedProduct({ sellerId, payload, skuGenerator = {} }) {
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

  for (let attempt = 1; attempt <= MAX_AUTO_SKU_RETRIES; attempt += 1) {
    const transaction = await sequelize.transaction();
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
          price: derived.price,
          pStock: derived.pStock,
        },
        { transaction }
      );

      const batchTimestamp = Date.now();
      await ProductVariant.bulkCreate(
        variantRows.map((v, idx) => ({
          ...v,
          productId: createdProduct.id,
          createdAt: new Date(batchTimestamp + idx),
          updatedAt: new Date(batchTimestamp + idx),
        })),
        { transaction }
      );

      await transaction.commit();
      return await getSellerProductById({ productId: createdProduct.id, sellerId });
    } catch (error) {
      await transaction.rollback();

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

  throw new AppError(409, 'Unable to allocate unique SKUs after multiple attempts. Please retry.');
}

async function updateManagedProduct({ productId, sellerId, payload }) {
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
        order: [['createdAt', 'ASC']],
      });

      const existingById = new Map(existingVariants.map((v) => [v.id, v]));
      const removeSet = new Set(removeVariantIds);

      for (const removeId of removeSet) {
        if (!existingById.has(removeId)) {
          await transaction.rollback();
          throw new AppError(404, 'Variant not found for this product.');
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

      if (rowsToInsert.length > 0) {
        await ProductVariant.bulkCreate(rowsToInsert, { transaction });
      }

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
      if (parentUpdates.status !== undefined) product.status = parentUpdates.status;

      const derived = computeDerivedParentMetrics(projectedAll);
      product.price = derived.price;
      product.pStock = derived.pStock;
      product.changed('updatedAt', true);

      await product.save({ transaction });
      await transaction.commit();

      return await getSellerProductById({ productId: product.id, sellerId });
    }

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

    if (updates.name !== undefined) product.name = updates.name;
    if (updates.desc !== undefined) product.desc = updates.desc;
    if (updates.sku !== undefined) product.sku = updates.sku;
    if (updates.price !== undefined) product.price = updates.price;
    if (updates.pStock !== undefined) product.pStock = updates.pStock;
    if (updates.category !== undefined) product.category = updates.category;
    if (updates.status !== undefined) product.status = updates.status;
    if (updates.isPre !== undefined) product.isPre = updates.isPre;
    if (updates.isFinalSale !== undefined) product.isFinalSale = updates.isFinalSale;
    if (updates.imgs !== undefined) product.imgs = updates.imgs;
    if (updates.facetsPatch !== undefined) {
      product.facets = mergeFacetsSafely(product.facets, updates.facetsPatch);
    }

    await product.save({ transaction });
    await transaction.commit();

    return await getSellerProductById({ productId: product.id, sellerId });
  } catch (error) {
    if (!transaction.finished) {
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

    throw error;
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

    // With ON DELETE RESTRICT foreign keys and FOR UPDATE on the parent product,
    // concurrent inserts into order_items/cart_items/reviews block until commit/rollback.
    const orderCount = await OrderItem.count({ where: { productId: product.id }, transaction });
    const cartCount = await CartItem.count({ where: { productId: product.id }, transaction });
    const reviewCount = await Review.count({ where: { productId: product.id }, transaction });

    if (orderCount > 0 || cartCount > 0 || reviewCount > 0) {
      await transaction.rollback();
      throw new AppError(
        409,
        'Cannot permanently delete product because it has protected order, cart, or review records. Keep it unpublished as DRAFT instead.'
      );
    }

    await ProductVariant.destroy({
      where: { productId: product.id },
      transaction,
    });

    await product.destroy({ transaction });
    await transaction.commit();

    return { id: product.id, deleted: true };
  } catch (error) {
    if (!transaction.finished) {
      await transaction.rollback();
    }

    if (error.isAppError) {
      throw error;
    }

    if (error.name === 'SequelizeForeignKeyConstraintError' || error.parent?.code === '23503') {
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
  getSellerProductById,
  createManagedProduct,
  updateManagedProduct,
  deleteManagedProduct,
};
