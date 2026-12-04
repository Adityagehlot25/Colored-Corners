const { parseBooleanFlag } = require('../config/featureFlags');
const { reconcileExpiredAndPendingCheckouts } = require('../services/reconciliationService');

const DEFAULT_RECONCILE_INTERVAL_MS = 60_000;
let intervalHandle = null;
let isTickRunning = false;

function getReconcileIntervalMs() {
  const parsed = Number(process.env.CHECKOUT_RECONCILE_INTERVAL_MS);
  if (Number.isFinite(parsed) && parsed >= 5_000 && parsed <= 3_600_000) {
    return Math.round(parsed);
  }
  return DEFAULT_RECONCILE_INTERVAL_MS;
}

function isWorkerEnabled() {
  if (process.env.NODE_ENV === 'test') return false;
  if (process.env.CHECKOUT_RECONCILE_WORKER_ENABLED !== undefined) {
    return parseBooleanFlag(process.env.CHECKOUT_RECONCILE_WORKER_ENABLED, true);
  }
  return true;
}

async function runReconciliationTick() {
  if (isTickRunning) return null;
  isTickRunning = true;
  try {
    const summary = await reconcileExpiredAndPendingCheckouts({ limit: 25 });
    if (
      summary &&
      !summary.skippedLockContention &&
      (summary.finalized > 0 || summary.expired > 0 || summary.manualResolution > 0)
    ) {
      console.log(
        `[OrderReconcile] scanned=${summary.scanned} finalized=${summary.finalized} expired=${summary.expired} manual=${summary.manualResolution} providerErrors=${summary.providerErrors}`
      );
    }
    return summary;
  } catch (err) {
    console.warn('[OrderReconcile] tick skipped/failed:', err?.message || 'Unknown error');
    return null;
  } finally {
    isTickRunning = false;
  }
}

function startReconciliationWorker() {
  if (intervalHandle || !isWorkerEnabled()) {
    return null;
  }
  const intervalMs = getReconcileIntervalMs();
  intervalHandle = setInterval(() => {
    void runReconciliationTick();
  }, intervalMs);

  if (typeof intervalHandle.unref === 'function') {
    intervalHandle.unref();
  }
  return intervalHandle;
}

function stopReconciliationWorker() {
  if (intervalHandle) {
    clearInterval(intervalHandle);
    intervalHandle = null;
  }
}

module.exports = {
  startReconciliationWorker,
  stopReconciliationWorker,
  runReconciliationTick,
};
