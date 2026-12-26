const {
  sequelize,
  Order,
  PaymentAttempt,
  PaymentResolution,
} = require('../models');
const {
  PAYMENT_ENVIRONMENTS,
  getRazorpayApiTimeoutMs,
} = require('../constants/commerceConstants');
const { isPlainObject, isValidUuid } = require('../validators/productValidator');
const { AppError } = require('../utils/appError');
const { getDatabaseNow } = require('./inventoryReservationService');
const paymentService = require('./paymentService');
const {
  applyRefundRecordsInTransaction,
  combineExistingRefundRecords,
  summarizeRefundRecords,
} = require('./paymentFinalizationService');

const REFUND_CHECK_PAGE_SIZE = 100;
const REFUND_CHECK_MAX_PAGES = 10;
const REFUND_CHECK_SOURCE = 'STAFF_REFUND_CHECK';
const RZP_REFUND_ID_REGEX = /^rfnd_[A-Za-z0-9_]{1,120}$/;
const KNOWN_REFUND_STATUSES = new Set(['created', 'pending', 'processed', 'failed']);
const ELIGIBLE_PAYMENT_STATUSES = new Set(['captured', 'refunded']);

function makeAppError(status, message, extra = null) {
  const err = new AppError(status, message);
  if (extra && typeof extra === 'object') {
    err.extra = extra;
  }
  return err;
}

function getDeadlineMs() {
  const perCallMs = getRazorpayApiTimeoutMs();
  return Math.max(perCallMs, Math.min(20000, perCallMs * 2));
}

function formatPaiseShort(paise) {
  const safe = Math.max(0, Math.round(Number(paise) || 0));
  const whole = Math.floor(safe / 100);
  const frac = safe % 100;
  return frac === 0
    ? `₹${whole.toLocaleString('en-IN')}`
    : `₹${whole.toLocaleString('en-IN')}.${String(frac).padStart(2, '0')}`;
}

function validateAndDeduplicateRefundPages({
  pages,
  expectedPaymentId,
  expectedCurrency,
  expectedAmountPaise,
}) {
  const deduped = new Map();

  for (const items of pages) {
    for (const rawItem of items) {
      if (!isPlainObject(rawItem)) {
        return { ok: false, message: 'Malformed refund entry returned by Razorpay. No balances were modified.' };
      }
      const rid = typeof rawItem.id === 'string' ? rawItem.id.trim() : '';
      if (!RZP_REFUND_ID_REGEX.test(rid)) {
        return { ok: false, message: 'Invalid refund identifier returned by Razorpay. Manual review required.' };
      }
      if (String(rawItem.payment_id || '').trim() !== expectedPaymentId) {
        return { ok: false, message: 'Provider returned a refund belonging to a different payment. Manual review required.' };
      }
      const currency = String(rawItem.currency || '').trim().toUpperCase();
      if (currency !== expectedCurrency) {
        return { ok: false, message: `Refund currency mismatch (${currency || 'unknown'}). Manual review required.` };
      }
      const amountPaise = rawItem.amount;
      if (
        typeof amountPaise !== 'number' ||
        !Number.isSafeInteger(amountPaise) ||
        amountPaise <= 0 ||
        amountPaise > expectedAmountPaise
      ) {
        return { ok: false, message: 'Refund amount returned by Razorpay is invalid or exceeds the captured payment amount.' };
      }
      const status = typeof rawItem.status === 'string' ? rawItem.status.trim().toLowerCase() : '';
      if (!KNOWN_REFUND_STATUSES.has(status)) {
        return { ok: false, message: `Unknown refund status "${status || 'missing'}" returned by Razorpay. Manual review required.` };
      }

      const normalizedStatus = status === 'pending' ? 'created' : status;
      const existing = deduped.get(rid);
      if (existing) {
        if (
          existing.amount !== amountPaise ||
          existing.currency !== currency ||
          existing.payment_id !== expectedPaymentId ||
          existing.status !== normalizedStatus
        ) {
          return {
            ok: false,
            message: `Inconsistent duplicate refund record (${rid}) returned by Razorpay. No balances were modified.`,
          };
        }
        continue;
      }

      deduped.set(rid, {
        id: rid,
        payment_id: expectedPaymentId,
        amount: amountPaise,
        currency,
        status: normalizedStatus,
      });
    }
  }

  return { ok: true, refunds: Array.from(deduped.values()) };
}

function checkLocalVsProviderConflicts({
  localRecords,
  localVerifiedPaise,
  providerRefunds,
  expectedAmountPaise,
}) {
  let processedTotal = 0;
  let pendingTotal = 0;
  let failedTotal = 0;

  for (const r of providerRefunds) {
    if (r.status === 'processed') processedTotal += r.amount;
    else if (r.status === 'created') pendingTotal += r.amount;
    else if (r.status === 'failed') failedTotal += r.amount;
  }

  if (processedTotal > expectedAmountPaise) {
    return {
      ok: false,
      message: 'Verified provider refunds exceed the captured payment amount. Previous balance preserved; manual review required.',
    };
  }

  if (processedTotal + pendingTotal > expectedAmountPaise) {
    return {
      ok: false,
      message: 'Combined processed and pending refunds exceed the captured payment amount. Previous balance preserved; manual review required.',
    };
  }

  if (localVerifiedPaise > processedTotal) {
    return {
      ok: false,
      message:
        'Provider refund records show less processed credit than previously verified locally. Previous balance preserved; manual review required.',
    };
  }

  const baseRecords =
    localRecords && typeof localRecords === 'object' && !Array.isArray(localRecords)
      ? localRecords
      : {};
  const providerById = new Map(providerRefunds.map((r) => [r.id, r]));

  // For a COMPLETE staff snapshot, every locally verified processed refund ID AND every
  // outstanding local pending refund ID MUST appear with matching amount and compatible status.
  // Never allow a replaced processed or pending ID even if totals stay equal or below capture limit.
  for (const [localId, localRec] of Object.entries(baseRecords)) {
    if (!localRec || typeof localRec !== 'object') continue;
    const localStatus = String(localRec.status || 'created').trim().toLowerCase();
    const isLocalProcessed = localStatus === 'processed';
    const isLocalPending = localStatus === 'created' || localStatus === 'pending';

    if (!isLocalProcessed && !isLocalPending) continue;

    const providerRec = providerById.get(localId);
    if (!providerRec) {
      return {
        ok: false,
        message: isLocalProcessed
          ? `Previously verified processed refund ${localId} is missing from Razorpay's refund list. Previous balance preserved; manual review required.`
          : `Previously recorded pending refund ${localId} is missing from Razorpay's refund list. Previous balance preserved; manual review required.`,
      };
    }
    if (isLocalProcessed && providerRec.status !== 'processed') {
      return {
        ok: false,
        message: `Provider refund status for ${localId} conflicts with previously verified processed status. Previous balance preserved; manual review required.`,
      };
    }
    if (Number.isInteger(localRec.amountPaise) && localRec.amountPaise !== providerRec.amount) {
      return {
        ok: false,
        message: `Provider refund amount for ${localId} disagrees with previously recorded ${isLocalProcessed ? 'processed' : 'pending'} evidence. Previous balance preserved; manual review required.`,
      };
    }
  }

  for (const r of providerRefunds) {
    const prev = baseRecords[r.id];
    if (!prev || typeof prev !== 'object') continue;
    if (Number.isInteger(prev.amountPaise) && prev.amountPaise !== r.amount) {
      return {
        ok: false,
        message: `Provider refund amount for ${r.id} disagrees with previously recorded local evidence. Previous balance preserved; manual review required.`,
      };
    }
    if (prev.status === 'processed' && r.status !== 'processed') {
      return {
        ok: false,
        message: `Provider refund status for ${r.id} conflicts with previously verified processed status. Previous balance preserved; manual review required.`,
      };
    }
  }

  return { ok: true, processedTotal, pendingTotal, failedTotal };
}

/**
 * Staff-triggered, read-only verification of owner-issued external refunds in Razorpay Test Mode.
 * Performs bounded GET requests outside database locks, validates every identifier/amount/currency/page
 * before writing, and reconciles atomically under Order -> PaymentAttempt -> PaymentResolution locks.
 */
async function checkExternalRefundStatus({ resolutionId }) {
  if (!isValidUuid(resolutionId)) {
    throw makeAppError(400, 'Invalid payment resolution ID format.');
  }

  // Fail fast if live/non-test/missing Razorpay credentials
  paymentService.assertRazorpayTestModeConfig();

  // 1. Read trusted local records without holding DB locks across network I/O
  const prelimResolution = await PaymentResolution.findByPk(resolutionId);
  if (!prelimResolution) {
    throw makeAppError(404, 'Payment resolution record not found.');
  }

  const prelimOrder = await Order.findByPk(prelimResolution.orderId);
  if (!prelimOrder) {
    throw makeAppError(409, 'Associated order record is missing. Manual review required.');
  }

  const prelimAttempt = prelimResolution.paymentAttemptId
    ? await PaymentAttempt.findByPk(prelimResolution.paymentAttemptId)
    : await PaymentAttempt.findOne({
        where: {
          orderId: prelimOrder.id,
          rzpPaymentId: prelimResolution.rzpPaymentId,
        },
      });

  // Strict pre-lookup eligibility checks (no provider call for ineligible/non-test/ambiguous records)
  if (
    prelimResolution.environment !== PAYMENT_ENVIRONMENTS.TEST ||
    (prelimOrder.paymentEnvironment && prelimOrder.paymentEnvironment !== PAYMENT_ENVIRONMENTS.TEST)
  ) {
    throw makeAppError(409, 'Only Razorpay Test Mode payment resolutions can be checked automatically.');
  }

  const expectedPaymentId = String(prelimResolution.rzpPaymentId || '').trim();
  if (!paymentService.RZP_PAYMENT_ID_REGEX.test(expectedPaymentId)) {
    throw makeAppError(409, 'Payment resolution lacks a valid Razorpay payment ID. Manual review required.');
  }

  const expectedCurrency = String(prelimResolution.currency || '').trim().toUpperCase();
  if (expectedCurrency !== 'INR') {
    throw makeAppError(409, 'Only INR payment resolutions are supported.');
  }

  const expectedOrderId = String(
    prelimResolution.rzpOrderId || prelimAttempt?.rzpOrderId || prelimOrder.rzpOrderId || ''
  ).trim();
  if (!expectedOrderId) {
    throw makeAppError(409, 'Payment resolution lacks a trusted Razorpay order reference. Manual review required.');
  }

  if (prelimResolution.rzpOrderId && prelimOrder.rzpOrderId && prelimResolution.rzpOrderId !== prelimOrder.rzpOrderId) {
    throw makeAppError(409, 'Payment resolution order reference conflicts with the local order. Manual review required.');
  }

  const expectedAmountPaise = Number(prelimResolution.amountPaise);
  if (!Number.isSafeInteger(expectedAmountPaise) || expectedAmountPaise <= 0) {
    throw makeAppError(409, 'Payment resolution captured amount is invalid. Manual review required.');
  }

  if (prelimAttempt) {
    if (
      prelimAttempt.orderId !== prelimOrder.id ||
      prelimAttempt.rzpPaymentId !== expectedPaymentId ||
      prelimAttempt.environment !== PAYMENT_ENVIRONMENTS.TEST ||
      String(prelimAttempt.currency || '').trim().toUpperCase() !== expectedCurrency ||
      (prelimAttempt.rzpOrderId && prelimAttempt.rzpOrderId !== expectedOrderId)
    ) {
      throw makeAppError(
        409,
        'Associated payment attempt disagrees with this resolution. No provider lookup was performed.'
      );
    }
    if (Number(prelimAttempt.amountPaise) !== expectedAmountPaise) {
      throw makeAppError(
        409,
        'Captured payment attempt amount disagrees with this resolution amount. Manual review required.'
      );
    }
  }

  if (
    prelimResolution.refundRecords !== null &&
    (typeof prelimResolution.refundRecords !== 'object' || Array.isArray(prelimResolution.refundRecords))
  ) {
    throw makeAppError(409, 'Existing refund ledger format is invalid. Manual review required.');
  }

  const deadlineAt = Date.now() + getDeadlineMs();
  const getRemainingTimeoutMs = () => {
    const remaining = deadlineAt - Date.now();
    if (remaining <= 0) {
      throw makeAppError(
        504,
        'Refund status check timed out before completion. Previous verified balance is preserved.'
      );
    }
    return remaining;
  };

  // 2. Provider GET calls strictly outside DB transactions
  let paymentEntity;
  try {
    paymentEntity = await paymentService.fetchRzpPayment(expectedPaymentId, {
      timeoutMs: getRemainingTimeoutMs(),
    });
  } catch (err) {
    const sanitized = paymentService.sanitizePaymentProviderError(err);
    const isTimeout = err?.code === 'ETIMEDOUT' || err?.statusCode === 504;
    const isRateLimit = err?.statusCode === 429;
    throw makeAppError(
      isTimeout ? 504 : isRateLimit ? 429 : 503,
      `Unable to verify payment with Razorpay right now (${sanitized}). Previous verified balance is preserved; do not assume no refund exists.`
    );
  }

  if (!isPlainObject(paymentEntity) || String(paymentEntity.id || '').trim() !== expectedPaymentId) {
    throw makeAppError(502, 'Invalid payment entity returned by Razorpay. Previous verified balance is preserved.');
  }
  if (String(paymentEntity.order_id || '').trim() !== expectedOrderId) {
    throw makeAppError(
      409,
      'Razorpay payment order reference does not match local records. Previous balance preserved; manual review required.'
    );
  }
  if (String(paymentEntity.currency || '').trim().toUpperCase() !== expectedCurrency) {
    throw makeAppError(
      409,
      'Razorpay payment currency does not match local records. Previous balance preserved; manual review required.'
    );
  }
  if (
    typeof paymentEntity.amount !== 'number' ||
    !Number.isSafeInteger(paymentEntity.amount) ||
    paymentEntity.amount !== expectedAmountPaise
  ) {
    throw makeAppError(
      409,
      'Razorpay payment amount does not match the recorded captured amount. Previous balance preserved; manual review required.'
    );
  }

  const providerPaymentStatus = typeof paymentEntity.status === 'string'
    ? paymentEntity.status.trim().toLowerCase()
    : '';
  if (!ELIGIBLE_PAYMENT_STATUSES.has(providerPaymentStatus)) {
    throw makeAppError(
      409,
      `Razorpay payment status "${providerPaymentStatus || 'unknown'}" is not captured or refunded. Previous balance preserved; manual review required.`
    );
  }

  const rawPaymentAmountRefunded = paymentEntity.amount_refunded;
  if (rawPaymentAmountRefunded !== undefined && rawPaymentAmountRefunded !== null) {
    if (
      typeof rawPaymentAmountRefunded !== 'number' ||
      !Number.isSafeInteger(rawPaymentAmountRefunded) ||
      rawPaymentAmountRefunded < 0 ||
      rawPaymentAmountRefunded > expectedAmountPaise
    ) {
      throw makeAppError(
        502,
        'Razorpay returned an invalid aggregate refunded amount. Previous balance preserved; manual review required.'
      );
    }
  }

  // Paginated GET /payments/:payment_id/refunds
  const collectedPages = [];
  const seenIdsDuringFetch = new Set();
  let skip = 0;

  for (let pageIdx = 0; pageIdx < REFUND_CHECK_MAX_PAGES; pageIdx += 1) {
    let pageRes;
    try {
      pageRes = await paymentService.fetchRzpPaymentRefundsPage(
        expectedPaymentId,
        { count: REFUND_CHECK_PAGE_SIZE, skip },
        { timeoutMs: getRemainingTimeoutMs() }
      );
    } catch (err) {
      const sanitized = paymentService.sanitizePaymentProviderError(err);
      const isTimeout = err?.code === 'ETIMEDOUT' || err?.statusCode === 504;
      const isRateLimit = err?.statusCode === 429;
      throw makeAppError(
        isTimeout ? 504 : isRateLimit ? 429 : 503,
        `Unable to complete refund lookup from Razorpay (${sanitized}). Previous verified balance is preserved; do not assume no refund exists.`
      );
    }

    if (!isPlainObject(pageRes) || !Array.isArray(pageRes.items)) {
      throw makeAppError(
        502,
        'Malformed refund page response returned by Razorpay. Previous verified balance is preserved.'
      );
    }

    if (
      pageRes.count !== undefined &&
      (!Number.isInteger(pageRes.count) ||
        pageRes.count < 0 ||
        pageRes.count !== pageRes.items.length)
    ) {
      throw makeAppError(
        502,
        'Inconsistent refund page count returned by Razorpay. Previous verified balance is preserved.'
      );
    }

    const items = pageRes.items;
    if (items.length === 0) {
      break;
    }

    let newOnPage = 0;
    for (const item of items) {
      if (isPlainObject(item) && typeof item.id === 'string' && !seenIdsDuringFetch.has(item.id.trim())) {
        seenIdsDuringFetch.add(item.id.trim());
        newOnPage += 1;
      }
    }

    collectedPages.push(items);

    if (items.length < REFUND_CHECK_PAGE_SIZE) {
      break;
    }

    if (newOnPage === 0) {
      throw makeAppError(
        502,
        'Razorpay refund pagination stopped progressing. Previous verified balance is preserved; manual review required.'
      );
    }

    if (pageIdx === REFUND_CHECK_MAX_PAGES - 1) {
      throw makeAppError(
        502,
        'Too many refund pages returned for this payment; lookup was incomplete. Previous verified balance is preserved.'
      );
    }

    skip += items.length;
  }

  // Validate and deduplicate all returned refunds BEFORE opening a write transaction
  const validated = validateAndDeduplicateRefundPages({
    pages: collectedPages,
    expectedPaymentId,
    expectedCurrency,
    expectedAmountPaise,
  });
  if (!validated.ok) {
    throw makeAppError(409, validated.message);
  }

  const providerRefunds = validated.refunds;
  const prelimCombined = combineExistingRefundRecords(
    prelimAttempt?.refundRecords,
    prelimResolution.refundRecords
  );
  if (!prelimCombined.ok) {
    throw makeAppError(409, prelimCombined.message);
  }
  const prelimConflict = checkLocalVsProviderConflicts({
    localRecords: prelimCombined.records,
    localVerifiedPaise: Math.max(
      Number(prelimAttempt?.amountRefundedPaise || 0),
      Number(prelimResolution.refundedAmountPaise || 0)
    ),
    providerRefunds,
    expectedAmountPaise,
  });
  if (!prelimConflict.ok) {
    throw makeAppError(409, prelimConflict.message);
  }

  // If Razorpay payment summary reports refunded money while individual refund records
  // contain zero processed and zero pending refunds, do NOT claim "no refund" and do NOT
  // promote raw aggregate amount_refunded into verified credit — return review-required.
  const hasAggregateDiscrepancy =
    Number.isInteger(rawPaymentAmountRefunded) &&
    rawPaymentAmountRefunded > 0 &&
    prelimConflict.processedTotal === 0 &&
    prelimConflict.pendingTotal === 0;

  if (hasAggregateDiscrepancy) {
    throw makeAppError(
      409,
      'Razorpay payment summary reports refunded amount that does not match individual refund records. Previous balance preserved; manual review required.'
    );
  }

  // 3. Re-check association & apply atomically under Order -> PaymentAttempt -> PaymentResolution lock order
  const txResult = await sequelize.transaction(async (transaction) => {
    const dbNow = await getDatabaseNow(transaction);

    const lockedOrder = await Order.findByPk(prelimOrder.id, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!lockedOrder) {
      throw makeAppError(409, 'Order record disappeared during refund verification.');
    }

    const lockedAttempt = await PaymentAttempt.findOne({
      where: { orderId: lockedOrder.id, rzpPaymentId: expectedPaymentId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    const lockedResolution = await PaymentResolution.findOne({
      where: { id: resolutionId, orderId: lockedOrder.id },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!lockedResolution || lockedResolution.rzpPaymentId !== expectedPaymentId) {
      throw makeAppError(409, 'Payment resolution changed concurrently. Retry check.');
    }
    if (
      lockedResolution.environment !== PAYMENT_ENVIRONMENTS.TEST ||
      (lockedOrder.paymentEnvironment && lockedOrder.paymentEnvironment !== PAYMENT_ENVIRONMENTS.TEST)
    ) {
      throw makeAppError(409, 'Payment resolution environment changed concurrently. Manual review required.');
    }
    if (
      String(lockedResolution.currency || '').trim().toUpperCase() !== expectedCurrency ||
      (lockedOrder.currency && String(lockedOrder.currency).trim().toUpperCase() !== expectedCurrency)
    ) {
      throw makeAppError(409, 'Currency changed concurrently. Manual review required.');
    }
    if (
      (lockedResolution.rzpOrderId && lockedResolution.rzpOrderId !== expectedOrderId) ||
      (lockedOrder.rzpOrderId && lockedOrder.rzpOrderId !== expectedOrderId)
    ) {
      throw makeAppError(409, 'Order reference changed concurrently. Manual review required.');
    }
    if (Number(lockedResolution.amountPaise) !== expectedAmountPaise) {
      throw makeAppError(409, 'Payment resolution amount changed concurrently. Manual review required.');
    }
    if (lockedAttempt) {
      if (
        lockedAttempt.environment !== PAYMENT_ENVIRONMENTS.TEST ||
        String(lockedAttempt.currency || '').trim().toUpperCase() !== expectedCurrency ||
        (lockedAttempt.rzpOrderId && lockedAttempt.rzpOrderId !== expectedOrderId) ||
        Number(lockedAttempt.amountPaise) !== expectedAmountPaise
      ) {
        throw makeAppError(409, 'Payment attempt disagrees with this resolution. Manual review required.');
      }
    }

    // Re-check against concurrent webhook updates inside lock before writing
    const lockedCombined = combineExistingRefundRecords(
      lockedAttempt?.refundRecords,
      lockedResolution.refundRecords
    );
    if (!lockedCombined.ok) {
      throw makeAppError(409, lockedCombined.message);
    }
    const lockedConflict = checkLocalVsProviderConflicts({
      localRecords: lockedCombined.records,
      localVerifiedPaise: Math.max(
        Number(lockedAttempt?.amountRefundedPaise || 0),
        Number(lockedResolution.refundedAmountPaise || 0)
      ),
      providerRefunds,
      expectedAmountPaise,
    });
    if (!lockedConflict.ok) {
      throw makeAppError(409, lockedConflict.message);
    }

    const applied = await applyRefundRecordsInTransaction({
      order: lockedOrder,
      attempt: lockedAttempt,
      resolution: lockedResolution,
      normalizedPaymentId: expectedPaymentId,
      refundEntities: providerRefunds,
      paymentEntity: null, // Never promote raw payment.amount_refunded in staff refund check
      isProcessed: false,
      isFailed: false,
      trustPaymentReportedRefundedAmount: false,
      allowCreateResolution: false,
      source: REFUND_CHECK_SOURCE,
      dbNow,
      transaction,
    });

    return {
      dbNow,
      didMutate: applied.didMutate,
      order: applied.order,
      attempt: applied.attempt,
      resolution: applied.resolution,
    };
  });

  const finalRes = txResult.resolution;
  const finalRecordsSummary = summarizeRefundRecords(finalRes.refundRecords);
  const verifiedRefundedPaise = Math.max(0, Number(finalRes.refundedAmountPaise || 0));
  const outstandingAmountPaise = Math.max(0, Number(finalRes.amountPaise || 0) - verifiedRefundedPaise);

  let outcome = 'UNCHANGED';
  let message = 'Refund status verified with Razorpay; no changes were needed.';
  if (verifiedRefundedPaise >= Number(finalRes.amountPaise || 0)) {
    outcome = 'FULLY_REFUNDED';
    message = `Full refund of ${formatPaiseShort(verifiedRefundedPaise)} verified with Razorpay. Bank credit timing depends on the customer's bank.`;
  } else if (verifiedRefundedPaise > 0) {
    outcome = 'PARTIALLY_REFUNDED';
    message = `${formatPaiseShort(verifiedRefundedPaise)} verified refunded; ${formatPaiseShort(outstandingAmountPaise)} remaining.${
      finalRecordsSummary.pendingSumPaise > 0
        ? ` ${formatPaiseShort(finalRecordsSummary.pendingSumPaise)} is pending confirmation.`
        : ''
    }`;
  } else if (finalRecordsSummary.hasPendingCreated) {
    outcome = 'PENDING_ONLY';
    message = `Pending refund evidence found (${formatPaiseShort(finalRecordsSummary.pendingSumPaise)}), with ₹0 verified refunded so far. Check again later after Razorpay marks it processed.`;
  } else if (finalRecordsSummary.hasFailed) {
    outcome = 'FAILED_ONLY';
    message = `Only failed refund attempt(s) found (${formatPaiseShort(finalRecordsSummary.failedSumPaise)}); ₹0 verified refunded. ${formatPaiseShort(outstandingAmountPaise)} refund is still owed.`;
  } else if (providerRefunds.length === 0) {
    outcome = 'NO_REFUNDS_FOUND';
    message = 'Razorpay returned no refund records for this payment yet. ₹0 verified refunded.';
  }

  return {
    resolution: finalRes,
    order: txResult.order,
    attempt: txResult.attempt,
    checkResult: {
      outcome,
      checkedAt: txResult.dbNow.toISOString(),
      changed: Boolean(txResult.didMutate),
      providerRefundCount: providerRefunds.length,
      verifiedRefundedPaise,
      pendingRefundPaise: finalRecordsSummary.pendingSumPaise,
      failedRefundPaise: finalRecordsSummary.failedSumPaise,
      outstandingAmountPaise,
      verifiedVia: finalRes.verifiedVia || null,
      message,
    },
  };
}

module.exports = {
  checkExternalRefundStatus,
  REFUND_CHECK_PAGE_SIZE,
  REFUND_CHECK_MAX_PAGES,
  REFUND_CHECK_SOURCE,
};
