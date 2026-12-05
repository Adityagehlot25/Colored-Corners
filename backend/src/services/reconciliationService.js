const { Op } = require('sequelize');
const {
  sequelize,
  Order,
  InventoryReservation,
  PaymentAttempt,
} = require('../models');
const {
  PAYMENT_STATES,
  PAYMENT_ATTEMPT_SOURCES,
  RESERVATION_STATES,
  RECONCILIATION_ADVISORY_LOCK_KEY,
  getUncertainProviderGraceSeconds,
} = require('../constants/commerceConstants');
const {
  getDatabaseNow,
  expireOrderReservations,
} = require('./inventoryReservationService');
const { priceStringToPaise } = require('../validators/productValidator');
const paymentService = require('./paymentService');
const paymentFinalizationService = require('./paymentFinalizationService');

async function tryWithReconciliationAdvisoryLock(fn) {
  if (sequelize.options?.pool?.max === 1) {
    return await fn();
  }

  const connection = await sequelize.connectionManager.getConnection({ type: 'write' });
  let lockAcquired = false;
  let fnThrew = false;

  try {
    const res = await connection.query('SELECT pg_try_advisory_lock($1) AS acquired;', [
      RECONCILIATION_ADVISORY_LOCK_KEY,
    ]);
    lockAcquired = Boolean(res?.rows?.[0]?.acquired);
    if (!lockAcquired) {
      return { skippedLockContention: true };
    }
    return await fn();
  } catch (err) {
    fnThrew = true;
    throw err;
  } finally {
    if (lockAcquired) {
      let unlockSucceeded = false;
      let unlockErr = null;
      try {
        const unlockRes = await connection.query('SELECT pg_advisory_unlock($1) AS unlocked;', [
          RECONCILIATION_ADVISORY_LOCK_KEY,
        ]);
        unlockSucceeded = Boolean(unlockRes?.rows?.[0]?.unlocked);
      } catch (err) {
        unlockErr = err;
      }

      if (unlockErr || !unlockSucceeded) {
        await sequelize.connectionManager.destroyConnection(connection).catch(() => {});
        if (unlockErr && !fnThrew) {
          throw unlockErr;
        }
      } else {
        await sequelize.connectionManager.releaseConnection(connection);
      }
    } else {
      await sequelize.connectionManager.releaseConnection(connection);
    }
  }
}

function getEffectiveOrderExpiryDate(order, heldReservations) {
  if (order.reservationExpiresAt) {
    return new Date(order.reservationExpiresAt);
  }
  const dates = (heldReservations || [])
    .map((r) => new Date(r.expiresAt).getTime())
    .filter((t) => Number.isFinite(t));
  if (dates.length > 0) {
    return new Date(Math.min(...dates));
  }
  return new Date(order.createdAt);
}

const TERMINAL_OR_PROGRESSED_PAYMENT_STATES = new Set([
  PAYMENT_STATES.FINALIZED,
  PAYMENT_STATES.CAPTURED_PENDING_FINALIZATION,
  PAYMENT_STATES.MANUAL_RESOLUTION_REQUIRED,
  PAYMENT_STATES.EXTERNALLY_RESOLVED,
  PAYMENT_STATES.CANCELLED,
]);

/**
 * Re-reads Order under a row lock after external provider calls so delayed
 * reconciliation results never overwrite newer payments, cancellations, or terminal states.
 */
async function updateOrderConditionallyUnderLock(orderId, applyFn) {
  return sequelize.transaction(async (transaction) => {
    const lockedOrder = await Order.findByPk(orderId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!lockedOrder) {
      return { updated: false, reason: 'ORDER_NOT_FOUND' };
    }
    if (
      lockedOrder.status !== 'PENDING' ||
      TERMINAL_OR_PROGRESSED_PAYMENT_STATES.has(lockedOrder.paymentState)
    ) {
      return { updated: false, reason: 'ORDER_TERMINAL_OR_PROGRESSED', order: lockedOrder };
    }

    const patch = applyFn(lockedOrder);
    if (!patch || Object.keys(patch).length === 0) {
      return { updated: false, reason: 'NO_CHANGES', order: lockedOrder };
    }

    Object.assign(lockedOrder, patch);
    await lockedOrder.save({ transaction });
    return { updated: true, order: lockedOrder };
  });
}

async function expireOrderWithoutCapturedPayment({
  orderId,
  effectiveNow,
  reconcilePendingCheck = false,
  lastReconcileError = null,
}) {
  return sequelize.transaction(async (transaction) => {
    const lockedOrder = await Order.findByPk(orderId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!lockedOrder) {
      return { transitioned: false, reason: 'ORDER_NOT_FOUND' };
    }

    if (
      lockedOrder.status !== 'PENDING' ||
      TERMINAL_OR_PROGRESSED_PAYMENT_STATES.has(lockedOrder.paymentState) ||
      lockedOrder.rzpPaymentId ||
      lockedOrder.paidAt
    ) {
      return { transitioned: false, reason: 'ORDER_NOT_EXPIRABLE' };
    }

    const heldReservations = await InventoryReservation.findAll({
      where: { orderId: lockedOrder.id, state: RESERVATION_STATES.HELD },
      attributes: ['id', 'expiresAt'],
      transaction,
    });

    if (heldReservations.length > 0) {
      await expireOrderReservations({
        orderId: lockedOrder.id,
        now: effectiveNow,
        onlyIfExpired: true,
        transaction,
      });
    }

    lockedOrder.paymentState = PAYMENT_STATES.EXPIRED;
    lockedOrder.expiredAt = lockedOrder.expiredAt || effectiveNow;
    lockedOrder.reconcilePendingCheck = Boolean(reconcilePendingCheck);
    lockedOrder.lastReconcileAttemptAt = effectiveNow;
    if (lastReconcileError !== null) {
      lockedOrder.lastReconcileError = lastReconcileError;
    }
    await lockedOrder.save({ transaction });

    return { transitioned: true, order: lockedOrder };
  });
}

async function reconcileSingleOrder({
  orderId,
  effectiveAsOf,
  graceSeconds,
  dryRun = false,
}) {
  const order = await Order.findByPk(orderId, {
    include: [
      {
        model: InventoryReservation,
        as: 'reservations',
        required: false,
      },
    ],
  });

  if (!order) return { action: 'SKIPPED_NOT_FOUND' };

  const heldReservations = (order.reservations || []).filter(
    (r) => r.state === RESERVATION_STATES.HELD
  );
  const expiryDate = getEffectiveOrderExpiryDate(order, heldReservations);
  const hasExpired = expiryDate.getTime() <= effectiveAsOf.getTime();
  const pastUncertainGrace =
    expiryDate.getTime() + graceSeconds * 1000 <= effectiveAsOf.getTime();

  // 1. Heal orders where payment was already captured locally but finalization was interrupted
  if (order.paymentState === PAYMENT_STATES.CAPTURED_PENDING_FINALIZATION) {
    if (dryRun) return { action: 'WOULD_FINALIZE_CAPTURED_PENDING' };

    let attempt = await PaymentAttempt.findOne({
      where: { orderId: order.id, captured: true },
      order: [['capturedAt', 'ASC'], ['createdAt', 'ASC']],
    });

    if (!attempt && order.rzpOrderId) {
      const payments = await paymentService.fetchRzpOrderPayments(order.rzpOrderId);
      const capturedList = (payments || [])
        .filter((p) => p && (p.status === 'captured' || p.captured === true))
        .sort((a, b) => (Number(a.created_at || 0) - Number(b.created_at || 0)) || String(a.id).localeCompare(String(b.id)));
      if (capturedList.length > 0) {
        let lastOutcome = null;
        for (const cap of capturedList) {
          const fin = await paymentFinalizationService.recordAndFinalizeCapturedPayment({
            orderId: order.id,
            paymentEntity: cap,
            source: PAYMENT_ATTEMPT_SOURCES.RECONCILIATION,
            now: effectiveAsOf,
          });
          lastOutcome = fin;
        }
        return {
          action: lastOutcome?.manualResolutionRequired ? 'MANUAL_RESOLUTION' : 'FINALIZED',
        };
      }
    }

    if (attempt) {
      const fin = await paymentFinalizationService.recordAndFinalizeCapturedPayment({
        orderId: order.id,
        paymentEntity: {
          id: attempt.rzpPaymentId,
          order_id: attempt.rzpOrderId,
          amount: attempt.amountPaise,
          currency: attempt.currency,
          status: 'captured',
          captured: true,
          method: attempt.method,
        },
        source: PAYMENT_ATTEMPT_SOURCES.RECONCILIATION,
        now: effectiveAsOf,
      });
      return {
        action: fin.manualResolutionRequired ? 'MANUAL_RESOLUTION' : 'FINALIZED',
      };
    }

    return { action: 'SKIPPED_NO_CAPTURED_ATTEMPT' };
  }

  // Only reconcile expired holds, uncertain provider orders, or flagged post-expiry pending checks
  if (!hasExpired && !order.reconcilePendingCheck) {
    return { action: 'SKIPPED_NOT_EXPIRED' };
  }

  if (dryRun) {
    return { action: 'WOULD_RECONCILE', orderId: order.id, paymentState: order.paymentState };
  }

  // 2. If no rzpOrderId was persisted yet (INITIATED / PROVIDER_ORDER_UNCERTAIN / EXPIRED pending check), query by receipt
  let activeRzpOrderId = order.rzpOrderId || null;
  if (!activeRzpOrderId && order.providerReceipt) {
    try {
      const expectedPaise = priceStringToPaise(order.amount);
      const expectedCurrency = String(order.currency || 'INR').toUpperCase();
      const matches = await paymentService.findRzpOrdersByReceipt(order.providerReceipt);
      const matched = (matches || []).find(
        (m) =>
          m &&
          m.receipt === order.providerReceipt &&
          Number(m.amount) === expectedPaise &&
          String(m.currency || 'INR').toUpperCase() === expectedCurrency
      );
      if (matched) {
        activeRzpOrderId = matched.id;
        const linkRes = await updateOrderConditionallyUnderLock(order.id, (lockedOrder) => {
          if (lockedOrder.rzpOrderId && lockedOrder.rzpOrderId !== activeRzpOrderId) {
            return null;
          }
          return {
            rzpOrderId: activeRzpOrderId,
            providerOrderError: null,
            providerOrderLeaseUntil: null,
            ...(lockedOrder.paymentState === PAYMENT_STATES.PROVIDER_ORDER_UNCERTAIN ||
            lockedOrder.paymentState === PAYMENT_STATES.INITIATED
              ? { paymentState: PAYMENT_STATES.AWAITING_PAYMENT }
              : {}),
          };
        });
        if (!linkRes.updated && linkRes.order?.rzpOrderId) {
          activeRzpOrderId = linkRes.order.rzpOrderId;
        }
        if (linkRes.reason === 'ORDER_TERMINAL_OR_PROGRESSED') {
          return { action: 'SKIPPED_RACE' };
        }
      }
    } catch (providerErr) {
      const sanitizedErr = paymentService.sanitizePaymentProviderError(providerErr);
      if (pastUncertainGrace && heldReservations.length > 0) {
        const expRes = await expireOrderWithoutCapturedPayment({
          orderId: order.id,
          effectiveNow: effectiveAsOf,
          reconcilePendingCheck: true,
          lastReconcileError: sanitizedErr,
        });
        return {
          action: expRes.transitioned ? 'EXPIRED_WITH_PENDING_PROVIDER_CHECK' : 'SKIPPED_RACE',
          providerError: sanitizedErr,
        };
      }

      const updRes = await updateOrderConditionallyUnderLock(order.id, () => ({
        reconcilePendingCheck: true,
        lastReconcileAttemptAt: effectiveAsOf,
        lastReconcileError: sanitizedErr,
      }));
      if (updRes.reason === 'ORDER_TERMINAL_OR_PROGRESSED') {
        return { action: 'SKIPPED_RACE' };
      }
      return { action: 'HELD_PROVIDER_UNCERTAIN', providerError: sanitizedErr };
    }
  }

  if (!activeRzpOrderId) {
    if (hasExpired) {
      const wasUncertainCreation =
        order.paymentState === PAYMENT_STATES.PROVIDER_ORDER_UNCERTAIN ||
        Number(order.providerOrderAttempts || 0) > 0;
      const keepPendingCheck = wasUncertainCreation && !pastUncertainGrace;

      if (order.paymentState === PAYMENT_STATES.EXPIRED && heldReservations.length === 0) {
        const updRes = await updateOrderConditionallyUnderLock(order.id, () => ({
          reconcilePendingCheck: keepPendingCheck,
          lastReconcileAttemptAt: effectiveAsOf,
        }));
        if (updRes.reason === 'ORDER_TERMINAL_OR_PROGRESSED') {
          return { action: 'SKIPPED_RACE' };
        }
        return { action: keepPendingCheck ? 'HELD_PROVIDER_UNCERTAIN' : 'EXPIRED' };
      }

      const expRes = await expireOrderWithoutCapturedPayment({
        orderId: order.id,
        effectiveNow: effectiveAsOf,
        reconcilePendingCheck: keepPendingCheck,
        lastReconcileError: null,
      });
      return { action: expRes.transitioned ? 'EXPIRED' : 'SKIPPED_RACE' };
    }
    return { action: 'SKIPPED_NO_RZP_ORDER' };
  }

  // 3. Query Razorpay for payments on activeRzpOrderId OUTSIDE any DB lock
  let payments = [];
  try {
    payments = await paymentService.fetchRzpOrderPayments(activeRzpOrderId);
  } catch (providerErr) {
    const sanitizedErr = paymentService.sanitizePaymentProviderError(providerErr);
    if (pastUncertainGrace && heldReservations.length > 0) {
      const expRes = await expireOrderWithoutCapturedPayment({
        orderId: order.id,
        effectiveNow: effectiveAsOf,
        reconcilePendingCheck: true,
        lastReconcileError: sanitizedErr,
      });
      return {
        action: expRes.transitioned ? 'EXPIRED_WITH_PENDING_PROVIDER_CHECK' : 'SKIPPED_RACE',
        providerError: sanitizedErr,
      };
    }

    const updRes = await updateOrderConditionallyUnderLock(order.id, () => ({
      reconcilePendingCheck: true,
      lastReconcileAttemptAt: effectiveAsOf,
      lastReconcileError: sanitizedErr,
    }));
    if (updRes.reason === 'ORDER_TERMINAL_OR_PROGRESSED') {
      return { action: 'SKIPPED_RACE' };
    }
    return { action: 'HELD_PROVIDER_UNCERTAIN', providerError: sanitizedErr };
  }

  // Record any newly seen failed attempts cleanly without modifying order success/expiry outcome
  for (const p of payments) {
    if (p && p.status === 'failed') {
      await paymentFinalizationService.recordFailedPayment({
        orderId: order.id,
        paymentEntity: p,
        source: PAYMENT_ATTEMPT_SOURCES.RECONCILIATION,
        now: effectiveAsOf,
      });
    }
  }

  // Record & finalize ALL captured payments in chronological order so secondary captures are never ignored
  const capturedPayments = (payments || [])
    .filter((p) => p && (p.status === 'captured' || p.captured === true))
    .sort((a, b) => (Number(a.created_at || 0) - Number(b.created_at || 0)) || String(a.id).localeCompare(String(b.id)));
  if (capturedPayments.length > 0) {
    let anyFinalized = false;
    let anyManualResolution = false;
    for (const cap of capturedPayments) {
      const fin = await paymentFinalizationService.recordAndFinalizeCapturedPayment({
        orderId: order.id,
        paymentEntity: cap,
        source: PAYMENT_ATTEMPT_SOURCES.RECONCILIATION,
        now: effectiveAsOf,
      });
      if (fin.finalized) anyFinalized = true;
      if (fin.manualResolutionRequired) anyManualResolution = true;
    }
    return {
      action: anyManualResolution && !anyFinalized ? 'MANUAL_RESOLUTION' : anyFinalized ? 'FINALIZED' : 'MANUAL_RESOLUTION',
      hasDuplicateResolution: anyFinalized && anyManualResolution,
    };
  }

  const authorizedPayment = payments.find((p) => p && p.status === 'authorized');
  if (authorizedPayment) {
    await paymentFinalizationService.recordAuthorizedPayment({
      orderId: order.id,
      paymentEntity: authorizedPayment,
      source: PAYMENT_ATTEMPT_SOURCES.RECONCILIATION,
      now: effectiveAsOf,
    });

    if (!pastUncertainGrace) {
      const updRes = await updateOrderConditionallyUnderLock(order.id, () => ({
        lastReconcileAttemptAt: effectiveAsOf,
        reconcilePendingCheck: true,
      }));
      if (updRes.reason === 'ORDER_TERMINAL_OR_PROGRESSED') {
        return { action: 'SKIPPED_RACE' };
      }
      return { action: 'HELD_AUTHORIZED_GRACE' };
    }

    // Release hold past bounded authorized grace window while retaining reconcilePendingCheck=true
    const expRes = await expireOrderWithoutCapturedPayment({
      orderId: order.id,
      effectiveNow: effectiveAsOf,
      reconcilePendingCheck: true,
      lastReconcileError: 'Authorized payment remained uncaptured past bounded reservation hold grace window.',
    });
    return { action: expRes.transitioned ? 'EXPIRED_AUTHORIZED_PAST_GRACE' : 'SKIPPED_RACE' };
  }

  // No captured or authorized payment found on Razorpay -> safe to expire if past TTL
  if (hasExpired && heldReservations.length > 0) {
    const res = await expireOrderWithoutCapturedPayment({
      orderId: order.id,
      effectiveNow: effectiveAsOf,
      reconcilePendingCheck: false,
      lastReconcileError: null,
    });
    return { action: res.transitioned ? 'EXPIRED' : 'SKIPPED_RACE' };
  }

  if (order.reconcilePendingCheck) {
    const updRes = await updateOrderConditionallyUnderLock(order.id, () => ({
      reconcilePendingCheck: false,
      lastReconcileAttemptAt: effectiveAsOf,
      lastReconcileError: null,
    }));
    if (updRes.reason === 'ORDER_TERMINAL_OR_PROGRESSED') {
      return { action: 'SKIPPED_RACE' };
    }
  }

  return { action: 'RECONCILED_NO_PAYMENT' };
}

/**
 * Bounded, idempotent reconciliation & reservation-expiry processor.
 */
async function reconcileExpiredAndPendingCheckouts({
  asOf = null,
  limit = 25,
  dryRun = false,
} = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new Error('Reconciliation limit must be an integer between 1 and 100.');
  }

  return tryWithReconciliationAdvisoryLock(async () => {
    const dbNow = await getDatabaseNow();
    const effectiveAsOf = asOf instanceof Date ? asOf : dbNow;
    const graceSeconds = getUncertainProviderGraceSeconds();

    // 1. Captured-pending-finalization orders (highest priority)
    const capturedPending = await Order.findAll({
      where: { paymentState: PAYMENT_STATES.CAPTURED_PENDING_FINALIZATION },
      attributes: ['id'],
      order: [['updatedAt', 'ASC']],
      limit,
    });

    // 2. Expired HELD reservations
    const expiredResRows = await InventoryReservation.findAll({
      where: {
        state: RESERVATION_STATES.HELD,
        expiresAt: { [Op.lte]: effectiveAsOf },
      },
      attributes: ['orderId'],
      order: [['expiresAt', 'ASC']],
      limit: limit * 2,
    });

    // 3. Orders flagged reconcilePendingCheck=true from earlier provider outages
    const pendingCheckOrders = await Order.findAll({
      where: {
        reconcilePendingCheck: true,
        paymentState: {
          [Op.in]: [
            PAYMENT_STATES.PROVIDER_ORDER_UNCERTAIN,
            PAYMENT_STATES.AWAITING_PAYMENT,
            PAYMENT_STATES.AUTHORIZED,
            PAYMENT_STATES.EXPIRED,
          ],
        },
      },
      attributes: ['id'],
      order: [['lastReconcileAttemptAt', 'ASC NULLS FIRST'], ['createdAt', 'ASC']],
      limit,
    });

    const candidateOrderIds = [];
    const seen = new Set();
    for (const row of [...capturedPending, ...pendingCheckOrders]) {
      if (!seen.has(row.id) && candidateOrderIds.length < limit) {
        seen.add(row.id);
        candidateOrderIds.push(row.id);
      }
    }
    for (const r of expiredResRows) {
      if (!seen.has(r.orderId) && candidateOrderIds.length < limit) {
        seen.add(r.orderId);
        candidateOrderIds.push(r.orderId);
      }
    }

    const summary = {
      scanned: candidateOrderIds.length,
      finalized: 0,
      expired: 0,
      manualResolution: 0,
      providerErrors: 0,
      uncertainGraceHeld: 0,
      dryRun: Boolean(dryRun),
      details: [],
    };

    for (const orderId of candidateOrderIds) {
      try {
        const result = await reconcileSingleOrder({
          orderId,
          effectiveAsOf,
          graceSeconds,
          dryRun,
        });
        summary.details.push({ orderId, ...result });

        if (result.action === 'FINALIZED') summary.finalized += 1;
        else if (
          result.action === 'EXPIRED' ||
          result.action === 'EXPIRED_WITH_PENDING_PROVIDER_CHECK' ||
          result.action === 'EXPIRED_AUTHORIZED_PAST_GRACE'
        ) {
          summary.expired += 1;
        } else if (result.action === 'MANUAL_RESOLUTION') summary.manualResolution += 1;
        else if (
          result.action === 'HELD_PROVIDER_UNCERTAIN' ||
          result.action === 'HELD_AUTHORIZED_GRACE'
        ) {
          summary.uncertainGraceHeld += 1;
        }
        if (result.providerError) {
          summary.providerErrors += 1;
        }
      } catch (err) {
        const sanitized = paymentService.sanitizePaymentProviderError(err);
        summary.providerErrors += 1;
        summary.details.push({ orderId, action: 'ERROR', error: sanitized });
      }
    }

    return summary;
  });
}

module.exports = {
  reconcileExpiredAndPendingCheckouts,
  reconcileSingleOrder,
};
