const { MAX_PG_INT } = require('../constants/productConstants');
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

module.exports = { computeDerivedParentMetrics };
