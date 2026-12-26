const {
  sequelize,
  Order,
  Cart,
  CartItem,
  PaymentAttempt,
  PaymentResolution,
  InventoryReservation,
} = require('../models');
const {
  PAYMENT_STATES,
  PAYMENT_ENVIRONMENTS,
  PAYMENT_ATTEMPT_STATUSES,
  PAYMENT_ATTEMPT_SOURCES,
  MANUAL_RESOLUTION_REASONS,
  MANUAL_RESOLUTION_STATUSES,
  RESERVATION_STATES,
} = require('../constants/commerceConstants');
const { priceStringToPaise } = require('../validators/productValidator');
const { AppError } = require('../utils/appError');
const {
  getDatabaseNow,
  consumeOrFulfillOrderReservations,
  releaseOrderReservations,
} = require('./inventoryReservationService');
const { reconcileCheckoutCartInTransaction } = require('./cartService');
const { dispatchOrderConfirmationEmail } = require('./orderNotificationService');

const FINALIZED_ORDER_STATUSES = new Set(['PAID', 'PROCESSING', 'SHIPPED', 'DELIVERED']);

function parseProviderTimestamp(unixSeconds, fallbackDate) {
  if (typeof unixSeconds === 'number' && Number.isFinite(unixSeconds) && unixSeconds > 0) {
    return new Date(unixSeconds * 1000);
  }
  return fallbackDate;
}

function sanitizeShortString(value, maxLen = 128) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLen) : null;
}

async function upsertPaymentAttemptInTransaction({
  order,
  paymentEntity,
  signatureVerified = false,
  rzpSignature = null,
  source = PAYMENT_ATTEMPT_SOURCES.CALLBACK,
  targetStatus = null,
  capturedOverride = null,
  dbNow,
  transaction,
}) {
  const rzpPaymentId = String(paymentEntity.id).trim();
  const rzpOrderId = String(paymentEntity.order_id || order.rzpOrderId || '').trim();
  const amountPaise = Number(paymentEntity.amount);
  const safeAmountPaise = Number.isInteger(amountPaise) && amountPaise >= 0 ? amountPaise : 0;
  const currency = typeof paymentEntity.currency === 'string' && paymentEntity.currency.trim()
    ? paymentEntity.currency.trim().toUpperCase()
    : 'INR';
  const method = sanitizeShortString(paymentEntity.method, 64);
  const amountRefundedPaise =
    Number.isInteger(paymentEntity.amount_refunded) && paymentEntity.amount_refunded >= 0
      ? paymentEntity.amount_refunded
      : 0;
  const refundStatus = sanitizeShortString(paymentEntity.refund_status, 32);
  const errorCode = sanitizeShortString(paymentEntity.error_code, 128);
  const errorDescription = sanitizeShortString(paymentEntity.error_description, 500);
  const environment = order.paymentEnvironment || PAYMENT_ENVIRONMENTS.TEST;

  const isCaptured =
    capturedOverride !== null
      ? Boolean(capturedOverride)
      : Boolean(paymentEntity.captured) || paymentEntity.status === 'captured';

  let resolvedStatus = targetStatus;
  if (!resolvedStatus) {
    if (paymentEntity.status === 'refunded') {
      resolvedStatus = PAYMENT_ATTEMPT_STATUSES.REFUNDED;
    } else if (isCaptured) {
      resolvedStatus = PAYMENT_ATTEMPT_STATUSES.CAPTURED;
    } else if (paymentEntity.status === 'authorized') {
      resolvedStatus = PAYMENT_ATTEMPT_STATUSES.AUTHORIZED;
    } else if (paymentEntity.status === 'failed') {
      resolvedStatus = PAYMENT_ATTEMPT_STATUSES.FAILED;
    } else {
      resolvedStatus = PAYMENT_ATTEMPT_STATUSES.CREATED;
    }
  }

  let attempt = await PaymentAttempt.findOne({
    where: { rzpPaymentId },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });

  const eventDate = parseProviderTimestamp(paymentEntity.created_at, dbNow);

  if (!attempt) {
    attempt = await PaymentAttempt.create(
      {
        orderId: order.id,
        userId: order.userId,
        rzpOrderId,
        rzpPaymentId,
        rzpSignature: rzpSignature || null,
        signatureVerified: Boolean(signatureVerified),
        providerVerified: true,
        environment,
        status: resolvedStatus,
        captured: isCaptured,
        amountPaise: safeAmountPaise,
        currency,
        method,
        amountRefundedPaise,
        refundStatus,
        errorCode,
        errorDescription,
        source,
        authorizedAt:
          resolvedStatus === PAYMENT_ATTEMPT_STATUSES.AUTHORIZED || isCaptured ? eventDate : null,
        capturedAt: isCaptured ? eventDate : null,
        failedAt: resolvedStatus === PAYMENT_ATTEMPT_STATUSES.FAILED ? eventDate : null,
      },
      { transaction }
    );
    return attempt;
  }

  // Never downgrade a previously CAPTURED/REFUNDED attempt back to AUTHORIZED/FAILED on out-of-order delivery
  const isTerminalPaidAttempt =
    attempt.status === PAYMENT_ATTEMPT_STATUSES.CAPTURED ||
    attempt.status === PAYMENT_ATTEMPT_STATUSES.REFUNDED;

  if (signatureVerified) {
    attempt.signatureVerified = true;
  }
  if (rzpSignature && !attempt.rzpSignature) {
    attempt.rzpSignature = rzpSignature;
  }
  attempt.providerVerified = true;
  if (method && !attempt.method) attempt.method = method;

  if (resolvedStatus === PAYMENT_ATTEMPT_STATUSES.REFUNDED) {
    attempt.status = PAYMENT_ATTEMPT_STATUSES.REFUNDED;
    attempt.captured = true;
    attempt.amountRefundedPaise = Math.max(attempt.amountRefundedPaise, amountRefundedPaise);
    attempt.refundStatus = refundStatus || attempt.refundStatus;
  } else if (resolvedStatus === PAYMENT_ATTEMPT_STATUSES.CAPTURED) {
    if (attempt.status !== PAYMENT_ATTEMPT_STATUSES.REFUNDED) {
      attempt.status = PAYMENT_ATTEMPT_STATUSES.CAPTURED;
    }
    attempt.captured = true;
    attempt.capturedAt = attempt.capturedAt || eventDate;
    attempt.authorizedAt = attempt.authorizedAt || eventDate;
    attempt.amountRefundedPaise = Math.max(attempt.amountRefundedPaise, amountRefundedPaise);
    if (refundStatus) attempt.refundStatus = refundStatus;
  } else if (resolvedStatus === PAYMENT_ATTEMPT_STATUSES.AUTHORIZED) {
    if (!isTerminalPaidAttempt) {
      attempt.status = PAYMENT_ATTEMPT_STATUSES.AUTHORIZED;
    }
    attempt.authorizedAt = attempt.authorizedAt || eventDate;
  } else if (resolvedStatus === PAYMENT_ATTEMPT_STATUSES.FAILED) {
    if (!isTerminalPaidAttempt) {
      attempt.status = PAYMENT_ATTEMPT_STATUSES.FAILED;
      attempt.failedAt = attempt.failedAt || eventDate;
      if (errorCode) attempt.errorCode = errorCode;
      if (errorDescription) attempt.errorDescription = errorDescription;
    }
  }

  await attempt.save({ transaction });
  return attempt;
}

async function countUnresolvedResolutionsInTransaction(orderId, transaction) {
  return PaymentResolution.count({
    where: {
      orderId,
      status: [
        MANUAL_RESOLUTION_STATUSES.OPEN,
        MANUAL_RESOLUTION_STATUSES.REFUND_INITIATED_EXTERNAL,
        MANUAL_RESOLUTION_STATUSES.PARTIALLY_REFUNDED,
      ],
    },
    transaction,
  });
}

async function upsertPaymentResolutionInTransaction({
  order,
  attempt,
  rzpPaymentId,
  rzpOrderId,
  amountPaise,
  currency = 'INR',
  reason,
  details = null,
  dbNow = new Date(),
  transaction,
}) {
  let resolution = await PaymentResolution.findOne({
    where: { rzpPaymentId },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });

  if (!resolution) {
    const requiredPaise = Math.max(1, Number(amountPaise) || priceStringToPaise(order.amount));
    const existingRecords =
      attempt?.refundRecords &&
      typeof attempt.refundRecords === 'object' &&
      !Array.isArray(attempt.refundRecords)
        ? { ...attempt.refundRecords }
        : {};
    const mergedFromAttempt = mergeRefundRecords(existingRecords, { dbNow });
    const alreadyRefundedPaise = Math.max(
      Number(attempt?.amountRefundedPaise || 0),
      mergedFromAttempt.processedSumPaise
    );

    let initialStatus = MANUAL_RESOLUTION_STATUSES.OPEN;
    let resolvedAt = null;
    if (alreadyRefundedPaise >= requiredPaise) {
      initialStatus = MANUAL_RESOLUTION_STATUSES.EXTERNALLY_REFUNDED;
      resolvedAt = dbNow;
    } else if (alreadyRefundedPaise > 0) {
      initialStatus = MANUAL_RESOLUTION_STATUSES.PARTIALLY_REFUNDED;
    } else if (mergedFromAttempt.hasPendingCreated) {
      initialStatus = MANUAL_RESOLUTION_STATUSES.REFUND_INITIATED_EXTERNAL;
    }

    resolution = await PaymentResolution.create(
      {
        orderId: order.id,
        paymentAttemptId: attempt ? attempt.id : null,
        rzpOrderId: rzpOrderId || order.rzpOrderId || null,
        rzpPaymentId,
        amountPaise: requiredPaise,
        currency,
        environment: order.paymentEnvironment || PAYMENT_ENVIRONMENTS.TEST,
        reason,
        details: details ? String(details).slice(0, 500) : null,
        status: initialStatus,
        externalRefundId: mergedFromAttempt.latestProcessedRefundId || null,
        refundedAmountPaise: alreadyRefundedPaise > 0 ? alreadyRefundedPaise : null,
        refundRecords: mergedFromAttempt.records,
        resolvedAt,
      },
      { transaction }
    );
  }
  return resolution;
}

async function flagOrderManualResolution({
  orderId,
  paymentEntity,
  attemptId = null,
  reason,
  details = null,
  preserveCancelledStatus = false,
  releaseHeld = false,
}) {
  return sequelize.transaction(async (transaction) => {
    const order = await Order.findByPk(orderId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!order) {
      throw new AppError(404, 'Order not found.');
    }

    let attempt = null;
    if (attemptId) {
      attempt = await PaymentAttempt.findByPk(attemptId, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
    } else if (paymentEntity?.id) {
      attempt = await PaymentAttempt.findOne({
        where: { rzpPaymentId: paymentEntity.id },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
    }

    const resolution = await upsertPaymentResolutionInTransaction({
      order,
      attempt,
      rzpPaymentId: String(paymentEntity.id),
      rzpOrderId: paymentEntity.order_id || order.rzpOrderId,
      amountPaise: Number(paymentEntity.amount),
      currency: paymentEntity.currency || 'INR',
      reason,
      details,
      transaction,
    });

    if (releaseHeld) {
      const heldRows = await InventoryReservation.findAll({
        where: { orderId: order.id, state: RESERVATION_STATES.HELD },
        attributes: ['id'],
        transaction,
      });
      if (heldRows.length > 0) {
        await releaseOrderReservations({ orderId: order.id, transaction });
      }
    }

    // Never downgrade an already finalized order when a SECOND duplicate payment requires manual resolution
    const isAlreadyFinalized =
      order.paymentState === PAYMENT_STATES.FINALIZED ||
      FINALIZED_ORDER_STATUSES.has(order.status);

    if (!isAlreadyFinalized) {
      if (!preserveCancelledStatus && order.status !== 'CANCELLED') {
        order.status = 'CANCELLED';
      }
      order.paymentState = PAYMENT_STATES.MANUAL_RESOLUTION_REQUIRED;
      order.reconcilePendingCheck = false;
      await order.save({ transaction });
    }

    return { order, resolution };
  });
}

/**
 * Shared atomic finalization service used by browser callback verification,
 * Razorpay webhooks, and reconciliation recovery.
 *
 * Uses two committed transaction boundaries:
 *   Tx A: Durably persists captured PaymentAttempt and CAPTURED_PENDING_FINALIZATION
 *         (or manual resolution if duplicate/mismatch/cancelled) so captured payment
 *         evidence can NEVER be lost if local finalization fails.
 *   Tx B: Locks Order -> Cart -> CartItem -> Product -> ProductVariant -> InventoryReservation,
 *         verifies complete reservation coverage, consumes/late-fulfills stock once,
 *         transitions Order to PAID/FINALIZED, and reconciles only purchased cart lines.
 */
async function recordAndFinalizeCapturedPayment({
  orderId,
  paymentEntity,
  signatureVerified = false,
  rzpSignature = null,
  source = PAYMENT_ATTEMPT_SOURCES.CALLBACK,
  now = null,
} = {}) {
  if (!orderId || !paymentEntity || !paymentEntity.id) {
    throw new AppError(400, 'Order ID and payment entity are required for finalization.');
  }

  const rzpPaymentId = String(paymentEntity.id).trim();
  const rzpOrderId = String(paymentEntity.order_id || '').trim();
  const paymentAmountPaise = Number(paymentEntity.amount);
  const paymentCurrency = String(paymentEntity.currency || '').trim().toUpperCase();

  // --- TX A: Durable Captured Payment Evidence Persistence ---
  const txAResult = await sequelize.transaction(async (transaction) => {
    const dbNow = now instanceof Date ? now : await getDatabaseNow(transaction);

    const order = await Order.findByPk(orderId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!order) {
      throw new AppError(404, 'Order not found.');
    }

    if (order.paymentEnvironment && order.paymentEnvironment !== PAYMENT_ENVIRONMENTS.TEST) {
      throw new AppError(409, 'Order payment environment is not eligible for Test Mode finalization.');
    }

    const attempt = await upsertPaymentAttemptInTransaction({
      order,
      paymentEntity,
      signatureVerified,
      rzpSignature,
      source,
      targetStatus: PAYMENT_ATTEMPT_STATUSES.CAPTURED,
      capturedOverride: true,
      dbNow,
      transaction,
    });

    const expectedOrderPaise = priceStringToPaise(order.amount);
    const matchesOrderId = !order.rzpOrderId || rzpOrderId === order.rzpOrderId;
    const matchesAmountAndCurrency =
      paymentCurrency === (order.currency || 'INR') &&
      Number.isInteger(paymentAmountPaise) &&
      paymentAmountPaise === expectedOrderPaise;

    if (!matchesOrderId || !matchesAmountAndCurrency) {
      const details = !matchesOrderId
        ? `Provider order mismatch: expected ${order.rzpOrderId}, got ${rzpOrderId}.`
        : `Captured amount/currency mismatch: expected ${expectedOrderPaise} ${order.currency || 'INR'}, got ${paymentAmountPaise} ${paymentCurrency}.`;

      const resolution = await upsertPaymentResolutionInTransaction({
        order,
        attempt,
        rzpPaymentId,
        rzpOrderId,
        amountPaise: paymentAmountPaise,
        currency: paymentCurrency || 'INR',
        reason: MANUAL_RESOLUTION_REASONS.AMOUNT_MISMATCH,
        details,
        transaction,
      });

      if (
        order.paymentState !== PAYMENT_STATES.FINALIZED &&
        !FINALIZED_ORDER_STATUSES.has(order.status)
      ) {
        order.paymentState = PAYMENT_STATES.MANUAL_RESOLUTION_REQUIRED;
        await order.save({ transaction });
      }

      return {
        action: 'MANUAL_RESOLUTION',
        reason: MANUAL_RESOLUTION_REASONS.AMOUNT_MISMATCH,
        message: details,
        order,
        attempt,
        resolution,
      };
    }

    const isOrderAlreadyFinalized =
      order.paymentState === PAYMENT_STATES.FINALIZED ||
      FINALIZED_ORDER_STATUSES.has(order.status);

    if (isOrderAlreadyFinalized) {
      if (!order.rzpPaymentId || order.rzpPaymentId === rzpPaymentId) {
        if (!order.rzpPaymentId) {
          order.rzpPaymentId = rzpPaymentId;
          await order.save({ transaction });
        }
        return {
          action: order.cartReconciledAt ? 'ALREADY_FINALIZED' : 'FINISH_CART_RECONCILE',
          order,
          attempt,
        };
      }

      // A DIFFERENT captured payment arrived on an already finalized order!
      const resolution = await upsertPaymentResolutionInTransaction({
        order,
        attempt,
        rzpPaymentId,
        rzpOrderId,
        amountPaise: paymentAmountPaise,
        currency: paymentCurrency,
        reason: MANUAL_RESOLUTION_REASONS.DUPLICATE_CAPTURED_PAYMENT,
        details: `Order already finalized under payment ${order.rzpPaymentId}; additional captured payment ${rzpPaymentId} requires manual external refund.`,
        transaction,
      });

      return {
        action: 'DUPLICATE_CAPTURED_MANUAL_RESOLUTION',
        reason: MANUAL_RESOLUTION_REASONS.DUPLICATE_CAPTURED_PAYMENT,
        message: 'Order is already finalized; additional captured payment flagged for manual resolution.',
        order,
        attempt,
        resolution,
      };
    }

    // Handle already-cancelled orders or orders already in MANUAL_RESOLUTION_REQUIRED / EXTERNALLY_RESOLVED:
    // Distinguish a replay of an already-resolved payment from a genuinely new captured payment,
    // never deduct stock again, preserve verified refund progress, and never report complete resolution
    // while an additional captured payment remains unresolved.
    if (
      order.status === 'CANCELLED' ||
      order.paymentState === PAYMENT_STATES.CANCELLED ||
      order.paymentState === PAYMENT_STATES.MANUAL_RESOLUTION_REQUIRED ||
      order.paymentState === PAYMENT_STATES.EXTERNALLY_RESOLVED
    ) {
      const existingForPayment = await PaymentResolution.findOne({
        where: { rzpPaymentId },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      const isReplayOfResolvedPayment =
        Boolean(existingForPayment) &&
        (existingForPayment.status === MANUAL_RESOLUTION_STATUSES.EXTERNALLY_REFUNDED ||
          existingForPayment.status === MANUAL_RESOLUTION_STATUSES.RESOLVED_MANUALLY);

      if (isReplayOfResolvedPayment) {
        const remainingOpen = await countUnresolvedResolutionsInTransaction(order.id, transaction);
        if (remainingOpen > 0) {
          if (order.paymentState !== PAYMENT_STATES.MANUAL_RESOLUTION_REQUIRED) {
            order.paymentState = PAYMENT_STATES.MANUAL_RESOLUTION_REQUIRED;
            await order.save({ transaction });
          }
          return {
            action: 'MANUAL_RESOLUTION',
            reason: existingForPayment.reason,
            message: 'Another captured payment on this order still requires manual resolution.',
            order,
            attempt,
            resolution: existingForPayment,
          };
        }

        return {
          action: 'ALREADY_EXTERNALLY_RESOLVED',
          order,
          attempt,
          resolution: existingForPayment,
        };
      }

      const existingOrderResCount = await PaymentResolution.count({
        where: { orderId: order.id },
        transaction,
      });

      let reason;
      if (order.status === 'CANCELLED' || order.paymentState === PAYMENT_STATES.CANCELLED) {
        reason =
          existingOrderResCount > 0 || (order.rzpPaymentId && order.rzpPaymentId !== rzpPaymentId)
            ? MANUAL_RESOLUTION_REASONS.DUPLICATE_CAPTURED_PAYMENT
            : MANUAL_RESOLUTION_REASONS.ORDER_ALREADY_CANCELLED;
      } else if (order.paymentState === PAYMENT_STATES.EXTERNALLY_RESOLVED) {
        reason = MANUAL_RESOLUTION_REASONS.DUPLICATE_CAPTURED_PAYMENT;
      } else {
        reason =
          existingOrderResCount > 0 && order.rzpPaymentId && order.rzpPaymentId !== rzpPaymentId
            ? MANUAL_RESOLUTION_REASONS.DUPLICATE_CAPTURED_PAYMENT
            : MANUAL_RESOLUTION_REASONS.FINALIZATION_STOCK_UNAVAILABLE;
      }

      const resolution = await upsertPaymentResolutionInTransaction({
        order,
        attempt,
        rzpPaymentId,
        rzpOrderId,
        amountPaise: paymentAmountPaise,
        currency: paymentCurrency,
        reason,
        details:
          order.status === 'CANCELLED' || order.paymentState === PAYMENT_STATES.CANCELLED
            ? `Captured payment ${rzpPaymentId} received for cancelled order ${order.id}.`
            : `Additional captured payment ${rzpPaymentId} recorded on resolved/disputed order ${order.id}.`,
        dbNow,
        transaction,
      });

      const remainingOpen = await countUnresolvedResolutionsInTransaction(order.id, transaction);
      const nextPaymentState =
        remainingOpen > 0
          ? PAYMENT_STATES.MANUAL_RESOLUTION_REQUIRED
          : PAYMENT_STATES.EXTERNALLY_RESOLVED;

      if (order.paymentState !== nextPaymentState) {
        order.paymentState = nextPaymentState;
        order.reconcilePendingCheck = false;
        await order.save({ transaction });
      }

      if (remainingOpen === 0) {
        return {
          action: 'ALREADY_EXTERNALLY_RESOLVED',
          order,
          attempt,
          resolution,
        };
      }

      return {
        action: 'MANUAL_RESOLUTION',
        reason: resolution.reason,
        message:
          order.status === 'CANCELLED' || order.paymentState === PAYMENT_STATES.CANCELLED
            ? 'Order was already cancelled; captured payment recorded for manual external resolution.'
            : 'Order requires manual payment resolution.',
        order,
        attempt,
        resolution,
      };
    }

    // Record durable CAPTURED_PENDING_FINALIZATION state before attempting inventory deduction
    if (!order.rzpOrderId && rzpOrderId) {
      order.rzpOrderId = rzpOrderId;
    }
    if (!order.rzpPaymentId) {
      order.rzpPaymentId = rzpPaymentId;
    }
    if (rzpSignature && !order.rzpSignature) {
      order.rzpSignature = rzpSignature;
    }
    order.paymentState = PAYMENT_STATES.CAPTURED_PENDING_FINALIZATION;
    order.reconcilePendingCheck = false;
    await order.save({ transaction });

    return {
      action: 'PROCEED_FINALIZE',
      order,
      attempt,
    };
  });

  if (txAResult.action === 'ALREADY_FINALIZED') {
    await dispatchOrderConfirmationEmail(txAResult.order.id);
    return {
      outcome: 'ALREADY_FINALIZED',
      finalized: true,
      idempotent: true,
      order: txAResult.order,
      attempt: txAResult.attempt,
    };
  }

  if (txAResult.action === 'ALREADY_EXTERNALLY_RESOLVED') {
    return {
      outcome: 'EXTERNALLY_RESOLVED',
      finalized: false,
      idempotent: true,
      order: txAResult.order,
      attempt: txAResult.attempt,
    };
  }

  if (
    txAResult.action === 'MANUAL_RESOLUTION' ||
    txAResult.action === 'DUPLICATE_CAPTURED_MANUAL_RESOLUTION'
  ) {
    return {
      outcome: txAResult.action,
      finalized: false,
      manualResolutionRequired: true,
      reason: txAResult.reason,
      message: txAResult.message,
      order: txAResult.order,
      attempt: txAResult.attempt,
      resolution: txAResult.resolution,
    };
  }

  // --- TX B: Atomic Stock Consumption, Order Finalization & Basket Reconciliation ---
  try {
    const txBResult = await sequelize.transaction(async (transaction) => {
      const dbNow = now instanceof Date ? now : await getDatabaseNow(transaction);

      // 1. Lock Order
      const order = await Order.findByPk(orderId, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!order) {
        throw new AppError(404, 'Order not found.');
      }

      if (txAResult.action === 'FINISH_CART_RECONCILE') {
        if (!order.cartReconciledAt) {
          let lockedCart = null;
          let lockedCartItems = [];
          if (order.checkoutCartId) {
            lockedCart = await Cart.findByPk(order.checkoutCartId, {
              transaction,
              lock: transaction.LOCK.UPDATE,
            });
            if (lockedCart) {
              lockedCartItems = await CartItem.findAll({
                where: { cartId: lockedCart.id },
                order: [['id', 'ASC']],
                transaction,
                lock: transaction.LOCK.UPDATE,
              });
            }
          }
          await reconcileCheckoutCartInTransaction({
            order,
            lockedCart,
            lockedCartItems,
            dbNow,
            transaction,
          });
          await order.save({ transaction });
        }
        return {
          outcome: 'ALREADY_FINALIZED',
          idempotent: true,
          lateFulfilled: false,
          order,
        };
      }

      // Check concurrent winner
      if (
        order.paymentState === PAYMENT_STATES.FINALIZED ||
        FINALIZED_ORDER_STATUSES.has(order.status)
      ) {
        if (!order.rzpPaymentId || order.rzpPaymentId === rzpPaymentId) {
          return {
            outcome: 'ALREADY_FINALIZED',
            idempotent: true,
            lateFulfilled: false,
            order,
          };
        }
        const resolution = await upsertPaymentResolutionInTransaction({
          order,
          attempt: txAResult.attempt,
          rzpPaymentId,
          rzpOrderId,
          amountPaise: paymentAmountPaise,
          currency: paymentCurrency,
          reason: MANUAL_RESOLUTION_REASONS.DUPLICATE_CAPTURED_PAYMENT,
          details: `Concurrent finalization won by ${order.rzpPaymentId}; payment ${rzpPaymentId} requires manual external refund.`,
          transaction,
        });
        return {
          outcome: 'DUPLICATE_CAPTURED_MANUAL_RESOLUTION',
          manualResolutionRequired: true,
          resolution,
          order,
        };
      }

      if (
        order.status === 'CANCELLED' ||
        order.paymentState === PAYMENT_STATES.CANCELLED ||
        order.paymentState === PAYMENT_STATES.EXTERNALLY_RESOLVED ||
        order.paymentState === PAYMENT_STATES.MANUAL_RESOLUTION_REQUIRED
      ) {
        const reason =
          order.status === 'CANCELLED' || order.paymentState === PAYMENT_STATES.CANCELLED
            ? MANUAL_RESOLUTION_REASONS.ORDER_ALREADY_CANCELLED
            : MANUAL_RESOLUTION_REASONS.DUPLICATE_CAPTURED_PAYMENT;
        const resolution = await upsertPaymentResolutionInTransaction({
          order,
          attempt: txAResult.attempt,
          rzpPaymentId,
          rzpOrderId,
          amountPaise: paymentAmountPaise,
          currency: paymentCurrency,
          reason,
          details: 'Order cancelled or resolved concurrently before finalization.',
          dbNow,
          transaction,
        });
        const remainingOpen = await countUnresolvedResolutionsInTransaction(order.id, transaction);
        order.paymentState =
          remainingOpen > 0
            ? PAYMENT_STATES.MANUAL_RESOLUTION_REQUIRED
            : PAYMENT_STATES.EXTERNALLY_RESOLVED;
        await order.save({ transaction });
        return {
          outcome: remainingOpen > 0 ? 'MANUAL_RESOLUTION' : 'ALREADY_EXTERNALLY_RESOLVED',
          manualResolutionRequired: remainingOpen > 0,
          resolution,
          order,
        };
      }

      // 2. Lock Cart & CartItem BEFORE Product/ProductVariant/InventoryReservation
      //    to obey global cycle-free DAG: Order -> Cart -> CartItem -> Product -> ProductVariant -> InventoryReservation
      let lockedCart = null;
      let lockedCartItems = [];
      if (order.checkoutCartId && !order.cartReconciledAt) {
        lockedCart = await Cart.findByPk(order.checkoutCartId, {
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
        if (lockedCart) {
          lockedCartItems = await CartItem.findAll({
            where: { cartId: lockedCart.id },
            order: [['id', 'ASC']],
            transaction,
            lock: transaction.LOCK.UPDATE,
          });
        }
      }

      // 3. Verify reservation completeness and consume HELD (or all-or-nothing late fulfill)
      const invResult = await consumeOrFulfillOrderReservations({
        orderId: order.id,
        now: dbNow,
        transaction,
      });

      // 4. Reconcile exact purchased basket lines inside the same atomic transaction
      const cartReconcileResult = await reconcileCheckoutCartInTransaction({
        order,
        lockedCart,
        lockedCartItems,
        dbNow,
        transaction,
      });

      // 5. Transition Order financial & fulfillment state
      order.status = 'PAID';
      order.paymentState = PAYMENT_STATES.FINALIZED;
      order.rzpPaymentId = rzpPaymentId;
      if (rzpSignature && !order.rzpSignature) {
        order.rzpSignature = rzpSignature;
      }
      order.paidAt = order.paidAt || dbNow;
      order.reconcilePendingCheck = false;
      order.lastReconcileError = null;
      await order.save({ transaction });

      return {
        outcome: 'FINALIZED',
        idempotent: false,
        lateFulfilled: invResult.mode === 'LATE_FULFILLED',
        cartReconcileResult,
        order,
      };
    });

    if (
      txBResult.outcome === 'FINALIZED' ||
      txBResult.outcome === 'ALREADY_FINALIZED'
    ) {
      await dispatchOrderConfirmationEmail(txBResult.order.id);
    }

    return {
      ...txBResult,
      finalized: txBResult.outcome === 'FINALIZED' || txBResult.outcome === 'ALREADY_FINALIZED',
      attempt: txAResult.attempt,
    };
  } catch (txBError) {
    if (txBError && txBError.isAppError && txBError.resolutionReason) {
      const flagged = await flagOrderManualResolution({
        orderId,
        paymentEntity,
        attemptId: txAResult.attempt?.id,
        reason: txBError.resolutionReason,
        details: txBError.message,
        releaseHeld: txBError.resolutionReason !== MANUAL_RESOLUTION_REASONS.INCOMPLETE_RESERVATIONS,
      });

      return {
        outcome: 'MANUAL_RESOLUTION_REQUIRED',
        finalized: false,
        manualResolutionRequired: true,
        reason: txBError.resolutionReason,
        message: txBError.message,
        order: flagged.order,
        attempt: txAResult.attempt,
        resolution: flagged.resolution,
      };
    }

    // Transient / simulated DB error: Tx B rolled back cleanly while Tx A preserved
    // CAPTURED PaymentAttempt + CAPTURED_PENDING_FINALIZATION for safe recovery.
    throw txBError;
  }
}

async function recordAuthorizedPayment({
  orderId,
  paymentEntity,
  signatureVerified = false,
  rzpSignature = null,
  source = PAYMENT_ATTEMPT_SOURCES.CALLBACK,
  now = null,
}) {
  return sequelize.transaction(async (transaction) => {
    const dbNow = now instanceof Date ? now : await getDatabaseNow(transaction);
    const order = await Order.findByPk(orderId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!order) {
      throw new AppError(404, 'Order not found.');
    }

    const attempt = await upsertPaymentAttemptInTransaction({
      order,
      paymentEntity,
      signatureVerified,
      rzpSignature,
      source,
      targetStatus: PAYMENT_ATTEMPT_STATUSES.AUTHORIZED,
      capturedOverride: false,
      dbNow,
      transaction,
    });

    if (
      order.status !== 'CANCELLED' &&
      (order.paymentState === PAYMENT_STATES.INITIATED ||
        order.paymentState === PAYMENT_STATES.PROVIDER_ORDER_UNCERTAIN ||
        order.paymentState === PAYMENT_STATES.AWAITING_PAYMENT)
    ) {
      if (!order.rzpOrderId && paymentEntity.order_id) {
        order.rzpOrderId = paymentEntity.order_id;
      }
      order.paymentState = PAYMENT_STATES.AUTHORIZED;
      await order.save({ transaction });
    }

    return { order, attempt };
  });
}

async function recordFailedPayment({
  orderId,
  paymentEntity,
  source = PAYMENT_ATTEMPT_SOURCES.WEBHOOK,
  now = null,
}) {
  return sequelize.transaction(async (transaction) => {
    const dbNow = now instanceof Date ? now : await getDatabaseNow(transaction);
    const order = await Order.findByPk(orderId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!order) {
      throw new AppError(404, 'Order not found.');
    }

    const attempt = await upsertPaymentAttemptInTransaction({
      order,
      paymentEntity,
      signatureVerified: false,
      rzpSignature: null,
      source,
      targetStatus: PAYMENT_ATTEMPT_STATUSES.FAILED,
      capturedOverride: false,
      dbNow,
      transaction,
    });

    // Never override FINALIZED, CAPTURED_PENDING_FINALIZATION, AUTHORIZED, EXPIRED, CANCELLED, or MANUAL_RESOLUTION_REQUIRED
    return { order, attempt };
  });
}

function normalizeRefundStatusValue(rawStatus) {
  const lowered = typeof rawStatus === 'string' ? rawStatus.trim().toLowerCase() : '';
  if (lowered === 'pending') return 'created';
  return lowered;
}

/**
 * Safely merges PaymentAttempt.refundRecords and PaymentResolution.refundRecords
 * without using plain object spread that could silently overwrite conflicting processed
 * facts or amounts.
 */
function combineExistingRefundRecords(attemptRecords = null, resolutionRecords = null) {
  const maps = [
    { label: 'attempt', value: attemptRecords },
    { label: 'resolution', value: resolutionRecords },
  ];

  for (const m of maps) {
    if (m.value !== null && m.value !== undefined) {
      if (typeof m.value !== 'object' || Array.isArray(m.value)) {
        return {
          ok: false,
          message: `Existing ${m.label} refund ledger format is invalid. Previous balance preserved; manual review required.`,
        };
      }
    }
  }

  const combined = {};
  const rank = { created: 1, failed: 2, processed: 3 };

  for (const m of maps) {
    if (!m.value) continue;
    for (const [key, rawRec] of Object.entries(m.value)) {
      if (!rawRec || typeof rawRec !== 'object' || Array.isArray(rawRec)) {
        return {
          ok: false,
          message: `Malformed entry "${key}" in ${m.label} refund ledger. Previous balance preserved; manual review required.`,
        };
      }
      const rid = String(rawRec.id || key).trim();
      if (!rid) continue;
      const status = normalizeRefundStatusValue(rawRec.status || 'created');
      const amountPaise = Number.isInteger(rawRec.amountPaise) ? rawRec.amountPaise : null;

      const prev = combined[rid];
      if (!prev) {
        combined[rid] = {
          ...rawRec,
          id: rid,
          status: status || 'created',
          amountPaise,
        };
        continue;
      }

      if (
        prev.amountPaise !== null &&
        amountPaise !== null &&
        prev.amountPaise !== amountPaise
      ) {
        return {
          ok: false,
          message: `Conflicting recorded amount for refund ${rid} between payment attempt and resolution. Previous balance preserved; manual review required.`,
        };
      }

      const prevIsProcessed = prev.status === 'processed';
      const nextIsProcessed = status === 'processed';
      if (prevIsProcessed !== nextIsProcessed) {
        return {
          ok: false,
          message: `Conflicting processed status for refund ${rid} between payment attempt and resolution. Previous balance preserved; manual review required.`,
        };
      }

      const chosenStatus =
        (rank[status] || 0) >= (rank[prev.status] || 0) ? status || prev.status : prev.status;

      combined[rid] = {
        ...prev,
        ...rawRec,
        id: rid,
        status: chosenStatus,
        amountPaise: prev.amountPaise !== null ? prev.amountPaise : amountPaise,
        recordedAt: prev.recordedAt || rawRec.recordedAt,
        updatedAt: rawRec.updatedAt || prev.updatedAt,
      };
    }
  }

  return { ok: true, records: combined };
}

function summarizeRefundRecords(recordsObj) {
  const base =
    recordsObj && typeof recordsObj === 'object' && !Array.isArray(recordsObj)
      ? recordsObj
      : {};

  let processedSumPaise = 0;
  let pendingSumPaise = 0;
  let failedSumPaise = 0;
  let processedCount = 0;
  let pendingCount = 0;
  let failedCount = 0;
  let latestProcessedRefundId = null;

  for (const rec of Object.values(base)) {
    if (!rec || typeof rec !== 'object') continue;
    const status = String(rec.status || 'created').toLowerCase();
    const hasPositiveAmount = Number.isInteger(rec.amountPaise) && rec.amountPaise > 0;

    if (status === 'processed') {
      processedCount += 1;
      if (hasPositiveAmount) {
        processedSumPaise += rec.amountPaise;
        latestProcessedRefundId = rec.id || latestProcessedRefundId;
      }
    } else if (status === 'failed') {
      failedCount += 1;
      if (hasPositiveAmount) {
        failedSumPaise += rec.amountPaise;
      }
    } else {
      // 'created' or 'pending'
      pendingCount += 1;
      if (hasPositiveAmount) {
        pendingSumPaise += rec.amountPaise;
      }
    }
  }

  return {
    processedSumPaise,
    pendingSumPaise,
    failedSumPaise,
    processedCount,
    pendingCount,
    failedCount,
    hasPendingCreated: pendingCount > 0,
    hasFailed: failedCount > 0,
    latestProcessedRefundId,
  };
}

function mergeRefundRecords(
  existingRecords,
  {
    refundEntity = null,
    refundEntities = null,
    isProcessed = false,
    isFailed = false,
    dbNow = new Date(),
  }
) {
  const base =
    existingRecords && typeof existingRecords === 'object' && !Array.isArray(existingRecords)
      ? { ...existingRecords }
      : {};

  const incomingList = Array.isArray(refundEntities)
    ? refundEntities
    : refundEntity
      ? [refundEntity]
      : [];

  let changed = false;

  for (const entity of incomingList) {
    if (!entity || !entity.id) continue;
    const rid = String(entity.id).trim();
    if (!rid) continue;

    const prev = base[rid] && typeof base[rid] === 'object' ? base[rid] : null;
    const parsedAmount =
      Number.isInteger(entity.amount) && entity.amount >= 0
        ? entity.amount
        : Number.isInteger(prev?.amountPaise)
          ? prev.amountPaise
          : null;

    const rawStatus = typeof entity.status === 'string' ? entity.status.trim().toLowerCase() : '';
    let nextStatus = prev?.status || 'created';
    if (nextStatus === 'pending') {
      nextStatus = 'created';
    }

    if (isProcessed || rawStatus === 'processed') {
      nextStatus = 'processed';
    } else if (isFailed || rawStatus === 'failed') {
      if (prev?.status !== 'processed') {
        nextStatus = 'failed';
      }
    } else if (prev?.status !== 'processed' && prev?.status !== 'failed') {
      nextStatus = 'created';
    }

    if (!prev || prev.status !== nextStatus || prev.amountPaise !== parsedAmount) {
      changed = true;
      base[rid] = {
        id: rid,
        amountPaise: parsedAmount,
        status: nextStatus,
        recordedAt: prev?.recordedAt || dbNow.toISOString(),
        updatedAt: dbNow.toISOString(),
      };
    }
  }

  const summary = summarizeRefundRecords(base);

  return {
    records: base,
    changed,
    ...summary,
  };
}

/**
 * Shared atomic refund accounting helper used by BOTH webhook/callback handling
 * and staff-triggered read-only Razorpay refund checks.
 * Caller MUST hold locks strictly in Order -> PaymentAttempt -> PaymentResolution order.
 */
async function applyRefundRecordsInTransaction({
  order,
  attempt = null,
  resolution = null,
  normalizedPaymentId,
  refundEntity = null,
  refundEntities = null,
  paymentEntity = null,
  isProcessed = false,
  isFailed = false,
  trustPaymentReportedRefundedAmount = true,
  allowCreateResolution = true,
  source = 'WEBHOOK',
  dbNow,
  transaction,
}) {
  const isPrimaryPayment =
    !order.rzpPaymentId || order.rzpPaymentId === normalizedPaymentId;

  const paymentReportedRefundedPaise =
    trustPaymentReportedRefundedAmount &&
    (isProcessed || paymentEntity?.status === 'refunded') &&
    Number.isInteger(paymentEntity?.amount_refunded) &&
    paymentEntity.amount_refunded >= 0
      ? paymentEntity.amount_refunded
      : 0;

  const combinedExisting = combineExistingRefundRecords(
    attempt?.refundRecords,
    resolution?.refundRecords
  );
  if (!combinedExisting.ok) {
    throw new AppError(409, combinedExisting.message);
  }
  const combinedExistingRecords = combinedExisting.records;

  // Validate incoming refund entities against existing ledger BEFORE any mutation or save
  const incomingList = Array.isArray(refundEntities)
    ? refundEntities
    : refundEntity
      ? [refundEntity]
      : [];
  for (const entity of incomingList) {
    if (!entity || !entity.id) continue;
    const rid = String(entity.id).trim();
    if (!rid) continue;
    const prev = combinedExistingRecords[rid];
    if (prev && Number.isInteger(prev.amountPaise) && Number.isInteger(entity.amount)) {
      if (prev.amountPaise !== entity.amount) {
        throw new AppError(
          409,
          `Conflicting refund amount for ${rid}: expected ${prev.amountPaise} paise, got ${entity.amount} paise. Previous balance preserved; manual review required.`
        );
      }
    }
  }

  const merged = mergeRefundRecords(combinedExistingRecords, {
    refundEntity,
    refundEntities,
    isProcessed,
    isFailed,
    dbNow,
  });

  const expectedCapPaise = Number(resolution?.amountPaise || attempt?.amountPaise || 0);
  if (expectedCapPaise > 0 && merged.processedSumPaise > expectedCapPaise) {
    throw new AppError(
      409,
      'Merged verified refunds exceed the captured payment amount. Previous balance preserved; manual review required.'
    );
  }

  const existingVerifiedPaise = Math.max(
    Number(attempt?.amountRefundedPaise || 0),
    Number(resolution?.refundedAmountPaise || 0)
  );

  const verifiedCumulativePaise = Math.max(
    existingVerifiedPaise,
    merged.processedSumPaise,
    paymentReportedRefundedPaise
  );

  if (expectedCapPaise > 0 && verifiedCumulativePaise > expectedCapPaise) {
    throw new AppError(
      409,
      'Cumulative verified refunds exceed the captured payment amount. Previous balance preserved; manual review required.'
    );
  }

  // Unique processed credit plus distinct still-pending refund exposure cannot exceed the
  // captured payment amount. Failed attempts remain evidence and do not consume refundable balance.
  if (
    expectedCapPaise > 0 &&
    Math.max(existingVerifiedPaise, merged.processedSumPaise) + merged.pendingSumPaise >
      expectedCapPaise
  ) {
    throw new AppError(
      409,
      'Combined verified and pending refunds exceed the captured payment amount. Previous balance preserved; manual review required.'
    );
  }

  const hasVerifiedRefundProgress =
    verifiedCumulativePaise > 0 ||
    isProcessed ||
    (trustPaymentReportedRefundedAmount && paymentEntity?.status === 'refunded');

  let didMutate = false;

  if (attempt) {
    const prevRefunded = Number(attempt.amountRefundedPaise || 0);
    const prevStatus = attempt.status;
    const prevRefundStatus = attempt.refundStatus;

    let nextAttemptStatus = prevStatus;
    let nextAttemptRefundStatus = prevRefundStatus;
    if (attempt.amountPaise > 0 && verifiedCumulativePaise >= attempt.amountPaise) {
      nextAttemptStatus = PAYMENT_ATTEMPT_STATUSES.REFUNDED;
      nextAttemptRefundStatus = 'full';
    } else if (verifiedCumulativePaise > 0) {
      nextAttemptRefundStatus = 'partial';
    } else if (merged.hasPendingCreated) {
      nextAttemptRefundStatus = 'pending';
    } else if (merged.hasFailed) {
      // Last pending refund failed with ₹0 verified credit: clear stale 'pending' marker
      // without marking the captured payment itself as failed.
      nextAttemptRefundStatus = prevRefundStatus === 'pending' ? null : prevRefundStatus;
    }

    const attemptRecordsChanged =
      JSON.stringify(attempt.refundRecords || {}) !== JSON.stringify(merged.records);
    if (
      attemptRecordsChanged ||
      verifiedCumulativePaise !== prevRefunded ||
      nextAttemptStatus !== prevStatus ||
      nextAttemptRefundStatus !== prevRefundStatus
    ) {
      attempt.refundRecords = merged.records;
      attempt.amountRefundedPaise = verifiedCumulativePaise;
      attempt.status = nextAttemptStatus;
      attempt.refundStatus = nextAttemptRefundStatus;
      await attempt.save({ transaction });
      didMutate = true;
    }
  }

  let targetResolution = resolution;
  if (!targetResolution && allowCreateResolution && hasVerifiedRefundProgress) {
    const targetAmountPaise = Math.max(
      1,
      Number(attempt?.amountPaise) ||
        Number(paymentEntity?.amount) ||
        priceStringToPaise(order.amount)
    );
    targetResolution = await PaymentResolution.create(
      {
        orderId: order.id,
        paymentAttemptId: attempt ? attempt.id : null,
        rzpOrderId: attempt?.rzpOrderId || paymentEntity?.order_id || order.rzpOrderId || null,
        rzpPaymentId: normalizedPaymentId,
        amountPaise: targetAmountPaise,
        currency: attempt?.currency || order.currency || 'INR',
        environment: order.paymentEnvironment || PAYMENT_ENVIRONMENTS.TEST,
        reason: isPrimaryPayment
          ? MANUAL_RESOLUTION_REASONS.PRIMARY_PAYMENT_REFUNDED
          : MANUAL_RESOLUTION_REASONS.DUPLICATE_CAPTURED_PAYMENT,
        details: isPrimaryPayment
          ? `External refund recorded for primary payment ${normalizedPaymentId} (fulfillment state preserved as ${order.status}).`
          : `External refund recorded for duplicate payment ${normalizedPaymentId}.`,
        status: MANUAL_RESOLUTION_STATUSES.OPEN,
        refundRecords: merged.records,
      },
      { transaction }
    );
    didMutate = true;
  }

  if (targetResolution) {
    const prevStatus = targetResolution.status;
    const prevRefunded = targetResolution.refundedAmountPaise;
    const prevExtRefundId = targetResolution.externalRefundId;
    const prevDetails = targetResolution.details;
    const prevRecordsJson = JSON.stringify(targetResolution.refundRecords || {});
    const nextRecordsJson = JSON.stringify(merged.records);

    let nextExtRefundId = prevExtRefundId;
    if (merged.latestProcessedRefundId) {
      nextExtRefundId = merged.latestProcessedRefundId;
    }

    let nextRefundedPaise = prevRefunded;
    if (verifiedCumulativePaise > 0 || prevRefunded !== null) {
      nextRefundedPaise = verifiedCumulativePaise;
    }

    let nextStatus = prevStatus;
    let nextResolvedAt = targetResolution.resolvedAt;
    let nextDetails = prevDetails;

    const isAlreadyResolved =
      prevStatus === MANUAL_RESOLUTION_STATUSES.EXTERNALLY_REFUNDED ||
      prevStatus === MANUAL_RESOLUTION_STATUSES.RESOLVED_MANUALLY;

    if (!isAlreadyResolved) {
      if (verifiedCumulativePaise >= targetResolution.amountPaise) {
        nextStatus = MANUAL_RESOLUTION_STATUSES.EXTERNALLY_REFUNDED;
        nextResolvedAt = targetResolution.resolvedAt || dbNow;
      } else if (verifiedCumulativePaise > 0) {
        nextStatus = MANUAL_RESOLUTION_STATUSES.PARTIALLY_REFUNDED;
      } else if (merged.hasPendingCreated) {
        if (prevStatus === MANUAL_RESOLUTION_STATUSES.OPEN) {
          nextStatus = MANUAL_RESOLUTION_STATUSES.REFUND_INITIATED_EXTERNAL;
        }
      } else if (merged.hasFailed) {
        // Derive pending-to-failed strictly from the complete merged record set
        // (covers BOTH staff batch checks and single webhook events).
        if (prevStatus === MANUAL_RESOLUTION_STATUSES.REFUND_INITIATED_EXTERNAL) {
          nextStatus = MANUAL_RESOLUTION_STATUSES.OPEN;
        }
        if (isFailed && refundEntity?.id) {
          nextDetails = sanitizeShortString(
            `External refund ${refundEntity.id} failed; manual resolution still required.`,
            500
          );
        } else if (prevStatus === MANUAL_RESOLUTION_STATUSES.REFUND_INITIATED_EXTERNAL) {
          nextDetails = sanitizeShortString(
            'Pending external refund attempt(s) failed; manual refund resolution is still required.',
            500
          );
        }
      }
    }

    const resChanged =
      prevRecordsJson !== nextRecordsJson ||
      nextExtRefundId !== prevExtRefundId ||
      nextRefundedPaise !== prevRefunded ||
      nextStatus !== prevStatus ||
      nextDetails !== prevDetails;

    if (resChanged) {
      targetResolution.refundRecords = merged.records;
      targetResolution.externalRefundId = nextExtRefundId;
      targetResolution.refundedAmountPaise = nextRefundedPaise;
      targetResolution.status = nextStatus;
      targetResolution.resolvedAt = nextResolvedAt;
      targetResolution.details = nextDetails;
      // Only update provenance when this operation actually recorded new evidence or transitioned state
      targetResolution.verifiedVia = source;
      await targetResolution.save({ transaction });
      didMutate = true;
    }

    const remainingOpen = await countUnresolvedResolutionsInTransaction(order.id, transaction);

    // Update order.paymentState based on whether this refund affects primary payment
    // or closes an existing MANUAL_RESOLUTION_REQUIRED order. Refunds on duplicate secondary
    // payments NEVER invalidate an otherwise FINALIZED primary payment!
    if (isPrimaryPayment && hasVerifiedRefundProgress) {
      if (
        order.paymentState === null ||
        order.paymentState === PAYMENT_STATES.FINALIZED ||
        order.paymentState === PAYMENT_STATES.CAPTURED_PENDING_FINALIZATION ||
        order.paymentState === PAYMENT_STATES.MANUAL_RESOLUTION_REQUIRED
      ) {
        const nextOrderPaymentState =
          remainingOpen === 0
            ? PAYMENT_STATES.EXTERNALLY_RESOLVED
            : PAYMENT_STATES.MANUAL_RESOLUTION_REQUIRED;
        if (order.paymentState !== nextOrderPaymentState) {
          order.paymentState = nextOrderPaymentState;
          await order.save({ transaction });
          didMutate = true;
        }
      }
    } else if (
      targetResolution.status === MANUAL_RESOLUTION_STATUSES.EXTERNALLY_REFUNDED &&
      order.paymentState === PAYMENT_STATES.MANUAL_RESOLUTION_REQUIRED &&
      remainingOpen === 0
    ) {
      order.paymentState = PAYMENT_STATES.EXTERNALLY_RESOLVED;
      await order.save({ transaction });
      didMutate = true;
    }
  }

  return {
    didMutate,
    merged,
    verifiedCumulativePaise,
    order,
    attempt,
    resolution: targetResolution,
  };
}

async function recordExternalRefund({
  paymentEntity = null,
  refundEntity = null,
  rzpPaymentId = null,
  isProcessed = false,
  isFailed = false,
  source = 'WEBHOOK',
  now = null,
}) {
  const targetPaymentId =
    rzpPaymentId || refundEntity?.payment_id || paymentEntity?.id || null;
  if (!targetPaymentId) {
    return { recorded: false, reason: 'MISSING_PAYMENT_ID' };
  }

  const normalizedPaymentId = String(targetPaymentId).trim();

  return sequelize.transaction(async (transaction) => {
    const dbNow = now instanceof Date ? now : await getDatabaseNow(transaction);

    // Discover orderId WITHOUT locking PaymentAttempt/PaymentResolution first so lock acquisition
    // strictly obeys the global Order -> PaymentAttempt -> PaymentResolution DAG hierarchy.
    let targetOrderId = null;
    const prelimAttempt = await PaymentAttempt.findOne({
      where: { rzpPaymentId: normalizedPaymentId },
      attributes: ['id', 'orderId'],
      transaction,
    });
    if (prelimAttempt) {
      targetOrderId = prelimAttempt.orderId;
    } else if (paymentEntity?.order_id) {
      const prelimOrder = await Order.findOne({
        where: { rzpOrderId: String(paymentEntity.order_id) },
        attributes: ['id'],
        transaction,
      });
      if (prelimOrder) {
        targetOrderId = prelimOrder.id;
      }
    }
    if (!targetOrderId) {
      const prelimResolution = await PaymentResolution.findOne({
        where: { rzpPaymentId: normalizedPaymentId },
        attributes: ['id', 'orderId'],
        transaction,
      });
      if (prelimResolution) {
        targetOrderId = prelimResolution.orderId;
      }
    }

    if (!targetOrderId) {
      return { recorded: false, reason: 'ORDER_NOT_FOUND' };
    }

    // 1. Lock Order FIRST
    const order = await Order.findByPk(targetOrderId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!order) {
      return { recorded: false, reason: 'ORDER_NOT_FOUND' };
    }

    // 2. Lock PaymentAttempt & PaymentResolution AFTER Order
    const attempt = await PaymentAttempt.findOne({
      where: { rzpPaymentId: normalizedPaymentId, orderId: order.id },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    const resolution = await PaymentResolution.findOne({
      where: { rzpPaymentId: normalizedPaymentId, orderId: order.id },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    const result = await applyRefundRecordsInTransaction({
      order,
      attempt,
      resolution,
      normalizedPaymentId,
      refundEntity,
      paymentEntity,
      isProcessed,
      isFailed,
      trustPaymentReportedRefundedAmount: true,
      allowCreateResolution: true,
      source,
      dbNow,
      transaction,
    });

    return {
      recorded: true,
      didMutate: result.didMutate,
      order: result.order,
      attempt: result.attempt,
      resolution: result.resolution,
    };
  });
}

module.exports = {
  recordAndFinalizeCapturedPayment,
  recordAuthorizedPayment,
  recordFailedPayment,
  recordExternalRefund,
  applyRefundRecordsInTransaction,
  combineExistingRefundRecords,
  summarizeRefundRecords,
  mergeRefundRecords,
  flagOrderManualResolution,
};
