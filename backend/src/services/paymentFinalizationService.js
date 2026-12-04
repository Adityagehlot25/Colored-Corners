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

async function upsertPaymentResolutionInTransaction({
  order,
  attempt,
  rzpPaymentId,
  rzpOrderId,
  amountPaise,
  currency = 'INR',
  reason,
  details = null,
  transaction,
}) {
  let resolution = await PaymentResolution.findOne({
    where: { rzpPaymentId },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });

  if (!resolution) {
    resolution = await PaymentResolution.create(
      {
        orderId: order.id,
        paymentAttemptId: attempt ? attempt.id : null,
        rzpOrderId: rzpOrderId || order.rzpOrderId || null,
        rzpPaymentId,
        amountPaise: Math.max(1, Number(amountPaise) || priceStringToPaise(order.amount)),
        currency,
        environment: order.paymentEnvironment || PAYMENT_ENVIRONMENTS.TEST,
        reason,
        details: details ? String(details).slice(0, 500) : null,
        status: MANUAL_RESOLUTION_STATUSES.OPEN,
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

    // Deliberate cancellation (status === 'CANCELLED') must never be silently overwritten
    if (order.status === 'CANCELLED' || order.paymentState === PAYMENT_STATES.CANCELLED) {
      const reason =
        order.paymentState === PAYMENT_STATES.MANUAL_RESOLUTION_REQUIRED
          ? MANUAL_RESOLUTION_REASONS.DUPLICATE_CAPTURED_PAYMENT
          : MANUAL_RESOLUTION_REASONS.ORDER_ALREADY_CANCELLED;

      const resolution = await upsertPaymentResolutionInTransaction({
        order,
        attempt,
        rzpPaymentId,
        rzpOrderId,
        amountPaise: paymentAmountPaise,
        currency: paymentCurrency,
        reason,
        details: `Captured payment ${rzpPaymentId} received for cancelled order ${order.id}.`,
        transaction,
      });

      if (order.paymentState !== PAYMENT_STATES.EXTERNALLY_RESOLVED) {
        order.paymentState = PAYMENT_STATES.MANUAL_RESOLUTION_REQUIRED;
        await order.save({ transaction });
      }

      return {
        action: 'MANUAL_RESOLUTION',
        reason,
        message: 'Order was already cancelled; captured payment recorded for manual external resolution.',
        order,
        attempt,
        resolution,
      };
    }

    if (order.paymentState === PAYMENT_STATES.MANUAL_RESOLUTION_REQUIRED) {
      const resolution = await upsertPaymentResolutionInTransaction({
        order,
        attempt,
        rzpPaymentId,
        rzpOrderId,
        amountPaise: paymentAmountPaise,
        currency: paymentCurrency,
        reason: MANUAL_RESOLUTION_REASONS.FINALIZATION_STOCK_UNAVAILABLE,
        details: 'Captured payment recorded on order awaiting manual resolution.',
        transaction,
      });
      return {
        action: 'MANUAL_RESOLUTION',
        reason: resolution.reason,
        message: 'Order requires manual payment resolution.',
        order,
        attempt,
        resolution,
      };
    }

    if (order.paymentState === PAYMENT_STATES.EXTERNALLY_RESOLVED) {
      return {
        action: 'ALREADY_EXTERNALLY_RESOLVED',
        order,
        attempt,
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

      if (order.status === 'CANCELLED' || order.paymentState === PAYMENT_STATES.CANCELLED) {
        const resolution = await upsertPaymentResolutionInTransaction({
          order,
          attempt: txAResult.attempt,
          rzpPaymentId,
          rzpOrderId,
          amountPaise: paymentAmountPaise,
          currency: paymentCurrency,
          reason: MANUAL_RESOLUTION_REASONS.ORDER_ALREADY_CANCELLED,
          details: 'Order cancelled concurrently before finalization.',
          transaction,
        });
        order.paymentState = PAYMENT_STATES.MANUAL_RESOLUTION_REQUIRED;
        await order.save({ transaction });
        return {
          outcome: 'MANUAL_RESOLUTION',
          manualResolutionRequired: true,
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
      order.paymentState === PAYMENT_STATES.INITIATED ||
      order.paymentState === PAYMENT_STATES.PROVIDER_ORDER_UNCERTAIN ||
      order.paymentState === PAYMENT_STATES.AWAITING_PAYMENT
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

  return sequelize.transaction(async (transaction) => {
    const dbNow = now instanceof Date ? now : await getDatabaseNow(transaction);
    const attempt = await PaymentAttempt.findOne({
      where: { rzpPaymentId: String(targetPaymentId) },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    let order = null;
    if (attempt) {
      order = await Order.findByPk(attempt.orderId, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
    } else if (paymentEntity?.order_id) {
      order = await Order.findOne({
        where: { rzpOrderId: String(paymentEntity.order_id) },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
    }

    if (!order) {
      return { recorded: false, reason: 'ORDER_NOT_FOUND' };
    }

    const refundAmountPaise =
      Number.isInteger(refundEntity?.amount) && refundEntity.amount >= 0
        ? refundEntity.amount
        : Number.isInteger(paymentEntity?.amount_refunded)
          ? paymentEntity.amount_refunded
          : null;

    if (attempt) {
      if (isProcessed) {
        const totalRefunded = Math.max(
          attempt.amountRefundedPaise,
          refundAmountPaise ?? attempt.amountPaise
        );
        attempt.amountRefundedPaise = totalRefunded;
        attempt.refundStatus =
          paymentEntity?.refund_status ||
          (totalRefunded >= attempt.amountPaise ? 'full' : 'partial');
        if (totalRefunded >= attempt.amountPaise) {
          attempt.status = PAYMENT_ATTEMPT_STATUSES.REFUNDED;
        }
      } else if (!isFailed && refundEntity) {
        attempt.refundStatus = paymentEntity?.refund_status || attempt.refundStatus || 'pending';
      }
      await attempt.save({ transaction });
    }

    const resolution = await PaymentResolution.findOne({
      where: { rzpPaymentId: String(targetPaymentId) },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    if (resolution) {
      if (refundEntity?.id) {
        resolution.externalRefundId = refundEntity.id;
      }
      if (refundAmountPaise !== null) {
        resolution.refundedAmountPaise = refundAmountPaise;
      }
      resolution.verifiedVia = source;

      if (isProcessed) {
        resolution.status = MANUAL_RESOLUTION_STATUSES.EXTERNALLY_REFUNDED;
        resolution.resolvedAt = resolution.resolvedAt || dbNow;
      } else if (isFailed) {
        resolution.status = MANUAL_RESOLUTION_STATUSES.OPEN;
        resolution.details = sanitizeShortString(
          `External refund ${refundEntity?.id || ''} failed; manual resolution still required.`,
          500
        );
      } else if (resolution.status === MANUAL_RESOLUTION_STATUSES.OPEN) {
        resolution.status = MANUAL_RESOLUTION_STATUSES.REFUND_INITIATED_EXTERNAL;
      }
      await resolution.save({ transaction });

      if (isProcessed && order.paymentState === PAYMENT_STATES.MANUAL_RESOLUTION_REQUIRED) {
        const remainingOpen = await PaymentResolution.count({
          where: {
            orderId: order.id,
            status: [
              MANUAL_RESOLUTION_STATUSES.OPEN,
              MANUAL_RESOLUTION_STATUSES.REFUND_INITIATED_EXTERNAL,
            ],
          },
          transaction,
        });
        if (remainingOpen === 0) {
          order.paymentState = PAYMENT_STATES.EXTERNALLY_RESOLVED;
          await order.save({ transaction });
        }
      }
    }

    return { recorded: true, order, attempt, resolution };
  });
}

module.exports = {
  recordAndFinalizeCapturedPayment,
  recordAuthorizedPayment,
  recordFailedPayment,
  recordExternalRefund,
  flagOrderManualResolution,
};
