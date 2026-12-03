function createBoundedSemaphore({
  getMaxConcurrent,
  getMaxQueue,
  getQueueTimeoutMs,
}) {
  let active = 0;
  const queue = [];

  function createPermit() {
    let released = false;
    return {
      release() {
        if (released) return;
        released = true;
        active = Math.max(0, active - 1);
        wakeNext();
      },
    };
  }

  function wakeNext() {
    const maxConcurrent = Math.max(1, Number(getMaxConcurrent()) || 1);
    while (active < maxConcurrent && queue.length > 0) {
      const entry = queue.shift();
      if (entry.settled) {
        continue;
      }
      entry.settled = true;
      if (entry.timer) clearTimeout(entry.timer);
      if (entry.cleanupAbort) entry.cleanupAbort();
      active += 1;
      entry.resolve(createPermit());
    }
  }

  function acquire({ signal } = {}) {
    if (signal?.aborted) {
      const err = new Error('Upload request was cancelled.');
      err.status = 499;
      err.isAppError = true;
      return Promise.reject(err);
    }

    const maxConcurrent = Math.max(1, Number(getMaxConcurrent()) || 1);
    const maxQueue = Math.max(0, Number(getMaxQueue()) || 0);
    const timeoutMs = Math.max(100, Number(getQueueTimeoutMs()) || 10_000);

    if (active < maxConcurrent && queue.length === 0) {
      active += 1;
      return Promise.resolve(createPermit());
    }

    if (queue.length >= maxQueue) {
      const err = new Error('Image upload processor is busy. Please wait a moment and try again.');
      err.status = 429;
      err.isAppError = true;
      return Promise.reject(err);
    }

    return new Promise((resolve, reject) => {
      const entry = {
        settled: false,
        timer: null,
        cleanupAbort: null,
        resolve,
        reject,
      };

      const cancelEntry = (status, message) => {
        if (entry.settled) return;
        entry.settled = true;
        if (entry.timer) clearTimeout(entry.timer);
        if (entry.cleanupAbort) entry.cleanupAbort();
        const idx = queue.indexOf(entry);
        if (idx !== -1) {
          queue.splice(idx, 1);
        }
        const err = new Error(message);
        err.status = status;
        err.isAppError = true;
        reject(err);
      };

      entry.timer = setTimeout(() => {
        cancelEntry(503, 'Image upload queue timed out. Please retry.');
      }, timeoutMs);

      if (signal && typeof signal.addEventListener === 'function') {
        const onAbort = () => cancelEntry(499, 'Upload request was cancelled by the client.');
        signal.addEventListener('abort', onAbort, { once: true });
        entry.cleanupAbort = () => signal.removeEventListener('abort', onAbort);
      }

      queue.push(entry);
    });
  }

  function getStats() {
    return {
      active,
      queued: queue.length,
    };
  }

  return {
    acquire,
    getStats,
  };
}

module.exports = {
  createBoundedSemaphore,
};
