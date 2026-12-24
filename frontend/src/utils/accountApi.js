import axios from 'axios';

export const BACKEND_URL = import.meta.env?.VITE_BACKEND_URL || 'http://localhost:8080';

function buildAuthHeaders(token) {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export function classifyAccountApiError(
  err,
  fallbackMessage = 'We could not load your account details right now. Please try again.'
) {
  if (
    axios.isCancel?.(err) ||
    err?.code === 'ERR_CANCELED' ||
    err?.name === 'AbortError' ||
    err?.name === 'CanceledError'
  ) {
    return { kind: 'canceled', status: null, message: '' };
  }

  const status = err?.response?.status ?? null;
  const serverMessage = err?.response?.data?.message || err?.response?.data?.msg;

  if (status === 401) {
    return {
      kind: 'unauthenticated',
      status,
      message: serverMessage || 'Your session has expired or is no longer valid. Please sign in again.',
    };
  }

  if (status === 403) {
    return {
      kind: 'forbidden',
      status,
      message: serverMessage || 'Your account does not currently have access to this page.',
    };
  }

  if (!err?.response || err?.code === 'ECONNABORTED' || err?.code === 'ETIMEDOUT') {
    return {
      kind: 'network',
      status,
      message: 'Unable to reach the server. Please check your internet connection and try again.',
    };
  }

  return {
    kind: 'server',
    status,
    message: serverMessage || fallbackMessage,
  };
}

export async function fetchAuthenticatedUser({ token, signal } = {}) {
  const res = await axios.get(`${BACKEND_URL}/auth/me`, {
    headers: buildAuthHeaders(token),
    signal,
    timeout: 15000,
  });

  const user = res?.data?.user;
  if (!user || typeof user !== 'object' || !user.id || !user.email) {
    throw new Error('Unexpected account response received from the server.');
  }
  return user;
}
