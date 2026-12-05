const { MAX_PG_INT, INVENTORY_MODES } = require('../constants/productConstants');
const { comparePriceStrings } = require('../validators/productValidator');
const { AppError } = require('./appError');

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
    if (!Number.isSafeInteger(totalStock) || totalStock > MAX_PG_INT) {
      throw new AppError(
        400,
        `Total available stock across enabled variants cannot exceed ${MAX_PG_INT}.`
      );
    }
  }

  return {
    price: minPrice,
    pStock: totalStock,
  };
}

/**
 * Shared lifecycle status derivation helper:
 * - Explicit unpublish (`requestedStatus === 'DRAFT'`) always yields `DRAFT`.
 * - Restocking or editing a `DRAFT` never implicitly publishes it.
 * - Published products (`ACTIVE` | `OUT_OF_STOCK`, or newly published `ACTIVE`) synchronize
 *   strictly from enabled physical stock (`ACTIVE` when > 0, `OUT_OF_STOCK` when 0),
 *   so temporary HELD reservations do not alter permanent published status.
 */
function deriveProductLifecycleStatus({
  currentStatus,
  requestedStatus = undefined,
  inventoryMode,
  variants = [],
  pStock = 0,
  isPre = false,
}) {
  if (requestedStatus === 'DRAFT') {
    return 'DRAFT';
  }
  if (currentStatus === 'DRAFT' && requestedStatus !== 'ACTIVE') {
    return 'DRAFT';
  }

  if (inventoryMode === INVENTORY_MODES.VARIANT) {
    const hasEnabledPhysicalStock = (Array.isArray(variants) ? variants : []).some(
      (v) => v && v.isActive !== false && Number(v.stock || 0) > 0
    );
    return hasEnabledPhysicalStock ? 'ACTIVE' : 'OUT_OF_STOCK';
  }

  if (Number(pStock || 0) > 0 || Boolean(isPre)) {
    return 'ACTIVE';
  }
  return 'OUT_OF_STOCK';
}

module.exports = { computeDerivedParentMetrics, deriveProductLifecycleStatus };
