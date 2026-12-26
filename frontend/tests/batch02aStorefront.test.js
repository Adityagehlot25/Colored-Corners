import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  getCartDrawerViewState,
  getCatalogueViewState,
} from '../src/utils/storefrontState.js';

describe('Batch 02A Checkpoint 2: Basket Drawer View State', () => {
  it('distinguishes initial loading, resolved empty, and error without contradictory states', () => {
    // Initial unresolved load before first response
    const initialLoading = getCartDrawerViewState({
      items: [],
      isLoading: true,
      hasLoaded: false,
      error: null,
    });
    assert.equal(initialLoading.showLoading, true);
    assert.equal(initialLoading.showEmpty, false);
    assert.equal(initialLoading.showErrorBanner, false);
    assert.equal(initialLoading.canProceedToCheckout, false);

    // First render even if isLoading were false but never loaded
    const unloaded = getCartDrawerViewState({
      items: [],
      isLoading: false,
      hasLoaded: false,
      error: null,
    });
    assert.equal(unloaded.showEmpty, false);

    // 503/network failure on initial load: error banner with retry, NO empty message
    const failedEmpty = getCartDrawerViewState({
      items: [],
      isLoading: false,
      hasLoaded: false,
      error: 'Service temporarily unavailable.',
      isSessionExpired: false,
    });
    assert.equal(failedEmpty.showErrorBanner, true);
    assert.equal(failedEmpty.showEmpty, false);
    assert.equal(failedEmpty.showLoading, false);
    assert.equal(failedEmpty.recoveryAction, 'retry');
    assert.equal(failedEmpty.canProceedToCheckout, false);

    // Session expiry: Sign in again action, NO empty message
    const expired = getCartDrawerViewState({
      items: [],
      isLoading: false,
      hasLoaded: false,
      error: 'Your session has expired. Please sign in again.',
      isSessionExpired: true,
    });
    assert.equal(expired.showErrorBanner, true);
    assert.equal(expired.showEmpty, false);
    assert.equal(expired.recoveryAction, 'sign_in');
    assert.equal(expired.canProceedToCheckout, false);

    // Genuine successful empty response
    const resolvedEmpty = getCartDrawerViewState({
      items: [],
      isLoading: false,
      hasLoaded: true,
      error: null,
    });
    assert.equal(resolvedEmpty.showEmpty, true);
    assert.equal(resolvedEmpty.showErrorBanner, false);
    assert.equal(resolvedEmpty.showLoading, false);
    assert.equal(resolvedEmpty.recoveryAction, null);
  });

  it('marks cached items unconfirmed and blocks checkout during refresh or failed refresh', () => {
    const cachedItems = [{ id: 'line-1', qty: 1 }];

    const refreshing = getCartDrawerViewState({
      items: cachedItems,
      isLoading: true,
      hasLoaded: true,
      error: null,
    });
    assert.equal(refreshing.showItems, true);
    assert.equal(refreshing.showLoading, false);
    assert.equal(refreshing.itemsUnconfirmed, true);
    assert.equal(refreshing.canProceedToCheckout, false);

    const failedRefresh = getCartDrawerViewState({
      items: cachedItems,
      isLoading: false,
      hasLoaded: true,
      error: 'Network error',
    });
    assert.equal(failedRefresh.showItems, true);
    assert.equal(failedRefresh.showErrorBanner, true);
    assert.equal(failedRefresh.itemsUnconfirmed, true);
    assert.equal(failedRefresh.canProceedToCheckout, false);
    assert.equal(failedRefresh.recoveryAction, 'retry');

    const confirmed = getCartDrawerViewState({
      items: cachedItems,
      isLoading: false,
      hasLoaded: true,
      error: null,
    });
    assert.equal(confirmed.showItems, true);
    assert.equal(confirmed.itemsUnconfirmed, false);
    assert.equal(confirmed.canProceedToCheckout, true);
  });
});

describe('Batch 02A Checkpoint 2: Catalogue Primary Grid View State', () => {
  it('separates loading, error, genuine empty success, and populated success', () => {
    assert.deepEqual(getCatalogueViewState({ status: 'loading', items: [] }), {
      isLoading: true,
      isError: false,
      isEmpty: false,
      isSuccess: false,
    });

    assert.deepEqual(getCatalogueViewState({ status: 'error', items: [] }), {
      isLoading: false,
      isError: true,
      isEmpty: false,
      isSuccess: false,
    });

    // Even if stale items array were passed during error, isEmpty and isSuccess stay false
    assert.deepEqual(getCatalogueViewState({ status: 'error', items: [{ id: 'p1' }] }), {
      isLoading: false,
      isError: true,
      isEmpty: false,
      isSuccess: false,
    });

    assert.deepEqual(getCatalogueViewState({ status: 'success', items: [] }), {
      isLoading: false,
      isError: false,
      isEmpty: true,
      isSuccess: false,
    });

    assert.deepEqual(getCatalogueViewState({ status: 'success', items: [{ id: 'p1' }] }), {
      isLoading: false,
      isError: false,
      isEmpty: false,
      isSuccess: true,
    });
  });
});
