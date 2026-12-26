const crypto = require('crypto');
const { Op } = require('sequelize');
const {
  sequelize,
  User,
  Cart,
  CartItem,
  Product,
  ProductVariant,
  Order,
  OrderItem,
  InventoryReservation,
  PaymentAttempt,
  PaymentResolution,
} = require('../models');
const { INVENTORY_MODES } = require('../constants/productConstants');
const {
  PAYMENT_STATES,
  PAYMENT_ENVIRONMENTS,
  PAYMENT_ATTEMPT_SOURCES,
  RESERVATION_STATES,
  MIN_ORDER_PAISE,
  DEFAULT_PROVIDER_ORDER_LEASE_SECONDS,
  getMaxOrderPaise,
} = require('../constants/commerceConstants');
const { isVariantStorefrontEnabled } = require('../config/featureFlags');
const { isValidUuid, priceStringToPaise } = require('../validators/productValidator');
const {
  validateCheckoutPayload,
  validateVerifyPaymentPayload,
} = require('../validators/checkoutValidator');
const { AppError } = require('../utils/appError');
const {
  getDatabaseNow,
  createReservationsForOrder,
  releaseOrderReservations,
  expireOrderReservations,
  getHeldReservedQuantityMap,
} = require('./inventoryReservationService');
const {
  buildOrderItemSnapshot,
  calculateOrderTotals,
  formatOrderItemDisplay,
} = require('./orderFinancialService');
const paymentService = require('./paymentService');
const paymentFinalizationService = require('./paymentFinalizationService');

const ACTIVE_CHECKOUT_STATES = [
  PAYMENT_STATES.INITIATED,
  PAYMENT_STATES.PROVIDER_ORDER_UNCERTAIN,
  PAYMENT_STATES.AWAITING_PAYMENT,
  PAYMENT_STATES.AUTHORIZED,
  PAYMENT_STATES.CAPTURED_PENDING_FINALIZATION,
];

function canonicalizeShippingAddress(addr) {
  return {
    recipientName: addr.recipientName,
    phone: addr.phone,
    flat: addr.flat,
    building: addr.building,
    line2: addr.line2 || '',
    pin: addr.pin,
    city: addr.city,
    state: addr.state,
    country: addr.country || 'India',
  };
}

function buildCheckoutRequestHash({ shippingAddress, lines }) {
  const canonical = {
    shippingAddress: canonicalizeShippingAddress(shippingAddress),
    lines: (lines || []).map((l) => ({
      cartItemId: l.cartItemId || null,
      productId: l.productId,
      variantId: l.variantId || null,
      quantity: Number(l.quantity),
      unitPricePaise: Number(l.unitPricePaise),
    })),
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function formatCheckoutLinesComparison(cartLines, expectedQuote) {
  if (!expectedQuote) return true;

  if (expectedQuote.subtotalPaise !== undefined && expectedQuote.subtotalPaise !== cartLines.subtotalPaise) {
    return false;
  }
  if (expectedQuote.shippingPaise !== undefined && expectedQuote.shippingPaise !== cartLines.shippingPaise) {
    return false;
  }
  if (expectedQuote.totalPaise !== undefined && expectedQuote.totalPaise !== cartLines.totalPaise) {
    return false;
  }

  if (Array.isArray(expectedQuote.lines)) {
    if (expectedQuote.lines.length !== cartLines.snapshotLines.length) {
      return false;
    }
    const sortFn = (a, b) =>
      `${a.productId}:${a.variantId || ''}:${a.cartItemId || ''}`.localeCompare(
        `${b.productId}:${b.variantId || ''}:${b.cartItemId || ''}`
      );
    const expectedSorted = [...expectedQuote.lines].sort(sortFn);
    const actualSorted = [...cartLines.snapshotLines].sort(sortFn);

    for (let i = 0; i < expectedSorted.length; i += 1) {
      const exp = expectedSorted[i];
      const act = actualSorted[i];
      if (exp.cartItemId && act.cartItemId !== exp.cartItemId) return false;
      if (String(exp.productId) !== String(act.productId)) return false;
      if ((exp.variantId ?? null) !== (act.variantId ?? null)) return false;
      if (Number(exp.quantity) !== Number(act.quantity)) return false;
      if (Number(exp.unitPricePaise) !== Number(act.unitPricePaise)) return false;
    }
  }

  return true;
}

function isDuplicateSecondaryResolution(resolution, primaryRzpPaymentId) {
  if (!resolution) return false;
  if (resolution.reason !== 'DUPLICATE_CAPTURED_PAYMENT') return false;
  return Boolean(primaryRzpPaymentId && resolution.rzpPaymentId !== primaryRzpPaymentId);
}

function pickPrimaryResolution(resolutions = [], primaryRzpPaymentId = null) {
  if (!Array.isArray(resolutions) || resolutions.length === 0) return null;
  const unresolvedStatuses = new Set(['OPEN', 'REFUND_INITIATED_EXTERNAL', 'PARTIALLY_REFUNDED']);
  const sorted = [...resolutions].sort((a, b) => {
    const aUnres = unresolvedStatuses.has(a?.status) ? 0 : 1;
    const bUnres = unresolvedStatuses.has(b?.status) ? 0 : 1;
    if (aUnres !== bUnres) return aUnres - bUnres;
    const aDup = isDuplicateSecondaryResolution(a, primaryRzpPaymentId) ? 1 : 0;
    const bDup = isDuplicateSecondaryResolution(b, primaryRzpPaymentId) ? 1 : 0;
    if (aDup !== bDup) return aDup - bDup;
    const tA = a?.createdAt ? new Date(a.createdAt).getTime() : 0;
    const tB = b?.createdAt ? new Date(b.createdAt).getTime() : 0;
    return tB - tA;
  });
  return sorted[0] || null;
}

function formatOrderStatusDto(order, { includeItems = true } = {}) {
  const items = includeItems && Array.isArray(order.items)
    ? order.items.map(formatOrderItemDisplay)
    : undefined;

  const resolutions = Array.isArray(order.paymentResolutions)
    ? order.paymentResolutions
    : [];
  const primaryResolution = pickPrimaryResolution(resolutions, order.rzpPaymentId || null);

  let manualResolution = null;
  if (
    order.paymentState === PAYMENT_STATES.MANUAL_RESOLUTION_REQUIRED ||
    order.paymentState === PAYMENT_STATES.EXTERNALLY_RESOLVED ||
    primaryResolution
  ) {
    const hasUnresolved =
      order.paymentState === PAYMENT_STATES.MANUAL_RESOLUTION_REQUIRED ||
      ['OPEN', 'REFUND_INITIATED_EXTERNAL', 'PARTIALLY_REFUNDED'].includes(primaryResolution?.status);
    const isDuplicateSecondary = isDuplicateSecondaryResolution(
      primaryResolution,
      order.rzpPaymentId || null
    );
    const isDuplicateOnlyOnFinalized =
      isDuplicateSecondary &&
      !hasUnresolved &&
      order.paymentState === PAYMENT_STATES.FINALIZED;

    const requiredAmountPaise = primaryResolution?.amountPaise ?? priceStringToPaise(order.amount);
    const refundedAmountPaise = primaryResolution?.refundedAmountPaise ?? 0;
    const outstandingAmountPaise = Math.max(0, requiredAmountPaise - refundedAmountPaise);
    const extRefunded =
      !hasUnresolved &&
      !isDuplicateOnlyOnFinalized &&
      (refundedAmountPaise > 0 || primaryResolution?.status === 'EXTERNALLY_REFUNDED') &&
      (primaryResolution?.status === 'EXTERNALLY_REFUNDED' ||
        order.paymentState === PAYMENT_STATES.EXTERNALLY_RESOLVED);
    const isPartiallyRefunded =
      !isDuplicateOnlyOnFinalized &&
      primaryResolution?.status === 'PARTIALLY_REFUNDED' &&
      refundedAmountPaise > 0;
    manualResolution = {
      required: order.paymentState === PAYMENT_STATES.MANUAL_RESOLUTION_REQUIRED,
      status: primaryResolution?.status || (extRefunded ? 'EXTERNALLY_REFUNDED' : 'OPEN'),
      reasonCode: primaryResolution?.reason || null,
      externalRefundVerified: extRefunded,
      partiallyRefunded: isPartiallyRefunded,
      isDuplicatePayment: isDuplicateSecondary,
      primaryOrderAffected: !isDuplicateSecondary,
      duplicateRefundVerified:
        isDuplicateSecondary &&
        primaryResolution?.status === 'EXTERNALLY_REFUNDED' &&
        refundedAmountPaise > 0,
      requiredAmountPaise,
      refundedAmountPaise,
      outstandingAmountPaise,
      externalRefundId: extRefunded || isPartiallyRefunded ? primaryResolution?.externalRefundId || null : null,
      userMessage: isDuplicateOnlyOnFinalized
        ? 'An additional duplicate payment was refunded externally. Your order itself is unaffected.'
        : extRefunded
          ? 'An external refund has been verified for this payment.'
          : isPartiallyRefunded
            ? 'A partial external refund has been recorded; the remaining balance still requires manual assistance.'
            : order.status === 'CANCELLED'
              ? 'Order cancelled; captured payment requires manual external refund.'
              : 'Payment received; order requires manual assistance. Please contact customer support for resolution.',
    };
  }

  return {
    orderId: order.id,
    status: order.status,
    paymentState: order.paymentState ?? null,
    paymentEnvironment: order.paymentEnvironment ?? null,
    currency: order.currency || 'INR',
    subtotal: String(order.subtotal ?? '0.00'),
    subtotalPaise: priceStringToPaise(order.subtotal ?? '0.00'),
    shippingAmount: order.shippingAmount !== null && order.shippingAmount !== undefined ? String(order.shippingAmount) : null,
    shippingPaise:
      order.shippingAmount !== null && order.shippingAmount !== undefined
        ? priceStringToPaise(order.shippingAmount)
        : null,
    amount: String(order.amount),
    amountPaise: priceStringToPaise(order.amount),
    rzpOrderId: order.rzpOrderId || null,
    rzpPaymentId: order.rzpPaymentId || null,
    reservationExpiresAt: order.reservationExpiresAt || null,
    paidAt: order.paidAt || null,
    expiredAt: order.expiredAt || null,
    shippingAddress: order.shippingAddress || null,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    ...(items ? { items } : {}),
    ...(manualResolution ? { manualResolution } : {}),
  };
}

function buildCheckoutResponsePayload(order, publicConfig) {
  const amountPaise = priceStringToPaise(order.amount);
  const subtotalPaise = priceStringToPaise(order.subtotal);
  const shippingPaise = priceStringToPaise(order.shippingAmount ?? '50.00');

  return {
    orderId: order.id,
    rzpOrderId: order.rzpOrderId,
    amount: amountPaise,
    amountPaise,
    subtotalPaise,
    shippingPaise,
    currency: order.currency || 'INR',
    keyId: publicConfig.keyId,
    environment: order.paymentEnvironment || publicConfig.environment,
    paymentState: order.paymentState,
    status: order.status,
    reservationExpiresAt: order.reservationExpiresAt,
    items: Array.isArray(order.items) ? order.items.map(formatOrderItemDisplay) : undefined,
  };
}

function selectMatchingRazorpayOrder(candidates, { receipt, amountPaise, currency = 'INR' }) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  return (
    candidates.find(
      (c) =>
        c &&
        c.receipt === receipt &&
        Number(c.amount) === amountPaise &&
        String(c.currency || 'INR').toUpperCase() === currency
    ) || null
  );
}

/**
 * Waits briefly if a concurrent duplicate request with the same idempotencyKey
 * holds an active provider-order creation lease.
 */
async function waitForConcurrentProviderOrder({ orderId, maxWaitMs = 2000 }) {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 120));
    const current = await Order.findByPk(orderId, {
      include: [{ model: OrderItem, as: 'items', include: [{ model: Product, as: 'product', attributes: ['id', 'name', 'sku', 'category', 'imgs'] }] }],
    });
    if (!current) return null;
    if (
      current.rzpOrderId ||
      current.paymentState !== PAYMENT_STATES.INITIATED ||
      (current.providerOrderLeaseUntil && new Date(current.providerOrderLeaseUntil).getTime() <= Date.now())
    ) {
      return current;
    }
  }
  return Order.findByPk(orderId, {
    include: [{ model: OrderItem, as: 'items', include: [{ model: Product, as: 'product', attributes: ['id', 'name', 'sku', 'category', 'imgs'] }] }],
  });
}

async function attachOrderItems(order, transaction) {
  if (!order) return null;
  order.items = await OrderItem.findAll({
    where: { orderId: order.id },
    include: [
      { model: Product, as: 'product', attributes: ['id', 'name', 'sku', 'category', 'imgs'] },
    ],
    order: [
      ['createdAt', 'ASC'],
      ['id', 'ASC'],
    ],
    transaction,
  });
  return order;
}

async function ensureProviderOrderForLocalOrder({ orderId }) {
  const publicConfig = paymentService.getPublicPaymentConfig();

  // Claim or inspect provider order state under Order lock
  const claim = await sequelize.transaction(async (transaction) => {
    const dbNow = await getDatabaseNow(transaction);
    const order = await Order.findByPk(orderId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!order) {
      throw new AppError(404, 'Order not found.');
    }
    await attachOrderItems(order, transaction);

    if (order.paymentState === PAYMENT_STATES.AWAITING_PAYMENT && order.rzpOrderId) {
      if (order.reservationExpiresAt && new Date(order.reservationExpiresAt).getTime() <= dbNow.getTime()) {
        return { mode: 'EXPIRED_CHECK_PROVIDER', order, dbNow };
      }
      return { mode: 'READY', order };
    }

    if (
      order.paymentState === PAYMENT_STATES.FINALIZED ||
      order.paymentState === PAYMENT_STATES.AUTHORIZED ||
      order.paymentState === PAYMENT_STATES.CAPTURED_PENDING_FINALIZATION ||
      order.paymentState === PAYMENT_STATES.MANUAL_RESOLUTION_REQUIRED ||
      order.paymentState === PAYMENT_STATES.EXTERNALLY_RESOLVED ||
      order.paymentState === PAYMENT_STATES.EXPIRED ||
      order.paymentState === PAYMENT_STATES.CANCELLED
    ) {
      return { mode: 'TERMINAL_OR_IN_FLIGHT', order };
    }

    // INITIATED or PROVIDER_ORDER_UNCERTAIN
    if (
      order.providerOrderLeaseUntil &&
      new Date(order.providerOrderLeaseUntil).getTime() > dbNow.getTime()
    ) {
      return { mode: 'LEASE_HELD_BY_OTHER', order };
    }

    // Acquire lease
    const leaseUntil = new Date(dbNow.getTime() + DEFAULT_PROVIDER_ORDER_LEASE_SECONDS * 1000);
    const shouldReconcileFirst =
      order.paymentState === PAYMENT_STATES.PROVIDER_ORDER_UNCERTAIN ||
      order.providerOrderAttempts > 0;

    if (!shouldReconcileFirst) {
      order.providerOrderAttempts = Number(order.providerOrderAttempts || 0) + 1;
    }
    order.providerOrderLeaseUntil = leaseUntil;
    await order.save({ transaction });

    return {
      mode: shouldReconcileFirst ? 'RECONCILE_PROVIDER' : 'CREATE_PROVIDER_ORDER',
      order,
      dbNow,
    };
  });

  if (claim.mode === 'READY') {
    return buildCheckoutResponsePayload(claim.order, publicConfig);
  }

  if (claim.mode === 'LEASE_HELD_BY_OTHER') {
    const awaited = await waitForConcurrentProviderOrder({ orderId });
    if (awaited && awaited.rzpOrderId && awaited.paymentState === PAYMENT_STATES.AWAITING_PAYMENT) {
      return buildCheckoutResponsePayload(awaited, publicConfig);
    }
    if (awaited && awaited.paymentState === PAYMENT_STATES.PROVIDER_ORDER_UNCERTAIN) {
      const err = new AppError(
        503,
        'Checkout reservation created, but payment gateway confirmation was interrupted. Recover checkout status before retrying.'
      );
      err.extra = {
        orderId: awaited.id,
        paymentState: awaited.paymentState,
        recoverable: true,
        reservationExpiresAt: awaited.reservationExpiresAt,
      };
      throw err;
    }
    const busyErr = new AppError(409, 'Checkout initialization is currently in progress. Please retry in a moment.');
    busyErr.extra = { orderId, paymentState: awaited?.paymentState || PAYMENT_STATES.INITIATED };
    throw busyErr;
  }

  if (claim.mode === 'EXPIRED_CHECK_PROVIDER') {
    // Reservation already elapsed; let status/recovery check provider payments cleanly
    return await syncAndReturnOrderResult(claim.order.id, claim.order.userId, { sync: true });
  }

  if (claim.mode === 'TERMINAL_OR_IN_FLIGHT') {
    if (claim.order.paymentState === PAYMENT_STATES.FINALIZED) {
      return {
        ...buildCheckoutResponsePayload(claim.order, publicConfig),
        alreadyFinalized: true,
      };
    }
    const err = new AppError(
      409,
      `Checkout order is currently in "${claim.order.paymentState}" state and cannot be re-initiated.`
    );
    err.extra = formatOrderStatusDto(claim.order);
    throw err;
  }

  const targetOrder = claim.order;
  const amountPaise = priceStringToPaise(targetOrder.amount);

  if (claim.mode === 'RECONCILE_PROVIDER') {
    let existingOrders = [];
    try {
      existingOrders = await paymentService.findRzpOrdersByReceipt(targetOrder.providerReceipt);
    } catch (lookupErr) {
      const sanitizedErr = paymentService.sanitizePaymentProviderError(lookupErr);
      await Order.update(
        {
          paymentState: PAYMENT_STATES.PROVIDER_ORDER_UNCERTAIN,
          providerOrderLeaseUntil: null,
          providerOrderError: sanitizedErr,
        },
        { where: { id: targetOrder.id } }
      );
      const err = new AppError(
        503,
        'Unable to confirm previous payment order status with Razorpay right now. Please retry recovery shortly.'
      );
      err.extra = {
        orderId: targetOrder.id,
        paymentState: PAYMENT_STATES.PROVIDER_ORDER_UNCERTAIN,
        recoverable: true,
        reservationExpiresAt: targetOrder.reservationExpiresAt,
      };
      throw err;
    }

    const matched = selectMatchingRazorpayOrder(existingOrders, {
      receipt: targetOrder.providerReceipt,
      amountPaise,
      currency: targetOrder.currency || 'INR',
    });

    if (matched) {
      // Check if customer already paid for this recovered Razorpay order
      let payments = [];
      try {
        payments = await paymentService.fetchRzpOrderPayments(matched.id);
      } catch {
        payments = [];
      }

      const recovered = await sequelize.transaction(async (transaction) => {
        const locked = await Order.findByPk(targetOrder.id, {
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
        locked.rzpOrderId = matched.id;
        if (
          locked.paymentState === PAYMENT_STATES.INITIATED ||
          locked.paymentState === PAYMENT_STATES.PROVIDER_ORDER_UNCERTAIN
        ) {
          locked.paymentState = PAYMENT_STATES.AWAITING_PAYMENT;
        }
        locked.providerOrderLeaseUntil = null;
        locked.providerOrderError = null;
        locked.reconcilePendingCheck = false;
        await locked.save({ transaction });
        await attachOrderItems(locked, transaction);
        return locked;
      });

      const captured = payments.find((p) => p && (p.status === 'captured' || p.captured === true));
      if (captured) {
        const fin = await paymentFinalizationService.recordAndFinalizeCapturedPayment({
          orderId: recovered.id,
          paymentEntity: captured,
          source: PAYMENT_ATTEMPT_SOURCES.RECONCILIATION,
        });
        return {
          ...buildCheckoutResponsePayload(fin.order, publicConfig),
          alreadyFinalized: Boolean(fin.finalized),
          manualResolutionRequired: Boolean(fin.manualResolutionRequired),
        };
      }

      const dbNowAfterMatch = await getDatabaseNow();
      if (
        recovered.reservationExpiresAt &&
        new Date(recovered.reservationExpiresAt).getTime() <= dbNowAfterMatch.getTime()
      ) {
        const authorized = payments.find((p) => p && p.status === 'authorized');
        if (authorized) {
          await paymentFinalizationService.recordAuthorizedPayment({
            orderId: recovered.id,
            paymentEntity: authorized,
            source: PAYMENT_ATTEMPT_SOURCES.RECONCILIATION,
          });
          return buildCheckoutResponsePayload(await Order.findByPk(recovered.id), publicConfig);
        }

        await sequelize.transaction(async (transaction) => {
          const locked = await Order.findByPk(recovered.id, {
            transaction,
            lock: transaction.LOCK.UPDATE,
          });
          if (locked && locked.status === 'PENDING') {
            await expireOrderReservations({ orderId: locked.id, onlyIfExpired: true, transaction });
            locked.paymentState = PAYMENT_STATES.EXPIRED;
            locked.expiredAt = dbNowAfterMatch;
            await locked.save({ transaction });
          }
        });
        const err = new AppError(409, 'Checkout reservation has expired. Please initiate a new checkout.');
        err.extra = { orderId: recovered.id, paymentState: PAYMENT_STATES.EXPIRED };
        throw err;
      }

      return buildCheckoutResponsePayload(recovered, publicConfig);
    }

    // Never issue a second Razorpay orders.create call after an uncertain previous attempt
    // merely because receipt lookup returned 0 results (Razorpay Test Mode exhibits search indexing lag).
    const dbNow = await getDatabaseNow();
    if (
      targetOrder.reservationExpiresAt &&
      new Date(targetOrder.reservationExpiresAt).getTime() <= dbNow.getTime()
    ) {
      await sequelize.transaction(async (transaction) => {
        const locked = await Order.findByPk(targetOrder.id, {
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
        if (locked && locked.status === 'PENDING') {
          await expireOrderReservations({ orderId: locked.id, onlyIfExpired: true, transaction });
          locked.paymentState = PAYMENT_STATES.EXPIRED;
          locked.expiredAt = dbNow;
          locked.providerOrderLeaseUntil = null;
          locked.reconcilePendingCheck = true;
          await locked.save({ transaction });
        }
      });
      const err = new AppError(
        409,
        'Checkout reservation has expired before gateway order confirmation. Please initiate a new checkout.'
      );
      err.extra = { orderId: targetOrder.id, paymentState: PAYMENT_STATES.EXPIRED };
      throw err;
    }

    await Order.update(
      {
        paymentState: PAYMENT_STATES.PROVIDER_ORDER_UNCERTAIN,
        providerOrderLeaseUntil: null,
        reconcilePendingCheck: true,
      },
      { where: { id: targetOrder.id } }
    );
    const err = new AppError(
      503,
      'Unable to confirm whether the previous Razorpay order was created yet. To prevent duplicate orders or charges, no new gateway order was created. Please retry recovery shortly or wait for your hold to expire.'
    );
    err.extra = {
      orderId: targetOrder.id,
      paymentState: PAYMENT_STATES.PROVIDER_ORDER_UNCERTAIN,
      recoverable: true,
      providerOrderUnconfirmed: true,
      reservationExpiresAt: targetOrder.reservationExpiresAt,
    };
    throw err;
  }

  // Create Razorpay order outside database locks
  try {
    const rzpOrder = await paymentService.createRzpOrder({
      amountPaise,
      currency: targetOrder.currency || 'INR',
      receipt: targetOrder.providerReceipt,
      notes: {
        localOrderId: targetOrder.id,
      },
    });

    if (!rzpOrder || !rzpOrder.id || Number(rzpOrder.amount) !== amountPaise) {
      throw new AppError(502, 'Invalid order response returned by Razorpay gateway.');
    }

    const savedOrder = await sequelize.transaction(async (transaction) => {
      const locked = await Order.findByPk(targetOrder.id, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      locked.rzpOrderId = rzpOrder.id;
      locked.paymentState = PAYMENT_STATES.AWAITING_PAYMENT;
      locked.providerOrderLeaseUntil = null;
      locked.providerOrderError = null;
      await locked.save({ transaction });
      await attachOrderItems(locked, transaction);
      return locked;
    });

    return buildCheckoutResponsePayload(savedOrder, publicConfig);
  } catch (createErr) {
    const sanitized = paymentService.sanitizePaymentProviderError(createErr);

    const isConfirmedPreCreationFailure =
      Boolean(createErr?.isDefinitiveClientError) ||
      (Boolean(createErr?.isAppError) && createErr.status >= 400 && createErr.status < 500);

    if (isConfirmedPreCreationFailure) {
      // Provider definitively rejected order creation (4xx before creating order) -> release reservations immediately
      await sequelize.transaction(async (transaction) => {
        const locked = await Order.findByPk(targetOrder.id, {
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
        if (locked && locked.status === 'PENDING' && !locked.rzpOrderId) {
          const heldCount = await InventoryReservation.count({
            where: { orderId: locked.id, state: RESERVATION_STATES.HELD },
            transaction,
          });
          if (heldCount > 0) {
            await releaseOrderReservations({ orderId: locked.id, transaction });
          }
          locked.status = 'CANCELLED';
          locked.paymentState = PAYMENT_STATES.CANCELLED;
          locked.providerOrderLeaseUntil = null;
          locked.providerOrderError = sanitized;
          await locked.save({ transaction });
        }
      });

      throw new AppError(400, `Payment gateway rejected order creation: ${sanitized}`);
    }

    // Uncertain failure (timeout, ECONNRESET, 5xx, or local persistence failure):
    // Preserve checkout and HELD reservations in PROVIDER_ORDER_UNCERTAIN state for recovery
    await Order.update(
      {
        paymentState: PAYMENT_STATES.PROVIDER_ORDER_UNCERTAIN,
        providerOrderLeaseUntil: null,
        providerOrderError: sanitized,
        reconcilePendingCheck: true,
      },
      { where: { id: targetOrder.id, paymentState: [PAYMENT_STATES.INITIATED, PAYMENT_STATES.PROVIDER_ORDER_UNCERTAIN] } }
    );

    const uncertainErr = new AppError(
      503,
      'Checkout reservation is held, but payment gateway order creation outcome could not be confirmed. Use checkout recovery before retrying.'
    );
    uncertainErr.extra = {
      orderId: targetOrder.id,
      paymentState: PAYMENT_STATES.PROVIDER_ORDER_UNCERTAIN,
      recoverable: true,
      reservationExpiresAt: targetOrder.reservationExpiresAt,
    };
    throw uncertainErr;
  }
}

/**
 * Initiates an authoritative, persisted-basket checkout with idempotency and 15m inventory reservation.
 */
async function initiateCheckout({ user, rawBody }) {
  if (!user || !isValidUuid(user.id)) {
    throw new AppError(401, 'Authentication required.');
  }

  if (user.emailStatus !== 'VERIFIED') {
    throw new AppError(403, 'Please verify your email address before checking out.');
  }

  const validation = validateCheckoutPayload(rawBody);
  if (!validation.ok) {
    throw new AppError(validation.status, validation.message);
  }

  // Fail fast if Razorpay Test Mode credentials are missing or invalid (live keys rejected)
  paymentService.assertRazorpayTestModeConfig();

  const { shippingAddress, idempotencyKey, expectedQuote } = validation.value;
  const variantStorefrontEnabled = isVariantStorefrontEnabled();

  // Tx 1: Validate authoritative persisted basket, snapshots, totals, idempotency, and create HELD reservations.
  const tx1Result = await sequelize.transaction(async (transaction) => {
    const dbNow = await getDatabaseNow(transaction);

    // 1. Lock User to serialize concurrent checkout attempts and idempotency checks per user
    const lockedUser = await User.findByPk(user.id, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!lockedUser || lockedUser.isSuspended) {
      throw new AppError(403, 'Account is not eligible for checkout.');
    }

    // 2. Check existing idempotent Order for (userId, idempotencyKey) (lock plain row first; attach items cleanly)
    const existingOrder = await Order.findOne({
      where: {
        userId: user.id,
        idempotencyKey,
      },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (existingOrder) {
      await attachOrderItems(existingOrder, transaction);
    }

    // 3. Lock authenticated Cart & CartItem rows before Product/ProductVariant
    const cart = await Cart.findOne({
      where: { userId: user.id },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    const cartItems = cart
      ? await CartItem.findAll({
          where: { cartId: cart.id },
          order: [
            ['createdAt', 'ASC'],
            ['id', 'ASC'],
          ],
          transaction,
          lock: transaction.LOCK.UPDATE,
        })
      : [];

    if (existingOrder) {
      const addressHash = buildCheckoutRequestHash({ shippingAddress, lines: [] });
      const existingAddressHash = buildCheckoutRequestHash({
        shippingAddress: canonicalizeShippingAddress(existingOrder.shippingAddress || {}),
        lines: [],
      });

      if (addressHash !== existingAddressHash) {
        throw new AppError(
          409,
          'This checkout idempotency key was already used with a different shipping address.'
        );
      }

      if (expectedQuote) {
        const expectedTotalPaise = priceStringToPaise(existingOrder.amount);
        const expectedSubtotalPaise = priceStringToPaise(existingOrder.subtotal);
        const expectedShippingPaise = priceStringToPaise(existingOrder.shippingAmount ?? '50.00');
        const snapshotLines = Array.isArray(existingOrder.checkoutCartSnapshot)
          ? existingOrder.checkoutCartSnapshot
          : [];
        const quoteMatchesOrder = formatCheckoutLinesComparison(
          {
            subtotalPaise: expectedSubtotalPaise,
            shippingPaise: expectedShippingPaise,
            totalPaise: expectedTotalPaise,
            snapshotLines,
          },
          expectedQuote
        );
        if (!quoteMatchesOrder) {
          throw new AppError(
            409,
            'This checkout idempotency key cannot be reused for a different basket or total.'
          );
        }
      } else if (
        existingOrder.paymentState !== PAYMENT_STATES.FINALIZED &&
        existingOrder.paymentState !== PAYMENT_STATES.CANCELLED &&
        existingOrder.paymentState !== PAYMENT_STATES.EXPIRED &&
        !existingOrder.cartReconciledAt
      ) {
        // Check whether current cart contents still match the existing unpaid order's snapshot
        const snap = Array.isArray(existingOrder.checkoutCartSnapshot)
          ? existingOrder.checkoutCartSnapshot
          : [];
        const currentCartFingerprint = cartItems
          .map((ci) => `${ci.id}:${ci.productId}:${ci.variantId || ''}:${ci.quantity}`)
          .sort()
          .join('|');
        const snapFingerprint = snap
          .map((s) => `${s.cartItemId}:${s.productId}:${s.variantId || ''}:${s.quantity}`)
          .sort()
          .join('|');
        if (currentCartFingerprint && currentCartFingerprint !== snapFingerprint) {
          throw new AppError(
            409,
            'Your basket contents changed; start a new checkout session with a new idempotency key.'
          );
        }
      }

      return { idempotentHit: true, order: existingOrder };
    }

    // 4. Validate non-empty basket
    if (!cart || cartItems.length === 0) {
      throw new AppError(400, 'Your basket is empty.');
    }

    // 5. Lock Products (id ASC) -> ProductVariants (id ASC)
    const sortedProductIds = Array.from(new Set(cartItems.map((i) => i.productId))).sort();
    const lockedProducts = await Product.findAll({
      where: { id: { [Op.in]: sortedProductIds } },
      order: [['id', 'ASC']],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    const productById = new Map(lockedProducts.map((p) => [p.id, p]));

    const sortedVariantIds = Array.from(
      new Set(cartItems.map((i) => i.variantId).filter(Boolean))
    ).sort();
    const lockedVariants =
      sortedVariantIds.length > 0
        ? await ProductVariant.findAll({
            where: { id: { [Op.in]: sortedVariantIds } },
            order: [['id', 'ASC']],
            transaction,
            lock: transaction.LOCK.UPDATE,
          })
        : [];
    const variantById = new Map(lockedVariants.map((v) => [v.id, v]));

    // 6. Validate EVERY item in basket; reject entire checkout if any line is invalid/unavailable
    const orderItemSnapshots = [];
    const calcInputItems = [];
    const snapshotLines = [];
    const legacyProductIds = [];
    const checkedVariantIds = [];

    for (const cartItem of cartItems) {
      const product = productById.get(cartItem.productId);
      if (!product) {
        throw new AppError(409, 'One or more products in your basket no longer exist.');
      }

      if (product.status !== 'ACTIVE') {
        throw new AppError(
          409,
          `Item "${product.name}" is currently unpublished or out of stock.`
        );
      }

      if (product.isPre) {
        throw new AppError(
          409,
          `Pre-order listing "${product.name}" is temporarily unavailable for checkout.`
        );
      }

      if (!Number.isInteger(cartItem.quantity) || cartItem.quantity < 1 || cartItem.quantity > 1000) {
        throw new AppError(400, `Invalid basket quantity for "${product.name}".`);
      }

      let variant = null;
      if (product.inventoryMode === INVENTORY_MODES.VARIANT) {
        if (!variantStorefrontEnabled) {
          throw new AppError(
            409,
            'Variant-managed items are not yet enabled for checkout.'
          );
        }
        if (!cartItem.variantId) {
          throw new AppError(
            400,
            `Variant selection is missing for "${product.name}".`
          );
        }
        variant = variantById.get(cartItem.variantId);
        if (!variant || variant.productId !== product.id) {
          throw new AppError(
            409,
            `Selected variant for "${product.name}" is invalid or no longer belongs to this product.`
          );
        }
        if (variant.isActive === false) {
          throw new AppError(
            409,
            `Selected option for "${product.name}" is currently disabled.`
          );
        }
        checkedVariantIds.push(variant.id);
      } else if (product.inventoryMode === INVENTORY_MODES.LEGACY) {
        if (cartItem.variantId !== null && cartItem.variantId !== undefined) {
          throw new AppError(400, `Legacy product "${product.name}" cannot target a variant.`);
        }
        legacyProductIds.push(product.id);
      } else {
        throw new AppError(400, `Unsupported inventory mode for "${product.name}".`);
      }

      const itemSnapshot = buildOrderItemSnapshot({
        product,
        variant,
        quantity: cartItem.quantity,
      });
      const unitPricePaise = priceStringToPaise(itemSnapshot.priceAtPurchase);
      if (unitPricePaise <= 0) {
        throw new AppError(409, `Item "${product.name}" has an invalid selling price.`);
      }

      orderItemSnapshots.push(itemSnapshot);
      calcInputItems.push({
        unitPrice: itemSnapshot.priceAtPurchase,
        quantity: cartItem.quantity,
      });
      snapshotLines.push({
        cartItemId: cartItem.id,
        productId: product.id,
        variantId: variant ? variant.id : null,
        quantity: cartItem.quantity,
        unitPricePaise,
      });
    }

    // 7. Compute exact integer-paise financial totals (subtotal + fixed ₹50 shipping)
    const totals = calculateOrderTotals({ items: calcInputItems });
    const maxOrderPaise = getMaxOrderPaise();
    if (totals.totalPaise < MIN_ORDER_PAISE || totals.totalPaise > maxOrderPaise) {
      throw new AppError(
        400,
        `Order total ₹${totals.amount} is outside supported checkout bounds.`
      );
    }

    // 8. Check expectedQuote if provided by client to detect stale price / basket edits
    if (expectedQuote) {
      const matchesQuote = formatCheckoutLinesComparison(
        {
          subtotalPaise: totals.subtotalPaise,
          shippingPaise: totals.shippingPaise,
          totalPaise: totals.totalPaise,
          snapshotLines,
        },
        expectedQuote
      );
      if (!matchesQuote) {
        const heldMap = await getHeldReservedQuantityMap({
          legacyProductIds,
          variantIds: checkedVariantIds,
          transaction,
        });
        const err = new AppError(
          409,
          'Your basket contents or prices changed since checkout summary was loaded. Please review the updated summary and confirm.'
        );
        err.extra = {
          code: 'BASKET_CHANGED',
          updatedSummary: {
            subtotalPaise: totals.subtotalPaise,
            shippingPaise: totals.shippingPaise,
            totalPaise: totals.totalPaise,
            subtotal: totals.subtotal,
            shippingAmount: totals.shippingAmount,
            amount: totals.amount,
            lines: snapshotLines,
            heldCheckTimestamp: dbNow.toISOString(),
            itemCount: snapshotLines.reduce((acc, l) => acc + l.quantity, 0),
          },
          heldChecked: Boolean(heldMap),
        };
        throw err;
      }
    }

    const newOrderId = crypto.randomUUID();
    const requestHash = buildCheckoutRequestHash({
      shippingAddress,
      lines: snapshotLines,
    });

    const newOrder = await Order.create(
      {
        id: newOrderId,
        userId: user.id,
        subtotal: totals.subtotal,
        shippingAmount: totals.shippingAmount,
        taxAmount: '0.00',
        discountAmount: '0.00',
        amount: totals.amount,
        shippingAddress,
        status: 'PENDING',
        paymentState: PAYMENT_STATES.INITIATED,
        paymentEnvironment: PAYMENT_ENVIRONMENTS.TEST,
        currency: 'INR',
        idempotencyKey,
        checkoutRequestHash: requestHash,
        providerReceipt: newOrderId, // UUID (36 chars <= 40 char Razorpay receipt cap)
        checkoutCartId: cart.id,
        checkoutCartSnapshot: snapshotLines,
        providerOrderAttempts: 0,
      },
      { transaction }
    );

    await OrderItem.bulkCreate(
      orderItemSnapshots.map((snap) => ({
        orderId: newOrder.id,
        ...snap,
      })),
      { transaction }
    );

    // 9. Create atomic HELD inventory reservations (respects aggregate duplicate targets & DB clock)
    const reservations = await createReservationsForOrder({
      orderId: newOrder.id,
      transaction,
    });

    newOrder.reservationExpiresAt = reservations[0].expiresAt;
    await newOrder.save({ transaction });

    return { idempotentHit: false, order: newOrder };
  });

  if (tx1Result.idempotentHit) {
    const existing = tx1Result.order;
    if (
      existing.paymentState === PAYMENT_STATES.FINALIZED ||
      existing.paymentState === PAYMENT_STATES.MANUAL_RESOLUTION_REQUIRED ||
      existing.paymentState === PAYMENT_STATES.EXTERNALLY_RESOLVED ||
      existing.paymentState === PAYMENT_STATES.EXPIRED ||
      existing.paymentState === PAYMENT_STATES.CANCELLED
    ) {
      return {
        ...formatOrderStatusDto(existing),
        idempotentReplay: true,
        keyId: paymentService.getPublicPaymentConfig().keyId,
      };
    }

    return await ensureProviderOrderForLocalOrder({
      orderId: existing.id,
    });
  }

  return await ensureProviderOrderForLocalOrder({
    orderId: tx1Result.order.id,
  });
}

async function recoverCheckout({ orderId, userId }) {
  if (!isValidUuid(orderId)) {
    throw new AppError(400, 'Invalid order ID format.');
  }
  const order = await Order.findOne({
    where: { id: orderId, userId },
    attributes: ['id', 'userId', 'paymentState'],
  });
  if (!order) {
    throw new AppError(404, 'Checkout order not found.');
  }
  return await ensureProviderOrderForLocalOrder({
    orderId: order.id,
  });
}

async function verifyPaymentCallback({ userId, rawBody }) {
  const validation = validateVerifyPaymentPayload(rawBody);
  if (!validation.ok) {
    throw new AppError(validation.status, validation.message);
  }

  const { orderId, rzpOrderId, rzpPaymentId, rzpSig } = validation.value;

  const order = await Order.findOne({
    where: { id: orderId, userId },
  });
  if (!order) {
    throw new AppError(404, 'Order not found.');
  }

  if (!order.rzpOrderId) {
    throw new AppError(409, 'Order does not have a verified payment gateway order identifier.');
  }

  if (order.rzpOrderId !== rzpOrderId) {
    throw new AppError(400, 'Provider order ID mismatch.');
  }

  if (order.paymentEnvironment && order.paymentEnvironment !== PAYMENT_ENVIRONMENTS.TEST) {
    throw new AppError(409, 'Order payment environment does not match Test Mode.');
  }

  // Generate expected signature strictly from trusted stored order.rzpOrderId
  const isSigValid = paymentService.verifyCheckoutSignature({
    rzpOrderId: order.rzpOrderId,
    rzpPaymentId,
    rzpSignature: rzpSig,
  });

  if (!isSigValid) {
    throw new AppError(400, 'Invalid payment signature.');
  }

  // Independently verify payment state with Razorpay API outside DB locks
  let paymentEntity;
  try {
    paymentEntity = await paymentService.fetchRzpPayment(rzpPaymentId);
  } catch (providerErr) {
    const sanitized = paymentService.sanitizePaymentProviderError(providerErr);
    const err = new AppError(
      503,
      `Payment verification is pending gateway confirmation (${sanitized}).`
    );
    err.extra = {
      orderId: order.id,
      verificationPending: true,
      paymentState: order.paymentState,
      status: order.status,
    };
    throw err;
  }

  if (!paymentEntity || paymentEntity.id !== rzpPaymentId) {
    throw new AppError(502, 'Invalid payment entity returned by payment gateway.');
  }

  if (paymentEntity.order_id !== order.rzpOrderId) {
    throw new AppError(400, 'Payment does not belong to the expected Razorpay order.');
  }

  const expectedAmountPaise = priceStringToPaise(order.amount);
  const actualAmountPaise = Number(paymentEntity.amount);
  const actualCurrency = String(paymentEntity.currency || '').toUpperCase();

  if (actualCurrency !== (order.currency || 'INR') || actualAmountPaise !== expectedAmountPaise) {
    if (paymentEntity.status === 'captured' || paymentEntity.captured === true) {
      const flagged = await paymentFinalizationService.recordAndFinalizeCapturedPayment({
        orderId: order.id,
        paymentEntity,
        signatureVerified: true,
        rzpSignature: rzpSig,
        source: PAYMENT_ATTEMPT_SOURCES.CALLBACK,
      });
      return {
        httpStatus: 409,
        body: {
          finalized: false,
          manualResolutionRequired: true,
          message: flagged.message || 'Payment amount mismatch requires manual resolution.',
          ...formatOrderStatusDto(flagged.order, { includeItems: false }),
        },
      };
    }
    throw new AppError(400, 'Payment amount or currency does not match checkout order.');
  }

  if (paymentEntity.status === 'authorized' && !paymentEntity.captured) {
    const authRes = await paymentFinalizationService.recordAuthorizedPayment({
      orderId: order.id,
      paymentEntity,
      signatureVerified: true,
      rzpSignature: rzpSig,
      source: PAYMENT_ATTEMPT_SOURCES.CALLBACK,
    });
    return {
      httpStatus: 202,
      body: {
        finalized: false,
        pendingCapture: true,
        verificationPending: true,
        message: 'Payment is authorized and awaiting capture confirmation.',
        ...formatOrderStatusDto(authRes.order, { includeItems: false }),
      },
    };
  }

  if (paymentEntity.status === 'failed') {
    const failRes = await paymentFinalizationService.recordFailedPayment({
      orderId: order.id,
      paymentEntity,
      source: PAYMENT_ATTEMPT_SOURCES.CALLBACK,
    });
    return {
      httpStatus: 402,
      body: {
        finalized: false,
        failed: true,
        message: paymentEntity.error_description || 'Payment attempt failed.',
        ...formatOrderStatusDto(failRes.order, { includeItems: false }),
      },
    };
  }

  if (paymentEntity.status === 'refunded') {
    const refRes = await paymentFinalizationService.recordExternalRefund({
      paymentEntity,
      isProcessed: true,
      source: 'PROVIDER_LOOKUP',
    });
    const refreshedOrder = refRes.order || (await Order.findByPk(order.id));
    return {
      httpStatus: 409,
      body: {
        finalized: false,
        manualResolutionRequired: refreshedOrder.paymentState === PAYMENT_STATES.MANUAL_RESOLUTION_REQUIRED,
        message: 'Payment has already been refunded externally.',
        ...formatOrderStatusDto(refreshedOrder, { includeItems: false }),
      },
    };
  }

  if (paymentEntity.status !== 'captured' || paymentEntity.captured !== true) {
    return {
      httpStatus: 202,
      body: {
        finalized: false,
        verificationPending: true,
        message: `Payment is currently in "${paymentEntity.status}" state and awaiting confirmation.`,
        ...formatOrderStatusDto(order, { includeItems: false }),
      },
    };
  }

  const finalRes = await paymentFinalizationService.recordAndFinalizeCapturedPayment({
    orderId: order.id,
    paymentEntity,
    signatureVerified: true,
    rzpSignature: rzpSig,
    source: PAYMENT_ATTEMPT_SOURCES.CALLBACK,
  });

  if (finalRes.manualResolutionRequired) {
    return {
      httpStatus: 409,
      body: {
        finalized: false,
        manualResolutionRequired: true,
        reason: finalRes.reason,
        message:
          finalRes.outcome === 'DUPLICATE_CAPTURED_MANUAL_RESOLUTION'
            ? 'Order is already finalized; additional captured payment requires manual assistance.'
            : 'Payment received; order could not be fulfilled and requires manual assistance. Contact customer support for resolution.',
        ...formatOrderStatusDto(finalRes.order, { includeItems: false }),
      },
    };
  }

  return {
    httpStatus: 200,
    body: {
      finalized: true,
      idempotent: Boolean(finalRes.idempotent),
      message: 'Payment verified and order confirmed.',
      ...formatOrderStatusDto(finalRes.order, { includeItems: false }),
    },
  };
}

async function syncAndReturnOrderResult(orderId, userId, { sync = false } = {}) {
  if (!isValidUuid(orderId)) {
    throw new AppError(400, 'Invalid order ID format.');
  }

  let order = await Order.findOne({
    where: { id: orderId, userId },
    include: [
      {
        model: OrderItem,
        as: 'items',
        include: [{ model: Product, as: 'product', attributes: ['id', 'name', 'sku', 'category', 'imgs'] }],
      },
      {
        model: PaymentResolution,
        as: 'paymentResolutions',
        required: false,
      },
    ],
  });

  if (!order) {
    throw new AppError(404, 'Order not found.');
  }

  if (sync) {
    if (order.paymentState === PAYMENT_STATES.CAPTURED_PENDING_FINALIZATION) {
      const capturedAttempt = await PaymentAttempt.findOne({
        where: { orderId: order.id, captured: true },
        order: [['capturedAt', 'ASC'], ['createdAt', 'ASC']],
      });
      if (capturedAttempt) {
        try {
          await paymentFinalizationService.recordAndFinalizeCapturedPayment({
            orderId: order.id,
            paymentEntity: {
              id: capturedAttempt.rzpPaymentId,
              order_id: capturedAttempt.rzpOrderId,
              amount: capturedAttempt.amountPaise,
              currency: capturedAttempt.currency,
              status: 'captured',
              captured: true,
              method: capturedAttempt.method,
            },
            source: PAYMENT_ATTEMPT_SOURCES.RECONCILIATION,
          });
        } catch (err) {
          console.warn(`Sync finalization retry failed for order ${order.id}:`, err?.message);
        }
      }
    } else if (
      order.paymentState === PAYMENT_STATES.PROVIDER_ORDER_UNCERTAIN ||
      order.paymentState === PAYMENT_STATES.INITIATED
    ) {
      try {
        await ensureProviderOrderForLocalOrder({
          orderId: order.id,
        });
      } catch {
        // Keep current persisted state if provider still unreachable
      }
    } else if (
      (order.paymentState === PAYMENT_STATES.AWAITING_PAYMENT ||
        order.paymentState === PAYMENT_STATES.AUTHORIZED) &&
      order.rzpOrderId
    ) {
      try {
        const payments = await paymentService.fetchRzpOrderPayments(order.rzpOrderId);
        const captured = payments.find((p) => p && (p.status === 'captured' || p.captured === true));
        if (captured) {
          await paymentFinalizationService.recordAndFinalizeCapturedPayment({
            orderId: order.id,
            paymentEntity: captured,
            source: PAYMENT_ATTEMPT_SOURCES.RECONCILIATION,
          });
        } else {
          const authorized = payments.find((p) => p && p.status === 'authorized');
          if (authorized) {
            await paymentFinalizationService.recordAuthorizedPayment({
              orderId: order.id,
              paymentEntity: authorized,
              source: PAYMENT_ATTEMPT_SOURCES.RECONCILIATION,
            });
          } else {
            const dbNow = await getDatabaseNow();
            if (
              order.reservationExpiresAt &&
              new Date(order.reservationExpiresAt).getTime() <= dbNow.getTime()
            ) {
              // Safely transition expired checkout with no captured/authorized payment
              await sequelize.transaction(async (transaction) => {
                const locked = await Order.findByPk(order.id, {
                  transaction,
                  lock: transaction.LOCK.UPDATE,
                });
                if (
                  locked &&
                  locked.status === 'PENDING' &&
                  locked.paymentState === PAYMENT_STATES.AWAITING_PAYMENT
                ) {
                  const held = await InventoryReservation.count({
                    where: { orderId: locked.id, state: RESERVATION_STATES.HELD },
                    transaction,
                  });
                  if (held > 0) {
                    await expireOrderReservations({
                      orderId: locked.id,
                      onlyIfExpired: true,
                      transaction,
                    });
                  }
                  locked.paymentState = PAYMENT_STATES.EXPIRED;
                  locked.expiredAt = dbNow;
                  await locked.save({ transaction });
                }
              });
            }
          }
        }
      } catch {
        // Provider unavailable: preserve current state without falsely marking failed
      }
    }

    order = await Order.findOne({
      where: { id: orderId, userId },
      include: [
        {
          model: OrderItem,
          as: 'items',
          include: [{ model: Product, as: 'product', attributes: ['id', 'name', 'sku', 'category', 'imgs'] }],
        },
        {
          model: PaymentResolution,
          as: 'paymentResolutions',
          required: false,
        },
      ],
    });
  }

  return formatOrderStatusDto(order);
}

async function getActiveCheckoutForUser(userId) {
  if (!isValidUuid(userId)) {
    throw new AppError(401, 'Authentication required.');
  }

  const dbNow = await getDatabaseNow();
  const order = await Order.findOne({
    where: {
      userId,
      status: 'PENDING',
      paymentState: { [Op.in]: ACTIVE_CHECKOUT_STATES },
      [Op.or]: [
        { reservationExpiresAt: null },
        { reservationExpiresAt: { [Op.gt]: dbNow } },
        { paymentState: PAYMENT_STATES.CAPTURED_PENDING_FINALIZATION },
        { paymentState: PAYMENT_STATES.AUTHORIZED },
      ],
    },
    include: [
      {
        model: OrderItem,
        as: 'items',
        include: [{ model: Product, as: 'product', attributes: ['id', 'name', 'sku', 'category', 'imgs'] }],
      },
      {
        model: PaymentResolution,
        as: 'paymentResolutions',
        required: false,
      },
    ],
    order: [['createdAt', 'DESC']],
  });

  if (!order) {
    return { activeOrder: null };
  }

  let publicKeyId = null;
  try {
    publicKeyId = paymentService.getPublicPaymentConfig().keyId;
  } catch {
    publicKeyId = null;
  }

  return {
    activeOrder: {
      ...formatOrderStatusDto(order),
      ...(publicKeyId ? { keyId: publicKeyId } : {}),
    },
  };
}

module.exports = {
  initiateCheckout,
  recoverCheckout,
  verifyPaymentCallback,
  syncAndReturnOrderResult,
  getActiveCheckoutForUser,
  formatOrderStatusDto,
};
