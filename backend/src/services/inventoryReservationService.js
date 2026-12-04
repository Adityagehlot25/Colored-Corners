const crypto = require('crypto');
const { Op } = require('sequelize');
const {
  sequelize,
  Order,
  OrderItem,
  Product,
  ProductVariant,
  InventoryReservation,
} = require('../models');
const { INVENTORY_MODES, MAX_PG_INT } = require('../constants/productConstants');
const { RESERVATION_STATES, getReservationTtlSeconds } = require('../constants/commerceConstants');
const { isValidUuid } = require('../validators/productValidator');
const { AppError } = require('../utils/appError');
const { computeDerivedParentMetrics } = require('../utils/productMetrics');

/**
 * Global Locking Hierarchy (Cycle-Free DAG):
 *   1. Order (by id ASC, FOR UPDATE)
 *   2. Product (sorted by id ASC, FOR UPDATE)
 *   3. ProductVariant (sorted by id ASC, FOR UPDATE)
 *   4. InventoryReservation (sorted by id ASC, FOR UPDATE)
 *   5. ProductImage (sorted by id ASC, FOR UPDATE)
 *
 * Caller Transaction Contract:
 *   All mutating reservation primitives REQUIRE an active caller-owned Sequelize transaction.
 *   They never open, commit, or roll back transactions on behalf of the caller.
 */

function requireCallerTransaction(transaction, fnName) {
  if (!transaction || typeof transaction !== 'object' || transaction.finished) {
    throw new Error(`${fnName} requires an active caller-owned Sequelize transaction.`);
  }
}

async function getDatabaseNow(transaction = null) {
  const [rows] = await sequelize.query('SELECT clock_timestamp() AS "dbNow";', {
    ...(transaction ? { transaction } : {}),
  });
  return new Date(rows[0].dbNow);
}

function resolveEffectiveTimestamp(now, dbNow) {
  if (now === undefined || now === null) {
    return dbNow;
  }
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new AppError(400, 'Timestamp override must be a valid Date instance.');
  }
  return now;
}

/**
 * Resolves an authoritative Product or ProductVariant inventory target.
 * Enforces inventoryMode compatibility and parent/variant ownership.
 */
async function resolveInventoryTarget({ productId, variantId = null, transaction = null, lock = false } = {}) {
  if (!isValidUuid(productId)) {
    throw new AppError(400, 'Invalid product ID format.');
  }

  const hasVariantId = variantId !== null && variantId !== undefined;
  if (hasVariantId && !isValidUuid(variantId)) {
    throw new AppError(400, 'Invalid variant ID format.');
  }

  if (lock) {
    requireCallerTransaction(transaction, 'resolveInventoryTarget(lock: true)');
  }

  const queryOpts = {
    ...(transaction ? { transaction } : {}),
    ...(lock ? { lock: transaction.LOCK.UPDATE } : {}),
  };

  const product = await Product.findByPk(productId, queryOpts);
  if (!product) {
    throw new AppError(404, 'Product not found.');
  }

  if (product.inventoryMode === INVENTORY_MODES.LEGACY) {
    if (hasVariantId) {
      throw new AppError(400, 'Legacy products cannot target a variantId.');
    }
    return {
      inventoryMode: INVENTORY_MODES.LEGACY,
      targetType: 'LEGACY',
      targetKey: `product:${product.id}`,
      product,
      variant: null,
      physicalStock: Number(product.pStock),
      isVariantActive: true,
    };
  }

  if (product.inventoryMode === INVENTORY_MODES.VARIANT) {
    if (!hasVariantId) {
      throw new AppError(400, 'Variant-managed products require a valid variantId.');
    }

    const variant = await ProductVariant.findOne({
      where: { id: variantId, productId: product.id },
      ...queryOpts,
    });

    if (!variant) {
      throw new AppError(404, 'Variant not found for this product.');
    }

    return {
      inventoryMode: INVENTORY_MODES.VARIANT,
      targetType: 'VARIANT',
      targetKey: `variant:${variant.id}`,
      product,
      variant,
      physicalStock: Number(variant.stock),
      isVariantActive: variant.isActive !== false,
    };
  }

  throw new AppError(400, `Unsupported inventoryMode "${product.inventoryMode}".`);
}

/**
 * Retrieves summed HELD reservation quantities grouped by variantId and legacy productId.
 * Callers performing mutations MUST acquire Product/ProductVariant LOCK.UPDATE locks first.
 */
async function getHeldReservedQuantityMap({
  legacyProductIds = [],
  variantIds = [],
  transaction = null,
} = {}) {
  const byVariantId = new Map();
  const byLegacyProductId = new Map();

  const uniqueVariantIds = Array.from(new Set(variantIds.filter(Boolean))).sort();
  if (uniqueVariantIds.length > 0) {
    const [variantRows] = await sequelize.query(
      `SELECT "variantId", COALESCE(SUM("quantity"), 0)::bigint AS "reservedQty"
       FROM "public"."inventory_reservations"
       WHERE "state" = :heldState
         AND "variantId" IN (:variantIds)
       GROUP BY "variantId";`,
      {
        replacements: {
          heldState: RESERVATION_STATES.HELD,
          variantIds: uniqueVariantIds,
        },
        ...(transaction ? { transaction } : {}),
      }
    );

    for (const row of variantRows) {
      const qty = Number(row.reservedQty);
      if (!Number.isSafeInteger(qty) || qty < 0) {
        throw new Error(`Invalid reserved quantity aggregate for variant ${row.variantId}.`);
      }
      byVariantId.set(row.variantId, qty);
    }
  }

  const uniqueLegacyIds = Array.from(new Set(legacyProductIds.filter(Boolean))).sort();
  if (uniqueLegacyIds.length > 0) {
    const [legacyRows] = await sequelize.query(
      `SELECT "productId", COALESCE(SUM("quantity"), 0)::bigint AS "reservedQty"
       FROM "public"."inventory_reservations"
       WHERE "state" = :heldState
         AND "variantId" IS NULL
         AND "productId" IN (:legacyProductIds)
       GROUP BY "productId";`,
      {
        replacements: {
          heldState: RESERVATION_STATES.HELD,
          legacyProductIds: uniqueLegacyIds,
        },
        ...(transaction ? { transaction } : {}),
      }
    );

    for (const row of legacyRows) {
      const qty = Number(row.reservedQty);
      if (!Number.isSafeInteger(qty) || qty < 0) {
        throw new Error(`Invalid reserved quantity aggregate for legacy product ${row.productId}.`);
      }
      byLegacyProductId.set(row.productId, qty);
    }
  }

  return { byVariantId, byLegacyProductId };
}

/**
 * Computes physical, held-reserved, available, and purchasable stock for one inventory target.
 */
async function getAvailableInventory({ productId, variantId = null, transaction = null, lock = false } = {}) {
  const target = await resolveInventoryTarget({ productId, variantId, transaction, lock });

  const heldMap = await getHeldReservedQuantityMap({
    legacyProductIds: target.variant ? [] : [target.product.id],
    variantIds: target.variant ? [target.variant.id] : [],
    transaction,
  });

  const reservedStock = target.variant
    ? heldMap.byVariantId.get(target.variant.id) || 0
    : heldMap.byLegacyProductId.get(target.product.id) || 0;

  const availableStock = Math.max(0, target.physicalStock - reservedStock);
  const isProductActive = target.product.status === 'ACTIVE';
  const isVariantActive = target.isVariantActive;
  const isPurchasable = isProductActive && isVariantActive;
  const purchasableStock = isPurchasable ? availableStock : 0;

  return {
    inventoryMode: target.inventoryMode,
    productId: target.product.id,
    variantId: target.variant ? target.variant.id : null,
    physicalStock: target.physicalStock,
    reservedStock,
    availableStock,
    purchasableStock,
    isProductActive,
    isVariantActive,
    isPurchasable,
    product: target.product,
    variant: target.variant,
  };
}

/**
 * Computes customer-facing availability summary for an entire product without altering
 * seller-facing derived physical metrics (`Product.pStock`).
 */
async function getProductAvailableInventorySummary({ productId, transaction = null, lock = false } = {}) {
  if (!isValidUuid(productId)) {
    throw new AppError(400, 'Invalid product ID format.');
  }
  if (lock) {
    requireCallerTransaction(transaction, 'getProductAvailableInventorySummary(lock: true)');
  }

  const product = await Product.findByPk(productId, {
    ...(transaction ? { transaction } : {}),
    ...(lock ? { lock: transaction.LOCK.UPDATE } : {}),
  });

  if (!product) {
    throw new AppError(404, 'Product not found.');
  }

  if (product.inventoryMode === INVENTORY_MODES.LEGACY) {
    const heldMap = await getHeldReservedQuantityMap({
      legacyProductIds: [product.id],
      transaction,
    });
    const physicalStockTotal = Number(product.pStock);
    const reservedStockTotal = heldMap.byLegacyProductId.get(product.id) || 0;
    const availableStockTotal = Math.max(0, physicalStockTotal - reservedStockTotal);
    const isProductActive = product.status === 'ACTIVE';

    return {
      productId: product.id,
      inventoryMode: INVENTORY_MODES.LEGACY,
      productStatus: product.status,
      physicalStockTotal,
      reservedStockTotal,
      availableStockTotal,
      purchasableStockTotal: isProductActive ? availableStockTotal : 0,
      variants: [],
    };
  }

  const variants = await ProductVariant.findAll({
    where: { productId: product.id },
    order: [['id', 'ASC']],
    ...(transaction ? { transaction } : {}),
    ...(lock ? { lock: transaction.LOCK.UPDATE } : {}),
  });

  const heldMap = await getHeldReservedQuantityMap({
    variantIds: variants.map((v) => v.id),
    transaction,
  });

  let physicalStockTotal = 0;
  let reservedStockTotal = 0;
  let availableStockTotal = 0;
  let purchasableStockTotal = 0;
  const isProductActive = product.status === 'ACTIVE';

  const variantSummaries = variants.map((variant) => {
    const physicalStock = Number(variant.stock);
    const reservedStock = heldMap.byVariantId.get(variant.id) || 0;
    const availableStock = Math.max(0, physicalStock - reservedStock);
    const isVariantActive = variant.isActive !== false;
    const isPurchasable = isProductActive && isVariantActive;
    const purchasableStock = isPurchasable ? availableStock : 0;

    if (isVariantActive) {
      physicalStockTotal += physicalStock;
      availableStockTotal += availableStock;
      purchasableStockTotal += purchasableStock;
    }
    reservedStockTotal += reservedStock;

    return {
      variantId: variant.id,
      sku: variant.sku,
      attributes: variant.attributes,
      isActive: isVariantActive,
      physicalStock,
      reservedStock,
      availableStock,
      purchasableStock,
    };
  });

  return {
    productId: product.id,
    inventoryMode: INVENTORY_MODES.VARIANT,
    productStatus: product.status,
    physicalStockTotal,
    reservedStockTotal,
    availableStockTotal,
    purchasableStockTotal,
    variants: variantSummaries,
  };
}

/**
 * Atomically creates HELD inventory reservations for all OrderItems of a PENDING order.
 * Enforces deterministic locking Order -> Product(id ASC) -> ProductVariant(id ASC) -> InventoryReservation,
 * aggregates duplicate targets before checking availability, and rolls back nothing itself (caller owns tx).
 */
async function createReservationsForOrder({
  orderId,
  ttlSeconds = undefined,
  now = null,
  requireActiveListing = true,
  transaction,
} = {}) {
  requireCallerTransaction(transaction, 'createReservationsForOrder');

  if (!isValidUuid(orderId)) {
    throw new AppError(400, 'Invalid order ID format.');
  }

  let effectiveTtlSeconds;
  try {
    effectiveTtlSeconds = getReservationTtlSeconds(ttlSeconds);
  } catch (err) {
    throw new AppError(400, err.message);
  }

  // 1. Lock Order
  const order = await Order.findByPk(orderId, {
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (!order) {
    throw new AppError(404, 'Order not found.');
  }
  if (order.status !== 'PENDING') {
    throw new AppError(409, `Cannot reserve inventory for an order in "${order.status}" state.`);
  }

  // 2. Load OrderItems for this Order
  const orderItems = await OrderItem.findAll({
    where: { orderId: order.id },
    order: [['id', 'ASC']],
    transaction,
  });
  if (orderItems.length === 0) {
    throw new AppError(400, 'Order contains no items to reserve.');
  }

  for (const item of orderItems) {
    if (!Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > MAX_PG_INT) {
      throw new AppError(400, `Invalid quantity on order item ${item.id}.`);
    }
  }

  // 3. Lock all Products in deterministic sorted id ASC order
  const sortedProductIds = Array.from(new Set(orderItems.map((i) => i.productId))).sort();
  const lockedProducts = await Product.findAll({
    where: { id: { [Op.in]: sortedProductIds } },
    order: [['id', 'ASC']],
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  const productById = new Map(lockedProducts.map((p) => [p.id, p]));

  for (const pid of sortedProductIds) {
    if (!productById.has(pid)) {
      throw new AppError(404, `Product ${pid} not found.`);
    }
  }

  // Validate compatibility mode vs variantId presence and collect variant IDs
  const neededVariantIds = new Set();
  for (const item of orderItems) {
    const product = productById.get(item.productId);
    if (product.inventoryMode === INVENTORY_MODES.VARIANT) {
      if (!item.variantId) {
        throw new AppError(400, `Order item for "${product.name}" is missing a variantId.`);
      }
      neededVariantIds.add(item.variantId);
    } else if (product.inventoryMode === INVENTORY_MODES.LEGACY) {
      if (item.variantId !== null && item.variantId !== undefined) {
        throw new AppError(400, `Legacy product "${product.name}" cannot reference a variantId.`);
      }
    } else {
      throw new AppError(400, `Unsupported inventoryMode "${product.inventoryMode}".`);
    }
  }

  // 4. Lock all ProductVariants in deterministic sorted id ASC order
  const sortedVariantIds = Array.from(neededVariantIds).sort();
  const lockedVariants = sortedVariantIds.length > 0
    ? await ProductVariant.findAll({
        where: { id: { [Op.in]: sortedVariantIds } },
        order: [['id', 'ASC']],
        transaction,
        lock: transaction.LOCK.UPDATE,
      })
    : [];
  const variantById = new Map(lockedVariants.map((v) => [v.id, v]));

  for (const item of orderItems) {
    if (item.variantId) {
      const variant = variantById.get(item.variantId);
      if (!variant || variant.productId !== item.productId) {
        throw new AppError(409, 'Variant does not exist or does not belong to the specified product.');
      }
    }
  }

  // 5. Reject duplicate reservations for any orderItem
  const orderItemIds = orderItems.map((i) => i.id).sort();
  const existingReservations = await InventoryReservation.findAll({
    where: { orderItemId: { [Op.in]: orderItemIds } },
    order: [['id', 'ASC']],
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (existingReservations.length > 0) {
    throw new AppError(409, 'Inventory reservations already exist for this order.');
  }

  // 6. Aggregate requested quantities per inventory target before availability validation
  const aggregatedTargets = new Map();
  const legacyProductIdsToQuery = [];

  for (const item of orderItems) {
    const product = productById.get(item.productId);
    const variant = item.variantId ? variantById.get(item.variantId) : null;
    const targetKey = variant ? `variant:${variant.id}` : `product:${product.id}`;

    const existing = aggregatedTargets.get(targetKey);
    if (existing) {
      const nextQty = existing.requestedQty + item.quantity;
      if (!Number.isSafeInteger(nextQty) || nextQty > MAX_PG_INT) {
        throw new AppError(400, 'Requested reservation quantity exceeds integer bounds.');
      }
      existing.requestedQty = nextQty;
    } else {
      if (!variant) {
        legacyProductIdsToQuery.push(product.id);
      }
      aggregatedTargets.set(targetKey, {
        product,
        variant,
        requestedQty: item.quantity,
      });
    }
  }

  // 7. Re-read authoritative HELD quantities under Product + Variant locks and validate all targets
  const heldMap = await getHeldReservedQuantityMap({
    legacyProductIds: legacyProductIdsToQuery,
    variantIds: sortedVariantIds,
    transaction,
  });

  for (const target of aggregatedTargets.values()) {
    const { product, variant, requestedQty } = target;

    if (requireActiveListing && product.status !== 'ACTIVE') {
      throw new AppError(409, `Product "${product.name}" is not active for checkout reservation.`);
    }

    if (variant && variant.isActive === false) {
      throw new AppError(409, `Variant "${variant.sku}" is currently disabled and cannot be reserved.`);
    }

    const physicalStock = variant ? Number(variant.stock) : Number(product.pStock);
    const heldQty = variant
      ? heldMap.byVariantId.get(variant.id) || 0
      : heldMap.byLegacyProductId.get(product.id) || 0;
    const availableStock = physicalStock - heldQty;

    if (availableStock < requestedQty || availableStock <= 0) {
      const safeAvailable = Math.max(0, availableStock);
      throw new AppError(
        409,
        `Insufficient available stock for "${product.name}"${variant ? ` (${variant.sku})` : ''}. Available: ${safeAvailable}, requested: ${requestedQty}.`
      );
    }
  }

  // 8. Compute server/database expiry timestamp and insert reservations atomically
  const dbNow = await getDatabaseNow(transaction);
  const effectiveNow = resolveEffectiveTimestamp(now, dbNow);
  const expiresAt = new Date(effectiveNow.getTime() + effectiveTtlSeconds * 1000);

  const created = await InventoryReservation.bulkCreate(
    orderItems.map((item) => ({
      id: crypto.randomUUID(),
      orderId: order.id,
      orderItemId: item.id,
      productId: item.productId,
      variantId: item.variantId ?? null,
      quantity: item.quantity,
      state: RESERVATION_STATES.HELD,
      expiresAt,
      finalizedAt: null,
    })),
    { transaction, returning: true }
  );

  return created;
}

/**
 * Helper to acquire strict Order -> Product(id ASC) -> ProductVariant(id ASC) -> InventoryReservation(id ASC)
 * locks for an existing Order's reservations.
 */
async function lockOrderWithReservations({
  orderId,
  lockAllProductVariants = false,
  transaction,
}) {
  const order = await Order.findByPk(orderId, {
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (!order) {
    throw new AppError(404, 'Order not found.');
  }

  // Discover target products without locking reservations yet so lock order remains top-down
  const prelimReservations = await InventoryReservation.findAll({
    where: { orderId: order.id },
    attributes: ['id', 'productId', 'variantId'],
    order: [['id', 'ASC']],
    transaction,
  });

  if (prelimReservations.length === 0) {
    throw new AppError(404, 'No inventory reservations found for this order.');
  }

  const sortedProductIds = Array.from(new Set(prelimReservations.map((r) => r.productId))).sort();
  const lockedProducts = await Product.findAll({
    where: { id: { [Op.in]: sortedProductIds } },
    order: [['id', 'ASC']],
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  const productById = new Map(lockedProducts.map((p) => [p.id, p]));

  let lockedVariants = [];
  if (lockAllProductVariants) {
    const variantProductIds = lockedProducts
      .filter((p) => p.inventoryMode === INVENTORY_MODES.VARIANT)
      .map((p) => p.id);
    if (variantProductIds.length > 0) {
      lockedVariants = await ProductVariant.findAll({
        where: { productId: { [Op.in]: variantProductIds } },
        order: [['id', 'ASC']],
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
    }
  } else {
    const sortedVariantIds = Array.from(
      new Set(prelimReservations.map((r) => r.variantId).filter(Boolean))
    ).sort();
    if (sortedVariantIds.length > 0) {
      lockedVariants = await ProductVariant.findAll({
        where: { id: { [Op.in]: sortedVariantIds } },
        order: [['id', 'ASC']],
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
    }
  }
  const variantById = new Map(lockedVariants.map((v) => [v.id, v]));

  const reservations = await InventoryReservation.findAll({
    where: { orderId: order.id },
    order: [['id', 'ASC']],
    transaction,
    lock: transaction.LOCK.UPDATE,
  });

  return { order, reservations, productById, lockedVariants, variantById };
}

/**
 * Consumes HELD reservations for an order and deducts physical stock exactly once
 * within the caller-owned transaction. Recomputes parent physical metrics (`pStock`, `price`)
 * for affected VARIANT products without triggering Phase 4D auto-status transitions.
 */
async function consumeOrderReservations({ orderId, now = null, transaction } = {}) {
  requireCallerTransaction(transaction, 'consumeOrderReservations');

  if (!isValidUuid(orderId)) {
    throw new AppError(400, 'Invalid order ID format.');
  }

  const {
    reservations,
    productById,
    lockedVariants,
    variantById,
  } = await lockOrderWithReservations({
    orderId,
    lockAllProductVariants: true,
    transaction,
  });

  for (const res of reservations) {
    if (res.state !== RESERVATION_STATES.HELD) {
      throw new AppError(
        409,
        `Cannot consume reservation ${res.id} because it is in "${res.state}" state.`
      );
    }
  }

  // Aggregate deductions per target in case multiple OrderItems referenced the same target
  const variantDeductions = new Map();
  const legacyProductDeductions = new Map();
  const affectedVariantProductIds = new Set();

  for (const res of reservations) {
    const product = productById.get(res.productId);
    if (!product) {
      throw new AppError(404, `Product ${res.productId} not found.`);
    }

    if (res.variantId) {
      const variant = variantById.get(res.variantId);
      if (!variant || variant.productId !== product.id) {
        throw new AppError(409, `Variant ${res.variantId} no longer matches product ${product.id}.`);
      }
      variantDeductions.set(variant.id, (variantDeductions.get(variant.id) || 0) + res.quantity);
      affectedVariantProductIds.add(product.id);
    } else {
      legacyProductDeductions.set(
        product.id,
        (legacyProductDeductions.get(product.id) || 0) + res.quantity
      );
    }
  }

  // Verify and deduct physical variant stock
  for (const [variantId, qtyToDeduct] of variantDeductions.entries()) {
    const variant = variantById.get(variantId);
    if (Number(variant.stock) < qtyToDeduct) {
      throw new AppError(
        409,
        `Insufficient physical stock on variant "${variant.sku}" to consume reservation.`
      );
    }
    variant.stock = Number(variant.stock) - qtyToDeduct;
    await variant.save({ transaction });
  }

  // Verify and deduct physical legacy stock
  for (const [productId, qtyToDeduct] of legacyProductDeductions.entries()) {
    const product = productById.get(productId);
    if (Number(product.pStock) < qtyToDeduct) {
      throw new AppError(
        409,
        `Insufficient physical stock on product "${product.name}" to consume reservation.`
      );
    }
    product.pStock = Number(product.pStock) - qtyToDeduct;
    await product.save({ transaction });
  }

  // Recompute derived parent physical metrics for affected VARIANT products
  for (const pid of Array.from(affectedVariantProductIds).sort()) {
    const product = productById.get(pid);
    const productVariants = lockedVariants.filter((v) => v.productId === pid);
    if (productVariants.length > 0) {
      const derived = computeDerivedParentMetrics(productVariants);
      product.price = derived.price;
      product.pStock = derived.pStock;
      await product.save({ transaction });
    }
  }

  const dbNow = await getDatabaseNow(transaction);
  const effectiveNow = resolveEffectiveTimestamp(now, dbNow);

  for (const res of reservations) {
    res.state = RESERVATION_STATES.CONSUMED;
    res.finalizedAt = effectiveNow;
    await res.save({ transaction });
  }

  return reservations;
}

async function transitionOrderReservations({
  orderId,
  targetState,
  onlyIfExpired = false,
  now = null,
  transaction,
}) {
  requireCallerTransaction(transaction, `transitionOrderReservations(${targetState})`);

  if (!isValidUuid(orderId)) {
    throw new AppError(400, 'Invalid order ID format.');
  }

  if (
    targetState !== RESERVATION_STATES.RELEASED &&
    targetState !== RESERVATION_STATES.EXPIRED
  ) {
    throw new AppError(400, `Invalid non-consumption reservation target state "${targetState}".`);
  }

  const { reservations } = await lockOrderWithReservations({
    orderId,
    lockAllProductVariants: false,
    transaction,
  });

  const dbNow = await getDatabaseNow(transaction);
  const effectiveNow = resolveEffectiveTimestamp(now, dbNow);

  for (const res of reservations) {
    if (res.state !== RESERVATION_STATES.HELD) {
      throw new AppError(
        409,
        `Cannot transition reservation ${res.id} from "${res.state}" to "${targetState}".`
      );
    }
    if (
      targetState === RESERVATION_STATES.EXPIRED &&
      onlyIfExpired &&
      new Date(res.expiresAt).getTime() > effectiveNow.getTime()
    ) {
      throw new AppError(409, `Reservation ${res.id} has not expired yet.`);
    }
  }

  for (const res of reservations) {
    res.state = targetState;
    res.finalizedAt = effectiveNow;
    await res.save({ transaction });
  }

  return reservations;
}

async function releaseOrderReservations({ orderId, now = null, transaction } = {}) {
  return transitionOrderReservations({
    orderId,
    targetState: RESERVATION_STATES.RELEASED,
    onlyIfExpired: false,
    now,
    transaction,
  });
}

async function expireOrderReservations({
  orderId,
  now = null,
  onlyIfExpired = true,
  transaction,
} = {}) {
  return transitionOrderReservations({
    orderId,
    targetState: RESERVATION_STATES.EXPIRED,
    onlyIfExpired,
    now,
    transaction,
  });
}

async function transitionSingleReservation({
  reservationId,
  targetState,
  onlyIfExpired = false,
  now = null,
  transaction,
}) {
  requireCallerTransaction(transaction, `transitionSingleReservation(${targetState})`);

  if (!isValidUuid(reservationId)) {
    throw new AppError(400, 'Invalid reservation ID format.');
  }

  const prelim = await InventoryReservation.findByPk(reservationId, {
    attributes: ['id', 'orderId', 'productId', 'variantId'],
    transaction,
  });
  if (!prelim) {
    throw new AppError(404, 'Inventory reservation not found.');
  }

  // Acquire strict top-down lock order: Order -> Product -> ProductVariant -> InventoryReservation
  await Order.findByPk(prelim.orderId, { transaction, lock: transaction.LOCK.UPDATE });
  await Product.findByPk(prelim.productId, { transaction, lock: transaction.LOCK.UPDATE });
  if (prelim.variantId) {
    await ProductVariant.findByPk(prelim.variantId, { transaction, lock: transaction.LOCK.UPDATE });
  }

  const reservation = await InventoryReservation.findByPk(reservationId, {
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (!reservation) {
    throw new AppError(404, 'Inventory reservation not found.');
  }

  if (reservation.state !== RESERVATION_STATES.HELD) {
    throw new AppError(
      409,
      `Cannot transition reservation ${reservation.id} from "${reservation.state}" to "${targetState}".`
    );
  }

  const dbNow = await getDatabaseNow(transaction);
  const effectiveNow = resolveEffectiveTimestamp(now, dbNow);

  if (
    targetState === RESERVATION_STATES.EXPIRED &&
    onlyIfExpired &&
    new Date(reservation.expiresAt).getTime() > effectiveNow.getTime()
  ) {
    throw new AppError(409, `Reservation ${reservation.id} has not expired yet.`);
  }

  reservation.state = targetState;
  reservation.finalizedAt = effectiveNow;
  await reservation.save({ transaction });

  return reservation;
}

async function releaseReservation({ reservationId, now = null, transaction } = {}) {
  return transitionSingleReservation({
    reservationId,
    targetState: RESERVATION_STATES.RELEASED,
    onlyIfExpired: false,
    now,
    transaction,
  });
}

async function expireReservation({
  reservationId,
  now = null,
  onlyIfExpired = true,
  transaction,
} = {}) {
  return transitionSingleReservation({
    reservationId,
    targetState: RESERVATION_STATES.EXPIRED,
    onlyIfExpired,
    now,
    transaction,
  });
}

/**
 * Identifies HELD reservations whose expiry timestamp has elapsed (eligible for Phase 4C expiry processing).
 */
async function findExpiredHeldReservations({ asOf = null, limit = 100, transaction = null } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
    throw new AppError(400, 'limit must be an integer between 1 and 1000.');
  }

  const dbNow = await getDatabaseNow(transaction);
  const effectiveAsOf = resolveEffectiveTimestamp(asOf, dbNow);

  return InventoryReservation.findAll({
    where: {
      state: RESERVATION_STATES.HELD,
      expiresAt: { [Op.lte]: effectiveAsOf },
    },
    order: [
      ['expiresAt', 'ASC'],
      ['id', 'ASC'],
    ],
    limit,
    ...(transaction ? { transaction } : {}),
  });
}

module.exports = {
  getDatabaseNow,
  resolveInventoryTarget,
  getHeldReservedQuantityMap,
  getAvailableInventory,
  getProductAvailableInventorySummary,
  createReservationsForOrder,
  consumeOrderReservations,
  releaseOrderReservations,
  expireOrderReservations,
  releaseReservation,
  expireReservation,
  findExpiredHeldReservations,
};
