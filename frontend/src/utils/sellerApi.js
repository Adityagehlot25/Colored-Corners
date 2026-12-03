import axios from 'axios';

export const BACKEND_URL = import.meta.env.VITE_BACKEND_URL || 'http://localhost:8080';

function buildAuthHeaders(token) {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export function classifySellerApiError(err, fallbackMessage = 'Request failed. Please try again.') {
  if (axios.isCancel?.(err) || err?.code === 'ERR_CANCELED' || err?.name === 'AbortError' || err?.name === 'CanceledError') {
    return { kind: 'canceled', status: null, message: '' };
  }

  const status = err?.response?.status ?? null;
  const serverMessage = err?.response?.data?.message || err?.response?.data?.msg;

  if (status === 401) {
    return {
      kind: 'unauthenticated',
      status,
      message: serverMessage || 'Your session has expired or is invalid. Please sign in again.',
    };
  }

  if (status === 403) {
    return {
      kind: 'forbidden',
      status,
      message: serverMessage || 'Internal seller approval is required to access seller operations.',
    };
  }

  if (status === 409) {
    return {
      kind: 'conflict',
      status,
      message: serverMessage || 'This operation conflicts with the current product state.',
    };
  }

  if (status === 400 || status === 404) {
    return {
      kind: 'validation',
      status,
      message: serverMessage || fallbackMessage,
    };
  }

  return {
    kind: 'server',
    status,
    message: serverMessage || fallbackMessage,
  };
}

export async function fetchSellerInventory({ token, signal } = {}) {
  const res = await axios.get(`${BACKEND_URL}/products/seller`, {
    headers: buildAuthHeaders(token),
    signal,
  });
  return Array.isArray(res.data) ? res.data : [];
}

export async function fetchSellerProductById({ token, productId, signal } = {}) {
  const res = await axios.get(`${BACKEND_URL}/products/seller/${productId}`, {
    headers: buildAuthHeaders(token),
    signal,
  });
  return res.data;
}

export async function updateProductById({ token, productId, payload } = {}) {
  const res = await axios.put(`${BACKEND_URL}/products/${productId}`, payload, {
    headers: buildAuthHeaders(token),
  });
  return res.data;
}

export async function deleteProductById({ token, productId } = {}) {
  const res = await axios.delete(`${BACKEND_URL}/products/${productId}`, {
    headers: buildAuthHeaders(token),
  });
  return res.data;
}

export async function fetchSellerOrders({ token, signal } = {}) {
  const res = await axios.get(`${BACKEND_URL}/orders/seller`, {
    headers: buildAuthHeaders(token),
    signal,
  });
  return Array.isArray(res.data) ? res.data : [];
}

export async function updateSellerOrderStatus({ token, orderId, status, carrier = null, trackingId = null } = {}) {
  const payload = { status };
  if (carrier) payload.carrier = carrier;
  if (trackingId) payload.trackingId = trackingId;

  const res = await axios.put(`${BACKEND_URL}/orders/${orderId}/status`, payload, {
    headers: buildAuthHeaders(token),
  });
  return res.data;
}
