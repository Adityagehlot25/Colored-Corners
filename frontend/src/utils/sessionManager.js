/**
 * Centralized helpers for the single localStorage-backed authentication session (`token`).
 *
 * This module does NOT introduce a second session store: `localStorage.getItem('token')`
 * remains the sole persisted source of truth. This module tracks an in-tab session
 * generation counter, deduplicates simultaneous 401 expiry responses, prevents stale
 * responses from affecting a newer session, and notifies mounted components immediately
 * within the same tab without reloading.
 */

export const SESSION_EXPIRED_MESSAGE = 'Your session has expired. Please sign in again.';

const PUBLIC_AUTH_PATHS = [
  '/auth/login',
  '/auth/register',
  '/auth/forgot-password',
  '/auth/reset-password',
  '/auth/verify-email',
  '/auth/resend-verification',
  '/auth/google',
];

const PROTECTED_APP_PREFIXES = [
  '/auth/me',
  '/auth/change-password',
  '/auth/update-role',
  '/addresses',
  '/orders',
  '/payments',
  '/cart',
  '/admin',
  '/products/seller',
  '/media',
];

let sessionGeneration = 0;
let lastExpiredRecord = null;
let pendingExpiredNotice = null;
let lastObservedToken = null;
let hasObservedToken = false;
const listeners = new Set();

function getStorage() {
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Ignore storage access errors in restricted contexts
  }
  return null;
}

export function readSessionToken() {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const token = storage.getItem('token');
    return token && token.length > 0 ? token : null;
  } catch {
    return null;
  }
}

export function getSessionGeneration() {
  return sessionGeneration;
}

export function captureAuthRequestContext(tokenOverride) {
  const token =
    tokenOverride !== undefined
      ? tokenOverride && tokenOverride.length > 0
        ? tokenOverride
        : null
      : readSessionToken();
  if (tokenOverride === undefined) {
    lastObservedToken = token;
    hasObservedToken = true;
  }
  return {
    token,
    generation: sessionGeneration,
    isAuthenticated: Boolean(token),
  };
}

export function isAuthContextCurrent(context) {
  if (!context || !context.token) return false;
  if (context.generation !== sessionGeneration) return false;
  return readSessionToken() === context.token;
}

export function isProtectedAppRequestUrl(requestUrl, backendBaseUrl) {
  if (typeof requestUrl !== 'string' || requestUrl.length === 0) {
    return false;
  }

  let pathname = requestUrl;
  try {
    const base =
      typeof backendBaseUrl === 'string' && backendBaseUrl.length > 0
        ? backendBaseUrl
        : 'http://localhost:8080';
    const parsedRequest = new URL(requestUrl, base);
    const parsedBase = new URL(base);
    if (parsedRequest.origin !== parsedBase.origin) {
      return false;
    }
    pathname = parsedRequest.pathname;
  } catch {
    return false;
  }

  for (const pubPath of PUBLIC_AUTH_PATHS) {
    if (pathname === pubPath || pathname.startsWith(`${pubPath}/`)) {
      return false;
    }
  }

  return PROTECTED_APP_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

function notifyListeners(event) {
  for (const listener of Array.from(listeners)) {
    try {
      listener(event);
    } catch {
      // Never allow one subscriber failure to interrupt session cleanup
    }
  }
}

export function subscribeSessionChanges(listener) {
  if (typeof listener !== 'function') {
    return () => {};
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getSessionExpiredNotice() {
  return pendingExpiredNotice;
}

export function clearSessionExpiredNotice() {
  pendingExpiredNotice = null;
}

export function setLocalSessionToken(nextToken) {
  const storage = getStorage();
  const previousToken = readSessionToken();
  const normalized = typeof nextToken === 'string' && nextToken.length > 0 ? nextToken : null;

  if (storage) {
    if (normalized) {
      storage.setItem('token', normalized);
    } else {
      storage.removeItem('token');
    }
  }

  sessionGeneration += 1;
  lastExpiredRecord = null;
  pendingExpiredNotice = null;
  lastObservedToken = normalized;
  hasObservedToken = true;

  notifyListeners({
    type: normalized ? 'changed' : 'signed_out',
    previousToken,
    token: normalized,
    generation: sessionGeneration,
    message: null,
  });

  return sessionGeneration;
}

export function clearLocalSession({ reason = 'signed_out', expectedToken = undefined } = {}) {
  const currentToken = readSessionToken();
  if (expectedToken !== undefined && currentToken !== expectedToken) {
    return false;
  }

  const storage = getStorage();
  if (storage) {
    storage.removeItem('token');
  }

  sessionGeneration += 1;
  lastObservedToken = null;
  hasObservedToken = true;
  if (reason === 'signed_out') {
    lastExpiredRecord = null;
    pendingExpiredNotice = null;
  }

  notifyListeners({
    type: reason,
    previousToken: currentToken,
    token: null,
    generation: sessionGeneration,
    message: reason === 'expired' ? pendingExpiredNotice : null,
  });

  return true;
}

/**
 * Handles a definitive 401 from a protected application request carrying a Bearer token.
 * - Ignores public/guest/third-party calls.
 * - Ignores stale responses whose token or session generation no longer matches the active session.
 * - Deduplicates simultaneous 401 responses for the same invalidated token + generation.
 * - Removes only the matching local `token` (never deletes the persisted server basket or `guestId`).
 */
export function handleProtectedUnauthorized({
  requestToken,
  requestGeneration,
  message = SESSION_EXPIRED_MESSAGE,
  isProtected = true,
} = {}) {
  if (!isProtected || !requestToken) {
    return { handled: false, alreadyExpired: false, reason: 'not_protected_or_guest' };
  }

  if (
    lastExpiredRecord &&
    lastExpiredRecord.token === requestToken &&
    (typeof requestGeneration !== 'number' || lastExpiredRecord.generation === requestGeneration)
  ) {
    return {
      handled: false,
      alreadyExpired: true,
      reason: 'deduplicated',
      message: lastExpiredRecord.message,
    };
  }

  const currentToken = readSessionToken();
  if (!currentToken || currentToken !== requestToken) {
    return { handled: false, alreadyExpired: false, reason: 'token_mismatch' };
  }

  if (typeof requestGeneration === 'number' && requestGeneration !== sessionGeneration) {
    return { handled: false, alreadyExpired: false, reason: 'stale_generation' };
  }

  const expiredGeneration = sessionGeneration;
  const finalMessage = message || SESSION_EXPIRED_MESSAGE;

  const storage = getStorage();
  if (storage) {
    storage.removeItem('token');
  }

  sessionGeneration += 1;
  lastObservedToken = null;
  hasObservedToken = true;
  lastExpiredRecord = {
    token: requestToken,
    generation: expiredGeneration,
    message: finalMessage,
  };
  pendingExpiredNotice = finalMessage;

  notifyListeners({
    type: 'expired',
    previousToken: requestToken,
    token: null,
    generation: sessionGeneration,
    message: finalMessage,
  });

  return {
    handled: true,
    alreadyExpired: false,
    reason: 'expired',
    message: finalMessage,
  };
}

export function notifyExternalTokenChange(nextToken, { dedupe = false } = {}) {
  const normalized = typeof nextToken === 'string' && nextToken.length > 0 ? nextToken : null;
  if (dedupe && hasObservedToken && lastObservedToken === normalized) {
    return sessionGeneration;
  }
  const previousToken = hasObservedToken ? lastObservedToken : null;
  lastObservedToken = normalized;
  hasObservedToken = true;
  sessionGeneration += 1;
  lastExpiredRecord = null;
  if (normalized) {
    pendingExpiredNotice = null;
  }

  notifyListeners({
    type: normalized ? 'changed' : 'signed_out',
    previousToken,
    token: normalized,
    generation: sessionGeneration,
    message: null,
  });

  return sessionGeneration;
}

/**
 * Extracts only safe error metadata for logging — never raw Axios error objects
 * containing Authorization headers or request bodies (passwords).
 */
export function getSafeErrorLogInfo(err) {
  return {
    name: err?.name || 'Error',
    status: err?.response?.status ?? null,
    code: err?.response?.data?.code || err?.code || null,
  };
}

export function resetSessionManagerForTests() {
  sessionGeneration = 0;
  lastExpiredRecord = null;
  pendingExpiredNotice = null;
  lastObservedToken = null;
  hasObservedToken = false;
  listeners.clear();
}
