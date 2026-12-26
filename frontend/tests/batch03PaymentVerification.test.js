import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_PENDING_VERIFICATION_POLLS,
  classifySyncOrderOutcome,
  getActiveOrderActions,
  getHoldCountdownLabel,
  isOrderVerificationUnresolved,
  mergeActiveOrderUpdate,
  shouldPollPendingVerification,
} from '../src/utils/checkoutState.js';

describe('Batch 03 Checkpoint 1: Pending Verification Precedence & Sync Priority', () => {
  it('blocks Resume Payment and Recover Order when session tracks unresolved verification even if server state is AWAITING_PAYMENT', () => {
    const order = {
      orderId: 'ord-pending-1',
      paymentState: 'AWAITING_PAYMENT',
      rzpOrderId: 'order_test_1',
    };

    // Unsubmitted order in AWAITING_PAYMENT remains resumable
    const unpaid = getActiveOrderActions(order, { unresolvedVerificationOrderIds: new Set() });
    assert.equal(unpaid.isPendingVerification, false);
    assert.equal(unpaid.canResumePayment, true);
    assert.equal(unpaid.canRecoverOrder, false);

    // Same order after payment submission (202 AWAITING_PAYMENT, 503, or timeout) MUST NOT allow resume
    const pendingSet = new Set(['ord-pending-1']);
    const pending = getActiveOrderActions(order, { unresolvedVerificationOrderIds: pendingSet });
    assert.equal(pending.isPendingVerification, true);
    assert.equal(pending.canResumePayment, false);
    assert.equal(pending.canRecoverOrder, false);
    assert.equal(pending.canRefreshStatus, true);

    // Also blocks recovery on INITIATED / PROVIDER_ORDER_UNCERTAIN if marked unresolved
    const uncertainOrder = {
      orderId: 'ord-pending-1',
      paymentState: 'PROVIDER_ORDER_UNCERTAIN',
      rzpOrderId: null,
    };
    const uncertainPending = getActiveOrderActions(uncertainOrder, {
      unresolvedVerificationOrderIds: ['ord-pending-1'],
    });
    assert.equal(uncertainPending.isPendingVerification, true);
    assert.equal(uncertainPending.canRecoverOrder, false);
    assert.equal(uncertainPending.canResumePayment, false);

    // Different orderId is NOT blocked by another order's unresolved flag
    const otherOrder = {
      orderId: 'ord-other-2',
      paymentState: 'AWAITING_PAYMENT',
      rzpOrderId: 'order_test_2',
    };
    const otherActions = getActiveOrderActions(otherOrder, {
      unresolvedVerificationOrderIds: pendingSet,
    });
    assert.equal(isOrderVerificationUnresolved('ord-other-2', pendingSet), false);
    assert.equal(otherActions.canResumePayment, true);
    assert.equal(otherActions.isPendingVerification, false);
  });

  it('prioritizes financial exceptions over fulfillment PAID in classifySyncOrderOutcome', () => {
    // PAID + MANUAL_RESOLUTION_REQUIRED -> manual_resolution (never confirmed!)
    assert.equal(
      classifySyncOrderOutcome({
        orderId: 'ord-1',
        status: 'PAID',
        paymentState: 'MANUAL_RESOLUTION_REQUIRED',
      }),
      'manual_resolution'
    );

    // PAID + manualResolution.required: true even if paymentState lagged
    assert.equal(
      classifySyncOrderOutcome({
        orderId: 'ord-1',
        status: 'PAID',
        paymentState: 'FINALIZED',
        manualResolution: { required: true, status: 'OPEN' },
      }),
      'manual_resolution'
    );

    // PAID + EXTERNALLY_RESOLVED -> externally_resolved (never newly confirmed!)
    assert.equal(
      classifySyncOrderOutcome({
        orderId: 'ord-2',
        status: 'PAID',
        paymentState: 'EXTERNALLY_RESOLVED',
      }),
      'externally_resolved'
    );

    // Legitimate FINALIZED order (even with a resolved duplicate-payment refund) -> confirmed
    assert.equal(
      classifySyncOrderOutcome({
        orderId: 'ord-3',
        status: 'PAID',
        paymentState: 'FINALIZED',
        manualResolution: { required: false, status: 'EXTERNALLY_REFUNDED', reasonCode: 'DUPLICATE_CAPTURED_PAYMENT' },
      }),
      'confirmed'
    );

    // Legacy PAID order (paymentState null) -> confirmed
    assert.equal(
      classifySyncOrderOutcome({
        orderId: 'ord-4',
        status: 'PAID',
        paymentState: null,
      }),
      'confirmed'
    );

    // Phase 4C+ order with status PAID but non-finalized paymentState -> NOT confirmed
    assert.equal(
      classifySyncOrderOutcome({
        orderId: 'ord-5',
        status: 'PAID',
        paymentState: 'CAPTURED_PENDING_FINALIZATION',
      }),
      'pending_verification'
    );
    assert.equal(
      classifySyncOrderOutcome({
        orderId: 'ord-6',
        status: 'PAID',
        paymentState: 'AWAITING_PAYMENT',
      }),
      'active'
    );

    assert.equal(classifySyncOrderOutcome({ status: 'PENDING', paymentState: 'EXPIRED' }), 'expired');
    assert.equal(classifySyncOrderOutcome({ status: 'CANCELLED', paymentState: 'CANCELLED' }), 'cancelled');
  });

  it('merges partial 202 order updates without dropping snapshot, keyId, amounts, rzpOrderId, or items', () => {
    const prev = {
      orderId: 'ord-202',
      keyId: 'rzp_test_abc',
      rzpOrderId: 'order_rzp_202',
      currency: 'INR',
      amount: '550.00',
      amountPaise: 55000,
      subtotal: '500.00',
      subtotalPaise: 50000,
      shippingAmount: '50.00',
      shippingPaise: 5000,
      reservationExpiresAt: '2026-12-26T10:15:00.000Z',
      shippingAddress: { recipientName: 'Riya', city: 'Pune' },
      items: [{ id: 'item-1', quantity: 1 }],
      paymentState: 'AWAITING_PAYMENT',
    };

    const merged = mergeActiveOrderUpdate(prev, {
      orderId: 'ord-202',
      paymentState: 'AWAITING_PAYMENT',
      verificationPending: true,
    });

    assert.equal(merged.keyId, 'rzp_test_abc');
    assert.equal(merged.rzpOrderId, 'order_rzp_202');
    assert.equal(merged.amountPaise, 55000);
    assert.equal(merged.subtotalPaise, 50000);
    assert.equal(merged.shippingPaise, 5000);
    assert.equal(merged.reservationExpiresAt, prev.reservationExpiresAt);
    assert.deepEqual(merged.shippingAddress, prev.shippingAddress);
    assert.deepEqual(merged.items, prev.items);

    // Mismatched orderId must NOT inherit previous order's fields
    const mismatched = mergeActiveOrderUpdate(prev, {
      orderId: 'ord-999',
      paymentState: 'AWAITING_PAYMENT',
    });
    assert.equal(mismatched.keyId, undefined);
    assert.equal(mismatched.rzpOrderId, null);
    assert.equal(mismatched.amountPaise, undefined);
    assert.equal(mismatched.shippingAddress, null);
    assert.equal(mismatched.items, undefined);
  });

  it('uses unresolved verification for countdown copy and bounded polling', () => {
    const label = getHoldCountdownLabel({
      countdown: { expired: true, formatted: '00:00' },
      paymentState: 'AWAITING_PAYMENT',
      isSyncing: false,
      isPendingVerification: true,
    });
    assert.match(label, /payment verification pending/i);

    assert.equal(
      shouldPollPendingVerification({
        orderId: 'ord-202',
        noticeKind: 'dismissed',
        isVerificationUnresolved: true,
        pollCount: 0,
        maxPolls: MAX_PENDING_VERIFICATION_POLLS,
      }),
      true
    );
    assert.equal(
      shouldPollPendingVerification({
        orderId: 'ord-202',
        noticeKind: 'pending_verification',
        isVerificationUnresolved: true,
        pollCount: MAX_PENDING_VERIFICATION_POLLS,
        maxPolls: MAX_PENDING_VERIFICATION_POLLS,
      }),
      false
    );
  });
});
