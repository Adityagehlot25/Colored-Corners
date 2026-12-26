export const MAX_PENDING_VERIFICATION_POLLS = 5;

export const PENDING_VERIFICATION_STATES = Object.freeze([
  'AUTHORIZED',
  'CAPTURED_PENDING_FINALIZATION',
]);

export const RECOVERABLE_ACTIVE_STATES = Object.freeze([
  'INITIATED',
  'PROVIDER_ORDER_UNCERTAIN',
]);

export const TERMINAL_ORDER_PAYMENT_STATES = Object.freeze([
  'FINALIZED',
  'MANUAL_RESOLUTION_REQUIRED',
  'EXTERNALLY_RESOLVED',
  'EXPIRED',
  'CANCELLED',
]);

export function isOrderVerificationUnresolved(orderId, unresolvedVerificationOrderIds = null) {
  if (!orderId || !unresolvedVerificationOrderIds) return false;
  if (unresolvedVerificationOrderIds instanceof Set) {
    return unresolvedVerificationOrderIds.has(orderId);
  }
  if (Array.isArray(unresolvedVerificationOrderIds)) {
    return unresolvedVerificationOrderIds.includes(orderId);
  }
  if (typeof unresolvedVerificationOrderIds === 'string') {
    return unresolvedVerificationOrderIds === orderId;
  }
  return false;
}

/**
 * Determines which single top-level checkout surface should render.
 * Never returns 'empty_basket' or 'fresh_checkout' while the active-order lookup
 * is unresolved or failed, and always prioritizes an active pending order over
 * basket loading, error, or empty states.
 */
export function getCheckoutSurface({
  activeOrderStatus,
  hasActiveOrder,
  cartLength = 0,
  isCartLoading = false,
  hasCartLoaded = true,
  cartError = null,
}) {
  if (activeOrderStatus === 'checking') {
    return 'checking_active';
  }
  if (activeOrderStatus === 'error' && !hasActiveOrder) {
    return 'active_lookup_error';
  }
  if (activeOrderStatus === 'active' || hasActiveOrder) {
    return 'active_order';
  }
  if (cartLength === 0) {
    if (cartError) return 'cart_error';
    if (isCartLoading || !hasCartLoaded) return 'cart_loading';
    return 'empty_basket';
  }
  return 'fresh_checkout';
}

/**
 * Derives allowed actions strictly from the active order's server paymentState
 * AND any unresolved payment verification tracked in the current session for this
 * exact orderId. Unresolved verification always takes precedence over a cached
 * payable or recoverable state (including AWAITING_PAYMENT).
 */
export function getActiveOrderActions(
  activeOrder,
  { unresolvedVerificationOrderIds = null, unresolvedVerificationOrderId = null } = {}
) {
  const orderId = activeOrder?.orderId || null;
  const paymentState = activeOrder?.paymentState || null;
  const trackedUnresolved =
    isOrderVerificationUnresolved(orderId, unresolvedVerificationOrderIds) ||
    isOrderVerificationUnresolved(orderId, unresolvedVerificationOrderId);
  const isPendingVerification =
    PENDING_VERIFICATION_STATES.includes(paymentState) || trackedUnresolved;
  const canResumePayment =
    !isPendingVerification &&
    paymentState === 'AWAITING_PAYMENT' &&
    Boolean(activeOrder?.rzpOrderId);
  const canRecoverOrder =
    !isPendingVerification &&
    RECOVERABLE_ACTIVE_STATES.includes(paymentState);

  return {
    paymentState,
    isPendingVerification,
    canResumePayment,
    canRecoverOrder,
    canRefreshStatus: Boolean(orderId),
  };
}

/**
 * Classifies a server order status response with financial exceptions taking
 * strict priority over fulfillment status (e.g. PAID + MANUAL_RESOLUTION_REQUIRED
 * or PAID + EXTERNALLY_RESOLVED must never be treated as a new payment success).
 */
export function classifySyncOrderOutcome(orderData) {
  if (!orderData || typeof orderData !== 'object') {
    return 'invalid';
  }
  const { status, paymentState, manualResolution } = orderData;

  if (paymentState === 'MANUAL_RESOLUTION_REQUIRED' || manualResolution?.required === true) {
    return 'manual_resolution';
  }
  if (paymentState === 'EXTERNALLY_RESOLVED') {
    return 'externally_resolved';
  }
  if (paymentState === 'EXPIRED') {
    return 'expired';
  }
  if (paymentState === 'CANCELLED' || status === 'CANCELLED') {
    return 'cancelled';
  }
  if (paymentState === 'FINALIZED' || (paymentState == null && status === 'PAID')) {
    return 'confirmed';
  }
  if (PENDING_VERIFICATION_STATES.includes(paymentState)) {
    return 'pending_verification';
  }
  return 'active';
}

/**
 * Honest countdown label at zero: never declares client-side expiry and never
 * claims a refresh is running when idle.
 */
export function getHoldCountdownLabel({
  countdown,
  paymentState,
  isSyncing = false,
  isPendingVerification = false,
}) {
  if (!countdown) return null;
  if (!countdown.expired) {
    return `Hold expires in ${countdown.formatted}`;
  }
  if (isSyncing) {
    return 'Hold time elapsed — checking status...';
  }
  if (isPendingVerification || PENDING_VERIFICATION_STATES.includes(paymentState)) {
    return 'Hold time elapsed — payment verification pending. Refresh status to confirm.';
  }
  return 'Hold time elapsed — click Refresh Status to check whether this order expired or is still confirming.';
}

/**
 * Merges a status/recovery/verification order update with the previous active order
 * ONLY when both refer to the same orderId, preserving verified snapshot, keyId,
 * payment identifiers, amounts, and items when a partial response omits them.
 */
export function mergeActiveOrderUpdate(prevOrder, nextOrder) {
  if (!nextOrder || typeof nextOrder !== 'object') {
    return prevOrder || null;
  }
  const prevId = prevOrder?.orderId || null;
  const nextId = nextOrder?.orderId || null;
  const sameOrder = Boolean(prevId && nextId && prevId === nextId);
  return {
    ...nextOrder,
    keyId: nextOrder.keyId || (sameOrder ? prevOrder.keyId : undefined),
    rzpOrderId: nextOrder.rzpOrderId || (sameOrder ? prevOrder.rzpOrderId : null),
    currency: nextOrder.currency || (sameOrder ? prevOrder.currency : undefined),
    amount:
      nextOrder.amount !== undefined && nextOrder.amount !== null
        ? nextOrder.amount
        : sameOrder
          ? prevOrder.amount
          : undefined,
    amountPaise: Number.isInteger(nextOrder.amountPaise)
      ? nextOrder.amountPaise
      : sameOrder && Number.isInteger(prevOrder.amountPaise)
        ? prevOrder.amountPaise
        : undefined,
    subtotal:
      nextOrder.subtotal !== undefined && nextOrder.subtotal !== null
        ? nextOrder.subtotal
        : sameOrder
          ? prevOrder.subtotal
          : undefined,
    subtotalPaise: Number.isInteger(nextOrder.subtotalPaise)
      ? nextOrder.subtotalPaise
      : sameOrder && Number.isInteger(prevOrder.subtotalPaise)
        ? prevOrder.subtotalPaise
        : undefined,
    shippingAmount:
      nextOrder.shippingAmount !== undefined && nextOrder.shippingAmount !== null
        ? nextOrder.shippingAmount
        : sameOrder
          ? prevOrder.shippingAmount
          : null,
    shippingPaise: Number.isInteger(nextOrder.shippingPaise)
      ? nextOrder.shippingPaise
      : sameOrder && Number.isInteger(prevOrder.shippingPaise)
        ? prevOrder.shippingPaise
        : null,
    reservationExpiresAt:
      nextOrder.reservationExpiresAt !== undefined && nextOrder.reservationExpiresAt !== null
        ? nextOrder.reservationExpiresAt
        : sameOrder
          ? prevOrder.reservationExpiresAt
          : null,
    shippingAddress:
      nextOrder.shippingAddress || (sameOrder ? prevOrder.shippingAddress || null : null),
    items: Array.isArray(nextOrder.items)
      ? nextOrder.items
      : sameOrder && Array.isArray(prevOrder.items)
        ? prevOrder.items
        : undefined,
  };
}

/**
 * Decides whether a bounded automatic verification poll should run for the
 * given pending orderId and current per-order poll count.
 */
export function shouldPollPendingVerification({
  orderId,
  noticeKind,
  isVerificationUnresolved = false,
  pollCount = 0,
  maxPolls = MAX_PENDING_VERIFICATION_POLLS,
}) {
  if (!orderId || (noticeKind !== 'pending_verification' && !isVerificationUnresolved)) {
    return false;
  }
  return pollCount < maxPolls;
}

/**
 * Classifies a snapshot hydration result for the active pending order.
 */
export function classifySnapshotState({ shippingAddress, previousState = 'idle', failed = false }) {
  if (shippingAddress && typeof shippingAddress === 'object') {
    return 'ready';
  }
  if (failed) {
    return 'unavailable';
  }
  if (previousState === 'loading') {
    return 'loading';
  }
  return 'unavailable';
}
