export const MAX_PENDING_VERIFICATION_POLLS = 5;

export const PENDING_VERIFICATION_STATES = Object.freeze([
  'AUTHORIZED',
  'CAPTURED_PENDING_FINALIZATION',
]);

export const RECOVERABLE_ACTIVE_STATES = Object.freeze([
  'INITIATED',
  'PROVIDER_ORDER_UNCERTAIN',
]);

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
 * Derives allowed actions strictly from the active order's server paymentState.
 * Never offers a second payment button when verification is pending.
 */
export function getActiveOrderActions(activeOrder) {
  const paymentState = activeOrder?.paymentState || null;
  const isPendingVerification = PENDING_VERIFICATION_STATES.includes(paymentState);
  const canResumePayment =
    paymentState === 'AWAITING_PAYMENT' && Boolean(activeOrder?.rzpOrderId);
  const canRecoverOrder = RECOVERABLE_ACTIVE_STATES.includes(paymentState);

  return {
    paymentState,
    isPendingVerification,
    canResumePayment,
    canRecoverOrder,
    canRefreshStatus: Boolean(activeOrder?.orderId),
  };
}

/**
 * Honest countdown label at zero: never declares client-side expiry and never
 * claims a refresh is running when idle.
 */
export function getHoldCountdownLabel({ countdown, paymentState, isSyncing = false }) {
  if (!countdown) return null;
  if (!countdown.expired) {
    return `Hold expires in ${countdown.formatted}`;
  }
  if (isSyncing) {
    return 'Hold time elapsed — checking status...';
  }
  if (PENDING_VERIFICATION_STATES.includes(paymentState)) {
    return 'Hold time elapsed — payment verification pending. Refresh status to confirm.';
  }
  return 'Hold time elapsed — click Refresh Status to check whether this order expired or is still confirming.';
}

/**
 * Merges a status/recovery order update with the previous active order ONLY when
 * both refer to the same orderId, preserving verified snapshot, keyId, and items
 * when a partial response omits them.
 */
export function mergeActiveOrderUpdate(prevOrder, nextOrder) {
  if (!nextOrder || typeof nextOrder !== 'object') {
    return prevOrder || null;
  }
  const sameOrder = Boolean(prevOrder && prevOrder.orderId && prevOrder.orderId === nextOrder.orderId);
  return {
    ...nextOrder,
    keyId: nextOrder.keyId || (sameOrder ? prevOrder.keyId : undefined),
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
  pollCount = 0,
  maxPolls = MAX_PENDING_VERIFICATION_POLLS,
}) {
  if (!orderId || noticeKind !== 'pending_verification') {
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
