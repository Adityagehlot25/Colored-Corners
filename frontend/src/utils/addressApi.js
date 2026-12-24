import axios from 'axios';
import { BACKEND_URL, classifyAccountApiError } from './accountApi.js';

function buildAuthHeaders(token) {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export function classifyAddressApiError(
  err,
  fallbackMessage = 'We could not complete your address request right now. Please try again.'
) {
  const base = classifyAccountApiError(err, fallbackMessage);
  const status = err?.response?.status ?? null;
  const code = err?.response?.data?.code ?? null;
  const serverMessage = err?.response?.data?.message || '';

  if (status === 404) {
    return {
      kind: 'not_found',
      status,
      code,
      message: serverMessage || 'This saved address could not be found.',
    };
  }

  if (status === 409) {
    return {
      kind: 'conflict',
      status,
      code,
      message: serverMessage || fallbackMessage,
      latestAddress: err?.response?.data?.address || null,
    };
  }

  return base;
}

export async function listSavedAddresses({ token, signal } = {}) {
  const res = await axios.get(`${BACKEND_URL}/addresses`, {
    headers: buildAuthHeaders(token),
    signal,
    timeout: 15000,
  });

  if (!res?.data || !Array.isArray(res.data.addresses)) {
    throw new Error('Unexpected address book response received from the server.');
  }

  return {
    addresses: res.data.addresses,
    maxAddresses: Number(res.data.maxAddresses || 10),
  };
}

export async function createSavedAddress({ token, payload, signal } = {}) {
  const res = await axios.post(`${BACKEND_URL}/addresses`, payload, {
    headers: buildAuthHeaders(token),
    signal,
    timeout: 15000,
  });
  return res?.data;
}

export async function updateSavedAddress({ token, id, payload, signal } = {}) {
  const res = await axios.patch(
    `${BACKEND_URL}/addresses/${encodeURIComponent(id)}`,
    payload,
    {
      headers: buildAuthHeaders(token),
      signal,
      timeout: 15000,
    }
  );
  return res?.data;
}

export async function setDefaultSavedAddress({ token, id, signal } = {}) {
  const res = await axios.patch(
    `${BACKEND_URL}/addresses/${encodeURIComponent(id)}/default`,
    {},
    {
      headers: buildAuthHeaders(token),
      signal,
      timeout: 15000,
    }
  );
  return res?.data;
}

export async function deleteSavedAddress({ token, id, expectedVersion, signal } = {}) {
  const query =
    Number.isSafeInteger(expectedVersion) && expectedVersion >= 1
      ? `?expectedVersion=${expectedVersion}`
      : '';
  const res = await axios.delete(
    `${BACKEND_URL}/addresses/${encodeURIComponent(id)}${query}`,
    {
      headers: buildAuthHeaders(token),
      signal,
      timeout: 15000,
    }
  );
  return res?.data;
}
