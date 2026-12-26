import axios from 'axios';

export const BACKEND_URL = import.meta.env?.VITE_BACKEND_URL || 'http://localhost:8080';

function buildAuthHeaders(token) {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export function classifySellerApiError(err, fallbackMessage = 'Request failed. Please try again.') {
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

  if (status === 404) {
    return {
      kind: 'not_found',
      status,
      message: serverMessage || 'The requested product or image resource could not be found.',
    };
  }

  if (status === 409) {
    const isStaleConflict =
      typeof serverMessage === 'string' && /modified since it was loaded/i.test(serverMessage);
    return {
      kind: isStaleConflict ? 'stale_conflict' : 'conflict',
      status,
      message: serverMessage || 'This operation conflicts with the current persisted state.',
    };
  }

  if (status === 413) {
    return {
      kind: 'payload_too_large',
      status,
      message: serverMessage || 'File exceeds the maximum allowed upload size (5 MiB).',
    };
  }

  if (status === 429) {
    return {
      kind: 'rate_limit',
      status,
      message:
        serverMessage ||
        'Upload rate or storage quota limit reached. Please wait or discard unused images before retrying.',
    };
  }

  if (status === 400 || status === 422) {
    return {
      kind: 'validation',
      status,
      message: serverMessage || fallbackMessage,
    };
  }

  if (
    !err?.response ||
    err?.code === 'ECONNABORTED' ||
    err?.code === 'ETIMEDOUT' ||
    status === 408 ||
    status >= 500 ||
    err?.response?.data?.committed === true
  ) {
    return {
      kind: 'uncertain',
      status,
      committed: Boolean(err?.response?.data?.committed),
      message:
        serverMessage ||
        'The request timed out, lost connection, or received an unconfirmed server/gateway response. Reconcile against My Products before retrying.',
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

export async function createSellerProduct({ token, payload, timeout = 30000 } = {}) {
  const res = await axios.post(`${BACKEND_URL}/products`, payload, {
    headers: buildAuthHeaders(token),
    timeout,
  });
  return res.data;
}

export async function updateProductById({ token, productId, payload, timeout = 30000 } = {}) {
  const res = await axios.put(`${BACKEND_URL}/products/${productId}`, payload, {
    headers: buildAuthHeaders(token),
    timeout,
  });
  return res.data;
}

export async function deleteProductById({ token, productId } = {}) {
  const res = await axios.delete(`${BACKEND_URL}/products/${productId}`, {
    headers: buildAuthHeaders(token),
  });
  return res.data;
}

export async function uploadSellerProductImage({
  token,
  file,
  signal,
  onUploadProgress,
  timeout = 45000,
} = {}) {
  const formData = new FormData();
  formData.append('image', file);

  const res = await axios.post(`${BACKEND_URL}/media/products/upload`, formData, {
    headers: buildAuthHeaders(token),
    signal,
    timeout,
    onUploadProgress: (evt) => {
      if (typeof onUploadProgress !== 'function') return;
      if (evt && typeof evt.total === 'number' && evt.total > 0) {
        const pct = Math.min(100, Math.max(0, Math.round((evt.loaded * 100) / evt.total)));
        onUploadProgress(pct);
      } else {
        onUploadProgress(null);
      }
    },
  });
  return res.data;
}

export async function fetchSellerProductImage({ token, imageId, signal } = {}) {
  const res = await axios.get(`${BACKEND_URL}/media/products/${imageId}`, {
    headers: buildAuthHeaders(token),
    signal,
  });
  return res.data;
}

export async function discardSellerProductImage({ token, imageId } = {}) {
  const res = await axios.delete(`${BACKEND_URL}/media/products/${imageId}`, {
    headers: buildAuthHeaders(token),
  });
  return res.data;
}

export async function fetchSellerOrders({ token, signal, scope } = {}) {
  const query = scope ? `?scope=${encodeURIComponent(scope)}` : '';
  const res = await axios.get(`${BACKEND_URL}/orders/seller${query}`, {
    headers: buildAuthHeaders(token),
    signal,
  });
  return Array.isArray(res.data) ? res.data : [];
}

export async function fetchManualPaymentResolutions({ token, signal } = {}) {
  const res = await axios.get(`${BACKEND_URL}/orders/seller/resolutions`, {
    headers: buildAuthHeaders(token),
    signal,
  });
  return Array.isArray(res.data) ? res.data : [];
}

export async function checkManualPaymentRefundStatus({
  token,
  resolutionId,
  timeout = 25000,
} = {}) {
  const res = await axios.post(
    `${BACKEND_URL}/orders/seller/resolutions/${encodeURIComponent(resolutionId)}/check-refund`,
    {},
    {
      headers: buildAuthHeaders(token),
      timeout,
    }
  );
  return res.data;
}

export async function updateSellerOrderStatus({
  token,
  orderId,
  status,
  carrier = null,
  trackingId = null,
  reason = null,
} = {}) {
  const payload = { status };
  if (typeof carrier === 'string' && carrier.trim()) payload.carrier = carrier.trim();
  if (typeof trackingId === 'string' && trackingId.trim()) payload.trackingId = trackingId.trim();
  if (typeof reason === 'string' && reason.trim()) payload.reason = reason.trim();

  const res = await axios.put(`${BACKEND_URL}/orders/${orderId}/status`, payload, {
    headers: buildAuthHeaders(token),
  });
  return res.data;
}

export async function cancelSellerOrder({ token, orderId, reason = null } = {}) {
  const payload = {};
  if (typeof reason === 'string' && reason.trim()) payload.reason = reason.trim();
  const res = await axios.post(`${BACKEND_URL}/orders/${orderId}/cancel`, payload, {
    headers: buildAuthHeaders(token),
  });
  return res.data;
}

export async function restoreCancelledOrderInventory({
  token,
  orderId,
  confirmSellable = true,
  items,
} = {}) {
  const payload = { confirmSellable: Boolean(confirmSellable) };
  if (Array.isArray(items)) {
    payload.items = items;
  }
  const res = await axios.post(`${BACKEND_URL}/orders/${orderId}/restore-inventory`, payload, {
    headers: buildAuthHeaders(token),
  });
  return res.data;
}
