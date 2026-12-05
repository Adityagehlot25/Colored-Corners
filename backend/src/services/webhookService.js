const crypto = require('crypto');
const { Op } = require('sequelize');
const {
  sequelize,
  Order,
  PaymentAttempt,
  WebhookEvent,
} = require('../models');
const {
  WEBHOOK_EVENT_STATUSES,
  PAYMENT_ATTEMPT_SOURCES,
  PAYMENT_ENVIRONMENTS,
  PAYMENT_STATES,
} = require('../constants/commerceConstants');
const { isPlainObject } = require('../validators/productValidator');
const { AppError } = require('../utils/appError');
const { getDatabaseNow } = require('./inventoryReservationService');
const paymentService = require('./paymentService');
const paymentFinalizationService = require('./paymentFinalizationService');

const SUPPORTED_WEBHOOK_EVENTS = new Set([
  'payment.authorized',
  'payment.captured',
  'order.paid',
  'payment.failed',
  'refund.created',
  'refund.processed',
  'refund.failed',
]);

function extractSanitizedWebhookDetails(parsedPayload) {
  const eventType = typeof parsedPayload?.event === 'string' ? parsedPayload.event.trim().slice(0, 64) : '';
  const payloadObj = parsedPayload?.payload || {};
  const paymentEntity = payloadObj?.payment?.entity || null;
  const orderEntity = payloadObj?.order?.entity || null;
  const refundEntity = payloadObj?.refund?.entity || null;

  const rzpOrderId =
    paymentEntity?.order_id ||
    orderEntity?.id ||
    null;
  const rzpPaymentId =
    paymentEntity?.id ||
    refundEntity?.payment_id ||
    null;
  const rzpRefundId = refundEntity?.id || null;

  const sanitizedSummary = {
    eventType,
    accountId: typeof parsedPayload?.account_id === 'string' ? parsedPayload.account_id.slice(0, 64) : null,
    rzpOrderId: rzpOrderId ? String(rzpOrderId).slice(0, 128) : null,
    rzpPaymentId: rzpPaymentId ? String(rzpPaymentId).slice(0, 128) : null,
    rzpRefundId: rzpRefundId ? String(rzpRefundId).slice(0, 128) : null,
    amountPaise:
      Number.isInteger(paymentEntity?.amount)
        ? paymentEntity.amount
        : Number.isInteger(orderEntity?.amount)
          ? orderEntity.amount
          : Number.isInteger(refundEntity?.amount)
            ? refundEntity.amount
            : null,
    currency:
      typeof paymentEntity?.currency === 'string'
        ? paymentEntity.currency
        : typeof orderEntity?.currency === 'string'
          ? orderEntity.currency
          : null,
    paymentStatus: typeof paymentEntity?.status === 'string' ? paymentEntity.status : null,
    captured: typeof paymentEntity?.captured === 'boolean' ? paymentEntity.captured : null,
    method: typeof paymentEntity?.method === 'string' ? paymentEntity.method.slice(0, 64) : null,
    refundStatus: typeof refundEntity?.status === 'string' ? refundEntity.status : null,
    errorCode: typeof paymentEntity?.error_code === 'string' ? paymentEntity.error_code.slice(0, 128) : null,
    createdAtUnix: Number.isInteger(parsedPayload?.created_at) ? parsedPayload.created_at : null,
  };

  return {
    eventType,
    rzpOrderId: sanitizedSummary.rzpOrderId,
    rzpPaymentId: sanitizedSummary.rzpPaymentId,
    rzpRefundId: sanitizedSummary.rzpRefundId,
    paymentEntity,
    orderEntity,
    refundEntity,
    sanitizedSummary,
  };
}

async function resolveOrderForWebhook({ rzpOrderId, rzpPaymentId, orderEntity = null }) {
  if (rzpOrderId) {
    const byOrderId = await Order.findOne({ where: { rzpOrderId } });
    if (byOrderId) return byOrderId;
  }
  if (rzpPaymentId) {
    const attempt = await PaymentAttempt.findOne({
      where: { rzpPaymentId },
      attributes: ['id', 'orderId'],
    });
    if (attempt) {
      return Order.findByPk(attempt.orderId);
    }
  }
  if (orderEntity?.receipt) {
    const byReceipt = await Order.findOne({
      where: { providerReceipt: String(orderEntity.receipt).trim() },
    });
    if (byReceipt) return byReceipt;
  }
  if (rzpOrderId) {
    const hasUnlinkedCandidates = await Order.count({
      where: {
        rzpOrderId: null,
        providerReceipt: { [Op.ne]: null },
        paymentState: {
          [Op.in]: [
            PAYMENT_STATES.INITIATED,
            PAYMENT_STATES.PROVIDER_ORDER_UNCERTAIN,
            PAYMENT_STATES.EXPIRED,
          ],
        },
      },
    });
    if (hasUnlinkedCandidates > 0) {
      try {
        const fetchedOrder = await paymentService.fetchRzpOrder(rzpOrderId);
        if (fetchedOrder?.receipt) {
          const matched = await Order.findOne({
            where: { providerReceipt: String(fetchedOrder.receipt).trim() },
          });
          if (matched) return matched;
        }
      } catch {
        // Ignore provider lookup errors during fallback resolution
      }
    }
  }
  return null;
}

async function waitForConcurrentWebhookProcessing(webhookEventId, maxWaitMs = 1500) {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
    const current = await WebhookEvent.findByPk(webhookEventId);
    if (!current) return null;
    if (
      current.status === WEBHOOK_EVENT_STATUSES.PROCESSED ||
      current.status === WEBHOOK_EVENT_STATUSES.IGNORED ||
      current.status === WEBHOOK_EVENT_STATUSES.FAILED
    ) {
      return current;
    }
  }
  return WebhookEvent.findByPk(webhookEventId);
}

async function executeWebhookBusinessLogic(details, parsedPayload) {
  const { eventType, rzpOrderId, rzpPaymentId, paymentEntity, orderEntity, refundEntity } = details;

  if (!SUPPORTED_WEBHOOK_EVENTS.has(eventType)) {
    return { status: WEBHOOK_EVENT_STATUSES.IGNORED, note: `Unsupported event type: ${eventType}` };
  }

  const order = await resolveOrderForWebhook({ rzpOrderId, rzpPaymentId, orderEntity });
  if (!order) {
    return { status: WEBHOOK_EVENT_STATUSES.IGNORED, note: 'No matching local checkout order.' };
  }

  if (order.paymentEnvironment && order.paymentEnvironment !== PAYMENT_ENVIRONMENTS.TEST) {
    return {
      status: WEBHOOK_EVENT_STATUSES.IGNORED,
      orderId: order.id,
      note: 'Order payment environment mismatch.',
    };
  }

  if (eventType === 'payment.authorized') {
    if (!paymentEntity || !paymentEntity.id) {
      return { status: WEBHOOK_EVENT_STATUSES.IGNORED, orderId: order.id, note: 'Missing payment entity.' };
    }
    if (paymentEntity.captured === true || paymentEntity.status === 'captured') {
      const fin = await paymentFinalizationService.recordAndFinalizeCapturedPayment({
        orderId: order.id,
        paymentEntity,
        signatureVerified: false,
        source: PAYMENT_ATTEMPT_SOURCES.WEBHOOK,
      });
      return { status: WEBHOOK_EVENT_STATUSES.PROCESSED, orderId: order.id, outcome: fin.outcome };
    }
    await paymentFinalizationService.recordAuthorizedPayment({
      orderId: order.id,
      paymentEntity,
      signatureVerified: false,
      source: PAYMENT_ATTEMPT_SOURCES.WEBHOOK,
    });
    return { status: WEBHOOK_EVENT_STATUSES.PROCESSED, orderId: order.id, outcome: 'AUTHORIZED' };
  }

  if (eventType === 'payment.captured' || eventType === 'order.paid') {
    if (!paymentEntity || !paymentEntity.id) {
      return { status: WEBHOOK_EVENT_STATUSES.IGNORED, orderId: order.id, note: 'Missing payment entity.' };
    }
    if (eventType === 'order.paid' && orderEntity?.id && paymentEntity.order_id && orderEntity.id !== paymentEntity.order_id) {
      throw new AppError(400, 'Webhook order.paid payload order_id mismatch.');
    }
    if (paymentEntity.status !== 'captured' || paymentEntity.captured !== true) {
      if (paymentEntity.status === 'authorized' && !paymentEntity.captured) {
        await paymentFinalizationService.recordAuthorizedPayment({
          orderId: order.id,
          paymentEntity,
          signatureVerified: false,
          source: PAYMENT_ATTEMPT_SOURCES.WEBHOOK,
        });
        return { status: WEBHOOK_EVENT_STATUSES.PROCESSED, orderId: order.id, outcome: 'AUTHORIZED_NOT_CAPTURED' };
      }
      return {
        status: WEBHOOK_EVENT_STATUSES.IGNORED,
        orderId: order.id,
        note: `Payment entity status "${paymentEntity.status}" is not captured.`,
      };
    }

    const fin = await paymentFinalizationService.recordAndFinalizeCapturedPayment({
      orderId: order.id,
      paymentEntity,
      signatureVerified: false,
      source: PAYMENT_ATTEMPT_SOURCES.WEBHOOK,
    });
    return { status: WEBHOOK_EVENT_STATUSES.PROCESSED, orderId: order.id, outcome: fin.outcome };
  }

  if (eventType === 'payment.failed') {
    if (!paymentEntity || !paymentEntity.id) {
      return { status: WEBHOOK_EVENT_STATUSES.IGNORED, orderId: order.id, note: 'Missing payment entity.' };
    }
    await paymentFinalizationService.recordFailedPayment({
      orderId: order.id,
      paymentEntity,
      source: PAYMENT_ATTEMPT_SOURCES.WEBHOOK,
    });
    return { status: WEBHOOK_EVENT_STATUSES.PROCESSED, orderId: order.id, outcome: 'FAILED_RECORDED' };
  }

  if (
    eventType === 'refund.created' ||
    eventType === 'refund.processed' ||
    eventType === 'refund.failed'
  ) {
    const res = await paymentFinalizationService.recordExternalRefund({
      paymentEntity,
      refundEntity,
      rzpPaymentId,
      isProcessed: eventType === 'refund.processed',
      isFailed: eventType === 'refund.failed',
      source: 'WEBHOOK',
    });
    return {
      status: res.recorded ? WEBHOOK_EVENT_STATUSES.PROCESSED : WEBHOOK_EVENT_STATUSES.IGNORED,
      orderId: res.order?.id || order.id,
      outcome: eventType,
    };
  }

  return { status: WEBHOOK_EVENT_STATUSES.IGNORED, orderId: order.id };
}

/**
 * Verifies raw-body signature, persists/deduplicates WebhookEvent, and processes
 * payment/order/refund lifecycle transitions safely across duplicate or out-of-order deliveries.
 */
async function processRazorpayWebhook({
  rawBodyBuffer,
  signature,
  providerEventId = null,
  businessHandler = executeWebhookBusinessLogic,
}) {
  if (!Buffer.isBuffer(rawBodyBuffer) || rawBodyBuffer.length === 0) {
    throw new AppError(400, 'Webhook payload must be non-empty raw JSON.');
  }

  paymentService.assertRazorpayTestModeConfig({ requireWebhookSecret: true });

  const isSigValid = paymentService.verifyWebhookSignature({
    rawBodyBuffer,
    signature,
  });
  if (!isSigValid) {
    throw new AppError(401, 'Invalid Razorpay webhook signature.');
  }

  let parsedPayload;
  try {
    parsedPayload = JSON.parse(rawBodyBuffer.toString('utf8'));
  } catch {
    throw new AppError(400, 'Malformed JSON webhook body.');
  }

  if (!isPlainObject(parsedPayload) || typeof parsedPayload.event !== 'string' || !isPlainObject(parsedPayload.payload)) {
    throw new AppError(400, 'Invalid Razorpay webhook envelope structure.');
  }

  const normalizedEventId =
    typeof providerEventId === 'string' && providerEventId.trim()
      ? providerEventId.trim().slice(0, 255)
      : null;

  const payloadHash = crypto.createHash('sha256').update(rawBodyBuffer).digest('hex');
  const details = extractSanitizedWebhookDetails(parsedPayload);

  if (!details.eventType) {
    throw new AppError(400, 'Webhook event name is required.');
  }

  // Persist / claim durable WebhookEvent record
  const claim = await sequelize.transaction(async (transaction) => {
    const dbNow = await getDatabaseNow(transaction);

    if (normalizedEventId) {
      const candidateId = crypto.randomUUID();
      await sequelize.query(
        `INSERT INTO "public"."webhook_events" (
           "id", "provider", "providerEventId", "eventType", "payloadHash",
           "rzpOrderId", "rzpPaymentId", "rzpRefundId", "status", "attempts",
           "sanitizedSummary", "receivedAt", "createdAt", "updatedAt"
         )
         VALUES (
           :id, 'RAZORPAY', :providerEventId, :eventType, :payloadHash,
           :rzpOrderId, :rzpPaymentId, :rzpRefundId, 'RECEIVED', 0,
           :sanitizedSummary::jsonb, :receivedAt, :receivedAt, :receivedAt
         )
         ON CONFLICT ("provider", "providerEventId") WHERE "providerEventId" IS NOT NULL DO NOTHING;`,
        {
          replacements: {
            id: candidateId,
            providerEventId: normalizedEventId,
            eventType: details.eventType,
            payloadHash,
            rzpOrderId: details.rzpOrderId,
            rzpPaymentId: details.rzpPaymentId,
            rzpRefundId: details.rzpRefundId,
            sanitizedSummary: JSON.stringify(details.sanitizedSummary),
            receivedAt: dbNow,
          },
          transaction,
        }
      );

      const eventRow = await WebhookEvent.findOne({
        where: { provider: 'RAZORPAY', providerEventId: normalizedEventId },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      if (
        eventRow.status === WEBHOOK_EVENT_STATUSES.PROCESSED ||
        eventRow.status === WEBHOOK_EVENT_STATUSES.IGNORED
      ) {
        return { mode: 'DEDUPLICATED', eventRow };
      }

      if (eventRow.status === WEBHOOK_EVENT_STATUSES.PROCESSING) {
        return { mode: 'CONCURRENT_PROCESSING', eventRow };
      }

      // RECEIVED or FAILED (retryable!)
      eventRow.status = WEBHOOK_EVENT_STATUSES.PROCESSING;
      eventRow.attempts = Number(eventRow.attempts || 0) + 1;
      await eventRow.save({ transaction });
      return { mode: 'PROCESS', eventRow };
    }

    const createdRow = await WebhookEvent.create(
      {
        provider: 'RAZORPAY',
        providerEventId: null,
        eventType: details.eventType,
        payloadHash,
        rzpOrderId: details.rzpOrderId,
        rzpPaymentId: details.rzpPaymentId,
        rzpRefundId: details.rzpRefundId,
        status: WEBHOOK_EVENT_STATUSES.PROCESSING,
        attempts: 1,
        sanitizedSummary: details.sanitizedSummary,
        receivedAt: dbNow,
      },
      { transaction }
    );
    return { mode: 'PROCESS', eventRow: createdRow };
  });

  if (claim.mode === 'DEDUPLICATED') {
    return {
      httpStatus: 200,
      body: {
        received: true,
        deduplicated: true,
        webhookEventId: claim.eventRow.id,
        status: claim.eventRow.status,
      },
    };
  }

  if (claim.mode === 'CONCURRENT_PROCESSING') {
    const awaited = await waitForConcurrentWebhookProcessing(claim.eventRow.id);
    if (
      awaited &&
      (awaited.status === WEBHOOK_EVENT_STATUSES.PROCESSED ||
        awaited.status === WEBHOOK_EVENT_STATUSES.IGNORED)
    ) {
      return {
        httpStatus: 200,
        body: {
          received: true,
          deduplicated: true,
          webhookEventId: awaited.id,
          status: awaited.status,
        },
      };
    }
    throw new AppError(503, 'Webhook event is currently being processed. Please retry shortly.');
  }

  const eventRow = claim.eventRow;
  try {
    const result = await businessHandler(details, parsedPayload, eventRow);

    await sequelize.transaction(async (transaction) => {
      const dbNow = await getDatabaseNow(transaction);
      const locked = await WebhookEvent.findByPk(eventRow.id, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (locked) {
        locked.status = result.status || WEBHOOK_EVENT_STATUSES.PROCESSED;
        if (result.orderId) locked.orderId = result.orderId;
        locked.lastError = result.note ? String(result.note).slice(0, 500) : null;
        locked.processedAt = dbNow;
        await locked.save({ transaction });
      }
    });

    return {
      httpStatus: 200,
      body: {
        received: true,
        deduplicated: false,
        webhookEventId: eventRow.id,
        status: result.status || WEBHOOK_EVENT_STATUSES.PROCESSED,
        outcome: result.outcome || null,
      },
    };
  } catch (procErr) {
    const sanitizedError = paymentService.sanitizePaymentProviderError(procErr);
    await WebhookEvent.update(
      {
        status: WEBHOOK_EVENT_STATUSES.FAILED,
        lastError: sanitizedError,
      },
      { where: { id: eventRow.id } }
    ).catch(() => {});

    throw procErr;
  }
}

module.exports = {
  SUPPORTED_WEBHOOK_EVENTS,
  extractSanitizedWebhookDetails,
  processRazorpayWebhook,
  executeWebhookBusinessLogic,
};
