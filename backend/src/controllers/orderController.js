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
const { INVENTORY_MODES } = require('../constants/productConstants');
const {
  PAYMENT_STATES,
  PAYMENT_ENVIRONMENTS,
  RESERVATION_STATES,
  MANUAL_RESOLUTION_REASONS,
  MANUAL_RESOLUTION_STATUSES,
} = require('../constants/commerceConstants');
const { isValidUuid, priceStringToPaise } = require('../validators/productValidator');
const { formatOrderItemDisplay } = require('../services/orderFinancialService');
const { getDatabaseNow } = require('../services/inventoryReservationService');
const { computeDerivedParentMetrics, deriveProductLifecycleStatus } = require('../utils/productMetrics');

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
  const refundRecords = Object.values(recordsObj).map((r) => ({
    id: r.id,
    amountPaise: r.amountPaise ?? null,
    status: r.status || 'created',
    recordedAt: r.recordedAt || null,
  }));

  return {
    id: plain.id,
    orderId: plain.orderId,
    rzpOrderId: plain.rzpOrderId || null,
    rzpPaymentId: plain.rzpPaymentId,
    requiredAmountPaise,
    refundedAmountPaise,
    hasVerifiedRefund: refundedAmountPaise > 0 || Boolean(plain.externalRefundId),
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

function getVerificationClassification(plainOrder, { reservationCount = 0 } = {}) {
  if (plainOrder.paymentState !== null && plainOrder.paymentState !== undefined) {
    return {
      isHistoricalUnverified: false,
      verificationStatus: 'VERIFIED_PHASE_4C',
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

function getStaffAllowedTransitions(plainOrder) {
  const isPhase4cManaged =
    plainOrder.paymentState !== null && plainOrder.paymentState !== undefined;
  if (plainOrder.status === 'PENDING') {
    return isPhase4cManaged ? [] : ['CANCELLED'];
  }
  if (
    isPhase4cManaged &&
    (plainOrder.status === 'PAID' || plainOrder.status === 'PROCESSING') &&
    plainOrder.paymentState !== PAYMENT_STATES.FINALIZED
  ) {
    return [];
  }
  return ORDINARY_FULFILLMENT_TRANSITIONS[plainOrder.status] || [];
}

function formatStaffOrderDto(order) {
  const plain = typeof order.get === 'function' ? order.get({ plain: true }) : order;
  const reservations = Array.isArray(plain.reservations) ? plain.reservations : [];
  const hasConsumedReservation = reservations.some(
    (r) => r.state === RESERVATION_STATES.CONSUMED
  );
  const hasLegacyDeductionEvidence =
    reservations.length === 0 && Boolean(plain.rzpPaymentId || plain.paidAt);

  const verification = getVerificationClassification(plain, {
    reservationCount: reservations.length,
  });
  const allowedTransitions = getStaffAllowedTransitions(plain);

  const resolutions = Array.isArray(plain.paymentResolutions)
    ? plain.paymentResolutions.map(formatResolutionSummary)
    : [];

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
    canRestoreInventory:
      plain.status === 'CANCELLED' &&
      !plain.inventoryRestoredAt &&
      (hasConsumedReservation || hasLegacyDeductionEvidence),
    user: plain.user
      ? {
          id: plain.user.id,
          email: plain.user.email,
          firstName: plain.user.firstName,
          lastName: plain.user.lastName,
        }
      : null,
    items: Array.isArray(plain.items)
      ? plain.items.map((item) => ({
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
        }))
      : [],
    paymentResolutions: resolutions,
  };
}

function formatCustomerOrderDto(order) {
  const plain = typeof order.get === 'function' ? order.get({ plain: true }) : order;
  const resolutions = Array.isArray(plain.paymentResolutions) ? plain.paymentResolutions : [];
  const primaryRes = resolutions[0] || null;

  let manualResolution = null;
  if (
    plain.paymentState === PAYMENT_STATES.MANUAL_RESOLUTION_REQUIRED ||
    plain.paymentState === PAYMENT_STATES.EXTERNALLY_RESOLVED ||
    primaryRes
  ) {
    const requiredPaise = primaryRes
      ? Number(primaryRes.amountPaise || 0)
      : priceStringToPaise(plain.amount);
    const refundedPaise =
      primaryRes?.refundedAmountPaise !== null && primaryRes?.refundedAmountPaise !== undefined
        ? Number(primaryRes.refundedAmountPaise)
        : 0;
    manualResolution = {
      required: plain.paymentState === PAYMENT_STATES.MANUAL_RESOLUTION_REQUIRED,
      status:
        primaryRes?.status ||
        (plain.paymentState === PAYMENT_STATES.EXTERNALLY_RESOLVED
          ? MANUAL_RESOLUTION_STATUSES.EXTERNALLY_REFUNDED
          : MANUAL_RESOLUTION_STATUSES.OPEN),
      reasonCode: primaryRes?.reason || null,
      requiredAmountPaise: requiredPaise,
      refundedAmountPaise: refundedPaise,
      outstandingAmountPaise: Math.max(0, requiredPaise - refundedPaise),
      externalRefundVerified:
        primaryRes?.status === MANUAL_RESOLUTION_STATUSES.EXTERNALLY_REFUNDED ||
        plain.paymentState === PAYMENT_STATES.EXTERNALLY_RESOLVED,
      partiallyRefunded: primaryRes?.status === MANUAL_RESOLUTION_STATUSES.PARTIALLY_REFUNDED,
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
          attributes: ['id', 'orderItemId', 'state', 'quantity'],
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

    const reservationCount = await InventoryReservation.count({
      where: { orderId: order.id },
      transaction,
    });
    const paymentAttemptCount = await PaymentAttempt.count({
      where: { orderId: order.id },
      transaction,
    });
    const isPhase4cManagedOrder =
      order.paymentState !== null || reservationCount > 0 || paymentAttemptCount > 0;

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
      // Fulfillment or cancellation of paid orders requires verified financial finalization & consumed reservations
      if (order.paymentState !== PAYMENT_STATES.FINALIZED) {
        await transaction.rollback();
        return {
          httpStatus: 409,
          body: {
            msg: `Order action blocked while paymentState is "${order.paymentState}".`,
          },
        };
      }

      if (reservationCount > 0) {
        const unconsumedCount = await InventoryReservation.count({
          where: {
            orderId: order.id,
            state: { [Op.ne]: RESERVATION_STATES.CONSUMED },
          },
          transaction,
        });
        if (unconsumedCount > 0) {
          await transaction.rollback();
          return {
            httpStatus: 409,
            body: {
              msg: 'Order cannot progress because inventory reservations are not completely consumed.',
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
        { model: InventoryReservation, as: 'reservations', attributes: ['id', 'orderItemId', 'state', 'quantity'] },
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
      attributes: ['id', 'orderItemId', 'productId', 'variantId', 'quantity', 'state'],
      order: [['id', 'ASC']],
      transaction,
    });

    if (prelimReservations.length > 0) {
      const consumedCount = prelimReservations.filter(
        (r) => r.state === RESERVATION_STATES.CONSUMED
      ).length;
      if (consumedCount === 0) {
        await transaction.rollback();
        return res.status(409).json({
          msg: 'No consumed inventory deductions exist for this order; nothing to restore.',
        });
      }
      if (consumedCount !== orderItems.length) {
        await transaction.rollback();
        return res.status(409).json({
          msg: 'Order reservation coverage is incomplete and cannot be automatically restored.',
        });
      }
    } else if (!order.rzpPaymentId && !order.paidAt) {
      await transaction.rollback();
      return res.status(409).json({
        msg: 'No verified stock deduction record exists for this historical order.',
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
        variant.stock = Number(variant.stock) + restoreQty;
        await variant.save({ transaction });
        affectedVariantProductIds.add(product.id);
      } else {
        product.pStock = Number(product.pStock) + restoreQty;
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
        { model: InventoryReservation, as: 'reservations', attributes: ['id', 'orderItemId', 'state', 'quantity'] },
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
