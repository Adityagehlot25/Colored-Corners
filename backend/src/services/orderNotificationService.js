const { sequelize, User } = require('../models');
const sendEmail = require('../utils/sendEmail');

const DEFAULT_EMAIL_TIMEOUT_MS = 8000;
const DEFAULT_NONBLOCKING_WAIT_MS = 50;
const pendingDispatches = new Set();

function getEmailTimeoutMs() {
  const parsed = Number(process.env.EMAIL_SEND_TIMEOUT_MS);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_EMAIL_TIMEOUT_MS;
}

function getNonBlockingWaitMs() {
  const parsed = Number(process.env.ORDER_EMAIL_NONBLOCKING_WAIT_MS);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_NONBLOCKING_WAIT_MS;
}

async function sendEmailWithTimeout(options) {
  const timeoutMs = getEmailTimeoutMs();
  let timeoutId;
  try {
    await Promise.race([
      sendEmail(options),
      new Promise((_, reject) => {
        timeoutId = setTimeout(() => {
          const timeoutError = new Error('Order confirmation email delivery timed out.');
          timeoutError.code = 'ETIMEDOUT';
          reject(timeoutError);
        }, timeoutMs);
        if (typeof timeoutId.unref === 'function') {
          timeoutId.unref();
        }
      }),
    ]);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

/**
 * Atomically claims at-most-once confirmation email dispatch for a FINALIZED order
 * and delivers asynchronously with bounded timeouts so SMTP latency/failure never
 * blocks or rolls back payment finalization.
 */
async function dispatchOrderConfirmationEmail(orderId) {
  if (!orderId) return { claimed: false };

  let claimedRow = null;
  try {
    const [rows] = await sequelize.query(
      `UPDATE "public"."orders"
       SET "confirmationEmailSentAt" = clock_timestamp(),
           "updatedAt" = clock_timestamp()
       WHERE "id" = :orderId
         AND "paymentState" = 'FINALIZED'
         AND "status" = 'PAID'
         AND "confirmationEmailSentAt" IS NULL
       RETURNING "id", "userId", "amount", "subtotal", "shippingAmount";`,
      { replacements: { orderId } }
    );
    claimedRow = rows?.[0] || null;
  } catch (err) {
    console.error('Failed to claim order confirmation email dispatch:', err?.message || err);
    return { claimed: false, error: err?.message };
  }

  if (!claimedRow) {
    return { claimed: false };
  }

  const sendTask = (async () => {
    try {
      const user = await User.findByPk(claimedRow.userId, {
        attributes: ['id', 'email', 'firstName'],
      });
      if (!user || !user.email) {
        return;
      }

      const subtotalText = claimedRow.subtotal !== null ? `₹${claimedRow.subtotal}` : null;
      const shippingText =
        claimedRow.shippingAmount !== null ? `₹${claimedRow.shippingAmount}` : null;
      const breakdown =
        subtotalText && shippingText
          ? `\nSubtotal: ${subtotalText}\nShipping: ${shippingText}\nTotal Paid: ₹${claimedRow.amount}`
          : `\nTotal Paid: ₹${claimedRow.amount}`;

      await sendEmailWithTimeout({
        email: user.email,
        subject: 'Order Confirmed - Coloured Corners',
        message: `Thank you for your purchase, ${user.firstName || 'Customer'}!\n\nYour payment has been verified and confirmed.${breakdown}\n\nOrder ID: ${claimedRow.id}\n\nWarm regards,\nThe Coloured Corners Team`,
      });
    } catch (emailErr) {
      console.error(
        `Failed to send order confirmation email for order ${claimedRow.id}:`,
        emailErr?.code || emailErr?.message || 'Unknown error'
      );
    }
  })();

  pendingDispatches.add(sendTask);
  sendTask.finally(() => {
    pendingDispatches.delete(sendTask);
  });

  const waitMs = getNonBlockingWaitMs();
  if (waitMs > 0) {
    let waitTimer;
    try {
      await Promise.race([
        sendTask,
        new Promise((resolve) => {
          waitTimer = setTimeout(resolve, waitMs);
          if (typeof waitTimer.unref === 'function') {
            waitTimer.unref();
          }
        }),
      ]);
    } finally {
      if (waitTimer) clearTimeout(waitTimer);
    }
  }

  return { claimed: true };
}

async function flushPendingOrderNotifications() {
  if (pendingDispatches.size === 0) return;
  await Promise.allSettled(Array.from(pendingDispatches));
}

module.exports = {
  dispatchOrderConfirmationEmail,
  flushPendingOrderNotifications,
};
