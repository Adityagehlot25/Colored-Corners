export const FIXED_SHIPPING_PAISE = 5000;

export const INDIAN_STATES_AND_UTS = Object.freeze([
  'Andhra Pradesh',
  'Arunachal Pradesh',
  'Assam',
  'Bihar',
  'Chhattisgarh',
  'Goa',
  'Gujarat',
  'Haryana',
  'Himachal Pradesh',
  'Jharkhand',
  'Karnataka',
  'Kerala',
  'Madhya Pradesh',
  'Maharashtra',
  'Manipur',
  'Meghalaya',
  'Mizoram',
  'Nagaland',
  'Odisha',
  'Punjab',
  'Rajasthan',
  'Sikkim',
  'Tamil Nadu',
  'Telangana',
  'Tripura',
  'Uttar Pradesh',
  'Uttarakhand',
  'West Bengal',
  'Andaman and Nicobar Islands',
  'Chandigarh',
  'Dadra and Nagar Haveli and Daman and Diu',
  'Delhi',
  'Jammu and Kashmir',
  'Ladakh',
  'Lakshadweep',
  'Puducherry',
]);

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

export function buildCheckoutQuoteFromCart(cartItems, shippingPaise = FIXED_SHIPPING_PAISE) {
  const items = Array.isArray(cartItems) ? cartItems : [];
  const summary = calculateCartTotalsPaise(items);
  const safeShippingPaise =
    items.length > 0 && Number.isInteger(shippingPaise) && shippingPaise >= 0
      ? shippingPaise
      : 0;
  const totalPaise = summary.subtotalPaise + safeShippingPaise;

  const lines = items
    .filter((item) => item && (item.productId || item.product?.id))
    .map((item) => ({
      cartItemId: item.cartItemId || null,
      productId: item.productId || item.product?.id,
      variantId: item.variantId ?? null,
      quantity: Number(item.qty ?? item.quantity ?? 0),
      unitPricePaise: Number.isInteger(item.unitPricePaise)
        ? item.unitPricePaise
        : priceToPaise(item.unitPrice ?? item.product?.price),
    }));

  return {
    subtotalPaise: summary.subtotalPaise,
    shippingPaise: safeShippingPaise,
    totalPaise,
    subtotalFormatted: formatPaiseToInr(summary.subtotalPaise),
    shippingFormatted: formatPaiseToInr(safeShippingPaise),
    totalFormatted: formatPaiseToInr(totalPaise),
    totalItems: summary.totalItems,
    hasUnavailableItems: summary.hasUnavailableItems,
    expectedQuote: {
      subtotalPaise: summary.subtotalPaise,
      shippingPaise: safeShippingPaise,
      totalPaise,
      lines,
    },
  };
}

export function sanitizeShippingAddressInput(rawAddress = {}) {
  const collapse = (val) =>
    typeof val === 'string' ? val.trim().replace(/\s+/g, ' ') : '';

  return {
    recipientName: collapse(rawAddress.recipientName),
    phone: typeof rawAddress.phone === 'string' ? rawAddress.phone.replace(/\s+/g, '') : '',
    flat: collapse(rawAddress.flat),
    building: collapse(rawAddress.building),
    line2: collapse(rawAddress.line2),
    pin: typeof rawAddress.pin === 'string' ? rawAddress.pin.trim() : '',
    city: collapse(rawAddress.city),
    state: collapse(rawAddress.state),
    country: 'India',
  };
}

export function validateShippingAddressForm(rawAddress = {}) {
  const addr = sanitizeShippingAddressInput(rawAddress);
  const errors = {};

  if (!addr.recipientName || addr.recipientName.length < 2 || addr.recipientName.length > 100) {
    errors.recipientName = 'Enter recipient full name (2–100 characters).';
  }
  if (!/^[6-9]\d{9}$/.test(addr.phone)) {
    errors.phone = 'Enter a valid 10-digit Indian mobile number.';
  }
  if (!addr.flat || addr.flat.length > 60) {
    errors.flat = 'Enter flat, house, or floor number.';
  }
  if (!addr.building || addr.building.length < 2 || addr.building.length > 150) {
    errors.building = 'Enter building, house name, or street (2–150 characters).';
  }
  if (addr.line2.length > 150) {
    errors.line2 = 'Landmark/area must be 150 characters or fewer.';
  }
  if (!/^[1-9]\d{5}$/.test(addr.pin)) {
    errors.pin = 'Enter a valid 6-digit Indian PIN code.';
  }
  if (!addr.city || addr.city.length < 2 || addr.city.length > 80) {
    errors.city = 'Enter city or town name.';
  }
  if (!addr.state || !INDIAN_STATES_AND_UTS.includes(addr.state)) {
    errors.state = 'Select an Indian state or union territory.';
  }

  return {
    isValid: Object.keys(errors).length === 0,
    errors,
    sanitized: addr,
  };
}

export function classifyOrderStatusResult(orderStatusData) {
  if (!orderStatusData || typeof orderStatusData !== 'object') {
    return {
      kind: 'unknown',
      isConfirmed: false,
      title: 'Order status unavailable',
      description: 'We could not confirm this order status right now.',
    };
  }

  const { status, paymentState, manualResolution } = orderStatusData;

  if (
    paymentState === 'FINALIZED' ||
    (paymentState === null && ['PAID', 'PROCESSING', 'SHIPPED', 'DELIVERED'].includes(status))
  ) {
    return {
      kind: 'confirmed',
      isConfirmed: true,
      title: 'Your order has been successfully placed',
      description: 'Payment confirmed and your items are reserved for fulfillment.',
    };
  }

  if (paymentState === 'MANUAL_RESOLUTION_REQUIRED') {
    return {
      kind: 'manual_resolution',
      isConfirmed: false,
      title: 'Payment received; order requires assistance',
      description:
        manualResolution?.userMessage ||
        'Payment received; order requires assistance. Contact customer support for resolution.',
    };
  }

  if (paymentState === 'EXTERNALLY_RESOLVED') {
    return {
      kind: 'externally_resolved',
      isConfirmed: false,
      title: 'Payment externally resolved',
      description:
        manualResolution?.userMessage ||
        'An external refund or resolution has been verified for this payment.',
    };
  }

  if (paymentState === 'EXPIRED') {
    return {
      kind: 'expired',
      isConfirmed: false,
      title: 'Checkout reservation expired',
      description:
        'Your 15-minute checkout reservation expired before payment completed. Available items remain in your basket.',
    };
  }

  if (paymentState === 'AUTHORIZED' || paymentState === 'CAPTURED_PENDING_FINALIZATION') {
    return {
      kind: 'verification_pending',
      isConfirmed: false,
      title: 'Payment verification pending',
      description:
        'Your payment is awaiting final confirmation from the payment gateway. Please refresh status shortly before retrying.',
    };
  }

  if (
    paymentState === 'INITIATED' ||
    paymentState === 'PROVIDER_ORDER_UNCERTAIN' ||
    paymentState === 'AWAITING_PAYMENT'
  ) {
    return {
      kind: 'awaiting_payment',
      isConfirmed: false,
      title: 'Payment awaiting completion',
      description: 'Your checkout order is still awaiting completed payment.',
    };
  }

  if (status === 'CANCELLED' || paymentState === 'CANCELLED') {
    return {
      kind: 'cancelled',
      isConfirmed: false,
      title: 'Order cancelled',
      description: 'This checkout order was cancelled before completion.',
    };
  }

  return {
    kind: 'verification_pending',
    isConfirmed: false,
    title: 'Payment verification pending',
    description: 'Checking the latest order confirmation status.',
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

export const CUSTOMER_FULFILLMENT_STEPS = Object.freeze([
  'Order confirmed',
  'Preparing your order',
  'Shipped',
  'Delivered',
]);

export function formatOrderItemDisplayFrontend(item) {
  const display = item?.display && typeof item.display === 'object' ? item.display : null;
  const product = item?.product && typeof item.product === 'object' ? item.product : null;

  const quantity = Math.max(0, Number(display?.quantity ?? item?.quantity ?? 0));
  const priceStr = String(display?.priceAtPurchase ?? item?.priceAtPurchase ?? '0.00');
  const unitPricePaise = Number.isInteger(display?.unitPricePaise)
    ? display.unitPricePaise
    : priceToPaise(priceStr);
  const lineSubtotalPaise = Number.isInteger(display?.lineSubtotalPaise)
    ? display.lineSubtotalPaise
    : unitPricePaise * quantity;

  const hasPurchaseSnapshot = Boolean(display?.hasPurchaseSnapshot ?? item?.productNameAtPurchase);
  const attrs =
    display?.attributes && typeof display.attributes === 'object' && !Array.isArray(display.attributes)
      ? display.attributes
      : hasPurchaseSnapshot &&
          item?.variantAttributesAtPurchase &&
          typeof item.variantAttributesAtPurchase === 'object'
        ? item.variantAttributesAtPurchase
        : null;

  const variantParts = [];
  if (attrs?.color) variantParts.push(`Colour: ${attrs.color}`);
  if (attrs?.size) variantParts.push(`Size: ${attrs.size}`);

  const sku = display
    ? display.sku
    : hasPurchaseSnapshot
      ? item?.variantSkuAtPurchase || null
      : item?.variantId === null || item?.variantId === undefined
        ? product?.sku || null
        : null;

  const imageUrl = display
    ? display.imageUrl
    : hasPurchaseSnapshot
      ? item?.productImageUrlAtPurchase || null
      : Array.isArray(product?.imgs) && product.imgs.length > 0
        ? product.imgs[0]
        : null;

  return {
    id: item?.id || display?.id,
    name: display?.name || item?.productNameAtPurchase || product?.name || 'Product unavailable',
    category: display?.category || item?.categoryAtPurchase || product?.category || null,
    sku: sku || null,
    attributes: attrs,
    variantLabel: variantParts.join(' · '),
    quantity,
    unitPricePaise,
    unitPriceFormatted: formatPaiseToInr(unitPricePaise),
    lineSubtotalPaise,
    lineSubtotalFormatted: formatPaiseToInr(lineSubtotalPaise),
    imageUrl: imageUrl || null,
    hasPurchaseSnapshot,
  };
}

export function classifyCustomerOrderHistoryPresentation(order) {
  if (!order || typeof order !== 'object') {
    return {
      badgeLabel: 'Order',
      badgeTone: 'neutral',
      showProgression: false,
      activeStepIndex: -1,
      steps: CUSTOMER_FULFILLMENT_STEPS,
      isTestMode: false,
      summaryNotice: null,
    };
  }

  const { status, paymentState, paymentEnvironment, manualResolution } = order;
  const isTestMode = paymentEnvironment === 'TEST';

  const isDispatched = status === 'SHIPPED' || status === 'DELIVERED';
  const dispatchedStepIndex = status === 'SHIPPED' ? 2 : 3;

  if (paymentState === 'MANUAL_RESOLUTION_REQUIRED') {
    const refundedPaise = Number(manualResolution?.refundedAmountPaise || 0);
    const outstandingPaise = Number(manualResolution?.outstandingAmountPaise || 0);
    const pendingPaise = Number(manualResolution?.pendingRefundPaise || 0);
    const failedPaise = Number(manualResolution?.failedRefundPaise || 0);
    const hasPendingOnly = refundedPaise === 0 && Boolean(manualResolution?.hasPendingRefund);
    const hasFailedOnly =
      refundedPaise === 0 && !manualResolution?.hasPendingRefund && Boolean(manualResolution?.hasFailedRefund);

    let partialNotice;
    if (manualResolution?.partiallyRefunded && refundedPaise > 0) {
      partialNotice = `Partial external refund of ${formatPaiseToInr(refundedPaise)} verified. Remaining balance (${formatPaiseToInr(outstandingPaise)}) is pending manual resolution.${
        pendingPaise > 0 ? ` ${formatPaiseToInr(pendingPaise)} is pending gateway confirmation.` : ''
      }`;
    } else if (hasPendingOnly) {
      partialNotice = `External refund (${pendingPaise > 0 ? formatPaiseToInr(pendingPaise) : 'amount pending'}) is pending confirmation and has not been verified as completed yet.`;
    } else if (hasFailedOnly) {
      partialNotice = `A previous external refund attempt${failedPaise > 0 ? ` (${formatPaiseToInr(failedPaise)})` : ''} failed; manual refund resolution is still required.`;
    } else if (manualResolution?.hasAmbiguousLegacyRefund) {
      partialNotice =
        'Refund reference recorded historically without a verified refunded amount. Please contact customer support for current status.';
    } else if (status === 'CANCELLED') {
      partialNotice =
        'Order cancelled prior to dispatch. Captured payment is awaiting manual external refund (refund not yet completed).';
    } else {
      partialNotice =
        'Payment received; this order requires manual assistance. Please contact customer support for resolution.';
    }

    if (isDispatched) {
      return {
        badgeLabel: status === 'SHIPPED' ? 'Shipped' : 'Delivered',
        badgeTone: manualResolution?.partiallyRefunded ? 'warning' : 'info',
        showProgression: true,
        activeStepIndex: dispatchedStepIndex,
        steps: CUSTOMER_FULFILLMENT_STEPS,
        isTestMode,
        summaryNotice: partialNotice,
      };
    }

    if (manualResolution?.partiallyRefunded && refundedPaise > 0) {
      return {
        badgeLabel: 'Partial Refund Recorded',
        badgeTone: 'warning',
        showProgression: false,
        activeStepIndex: -1,
        steps: CUSTOMER_FULFILLMENT_STEPS,
        isTestMode,
        summaryNotice: partialNotice,
      };
    }
    if (hasPendingOnly) {
      return {
        badgeLabel: 'Refund Pending Confirmation',
        badgeTone: 'warning',
        showProgression: false,
        activeStepIndex: -1,
        steps: CUSTOMER_FULFILLMENT_STEPS,
        isTestMode,
        summaryNotice: partialNotice,
      };
    }
    if (status === 'CANCELLED') {
      return {
        badgeLabel: 'Cancelled — Refund Pending',
        badgeTone: 'warning',
        showProgression: false,
        activeStepIndex: -1,
        steps: CUSTOMER_FULFILLMENT_STEPS,
        isTestMode,
        summaryNotice: partialNotice,
      };
    }
    return {
      badgeLabel: 'Manual Assistance Required',
      badgeTone: 'warning',
      showProgression: false,
      activeStepIndex: -1,
      steps: CUSTOMER_FULFILLMENT_STEPS,
      isTestMode,
      summaryNotice: partialNotice,
    };
  }

  if (paymentState === 'EXTERNALLY_RESOLVED') {
    const refundedPaise = Number(manualResolution?.refundedAmountPaise || 0);
    const resolvedNotice = refundedPaise > 0
      ? `External refund verified (${formatPaiseToInr(refundedPaise)}). Bank credit timing depends on your bank.`
      : manualResolution?.hasAmbiguousLegacyRefund
        ? 'Refund resolution recorded historically without a verified refunded amount.'
        : 'External refund resolution recorded.';
    if (isDispatched) {
      return {
        badgeLabel: status === 'SHIPPED' ? 'Shipped — Refund Verified' : 'Delivered — Refund Verified',
        badgeTone: 'neutral',
        showProgression: true,
        activeStepIndex: dispatchedStepIndex,
        steps: CUSTOMER_FULFILLMENT_STEPS,
        isTestMode,
        summaryNotice: resolvedNotice,
      };
    }
    return {
      badgeLabel: status === 'CANCELLED' ? 'Cancelled — Refund Verified' : 'External Refund Verified',
      badgeTone: 'neutral',
      showProgression: false,
      activeStepIndex: -1,
      steps: CUSTOMER_FULFILLMENT_STEPS,
      isTestMode,
      summaryNotice: resolvedNotice,
    };
  }

  if (paymentState === 'EXPIRED') {
    return {
      badgeLabel: 'Checkout Expired',
      badgeTone: 'neutral',
      showProgression: false,
      activeStepIndex: -1,
      steps: CUSTOMER_FULFILLMENT_STEPS,
      isTestMode,
      summaryNotice: 'Checkout reservation expired before payment was completed.',
    };
  }

  if (status === 'CANCELLED' || paymentState === 'CANCELLED') {
    return {
      badgeLabel: 'Cancelled',
      badgeTone: 'danger',
      showProgression: false,
      activeStepIndex: -1,
      steps: CUSTOMER_FULFILLMENT_STEPS,
      isTestMode,
      summaryNotice: 'This order was cancelled.',
    };
  }

  if (status === 'PENDING') {
    if (paymentState === 'AUTHORIZED' || paymentState === 'CAPTURED_PENDING_FINALIZATION') {
      return {
        badgeLabel: 'Payment Verification Pending',
        badgeTone: 'warning',
        showProgression: false,
        activeStepIndex: -1,
        steps: CUSTOMER_FULFILLMENT_STEPS,
        isTestMode,
        summaryNotice: 'Payment is awaiting final gateway confirmation and is not yet confirmed.',
      };
    }
    return {
      badgeLabel: 'Awaiting Payment',
      badgeTone: 'neutral',
      showProgression: false,
      activeStepIndex: -1,
      steps: CUSTOMER_FULFILLMENT_STEPS,
      isTestMode,
      summaryNotice: 'Payment has not been completed for this order.',
    };
  }

  const stepByStatus = {
    PAID: { index: 0, label: 'Order confirmed', tone: 'success' },
    PROCESSING: { index: 1, label: 'Preparing your order', tone: 'warning' },
    SHIPPED: { index: 2, label: 'Shipped', tone: 'info' },
    DELIVERED: { index: 3, label: 'Delivered', tone: 'success' },
  };
  const matched = stepByStatus[status] || { index: 0, label: status, tone: 'neutral' };

  return {
    badgeLabel: matched.label,
    badgeTone: matched.tone,
    showProgression: true,
    activeStepIndex: matched.index,
    steps: CUSTOMER_FULFILLMENT_STEPS,
    isTestMode,
    summaryNotice:
      paymentState === 'FINALIZED' &&
      manualResolution?.isDuplicatePayment &&
      manualResolution?.primaryOrderAffected === false &&
      manualResolution?.duplicateRefundVerified
        ? 'An additional duplicate payment was refunded externally. Your order itself is unaffected.'
        : null,
  };
}
