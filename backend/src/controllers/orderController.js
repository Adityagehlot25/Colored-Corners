const { Op } = require('sequelize');
const {
  sequelize,
  Order,
  OrderItem,
  Product,
  ProductVariant,
  User,
  InventoryReservation,
  PaymentAttempt,
  PaymentResolution,
} = require('../models');
const { INVENTORY_MODES, MAX_PG_INT } = require('../constants/productConstants');
const {
  PAYMENT_STATES,
  PAYMENT_ENVIRONMENTS,
  RESERVATION_STATES,
  MANUAL_RESOLUTION_REASONS,
  MANUAL_RESOLUTION_STATUSES,
} = require('../constants/commerceConstants');
const { isValidUuid, priceStringToPaise } = require('../validators/productValidator');
const { formatOrderItemDisplay } = require('../services/orderFinancialService');
const {
  getDatabaseNow,
  evaluateOrderReservationCompleteness,
} = require('../services/inventoryReservationService');
const { summarizeRefundRecords } = require('../services/paymentFinalizationService');
const { checkExternalRefundStatus } = require('../services/refundCheckService');
const { computeDerivedParentMetrics, deriveProductLifecycleStatus } = require('../utils/productMetrics');

const PRIVATE_NO_STORE_HEADERS = Object.freeze({
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
  Pragma: 'no-cache',
  Expires: '0',
});

const CONTROL_CHAR_REGEX = /[\x00-\x1F\x7F]/;
const CARRIER_REGEX = /^[A-Za-z0-9 .,_&/()-]+$/;
const TRACKING_ID_REGEX = /^[A-Za-z0-9._:/-]+$/;

const ORDINARY_FULFILLMENT_TRANSITIONS = Object.freeze({
  PENDING: [],
  PAID: ['PROCESSING', 'CANCELLED'],
  PROCESSING: ['SHIPPED', 'CANCELLED'],
  SHIPPED: ['DELIVERED'],
  DELIVERED: [],
  CANCELLED: [],
});

function validateOptionalShippingField(rawValue, { fieldName, maxLen, regex, formatHint }) {
  if (rawValue === undefined || rawValue === null) {
    return { ok: true, provided: false, value: null };
  }
  if (typeof rawValue !== 'string') {
    return { ok: false, message: `${fieldName} must be a string.` };
  }
  if (CONTROL_CHAR_REGEX.test(rawValue) || /[<>]/.test(rawValue)) {
    return { ok: false, message: `${fieldName} contains disallowed characters.` };
  }
  const trimmed = rawValue.trim();
  if (trimmed.length === 0) {
    return { ok: true, provided: false, value: null };
  }
  if (trimmed.length > maxLen) {
    return { ok: false, message: `${fieldName} cannot exceed ${maxLen} characters.` };
  }
  if (!regex.test(trimmed)) {
    return { ok: false, message: `${fieldName} ${formatHint}` };
  }
  return { ok: true, provided: true, value: trimmed };
}

function sanitizeOptionalReason(rawReason) {
  if (rawReason === undefined || rawReason === null) {
    return { ok: true, value: null };
  }
  if (typeof rawReason !== 'string') {
    return { ok: false, message: 'Cancellation reason must be a string.' };
  }
  if (CONTROL_CHAR_REGEX.test(rawReason)) {
    return { ok: false, message: 'Cancellation reason contains invalid control characters.' };
  }
  const trimmed = rawReason.trim();
  if (trimmed.length > 500) {
    return { ok: false, message: 'Cancellation reason cannot exceed 500 characters.' };
  }
  return { ok: true, value: trimmed || null };
}

function formatResolutionSummary(res) {
  const plain = typeof res.get === 'function' ? res.get({ plain: true }) : res;
  const requiredAmountPaise = Number(plain.amountPaise || 0);
  const refundedAmountPaise =
    plain.refundedAmountPaise !== null && plain.refundedAmountPaise !== undefined
      ? Number(plain.refundedAmountPaise)
      : 0;
  const outstandingAmountPaise = Math.max(0, requiredAmountPaise - refundedAmountPaise);
  const recordsObj =
    plain.refundRecords && typeof plain.refundRecords === 'object' && !Array.isArray(plain.refundRecords)
      ? plain.refundRecords
      : {};
  const refundSummary = summarizeRefundRecords(recordsObj);
  const refundRecords = Object.values(recordsObj).map((r) => ({
    id: r.id,
    amountPaise: r.amountPaise ?? null,
    status: r.status || 'created',
    recordedAt: r.recordedAt || null,
  }));

  // Verified credit requires positive confirmed refundedAmountPaise — never an ID alone.
  const hasVerifiedRefund = refundedAmountPaise > 0;
  const hasAmbiguousLegacyRefund =
    !hasVerifiedRefund &&
    Boolean(plain.externalRefundId) &&
    refundSummary.processedCount === 0;

  return {
    id: plain.id,
    orderId: plain.orderId,
    rzpOrderId: plain.rzpOrderId || null,
    rzpPaymentId: plain.rzpPaymentId,
    requiredAmountPaise,
    refundedAmountPaise,
    hasVerifiedRefund,
    hasAmbiguousLegacyRefund,
    pendingRefundPaise: refundSummary.pendingSumPaise,
    failedRefundPaise: refundSummary.failedSumPaise,
    pendingRefundCount: refundSummary.pendingCount,
    failedRefundCount: refundSummary.failedCount,
    hasPendingRefund: refundSummary.hasPendingCreated,
    hasFailedRefund: refundSummary.hasFailed,
    outstandingAmountPaise,
    currency: plain.currency || 'INR',
    environment: plain.environment || null,
    reason: plain.reason,
    status: plain.status,
    externalRefundId: plain.externalRefundId || null,
    refundRecords,
    verifiedVia: plain.verifiedVia || null,
    resolvedAt: plain.resolvedAt || null,
    details: plain.details || null,
    createdAt: plain.createdAt,
  };
}

function isDuplicateSecondaryResolution(resolution, primaryRzpPaymentId) {
  if (!resolution) return false;
  if (resolution.reason !== MANUAL_RESOLUTION_REASONS.DUPLICATE_CAPTURED_PAYMENT) {
    return false;
  }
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

function evaluateConsumedReservationEligibility(order, orderItems = [], reservations = []) {
  if (!Array.isArray(orderItems) || orderItems.length === 0) {
    return { ok: false, reason: 'Order contains no line items.' };
  }
  if (!Array.isArray(reservations) || reservations.length === 0) {
    return {
      ok: false,
      isHistoricalMissingReservations: true,
      reason:
        'Automatic inventory restoration and reservation verification are unavailable for historical orders without durable inventory reservation records because stock deduction cannot be established reliably.',
    };
  }
  const completeness = evaluateOrderReservationCompleteness({
    orderId: order.id,
    orderItems,
    reservations,
  });
  if (!completeness.complete) {
    return { ok: false, reason: completeness.reason };
  }
  const unconsumed = reservations.filter((r) => r.state !== RESERVATION_STATES.CONSUMED);
  if (unconsumed.length > 0) {
    return {
      ok: false,
      reason: 'Order inventory reservations are not completely consumed.',
    };
  }
  return { ok: true, reason: null };
}

function getVerificationClassification(plainOrder, { reservationCount = 0 } = {}) {
  if (plainOrder.paymentState !== null && plainOrder.paymentState !== undefined) {
    const isVerifiedSettled =
      plainOrder.paymentState === PAYMENT_STATES.FINALIZED ||
      plainOrder.paymentState === PAYMENT_STATES.EXTERNALLY_RESOLVED;
    return {
      isHistoricalUnverified: false,
      verificationStatus: isVerifiedSettled ? 'VERIFIED_PHASE_4C' : 'PENDING_OR_UNRESOLVED',
    };
  }
  if (plainOrder.rzpPaymentId || reservationCount > 0) {
    return {
      isHistoricalUnverified: false,
      verificationStatus: 'LEGACY_RAZORPAY',
    };
  }
  return {
    isHistoricalUnverified: true,
    verificationStatus: 'HISTORICAL_UNVERIFIED',
  };
}

function getStaffAllowedTransitions(
  plainOrder,
  { isPhase4cManaged = null, hasCompleteConsumedCoverage = false } = {}
) {
  const managed =
    isPhase4cManaged !== null
      ? isPhase4cManaged
      : plainOrder.paymentState !== null && plainOrder.paymentState !== undefined;
  if (plainOrder.status === 'PENDING') {
    return managed ? [] : ['CANCELLED'];
  }
  if (!managed) {
    return ORDINARY_FULFILLMENT_TRANSITIONS[plainOrder.status] || [];
  }

  const baseTransitions = ORDINARY_FULFILLMENT_TRANSITIONS[plainOrder.status] || [];
  const next = [];
  for (const candidate of baseTransitions) {
    if (candidate === 'CANCELLED') {
      if (
        (plainOrder.status === 'PAID' || plainOrder.status === 'PROCESSING') &&
        [
          PAYMENT_STATES.FINALIZED,
          PAYMENT_STATES.MANUAL_RESOLUTION_REQUIRED,
          PAYMENT_STATES.EXTERNALLY_RESOLVED,
        ].includes(plainOrder.paymentState)
      ) {
        next.push(candidate);
      }
    } else if (
      plainOrder.paymentState === PAYMENT_STATES.FINALIZED &&
      hasCompleteConsumedCoverage
    ) {
      next.push(candidate);
    }
  }
  return next;
}

function formatStaffOrderDto(order) {
  const plain = typeof order.get === 'function' ? order.get({ plain: true }) : order;
  const items = Array.isArray(plain.items) ? plain.items : [];
  const reservations = Array.isArray(plain.reservations) ? plain.reservations : [];
  const attempts = Array.isArray(plain.paymentAttempts) ? plain.paymentAttempts : [];
  const isPhase4cManaged =
    plain.paymentState !== null || reservations.length > 0 || attempts.length > 0;
  const consumedCheck = evaluateConsumedReservationEligibility(plain, items, reservations);

  const verification = getVerificationClassification(plain, {
    reservationCount: reservations.length,
  });
  const allowedTransitions = getStaffAllowedTransitions(plain, {
    isPhase4cManaged,
    hasCompleteConsumedCoverage: consumedCheck.ok,
  });

  const resolutions = Array.isArray(plain.paymentResolutions)
    ? plain.paymentResolutions.map(formatResolutionSummary)
    : [];

  const canRestoreInventory =
    plain.status === 'CANCELLED' &&
    !plain.inventoryRestoredAt &&
    consumedCheck.ok;
  const inventoryRestorationBlockedReason =
    plain.status === 'CANCELLED' && !plain.inventoryRestoredAt && !consumedCheck.ok
      ? consumedCheck.reason
      : null;

  return {
    id: plain.id,
    userId: plain.userId,
    status: plain.status,
    paymentState: plain.paymentState ?? null,
    paymentEnvironment: plain.paymentEnvironment ?? null,
    currency: plain.currency || 'INR',
    subtotal: String(plain.subtotal ?? '0.00'),
    shippingAmount:
      plain.shippingAmount !== null && plain.shippingAmount !== undefined
        ? String(plain.shippingAmount)
        : null,
    taxAmount: String(plain.taxAmount ?? '0.00'),
    discountAmount: String(plain.discountAmount ?? '0.00'),
    amount: String(plain.amount),
    carrier: plain.carrier || null,
    trackingId: plain.trackingId || null,
    rzpOrderId: plain.rzpOrderId || null,
    rzpPaymentId: plain.rzpPaymentId || null,
    paidAt: plain.paidAt || null,
    expiredAt: plain.expiredAt || null,
    cancelledAt: plain.cancelledAt || null,
    cancelledBy: plain.cancelledBy || null,
    cancellationReason: plain.cancellationReason || null,
    inventoryRestoredAt: plain.inventoryRestoredAt || null,
    inventoryRestoredBy: plain.inventoryRestoredBy || null,
    inventoryRestorationSummary: plain.inventoryRestorationSummary || null,
    shippingAddress: plain.shippingAddress || null,
    createdAt: plain.createdAt,
    updatedAt: plain.updatedAt,
    isHistoricalUnverified: verification.isHistoricalUnverified,
    verificationStatus: verification.verificationStatus,
    allowedTransitions,
    canCancel: allowedTransitions.includes('CANCELLED'),
    canRestoreInventory,
    inventoryRestorationBlockedReason,
    user: plain.user
      ? {
          id: plain.user.id,
          email: plain.user.email,
          firstName: plain.user.firstName,
          lastName: plain.user.lastName,
        }
      : null,
    items: items.map((item) => ({
      id: item.id,
      orderId: item.orderId,
      productId: item.productId,
      variantId: item.variantId ?? null,
      quantity: item.quantity,
      priceAtPurchase: String(item.priceAtPurchase),
      display: formatOrderItemDisplay(item),
      product: item.product
        ? {
            id: item.product.id,
            name: item.product.name,
            sku: item.product.sku,
            category: item.product.category,
            imgs: item.product.imgs,
            sellerId: item.product.sellerId,
          }
        : null,
    })),
    paymentResolutions: resolutions,
  };
}

function formatCustomerOrderDto(order) {
  const plain = typeof order.get === 'function' ? order.get({ plain: true }) : order;
  const resolutions = Array.isArray(plain.paymentResolutions) ? plain.paymentResolutions : [];
  const primaryRes = pickPrimaryResolution(resolutions, plain.rzpPaymentId || null);

  let manualResolution = null;
  if (
    plain.paymentState === PAYMENT_STATES.MANUAL_RESOLUTION_REQUIRED ||
    plain.paymentState === PAYMENT_STATES.EXTERNALLY_RESOLVED ||
    primaryRes
  ) {
    const hasUnresolved =
      plain.paymentState === PAYMENT_STATES.MANUAL_RESOLUTION_REQUIRED ||
      [
        MANUAL_RESOLUTION_STATUSES.OPEN,
        MANUAL_RESOLUTION_STATUSES.REFUND_INITIATED_EXTERNAL,
        MANUAL_RESOLUTION_STATUSES.PARTIALLY_REFUNDED,
      ].includes(primaryRes?.status);
    const isDuplicateSecondary = isDuplicateSecondaryResolution(
      primaryRes,
      plain.rzpPaymentId || null
    );
    const isDuplicateOnlyOnFinalized =
      isDuplicateSecondary &&
      !hasUnresolved &&
      plain.paymentState === PAYMENT_STATES.FINALIZED;

    const refundSummary = summarizeRefundRecords(primaryRes?.refundRecords);
    const requiredPaise = primaryRes
      ? Number(primaryRes.amountPaise || 0)
      : priceStringToPaise(plain.amount);
    const refundedPaise =
      primaryRes?.refundedAmountPaise !== null && primaryRes?.refundedAmountPaise !== undefined
        ? Number(primaryRes.refundedAmountPaise)
        : 0;
    const hasVerifiedRefundAmount = refundedPaise > 0;
    const hasAmbiguousLegacyRefund =
      !hasVerifiedRefundAmount &&
      Boolean(primaryRes?.externalRefundId) &&
      refundSummary.processedCount === 0;

    const extRefundVerified =
      !hasUnresolved &&
      !isDuplicateOnlyOnFinalized &&
      (hasVerifiedRefundAmount || primaryRes?.status === MANUAL_RESOLUTION_STATUSES.EXTERNALLY_REFUNDED) &&
      (primaryRes?.status === MANUAL_RESOLUTION_STATUSES.EXTERNALLY_REFUNDED ||
        plain.paymentState === PAYMENT_STATES.EXTERNALLY_RESOLVED);

    manualResolution = {
      required: plain.paymentState === PAYMENT_STATES.MANUAL_RESOLUTION_REQUIRED,
      status:
        primaryRes?.status ||
        (extRefundVerified
          ? MANUAL_RESOLUTION_STATUSES.EXTERNALLY_REFUNDED
          : MANUAL_RESOLUTION_STATUSES.OPEN),
      reasonCode: primaryRes?.reason || null,
      requiredAmountPaise: requiredPaise,
      refundedAmountPaise: refundedPaise,
      outstandingAmountPaise: Math.max(0, requiredPaise - refundedPaise),
      pendingRefundPaise: refundSummary.pendingSumPaise,
      failedRefundPaise: refundSummary.failedSumPaise,
      hasPendingRefund: refundSummary.hasPendingCreated,
      hasFailedRefund: refundSummary.hasFailed,
      hasAmbiguousLegacyRefund,
      isDuplicatePayment: isDuplicateSecondary,
      primaryOrderAffected: !isDuplicateSecondary,
      duplicateRefundVerified:
        isDuplicateSecondary &&
        primaryRes?.status === MANUAL_RESOLUTION_STATUSES.EXTERNALLY_REFUNDED &&
        hasVerifiedRefundAmount,
      externalRefundVerified: extRefundVerified,
      partiallyRefunded:
        !isDuplicateOnlyOnFinalized &&
        primaryRes?.status === MANUAL_RESOLUTION_STATUSES.PARTIALLY_REFUNDED &&
        hasVerifiedRefundAmount,
      resolvedAt: primaryRes?.resolvedAt || null,
    };
  }

  return {
    id: plain.id,
    status: plain.status,
    paymentState: plain.paymentState ?? null,
    paymentEnvironment: plain.paymentEnvironment ?? null,
    currency: plain.currency || 'INR',
    subtotal: String(plain.subtotal ?? '0.00'),
    shippingAmount:
      plain.shippingAmount !== null && plain.shippingAmount !== undefined
        ? String(plain.shippingAmount)
        : null,
    taxAmount: String(plain.taxAmount ?? '0.00'),
    discountAmount: String(plain.discountAmount ?? '0.00'),
    amount: String(plain.amount),
    carrier: plain.carrier || null,
    trackingId: plain.trackingId || null,
    shippingAddress: plain.shippingAddress || null,
    paidAt: plain.paidAt || null,
    expiredAt: plain.expiredAt || null,
    cancelledAt: plain.cancelledAt || null,
    createdAt: plain.createdAt,
    updatedAt: plain.updatedAt,
    items: Array.isArray(plain.items)
      ? plain.items.map((item) => ({
          id: item.id,
          orderId: item.orderId,
          productId: item.productId,
          variantId: item.variantId ?? null,
          quantity: item.quantity,
          priceAtPurchase: String(item.priceAtPurchase),
          display: formatOrderItemDisplay(item),
        }))
      : [],
    ...(manualResolution ? { manualResolution } : {}),
  };
}

/**
 * Centralized Internal Team Fulfillment Policy (ADR-022 / CC-001 / CC-011):
 * Coloured Corners is a single-brand store; explicitly approved internal staff
 * (`ADMIN` or verified `SELLER` with `isApprovedSeller === true`) view and fulfill
 * all complete orders regardless of which internal team member created individual products.
 */
exports.getSellerOrders = async (req, res) => {
  try {
    const scope = String(req.query?.scope || '').trim().toLowerCase();
    const statuses =
      scope === 'all'
        ? ['PAID', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED']
        : ['PAID', 'PROCESSING', 'SHIPPED'];

    const whereClause =
      scope === 'all'
        ? {
            status: statuses,
            [Op.or]: [
              { paymentState: null },
              {
                paymentState: {
                  [Op.in]: [
                    PAYMENT_STATES.FINALIZED,
                    PAYMENT_STATES.MANUAL_RESOLUTION_REQUIRED,
                    PAYMENT_STATES.EXTERNALLY_RESOLVED,
                    PAYMENT_STATES.CANCELLED,
                  ],
                },
              },
            ],
          }
        : {
            status: statuses,
            [Op.or]: [
              { paymentState: null },
              { paymentState: PAYMENT_STATES.FINALIZED },
            ],
          };

    const orders = await Order.findAll({
      where: whereClause,
      include: [
        {
          model: User,
          as: 'user',
          attributes: ['id', 'email', 'firstName', 'lastName'],
        },
        {
          model: OrderItem,
          as: 'items',
          required: false,
          include: [
            {
              model: Product,
              as: 'product',
              required: false,
              attributes: ['id', 'name', 'sku', 'category', 'imgs', 'sellerId'],
            },
          ],
        },
        {
          model: InventoryReservation,
          as: 'reservations',
          required: false,
          attributes: ['id', 'orderId', 'orderItemId', 'productId', 'variantId', 'state', 'quantity'],
        },
        {
          model: PaymentAttempt,
          as: 'paymentAttempts',
          required: false,
          attributes: ['id'],
        },
        {
          model: PaymentResolution,
          as: 'paymentResolutions',
          required: false,
        },
      ],
      order: [
        ['createdAt', 'DESC'],
        [{ model: OrderItem, as: 'items' }, 'createdAt', 'ASC'],
      ],
    });

    return res.status(200).json(orders.map(formatStaffOrderDto));
  } catch (error) {
    console.error('Fetch Orders Error:', error);
    return res.status(500).json({ msg: 'Failed to fetch orders' });
  }
};

/**
 * STAFF: Read-only operational view of PaymentResolutions requiring manual assistance
 * or resolved via verified external Razorpay refunds.
 */
exports.getManualPaymentResolutions = async (req, res) => {
  res.set(PRIVATE_NO_STORE_HEADERS);
  try {
    const resolutions = await PaymentResolution.findAll({
      include: [
        {
          model: Order,
          as: 'order',
          attributes: [
            'id',
            'status',
            'paymentState',
            'paymentEnvironment',
            'amount',
            'currency',
            'cancelledAt',
            'createdAt',
          ],
          include: [
            {
              model: User,
              as: 'user',
              attributes: ['id', 'email', 'firstName', 'lastName'],
            },
          ],
        },
        {
          model: PaymentAttempt,
          as: 'paymentAttempt',
          required: false,
          attributes: ['id', 'amountPaise', 'status', 'method', 'amountRefundedPaise', 'refundStatus', 'capturedAt'],
        },
      ],
      order: [['createdAt', 'DESC']],
    });

    const formatted = resolutions.map((r) => {
      const summary = formatResolutionSummary(r);
      const orderPlain = r.order ? r.order.get({ plain: true }) : null;
      const attemptPlain = r.paymentAttempt ? r.paymentAttempt.get({ plain: true }) : null;

      return {
        ...summary,
        orderReference: orderPlain?.id ? orderPlain.id.split('-')[0].toUpperCase() : null,
        orderStatus: orderPlain?.status || null,
        paymentState: orderPlain?.paymentState || null,
        paymentEnvironment: orderPlain?.paymentEnvironment || summary.environment,
        capturedAmountPaise: attemptPlain?.amountPaise ?? summary.requiredAmountPaise,
        paymentMethod: attemptPlain?.method || null,
        attemptStatus: attemptPlain?.status || null,
        customer: orderPlain?.user
          ? {
              firstName: orderPlain.user.firstName,
              lastName: orderPlain.user.lastName,
              email: orderPlain.user.email,
            }
          : null,
        orderCreatedAt: orderPlain?.createdAt || null,
        orderCancelledAt: orderPlain?.cancelledAt || null,
      };
    });

    return res.status(200).json(formatted);
  } catch (error) {
    console.error('Fetch Manual Payment Resolutions Error:', error);
    return res.status(500).json({ msg: 'Failed to load payment resolutions.' });
  }
};

/**
 * STAFF: Trigger a read-only Razorpay GET check for an existing PaymentResolution
 * to reconcile owner-issued external refunds atomically and idempotently.
 * Rejects any client-controlled financial fields.
 */
exports.checkManualRefundStatus = async (req, res) => {
  res.set(PRIVATE_NO_STORE_HEADERS);

  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({ message: 'Invalid payment resolution ID format.' });
  }

  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ message: 'Request body must be an empty JSON object.' });
    }
    if (Object.keys(req.body).length > 0) {
      return res.status(400).json({
        message: 'Client-supplied fields are not permitted for refund status verification.',
      });
    }
  }

  try {
    const result = await checkExternalRefundStatus({ resolutionId: id });
    const summary = formatResolutionSummary(result.resolution);
    const orderPlain = result.order ? result.order.get({ plain: true }) : null;
    const attemptPlain = result.attempt ? result.attempt.get({ plain: true }) : null;

    return res.status(200).json({
      resolution: {
        ...summary,
        orderReference: orderPlain?.id ? orderPlain.id.split('-')[0].toUpperCase() : null,
        orderStatus: orderPlain?.status || null,
        paymentState: orderPlain?.paymentState || null,
        paymentEnvironment: orderPlain?.paymentEnvironment || summary.environment,
        capturedAmountPaise: attemptPlain?.amountPaise ?? summary.requiredAmountPaise,
        paymentMethod: attemptPlain?.method || null,
        attemptStatus: attemptPlain?.status || null,
      },
      checkResult: result.checkResult,
    });
  } catch (error) {
    if (error && error.isAppError) {
      return res.status(error.status).json({
        message: error.message,
        ...(error.extra && typeof error.extra === 'object' ? error.extra : {}),
      });
    }
    console.error('Check Manual Refund Status Error:', error?.name || 'Error');
    return res.status(500).json({
      message: 'Failed to check external refund status. Previous verified balance is preserved.',
    });
  }
};

async function applyOrderStatusTransitionInTransaction({
  orderId,
  newStatus,
  carrier,
  trackingId,
  reason,
  actorUserId,
}) {
  const transaction = await sequelize.transaction();
  try {
    const dbNow = await getDatabaseNow(transaction);

    // 1. Lock Order FIRST (global DAG root)
    const order = await Order.findByPk(orderId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!order) {
      await transaction.rollback();
      return { httpStatus: 404, body: { msg: 'Order not found' } };
    }

    // Never permit manual PENDING -> PAID confirmation through order status routes
    if (order.status === 'PENDING' && newStatus === 'PAID') {
      await transaction.rollback();
      return {
        httpStatus: 400,
        body: {
          msg: 'Illegal state transition. Payment confirmation can only happen through verified payment processing.',
        },
      };
    }

    const orderItems = await OrderItem.findAll({
      where: { orderId: order.id },
      order: [['id', 'ASC']],
      transaction,
    });
    const reservations = await InventoryReservation.findAll({
      where: { orderId: order.id },
      attributes: ['id', 'orderId', 'orderItemId', 'productId', 'variantId', 'quantity', 'state'],
      order: [['id', 'ASC']],
      transaction,
    });
    const paymentAttemptCount = await PaymentAttempt.count({
      where: { orderId: order.id },
      transaction,
    });
    const isPhase4cManagedOrder =
      order.paymentState !== null || reservations.length > 0 || paymentAttemptCount > 0;

    if (isPhase4cManagedOrder && order.status === 'PENDING') {
      await transaction.rollback();
      return {
        httpStatus: 409,
        body: {
          msg: 'Pending checkout orders must follow the 15-minute reservation expiry and payment reconciliation lifecycle and cannot be manually modified.',
        },
      };
    }

    const allowedForCurrent =
      order.status === 'PENDING' && !isPhase4cManagedOrder
        ? ['CANCELLED']
        : ORDINARY_FULFILLMENT_TRANSITIONS[order.status] || [];

    if (!allowedForCurrent.includes(newStatus)) {
      await transaction.rollback();
      return {
        httpStatus: 400,
        body: {
          msg: `Illegal state transition. Cannot move from ${order.status} to ${newStatus}.`,
        },
      };
    }

    if (isPhase4cManagedOrder) {
      if (newStatus === 'CANCELLED') {
        if (
          ![
            PAYMENT_STATES.FINALIZED,
            PAYMENT_STATES.MANUAL_RESOLUTION_REQUIRED,
            PAYMENT_STATES.EXTERNALLY_RESOLVED,
          ].includes(order.paymentState)
        ) {
          await transaction.rollback();
          return {
            httpStatus: 409,
            body: {
              msg: `Order action blocked while paymentState is "${order.paymentState}".`,
            },
          };
        }
      } else {
        // Ordinary fulfillment (`PROCESSING`, `SHIPPED`, `DELIVERED`) requires verified FINALIZED payment
        // AND complete matching CONSUMED reservation coverage for every order item.
        if (order.paymentState !== PAYMENT_STATES.FINALIZED) {
          await transaction.rollback();
          return {
            httpStatus: 409,
            body: {
              msg: `Order fulfillment blocked while paymentState is "${order.paymentState}".`,
            },
          };
        }

        const eligibility = evaluateConsumedReservationEligibility(order, orderItems, reservations);
        if (!eligibility.ok) {
          await transaction.rollback();
          return {
            httpStatus: 409,
            body: {
              msg: `Order cannot enter fulfillment: ${eligibility.reason}`,
            },
          };
        }
      }
    }

    if (newStatus === 'SHIPPED') {
      const carrierCheck = validateOptionalShippingField(carrier, {
        fieldName: 'Carrier',
        maxLen: 80,
        regex: CARRIER_REGEX,
        formatHint: 'contains invalid characters.',
      });
      if (!carrierCheck.ok) {
        await transaction.rollback();
        return { httpStatus: 400, body: { msg: carrierCheck.message } };
      }

      const trackingCheck = validateOptionalShippingField(trackingId, {
        fieldName: 'Tracking number',
        maxLen: 100,
        regex: TRACKING_ID_REGEX,
        formatHint: 'may only contain letters, numbers, and ".", "_", ":", "/", "-" without spaces.',
      });
      if (!trackingCheck.ok) {
        await transaction.rollback();
        return { httpStatus: 400, body: { msg: trackingCheck.message } };
      }

      if (carrierCheck.provided) {
        order.carrier = carrierCheck.value;
      }
      if (trackingCheck.provided) {
        order.trackingId = trackingCheck.value;
      }
    }

    if (newStatus === 'CANCELLED') {
      const reasonCheck = sanitizeOptionalReason(reason);
      if (!reasonCheck.ok) {
        await transaction.rollback();
        return { httpStatus: 400, body: { msg: reasonCheck.message } };
      }

      order.status = 'CANCELLED';
      order.cancelledAt = dbNow;
      order.cancelledBy = actorUserId;
      order.cancellationReason = reasonCheck.value;

      if (isPhase4cManagedOrder || order.rzpPaymentId) {
        // Lock PaymentAttempt(s) AFTER Order to maintain lock DAG
        const attempts = await PaymentAttempt.findAll({
          where: {
            orderId: order.id,
            [Op.or]: [
              { captured: true },
              ...(order.rzpPaymentId ? [{ rzpPaymentId: order.rzpPaymentId }] : []),
            ],
          },
          order: [['id', 'ASC']],
          transaction,
          lock: transaction.LOCK.UPDATE,
        });

        const primaryAttempt =
          attempts.find((a) => order.rzpPaymentId && a.rzpPaymentId === order.rzpPaymentId) ||
          attempts[0] ||
          null;
        const targetPaymentId = primaryAttempt?.rzpPaymentId || order.rzpPaymentId || null;

        if (targetPaymentId) {
          let resolution = await PaymentResolution.findOne({
            where: { rzpPaymentId: targetPaymentId },
            transaction,
            lock: transaction.LOCK.UPDATE,
          });

          const requiredAmountPaise = Math.max(
            1,
            Number(primaryAttempt?.amountPaise) || priceStringToPaise(order.amount)
          );
          const alreadyRefundedPaise = Number(primaryAttempt?.amountRefundedPaise || 0);

          if (!resolution) {
            let initialResStatus = MANUAL_RESOLUTION_STATUSES.OPEN;
            let resolvedAt = null;
            if (alreadyRefundedPaise >= requiredAmountPaise) {
              initialResStatus = MANUAL_RESOLUTION_STATUSES.EXTERNALLY_REFUNDED;
              resolvedAt = dbNow;
            } else if (alreadyRefundedPaise > 0) {
              initialResStatus = MANUAL_RESOLUTION_STATUSES.PARTIALLY_REFUNDED;
            }

            resolution = await PaymentResolution.create(
              {
                orderId: order.id,
                paymentAttemptId: primaryAttempt ? primaryAttempt.id : null,
                rzpOrderId: primaryAttempt?.rzpOrderId || order.rzpOrderId || null,
                rzpPaymentId: targetPaymentId,
                amountPaise: requiredAmountPaise,
                currency: order.currency || 'INR',
                environment: order.paymentEnvironment || PAYMENT_ENVIRONMENTS.TEST,
                reason: MANUAL_RESOLUTION_REASONS.ORDER_CANCELLED_PRE_DISPATCH,
                details:
                  reasonCheck.value ||
                  'Order cancelled before dispatch by internal staff; external refund required.',
                status: initialResStatus,
                refundedAmountPaise: alreadyRefundedPaise > 0 ? alreadyRefundedPaise : null,
                refundRecords:
                  primaryAttempt?.refundRecords &&
                  typeof primaryAttempt.refundRecords === 'object'
                    ? primaryAttempt.refundRecords
                    : {},
                resolvedAt,
              },
              { transaction }
            );
          }

          const remainingUnresolved = await PaymentResolution.count({
            where: {
              orderId: order.id,
              status: [
                MANUAL_RESOLUTION_STATUSES.OPEN,
                MANUAL_RESOLUTION_STATUSES.REFUND_INITIATED_EXTERNAL,
                MANUAL_RESOLUTION_STATUSES.PARTIALLY_REFUNDED,
              ],
            },
            transaction,
          });

          order.paymentState =
            remainingUnresolved === 0
              ? PAYMENT_STATES.EXTERNALLY_RESOLVED
              : PAYMENT_STATES.MANUAL_RESOLUTION_REQUIRED;
        } else if (isPhase4cManagedOrder) {
          order.paymentState = PAYMENT_STATES.CANCELLED;
        }
      }
    } else {
      order.status = newStatus;
    }

    await order.save({ transaction });
    await transaction.commit();

    const reloaded = await Order.findByPk(order.id, {
      include: [
        { model: User, as: 'user', attributes: ['id', 'email', 'firstName', 'lastName'] },
        {
          model: OrderItem,
          as: 'items',
          include: [
            {
              model: Product,
              as: 'product',
              required: false,
              attributes: ['id', 'name', 'sku', 'category', 'imgs', 'sellerId'],
            },
          ],
        },
        { model: InventoryReservation, as: 'reservations', attributes: ['id', 'orderId', 'orderItemId', 'productId', 'variantId', 'state', 'quantity'] },
        { model: PaymentAttempt, as: 'paymentAttempts', required: false, attributes: ['id'] },
        { model: PaymentResolution, as: 'paymentResolutions', required: false },
      ],
    });

    return { httpStatus: 200, body: formatStaffOrderDto(reloaded) };
  } catch (error) {
    if (!transaction.finished) {
      await transaction.rollback();
    }
    console.error('Update Status Error:', error);
    return { httpStatus: 500, body: { msg: 'Failed to update order status' } };
  }
}

/**
 * STAFF: Update order status via strict Finite State Machine (centralized internal fulfillment).
 */
exports.updateStatus = async (req, res) => {
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({ msg: 'Invalid order ID format.' });
  }

  const { status: newStatus, carrier, trackingId, reason } = req.body || {};
  const result = await applyOrderStatusTransitionInTransaction({
    orderId: id,
    newStatus,
    carrier,
    trackingId,
    reason,
    actorUserId: req.user.id,
  });
  return res.status(result.httpStatus).json(result.body);
};

/**
 * STAFF: Controlled pre-dispatch order cancellation (`PAID` | `PROCESSING` -> `CANCELLED`).
 */
exports.cancelOrder = async (req, res) => {
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({ msg: 'Invalid order ID format.' });
  }

  const { reason } = req.body || {};
  const result = await applyOrderStatusTransitionInTransaction({
    orderId: id,
    newStatus: 'CANCELLED',
    reason,
    actorUserId: req.user.id,
  });
  return res.status(result.httpStatus).json(result.body);
};

/**
 * STAFF: Explicit owner-confirmed, at-most-once inventory restoration for CANCELLED orders
 * whose stock was previously deducted.
 */
exports.restoreCancelledOrderInventory = async (req, res) => {
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({ msg: 'Invalid order ID format.' });
  }

  const body = req.body || {};
  if (body.confirmSellable !== true) {
    return res.status(400).json({
      msg: 'Explicit owner confirmation (confirmSellable: true) is required to restore inventory.',
    });
  }

  if (body.items !== undefined && !Array.isArray(body.items)) {
    return res.status(400).json({ msg: 'items must be an array of { orderItemId, restoreQuantity }.' });
  }

  const transaction = await sequelize.transaction();
  try {
    const dbNow = await getDatabaseNow(transaction);

    // 1. Lock Order FIRST
    const order = await Order.findByPk(id, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!order) {
      await transaction.rollback();
      return res.status(404).json({ msg: 'Order not found.' });
    }

    if (order.status !== 'CANCELLED') {
      await transaction.rollback();
      return res.status(409).json({
        msg: 'Inventory restoration is only permitted for CANCELLED orders.',
      });
    }

    if (order.inventoryRestoredAt) {
      await transaction.rollback();
      return res.status(409).json({
        msg: 'Inventory for this cancelled order has already been restored.',
      });
    }

    const orderItems = await OrderItem.findAll({
      where: { orderId: order.id },
      order: [['id', 'ASC']],
      transaction,
    });
    if (orderItems.length === 0) {
      await transaction.rollback();
      return res.status(409).json({ msg: 'Order has no line items to restore.' });
    }

    const prelimReservations = await InventoryReservation.findAll({
      where: { orderId: order.id },
      attributes: ['id', 'orderId', 'orderItemId', 'productId', 'variantId', 'quantity', 'state'],
      order: [['id', 'ASC']],
      transaction,
    });

    const consumedEligibility = evaluateConsumedReservationEligibility(
      order,
      orderItems,
      prelimReservations
    );
    if (!consumedEligibility.ok) {
      await transaction.rollback();
      return res.status(409).json({
        msg: consumedEligibility.reason,
      });
    }

    // Validate requested restore quantities
    const orderItemById = new Map(orderItems.map((oi) => [oi.id, oi]));
    const qtyToRestoreByItemId = new Map();

    if (Array.isArray(body.items)) {
      if (body.items.length === 0) {
        await transaction.rollback();
        return res.status(400).json({ msg: 'Specify at least one order item to restore.' });
      }
      const seenItemIds = new Set();
      for (const entry of body.items) {
        if (!entry || !isValidUuid(entry.orderItemId) || !orderItemById.has(entry.orderItemId)) {
          await transaction.rollback();
          return res.status(400).json({ msg: 'Invalid orderItemId in restoration request.' });
        }
        if (seenItemIds.has(entry.orderItemId)) {
          await transaction.rollback();
          return res.status(400).json({ msg: 'Duplicate orderItemId in restoration request.' });
        }
        seenItemIds.add(entry.orderItemId);

        const maxQty = Number(orderItemById.get(entry.orderItemId).quantity);
        if (
          !Number.isInteger(entry.restoreQuantity) ||
          entry.restoreQuantity < 0 ||
          entry.restoreQuantity > maxQty
        ) {
          await transaction.rollback();
          return res.status(400).json({
            msg: `restoreQuantity for item ${entry.orderItemId} must be an integer between 0 and ${maxQty}.`,
          });
        }
        qtyToRestoreByItemId.set(entry.orderItemId, entry.restoreQuantity);
      }
    } else {
      for (const oi of orderItems) {
        qtyToRestoreByItemId.set(oi.id, Number(oi.quantity));
      }
    }

    const totalUnits = Array.from(qtyToRestoreByItemId.values()).reduce((a, b) => a + b, 0);
    if (totalUnits <= 0) {
      await transaction.rollback();
      return res.status(400).json({ msg: 'At least 1 sellable unit must be confirmed for restoration.' });
    }

    // 2. Lock Products (id ASC) -> ProductVariants (id ASC) -> InventoryReservations (id ASC)
    const sortedProductIds = Array.from(new Set(orderItems.map((i) => i.productId))).sort();
    const lockedProducts = await Product.findAll({
      where: { id: { [Op.in]: sortedProductIds } },
      order: [['id', 'ASC']],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    const productById = new Map(lockedProducts.map((p) => [p.id, p]));

    const variantProductIds = lockedProducts
      .filter((p) => p.inventoryMode === INVENTORY_MODES.VARIANT)
      .map((p) => p.id);
    const lockedVariants =
      variantProductIds.length > 0
        ? await ProductVariant.findAll({
            where: { productId: { [Op.in]: variantProductIds } },
            order: [['id', 'ASC']],
            transaction,
            lock: transaction.LOCK.UPDATE,
          })
        : [];
    const variantById = new Map(lockedVariants.map((v) => [v.id, v]));

    if (prelimReservations.length > 0) {
      await InventoryReservation.findAll({
        where: { orderId: order.id },
        order: [['id', 'ASC']],
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
    }

    const restoredItemsSummary = [];
    const affectedVariantProductIds = new Set();
    const affectedLegacyProductIds = new Set();

    for (const oi of orderItems) {
      const restoreQty = qtyToRestoreByItemId.get(oi.id) || 0;
      if (restoreQty === 0) continue;

      const product = productById.get(oi.productId);
      if (!product) {
        await transaction.rollback();
        return res.status(409).json({ msg: `Product ${oi.productId} no longer exists.` });
      }

      if (oi.variantId) {
        const variant = variantById.get(oi.variantId);
        if (!variant || variant.productId !== product.id) {
          await transaction.rollback();
          return res.status(409).json({ msg: `Variant ${oi.variantId} no longer matches product.` });
        }
        const nextVarStock = Number(variant.stock) + restoreQty;
        if (!Number.isSafeInteger(nextVarStock) || nextVarStock > MAX_PG_INT) {
          await transaction.rollback();
          return res.status(409).json({ msg: `Restoring ${restoreQty} units exceeds maximum stock limit for variant "${variant.sku}".` });
        }
        variant.stock = nextVarStock;
        await variant.save({ transaction });
        affectedVariantProductIds.add(product.id);
      } else {
        const nextLegacyStock = Number(product.pStock) + restoreQty;
        if (!Number.isSafeInteger(nextLegacyStock) || nextLegacyStock > MAX_PG_INT) {
          await transaction.rollback();
          return res.status(409).json({ msg: `Restoring ${restoreQty} units exceeds maximum stock limit for "${product.name}".` });
        }
        product.pStock = nextLegacyStock;
        affectedLegacyProductIds.add(product.id);
      }

      restoredItemsSummary.push({
        orderItemId: oi.id,
        productId: oi.productId,
        variantId: oi.variantId ?? null,
        restoredQuantity: restoreQty,
      });
    }

    for (const pid of Array.from(affectedVariantProductIds).sort()) {
      const product = productById.get(pid);
      const productVariants = lockedVariants.filter((v) => v.productId === pid);
      if (productVariants.length > 0) {
        const derived = computeDerivedParentMetrics(productVariants);
        product.price = derived.price;
        product.pStock = derived.pStock;
        product.status = deriveProductLifecycleStatus({
          currentStatus: product.status,
          inventoryMode: INVENTORY_MODES.VARIANT,
          variants: productVariants,
        });
        await product.save({ transaction });
      }
    }

    for (const pid of Array.from(affectedLegacyProductIds).sort()) {
      const product = productById.get(pid);
      product.status = deriveProductLifecycleStatus({
        currentStatus: product.status,
        inventoryMode: INVENTORY_MODES.LEGACY,
        pStock: product.pStock,
        isPre: product.isPre,
      });
      await product.save({ transaction });
    }

    order.inventoryRestoredAt = dbNow;
    order.inventoryRestoredBy = req.user.id;
    order.inventoryRestorationSummary = {
      restoredItems: restoredItemsSummary,
      totalRestoredUnits: totalUnits,
    };
    await order.save({ transaction });
    await transaction.commit();

    const reloaded = await Order.findByPk(order.id, {
      include: [
        { model: User, as: 'user', attributes: ['id', 'email', 'firstName', 'lastName'] },
        {
          model: OrderItem,
          as: 'items',
          include: [
            {
              model: Product,
              as: 'product',
              required: false,
              attributes: ['id', 'name', 'sku', 'category', 'imgs', 'sellerId'],
            },
          ],
        },
        { model: InventoryReservation, as: 'reservations', attributes: ['id', 'orderId', 'orderItemId', 'productId', 'variantId', 'state', 'quantity'] },
        { model: PaymentAttempt, as: 'paymentAttempts', required: false, attributes: ['id'] },
        { model: PaymentResolution, as: 'paymentResolutions', required: false },
      ],
    });

    return res.status(200).json(formatStaffOrderDto(reloaded));
  } catch (error) {
    if (!transaction.finished) {
      await transaction.rollback();
    }
    console.error('Restore Cancelled Order Inventory Error:', error);
    return res.status(500).json({ msg: 'Failed to restore inventory.' });
  }
};

/**
 * CUSTOMER: Fetch personal order history with snapshot-aware line item display
 * and accurate payment/resolution visibility.
 */
exports.getCustomerOrders = async (req, res) => {
  try {
    const currentUserId = req.user.id;

    const orders = await Order.findAll({
      where: { userId: currentUserId },
      include: [
        {
          model: OrderItem,
          as: 'items',
          include: [
            {
              model: Product,
              as: 'product',
              required: false,
              attributes: ['name', 'category', 'imgs', 'sku'],
            },
          ],
        },
        {
          model: PaymentResolution,
          as: 'paymentResolutions',
          required: false,
        },
      ],
      order: [
        ['createdAt', 'DESC'],
        [{ model: OrderItem, as: 'items' }, 'createdAt', 'ASC'],
      ],
    });

    return res.status(200).json(orders.map(formatCustomerOrderDto));
  } catch (error) {
    console.error('Error fetching customer order history:', error);
    return res.status(500).json({ message: 'Failed to retrieve your order history.' });
  }
};
