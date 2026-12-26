import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { getVisibleCheckoutAddresses } from '../src/utils/addressHelpers.js';
import {
  MAX_PENDING_VERIFICATION_POLLS,
  classifySnapshotState,
  getActiveOrderActions,
  getCheckoutSurface,
  getHoldCountdownLabel,
  mergeActiveOrderUpdate,
  shouldPollPendingVerification,
} from '../src/utils/checkoutState.js';

function makeAddresses(ids) {
  return ids.map((id, idx) => ({
    id,
    labelType: idx === 0 ? 'HOME' : idx === 1 ? 'WORK' : 'OTHER',
    customLabel: idx >= 2 ? `Addr ${id}` : null,
    isDefault: idx === 0,
    version: 1,
    shippingAddress: {
      recipientName: `Person ${id}`,
      phone: '9876543210',
      flat: `${idx + 1}A`,
      building: 'Heritage Court',
      line2: '',
      pin: '400001',
      city: idx === 1 ? 'Mumbai' : 'Pune',
      state: 'Maharashtra',
      country: 'India',
    },
  }));
}

describe('Batch 02A Checkpoint 1: Checkout Address Selector Acceptance Matrix', () => {
  it('matches every collapsed/expanded visibility and hidden-count acceptance case', () => {
    // 3 saved, B selected -> A B C, no toggle
    const list3 = makeAddresses(['A', 'B', 'C']);
    const case1 = getVisibleCheckoutAddresses({
      savedAddresses: list3,
      selectedSource: 'saved',
      selectedAddressId: 'B',
      showAllSaved: false,
    });
    assert.deepEqual(
      case1.visibleSaved.map((a) => a.id),
      ['A', 'B', 'C']
    );
    assert.equal(case1.hiddenCount, 0);
    assert.equal(case1.showToggle, false);
    assert.equal(case1.isExpanded, false);

    // 4 saved, D selected -> A B D, 1 more
    const list4 = makeAddresses(['A', 'B', 'C', 'D']);
    const case2 = getVisibleCheckoutAddresses({
      savedAddresses: list4,
      selectedSource: 'saved',
      selectedAddressId: 'D',
      showAllSaved: false,
    });
    assert.deepEqual(
      case2.visibleSaved.map((a) => a.id),
      ['A', 'B', 'D']
    );
    assert.equal(case2.hiddenCount, 1);
    assert.equal(case2.showToggle, true);
    assert.equal(case2.isExpanded, false);

    // 4 saved, B selected -> A B C, 1 more
    const case3 = getVisibleCheckoutAddresses({
      savedAddresses: list4,
      selectedSource: 'saved',
      selectedAddressId: 'B',
      showAllSaved: false,
    });
    assert.deepEqual(
      case3.visibleSaved.map((a) => a.id),
      ['A', 'B', 'C']
    );
    assert.equal(case3.hiddenCount, 1);
    assert.equal(case3.showToggle, true);

    // 10 saved, J selected -> A B J, 7 more
    const list10 = makeAddresses(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J']);
    const case4 = getVisibleCheckoutAddresses({
      savedAddresses: list10,
      selectedSource: 'saved',
      selectedAddressId: 'J',
      showAllSaved: false,
    });
    assert.deepEqual(
      case4.visibleSaved.map((a) => a.id),
      ['A', 'B', 'J']
    );
    assert.equal(case4.hiddenCount, 7);
    assert.equal(case4.showToggle, true);

    // 4 saved, one-time selected -> A B C (one-time renders separately and never counts toward 3), 1 more
    const case5 = getVisibleCheckoutAddresses({
      savedAddresses: list4,
      selectedSource: 'one_time',
      selectedAddressId: null,
      showAllSaved: false,
    });
    assert.deepEqual(
      case5.visibleSaved.map((a) => a.id),
      ['A', 'B', 'C']
    );
    assert.equal(case5.hiddenCount, 1);
    assert.equal(case5.showToggle, true);
  });

  it('never mutates input list, never appends stale/deleted IDs, and keeps Show fewer when expanded', () => {
    const list4 = makeAddresses(['A', 'B', 'C', 'D']);
    const originalIds = list4.map((a) => a.id);

    // Stale/deleted selection Z must never be appended
    const deleted = getVisibleCheckoutAddresses({
      savedAddresses: list4,
      selectedSource: 'saved',
      selectedAddressId: 'Z',
      showAllSaved: false,
    });
    assert.deepEqual(
      deleted.visibleSaved.map((a) => a.id),
      ['A', 'B', 'C']
    );
    assert.equal(deleted.hiddenCount, 1);
    assert.equal(deleted.showToggle, true);

    // Expanded mode shows every saved card exactly once and keeps toggle available
    const expanded = getVisibleCheckoutAddresses({
      savedAddresses: list4,
      selectedSource: 'saved',
      selectedAddressId: 'D',
      showAllSaved: true,
    });
    assert.deepEqual(
      expanded.visibleSaved.map((a) => a.id),
      ['A', 'B', 'C', 'D']
    );
    assert.equal(expanded.hiddenCount, 0);
    assert.equal(expanded.showToggle, true);
    assert.equal(expanded.isExpanded, true);

    // Input list unchanged
    assert.deepEqual(
      list4.map((a) => a.id),
      originalIds
    );

    // Uses fresh record from list4 (version 2), not stale external object
    const updatedD = list4.map((a) => (a.id === 'D' ? { ...a, version: 2 } : a));
    const refreshed = getVisibleCheckoutAddresses({
      savedAddresses: updatedD,
      selectedSource: 'saved',
      selectedAddressId: 'D',
      showAllSaved: false,
    });
    assert.equal(refreshed.visibleSaved[2].version, 2);
  });
});

describe('Batch 02A Checkpoint 1: Pending Checkout Surface, Actions, Countdown & Polling', () => {
  it('separates active lookup checking, error, known active order, and empty basket states', () => {
    assert.equal(
      getCheckoutSurface({
        activeOrderStatus: 'checking',
        hasActiveOrder: false,
        cartLength: 0,
        isCartLoading: false,
        hasCartLoaded: true,
      }),
      'checking_active'
    );
    assert.equal(
      getCheckoutSurface({
        activeOrderStatus: 'checking',
        hasActiveOrder: false,
        cartLength: 2,
        isCartLoading: false,
        hasCartLoaded: true,
      }),
      'checking_active'
    );
    assert.equal(
      getCheckoutSurface({
        activeOrderStatus: 'error',
        hasActiveOrder: false,
        cartLength: 2,
        isCartLoading: false,
        hasCartLoaded: true,
      }),
      'active_lookup_error'
    );
    // Active order always wins even with empty, loading, or failed basket
    assert.equal(
      getCheckoutSurface({
        activeOrderStatus: 'active',
        hasActiveOrder: true,
        cartLength: 0,
        isCartLoading: true,
        hasCartLoaded: false,
        cartError: 'Service unavailable',
      }),
      'active_order'
    );
    assert.equal(
      getCheckoutSurface({
        activeOrderStatus: 'none',
        hasActiveOrder: false,
        cartLength: 0,
        isCartLoading: false,
        hasCartLoaded: false,
        cartError: null,
      }),
      'cart_loading'
    );
    assert.equal(
      getCheckoutSurface({
        activeOrderStatus: 'none',
        hasActiveOrder: false,
        cartLength: 0,
        isCartLoading: false,
        hasCartLoaded: false,
        cartError: 'Failed to load basket.',
      }),
      'cart_error'
    );
    assert.equal(
      getCheckoutSurface({
        activeOrderStatus: 'none',
        hasActiveOrder: false,
        cartLength: 0,
        isCartLoading: false,
        hasCartLoaded: true,
        cartError: null,
      }),
      'empty_basket'
    );
    assert.equal(
      getCheckoutSurface({
        activeOrderStatus: 'none',
        hasActiveOrder: false,
        cartLength: 1,
        isCartLoading: false,
        hasCartLoaded: true,
        cartError: null,
      }),
      'fresh_checkout'
    );
  });

  it('derives state-specific active order actions and never offers second payment during verification', () => {
    const awaiting = getActiveOrderActions({
      orderId: 'ord-1',
      paymentState: 'AWAITING_PAYMENT',
      rzpOrderId: 'order_123',
    });
    assert.equal(awaiting.canResumePayment, true);
    assert.equal(awaiting.canRecoverOrder, false);
    assert.equal(awaiting.isPendingVerification, false);

    const awaitingNoRzp = getActiveOrderActions({
      orderId: 'ord-1',
      paymentState: 'AWAITING_PAYMENT',
      rzpOrderId: null,
    });
    assert.equal(awaitingNoRzp.canResumePayment, false);

    const uncertain = getActiveOrderActions({
      orderId: 'ord-2',
      paymentState: 'PROVIDER_ORDER_UNCERTAIN',
    });
    assert.equal(uncertain.canResumePayment, false);
    assert.equal(uncertain.canRecoverOrder, true);

    const initiated = getActiveOrderActions({
      orderId: 'ord-3',
      paymentState: 'INITIATED',
    });
    assert.equal(initiated.canRecoverOrder, true);
    assert.equal(initiated.canResumePayment, false);

    for (const pendingState of ['AUTHORIZED', 'CAPTURED_PENDING_FINALIZATION']) {
      const pending = getActiveOrderActions({
        orderId: 'ord-4',
        paymentState: pendingState,
        rzpOrderId: 'order_456',
      });
      assert.equal(pending.isPendingVerification, true);
      assert.equal(pending.canResumePayment, false);
      assert.equal(pending.canRecoverOrder, false);
      assert.equal(pending.canRefreshStatus, true);
    }
  });

  it('reports honest countdown labels at zero without faking expiry or active refresh', () => {
    assert.equal(
      getHoldCountdownLabel({
        countdown: { expired: false, formatted: '04:12' },
        paymentState: 'AWAITING_PAYMENT',
        isSyncing: false,
      }),
      'Hold expires in 04:12'
    );

    const idleExpired = getHoldCountdownLabel({
      countdown: { expired: true, formatted: '00:00' },
      paymentState: 'AWAITING_PAYMENT',
      isSyncing: false,
    });
    assert.match(idleExpired, /Refresh Status/);
    assert.doesNotMatch(idleExpired, /refreshing/i);
    assert.doesNotMatch(idleExpired, /has expired/i);

    const syncingExpired = getHoldCountdownLabel({
      countdown: { expired: true, formatted: '00:00' },
      paymentState: 'AWAITING_PAYMENT',
      isSyncing: true,
    });
    assert.match(syncingExpired, /checking status/i);

    const pendingExpired = getHoldCountdownLabel({
      countdown: { expired: true, formatted: '00:00' },
      paymentState: 'CAPTURED_PENDING_FINALIZATION',
      isSyncing: false,
    });
    assert.match(pendingExpired, /verification pending/i);
  });

  it('preserves snapshot/keyId/items only for matching orderId and bounds verification polls', () => {
    const prev = {
      orderId: 'ord-A',
      keyId: 'rzp_test_123',
      shippingAddress: { recipientName: 'Work Person', city: 'Mumbai' },
      items: [{ id: 'item-1', quantity: 1 }],
      paymentState: 'AWAITING_PAYMENT',
    };

    const mergedSame = mergeActiveOrderUpdate(prev, {
      orderId: 'ord-A',
      paymentState: 'AUTHORIZED',
    });
    assert.equal(mergedSame.keyId, 'rzp_test_123');
    assert.deepEqual(mergedSame.shippingAddress, prev.shippingAddress);
    assert.deepEqual(mergedSame.items, prev.items);
    assert.equal(mergedSame.paymentState, 'AUTHORIZED');

    const mergedDifferent = mergeActiveOrderUpdate(prev, {
      orderId: 'ord-B',
      paymentState: 'INITIATED',
      shippingAddress: null,
    });
    assert.equal(mergedDifferent.keyId, undefined);
    assert.equal(mergedDifferent.shippingAddress, null);
    assert.equal(mergedDifferent.items, undefined);

    // Bounded verification polling
    assert.equal(MAX_PENDING_VERIFICATION_POLLS, 5);
    assert.equal(
      shouldPollPendingVerification({ orderId: 'ord-1', noticeKind: 'pending_verification', pollCount: 0 }),
      true
    );
    assert.equal(
      shouldPollPendingVerification({ orderId: 'ord-1', noticeKind: 'pending_verification', pollCount: 4 }),
      true
    );
    assert.equal(
      shouldPollPendingVerification({ orderId: 'ord-1', noticeKind: 'pending_verification', pollCount: 5 }),
      false
    );
    assert.equal(
      shouldPollPendingVerification({ orderId: 'ord-1', noticeKind: 'dismissed', pollCount: 0 }),
      false
    );

    // Snapshot classification
    assert.equal(classifySnapshotState({ shippingAddress: { city: 'Mumbai' } }), 'ready');
    assert.equal(classifySnapshotState({ shippingAddress: null, failed: true }), 'unavailable');
    assert.equal(classifySnapshotState({ shippingAddress: null, previousState: 'loading' }), 'loading');
    assert.equal(classifySnapshotState({ shippingAddress: null, previousState: 'idle' }), 'unavailable');
  });
});
