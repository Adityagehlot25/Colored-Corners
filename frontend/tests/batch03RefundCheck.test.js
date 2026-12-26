import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { classifyCustomerOrderHistoryPresentation } from '../src/utils/cartHelpers.js';

describe('Batch 03 Checkpoint 2 Frontend: Honest Refund & Duplicate Payment Presentation', () => {
  it('distinguishes pending-only, failed-only, partial, ambiguous legacy, and duplicate-payment refunds cleanly', () => {
    // Pending-only refund must NOT claim refund completed
    const pending = classifyCustomerOrderHistoryPresentation({
      status: 'CANCELLED',
      paymentState: 'MANUAL_RESOLUTION_REQUIRED',
      paymentEnvironment: 'TEST',
      manualResolution: {
        required: true,
        status: 'REFUND_INITIATED_EXTERNAL',
        refundedAmountPaise: 0,
        pendingRefundPaise: 30000,
        hasPendingRefund: true,
        hasFailedRefund: false,
      },
    });
    assert.equal(pending.badgeLabel, 'Refund Pending Confirmation');
    assert.match(pending.summaryNotice, /pending confirmation/i);
    assert.match(pending.summaryNotice, /not been verified as completed/i);
    assert.doesNotMatch(pending.summaryNotice, /days/i);

    // Failed-only refund stays clear
    const failed = classifyCustomerOrderHistoryPresentation({
      status: 'CANCELLED',
      paymentState: 'MANUAL_RESOLUTION_REQUIRED',
      paymentEnvironment: 'TEST',
      manualResolution: {
        required: true,
        status: 'OPEN',
        refundedAmountPaise: 0,
        failedRefundPaise: 30000,
        hasPendingRefund: false,
        hasFailedRefund: true,
      },
    });
    assert.match(failed.summaryNotice, /failed/i);

    // Ambiguous legacy refund (externalRefundId only, zero verified amount)
    const ambig = classifyCustomerOrderHistoryPresentation({
      status: 'CANCELLED',
      paymentState: 'MANUAL_RESOLUTION_REQUIRED',
      paymentEnvironment: 'TEST',
      manualResolution: {
        required: true,
        status: 'REFUND_INITIATED_EXTERNAL',
        refundedAmountPaise: 0,
        hasAmbiguousLegacyRefund: true,
      },
    });
    assert.match(ambig.summaryNotice, /without a verified refunded amount/i);

    // Duplicate secondary payment refunded on a legitimately FINALIZED order
    const dup = classifyCustomerOrderHistoryPresentation({
      status: 'SHIPPED',
      paymentState: 'FINALIZED',
      paymentEnvironment: 'TEST',
      manualResolution: {
        required: false,
        status: 'EXTERNALLY_REFUNDED',
        isDuplicatePayment: true,
        primaryOrderAffected: false,
        duplicateRefundVerified: true,
        externalRefundVerified: false,
      },
    });
    assert.equal(dup.badgeLabel, 'Shipped');
    assert.equal(dup.showProgression, true);
    assert.match(dup.summaryNotice, /duplicate payment was refunded externally/i);
    assert.match(dup.summaryNotice, /unaffected/i);
  });
});
