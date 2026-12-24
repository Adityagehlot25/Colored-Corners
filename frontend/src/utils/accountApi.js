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
    return { kind: 'canceled', status: null, code: null, message: '' };
  }

  const status = err?.response?.status ?? null;
  const code = err?.response?.data?.code ?? null;
  const serverMessage = err?.response?.data?.message || err?.response?.data?.msg;

  if (status === 401) {
    return {
      kind: 'unauthenticated',
      status,
      code,
      message: serverMessage || 'Your session has expired or is no longer valid. Please sign in again.',
    };
  }

  if (status === 403) {
    return {
      kind: 'forbidden',
      status,
      code,
      message: serverMessage || 'This action is not permitted for your account right now.',
    };
  }

  if (status === 429) {
    return {
      kind: 'rate_limited',
      status,
      code,
      message: serverMessage || 'Too many attempts. Please wait a few minutes and try again.',
    };
  }

  if (status === 400 || status === 422) {
    return {
      kind: 'validation',
      status,
      code,
      message: serverMessage || fallbackMessage,
    };
  }

  if (!err?.response || err?.code === 'ECONNABORTED' || err?.code === 'ETIMEDOUT') {
    return {
      kind: 'network',
      status,
      code,
      message: 'Unable to reach the server. Please check your internet connection and try again.',
    };
  }

  return {
    kind: 'server',
    status,
    code,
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

export async function updateAuthenticatedUserProfile({ token, payload, signal } = {}) {
  const res = await axios.patch(`${BACKEND_URL}/auth/me`, payload, {
    headers: buildAuthHeaders(token),
    signal,
    timeout: 15000,
  });

  const user = res?.data?.user;
  if (!user || typeof user !== 'object' || !user.id || !user.email) {
    throw new Error('Unexpected account update response received from the server.');
  }
  return user;
}

export async function changeAuthenticatedUserPassword({
  token,
  currentPassword,
  newPassword,
  signal,
} = {}) {
  const res = await axios.post(
    `${BACKEND_URL}/auth/change-password`,
    { currentPassword, newPassword },
    {
      headers: buildAuthHeaders(token),
      signal,
      timeout: 15000,
    }
  );
  return res?.data || { message: 'Password updated successfully.' };
}
