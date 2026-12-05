const { INVENTORY_MODES, MAX_PG_INT, MAX_DECIMAL_PAISE } = require('../constants/productConstants');
const { getFixedShippingConfig } = require('../constants/commerceConstants');
const { validatePrice, priceStringToPaise } = require('../validators/productValidator');
const { AppError } = require('../utils/appError');

function paiseToDecimalString(paise) {
  if (!Number.isSafeInteger(paise) || paise < 0 || paise > MAX_DECIMAL_PAISE) {
    throw new AppError(400, 'Monetary total exceeds supported DECIMAL(10, 2) range.');
  }
  const whole = Math.floor(paise / 100);
  const frac = paise % 100;
  return `${whole}.${String(frac).padStart(2, '0')}`;
}

/**
 * Constructs an authoritative server-side OrderItem payload and purchase snapshot
 * exclusively from persisted Product (and ProductVariant when VARIANT mode) records.
 * Never accepts or trusts client-supplied price, name, SKU, or attribute values.
 */
function buildOrderItemSnapshot({ product, variant = null, quantity }) {
  if (!product || typeof product !== 'object') {
    throw new AppError(400, 'Authoritative Product record is required to build order snapshot.');
  }

  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_PG_INT) {
    throw new AppError(400, `Quantity must be an integer between 1 and ${MAX_PG_INT}.`);
  }

  const coverImg = Array.isArray(product.imgs)
    ? product.imgs.find((url) => typeof url === 'string' && url.trim().length > 0 && url.trim().length <= 512) || null
    : null;

  if (product.inventoryMode === INVENTORY_MODES.VARIANT) {
    if (!variant || typeof variant !== 'object') {
      throw new AppError(400, 'A valid ProductVariant record is required for variant-managed order items.');
    }
    if (variant.productId !== product.id) {
      throw new AppError(409, 'ProductVariant does not belong to the specified parent Product.');
    }

    const priceRes = validatePrice(variant.price, { allowZero: false });
    if (!priceRes.ok) {
      throw new AppError(400, `Variant price is invalid: ${priceRes.message}`);
    }

    const rawAttrs =
      variant.attributes && typeof variant.attributes === 'object' && !Array.isArray(variant.attributes)
        ? { ...variant.attributes }
        : {};

    return {
      productId: product.id,
      variantId: variant.id,
      quantity,
      priceAtPurchase: priceRes.value,
      productNameAtPurchase: String(product.name),
      variantSkuAtPurchase: String(variant.sku),
      variantAttributesAtPurchase: rawAttrs,
      categoryAtPurchase: String(product.category),
      productImageUrlAtPurchase: coverImg ? coverImg.trim() : null,
    };
  }

  if (product.inventoryMode === INVENTORY_MODES.LEGACY) {
    if (variant !== null && variant !== undefined) {
      throw new AppError(400, 'Legacy products cannot include a variantId in order items.');
    }

    const priceRes = validatePrice(product.price, { allowZero: true });
    if (!priceRes.ok) {
      throw new AppError(400, `Product price is invalid: ${priceRes.message}`);
    }

    return {
      productId: product.id,
      variantId: null,
      quantity,
      priceAtPurchase: priceRes.value,
      productNameAtPurchase: String(product.name),
      variantSkuAtPurchase: String(product.sku),
      variantAttributesAtPurchase: {},
      categoryAtPurchase: String(product.category),
      productImageUrlAtPurchase: coverImg ? coverImg.trim() : null,
    };
  }

  throw new AppError(400, `Unsupported inventoryMode "${product.inventoryMode}".`);
}

/**
 * Formats an OrderItem for read views while honestly preserving legacy NULL snapshots.
 * Never fabricates historical SKU or attributes for pre-Phase-4A legacy order items.
 */
function formatOrderItemDisplay(orderItem) {
  if (!orderItem || typeof orderItem !== 'object') {
    return null;
  }

  const hasPurchaseSnapshot = Boolean(
    orderItem.productNameAtPurchase !== null &&
      orderItem.productNameAtPurchase !== undefined
  );

  const productFallback = orderItem.product || null;
  const priceStr = String(orderItem.priceAtPurchase ?? '0.00');
  const unitPricePaise = /^\d{1,8}(?:\.\d{1,2})?$/.test(priceStr) ? priceStringToPaise(priceStr) : 0;
  const qty = Number.isInteger(Number(orderItem.quantity)) ? Math.max(0, Number(orderItem.quantity)) : 0;
  const lineSubtotalPaise = unitPricePaise * qty;

  return {
    id: orderItem.id,
    orderId: orderItem.orderId,
    productId: orderItem.productId,
    variantId: orderItem.variantId ?? null,
    quantity: orderItem.quantity,
    priceAtPurchase: priceStr,
    unitPricePaise,
    lineSubtotalPaise,
    lineSubtotal:
      lineSubtotalPaise <= MAX_DECIMAL_PAISE ? paiseToDecimalString(lineSubtotalPaise) : null,
    hasPurchaseSnapshot,
    name: hasPurchaseSnapshot
      ? orderItem.productNameAtPurchase
      : productFallback?.name || 'Product unavailable',
    sku: hasPurchaseSnapshot
      ? orderItem.variantSkuAtPurchase
      : orderItem.variantId === null
        ? productFallback?.sku || null
        : null,
    attributes: hasPurchaseSnapshot
      ? orderItem.variantAttributesAtPurchase || {}
      : null,
    category: hasPurchaseSnapshot
      ? orderItem.categoryAtPurchase
      : productFallback?.category || null,
    imageUrl: hasPurchaseSnapshot
      ? orderItem.productImageUrlAtPurchase
      : Array.isArray(productFallback?.imgs) && productFallback.imgs.length > 0
        ? productFallback.imgs[0]
        : null,
  };
}

/**
 * Pure integer-paise financial calculation contract for Phase 4C checkout integration.
 * subtotal = sum(unitPrice * quantity)
 * shippingAmount = configured shipping charge (default 50.00 INR)
 * amount = subtotal + shippingAmount
 */
function calculateOrderTotals({ items, shippingPaise = undefined, allowZeroItemPrice = false } = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new AppError(400, 'Order calculation requires at least one line item.');
  }

  let resolvedShippingPaise = shippingPaise;
  if (resolvedShippingPaise === undefined || resolvedShippingPaise === null) {
    resolvedShippingPaise = getFixedShippingConfig().amountPaise;
  }

  if (
    typeof resolvedShippingPaise !== 'number' ||
    !Number.isInteger(resolvedShippingPaise) ||
    resolvedShippingPaise < 0 ||
    resolvedShippingPaise > MAX_DECIMAL_PAISE
  ) {
    throw new AppError(400, 'Shipping amount in paise must be a valid non-negative integer.');
  }

  let subtotalPaise = 0;

  for (const item of items) {
    if (!item || typeof item !== 'object') {
      throw new AppError(400, 'Each order line item must be an object.');
    }

    const qty = item.quantity;
    if (!Number.isInteger(qty) || qty < 1 || qty > MAX_PG_INT) {
      throw new AppError(400, 'Order item quantity must be a positive integer.');
    }

    const priceRes = validatePrice(item.unitPrice, { allowZero: allowZeroItemPrice });
    if (!priceRes.ok) {
      throw new AppError(400, `Invalid unit price: ${priceRes.message}`);
    }

    const linePaise = priceRes.paise * qty;
    if (!Number.isSafeInteger(linePaise) || linePaise > MAX_DECIMAL_PAISE) {
      throw new AppError(400, 'Line item subtotal exceeds supported monetary limit.');
    }

    subtotalPaise += linePaise;
    if (!Number.isSafeInteger(subtotalPaise) || subtotalPaise > MAX_DECIMAL_PAISE) {
      throw new AppError(400, 'Order subtotal exceeds supported monetary limit.');
    }
  }

  const totalPaise = subtotalPaise + resolvedShippingPaise;
  if (!Number.isSafeInteger(totalPaise) || totalPaise > MAX_DECIMAL_PAISE) {
    throw new AppError(400, 'Order total exceeds supported monetary limit.');
  }

  return {
    subtotalPaise,
    shippingPaise: resolvedShippingPaise,
    totalPaise,
    subtotal: paiseToDecimalString(subtotalPaise),
    shippingAmount: paiseToDecimalString(resolvedShippingPaise),
    amount: paiseToDecimalString(totalPaise),
  };
}

module.exports = {
  paiseToDecimalString,
  buildOrderItemSnapshot,
  formatOrderItemDisplay,
  calculateOrderTotals,
};
