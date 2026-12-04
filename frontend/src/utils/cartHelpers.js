export function priceToPaise(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
    return 0;
  }
  const raw = typeof value === 'number' ? String(value) : String(value).trim();
  const match = raw.match(/^(\d+)(?:\.(\d{1,2}))?$/);
  if (!match) {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) return 0;
    return Math.round(parsed * 100);
  }
  const whole = Number(match[1]);
  const frac = Number((match[2] || '').padEnd(2, '0'));
  return whole * 100 + frac;
}

export function formatPaiseToInr(paise) {
  const safePaise = Number.isFinite(paise) ? Math.max(0, Math.round(paise)) : 0;
  const whole = Math.floor(safePaise / 100);
  const frac = safePaise % 100;
  const wholeFormatted = whole.toLocaleString('en-IN');
  if (frac === 0) {
    return `₹${wholeFormatted}`;
  }
  return `₹${wholeFormatted}.${String(frac).padStart(2, '0')}`;
}

export function formatInrPrice(value) {
  return formatPaiseToInr(priceToPaise(value));
}

export function formatVariantLabel(variant) {
  const attrs = variant?.attributes;
  if (!attrs || typeof attrs !== 'object' || Array.isArray(attrs)) {
    return '';
  }
  const parts = [];
  if (typeof attrs.color === 'string' && attrs.color.trim()) {
    parts.push(attrs.color.trim());
  }
  if (typeof attrs.size === 'string' && attrs.size.trim()) {
    parts.push(attrs.size.trim());
  }
  return parts.join(' · ');
}

export function normalizeCartLine(item) {
  if (!item || typeof item !== 'object') return null;

  const cartItemId = item.cartItemId || item.id || null;
  const productId = item.productId || item.product?.id || item.product?._id || null;
  const variantId = item.variantId ?? item.variant?.id ?? null;
  const qty = Number.isInteger(item.quantity)
    ? item.quantity
    : Number.isInteger(item.qty)
      ? item.qty
      : Math.max(0, parseInt(item.quantity ?? item.qty ?? 0, 10) || 0);

  const unitPrice = item.unitPrice ?? item.variant?.price ?? item.product?.price ?? '0.00';
  const unitPricePaise = Number.isInteger(item.unitPricePaise)
    ? item.unitPricePaise
    : priceToPaise(unitPrice);
  const lineTotalPaise = Number.isInteger(item.lineTotalPaise)
    ? item.lineTotalPaise
    : unitPricePaise * qty;

  const availableStock = Number.isInteger(item.availableStock)
    ? item.availableStock
    : Number(item.product?.pStock ?? item.product?.stock ?? 0);

  return {
    id: cartItemId || `${productId || 'item'}:${variantId || 'legacy'}`,
    cartItemId,
    productId,
    variantId,
    variant: item.variant || null,
    product: item.product || null,
    qty,
    quantity: qty,
    unitPrice: String(unitPrice),
    unitPricePaise,
    lineTotalPaise,
    availableStock: Math.max(0, availableStock),
    isAvailable: item.isAvailable !== false,
    unavailableReason: item.unavailableReason || null,
  };
}

export function normalizeCartResponseItems(rawItems) {
  if (!Array.isArray(rawItems)) return [];
  return rawItems.map(normalizeCartLine).filter(Boolean);
}

export function calculateCartTotalsPaise(cartItems) {
  const items = Array.isArray(cartItems) ? cartItems : [];
  let totalItems = 0;
  let subtotalPaise = 0;
  let hasUnavailableItems = false;
  let hasVariantItems = false;

  for (const item of items) {
    const qty = Number(item?.qty ?? item?.quantity ?? 0);
    const unitPaise = Number.isInteger(item?.unitPricePaise)
      ? item.unitPricePaise
      : priceToPaise(item?.unitPrice ?? item?.product?.price);
    const linePaise = unitPaise * Math.max(0, qty);

    totalItems += Math.max(0, qty);
    subtotalPaise += linePaise;
    if (item?.isAvailable === false) {
      hasUnavailableItems = true;
    }
    if (item?.variantId || item?.product?.inventoryMode === 'VARIANT') {
      hasVariantItems = true;
    }
  }

  return {
    totalItems,
    subtotalPaise,
    subtotalFormatted: formatPaiseToInr(subtotalPaise),
    hasUnavailableItems,
    hasVariantItems,
  };
}

export function shouldApplyAsyncCartResponse({
  requestEpoch,
  currentEpoch,
  requestSeq,
  latestSeq,
  requestSessionKey,
  currentSessionKey,
}) {
  return (
    requestEpoch === currentEpoch &&
    requestSeq === latestSeq &&
    requestSessionKey === currentSessionKey
  );
}

/**
 * Finds the matching cart line for a specific purchasable identity
 * (either a variantId for VARIANT products, or variantId === null for LEGACY products).
 */
export function findCartLineForTarget(cartItems, { productId, variantId = null } = {}) {
  if (!Array.isArray(cartItems) || !productId) return null;
  const targetPid = String(productId);
  const targetVid = variantId ? String(variantId) : null;

  return (
    cartItems.find((item) => {
      const itemPid = item?.productId ?? item?.product?.id ?? item?.product?._id;
      const itemVid = item?.variantId ?? item?.variant?.id ?? null;
      if (itemPid === undefined || itemPid === null || String(itemPid) !== targetPid) {
        return false;
      }
      if (targetVid) {
        return itemVid !== null && String(itemVid) === targetVid;
      }
      return itemVid === null || itemVid === undefined;
    }) || null
  );
}

/**
 * Pure per-line mutation coalescer for rapid quantity changes.
 * Guarantees at most one in-flight request per cartItemId and replays only the
 * latest intended quantity once the active request finishes.
 */
export function createLineMutationCoordinator() {
  const states = new Map();

  async function enqueue(lineId, targetQty, runRequest, onError) {
    const key = String(lineId);
    let entry = states.get(key);
    if (!entry) {
      entry = { running: false, hasQueued: false, queuedQty: null };
      states.set(key, entry);
    }

    if (entry.running) {
      entry.hasQueued = true;
      entry.queuedQty = targetQty;
      return;
    }

    entry.running = true;
    let nextQty = targetQty;

    try {
      while (true) {
        try {
          await runRequest(nextQty);
        } catch (err) {
          entry.hasQueued = false;
          entry.queuedQty = null;
          if (onError) {
            await onError(err);
          }
          break;
        }

        if (entry.hasQueued) {
          nextQty = entry.queuedQty;
          entry.hasQueued = false;
          entry.queuedQty = null;
        } else {
          break;
        }
      }
    } finally {
      entry.running = false;
      if (!entry.hasQueued) {
        states.delete(key);
      }
    }
  }

  function resetAll() {
    states.clear();
  }

  return { enqueue, resetAll };
}
