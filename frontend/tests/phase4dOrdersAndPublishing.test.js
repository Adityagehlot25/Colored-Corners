import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  EDITOR_MODES,
  validateEditorForm,
  buildUpdateProductPayload,
} from '../src/utils/productEditor.js';
import {
  getVariantDisplayMetrics,
  buildLegacyUpdatePayload,
} from '../src/utils/sellerInventory.js';
import {
  formatOrderItemDisplayFrontend,
  classifyCustomerOrderHistoryPresentation,
} from '../src/utils/cartHelpers.js';

describe('Phase 4D Frontend Helpers: Publishing Validation, Inventory Labels & Customer Order History', () => {
  it('enforces description, image, and positive available stock when publishing in productEditor', () => {
    const baseState = {
      name: 'Terracotta Bedspread',
      category: 'Beddings',
      desc: '',
      mode: EDITOR_MODES.SIMPLE,
      simple: { id: 'v1', existingSku: 'BD-TER-1', skuInput: 'BD-TER-1', price: '1299.00', stock: '5', isActive: true },
      configurableRows: [],
      galleryItems: [],
      legacyUrls: [],
      legacyGalleryAction: 'keep',
      confirmLegacyReplace: false,
      confirmVariantRemovals: false,
      details: { material: '', dimensions: '', care: '', origin: '' },
      initialFacetKeys: [],
    };

    // Draft save allows empty desc & no images
    const draftValidation = validateEditorForm({ isEditMode: true, state: baseState, intent: 'save' });
    assert.equal(draftValidation.ok, true);

    // Publish blocks empty description, missing photo, and zero stock
    const pubMissing = validateEditorForm({ isEditMode: true, state: baseState, intent: 'publish' });
    assert.equal(pubMissing.ok, false);
    assert.match(pubMissing.fieldErrors.desc, /description/i);
    assert.match(pubMissing.fieldErrors.gallery, /photograph|image/i);

    const zeroStockPublish = validateEditorForm({
      isEditMode: true,
      intent: 'publish',
      state: {
        ...baseState,
        desc: 'Hand-spun organic cotton.',
        galleryItems: [{ localKey: 'img1', assetId: '00000000-0000-4000-8000-000000000001', status: 'attached' }],
        simple: { ...baseState.simple, stock: '0' },
      },
    });
    assert.equal(zeroStockPublish.ok, false);
    assert.match(zeroStockPublish.fieldErrors.simpleStock, /positive available stock/i);

    // Valid published state passes; buildUpdateProductPayload sends status: 'ACTIVE' only for publish
    const readyState = {
      ...baseState,
      desc: 'Hand-spun organic cotton.',
      galleryItems: [{ localKey: 'img1', assetId: '00000000-0000-4000-8000-000000000001', status: 'attached' }],
    };
    const pubValid = validateEditorForm({ isEditMode: true, state: readyState, intent: 'publish' });
    assert.equal(pubValid.ok, true);

    const payload = buildUpdateProductPayload({
      state: readyState,
      initialProduct: {
        id: 'p1',
        updatedAt: '2026-12-05T10:00:00.000Z',
        inventoryMode: 'VARIANT',
        imageMode: 'MANAGED',
        variants: [{ id: 'v1', sku: 'BD-TER-1', attributes: { default: true }, price: '1299.00', stock: 5, isActive: true }],
        images: [{ id: '00000000-0000-4000-8000-000000000001' }],
        facets: {},
      },
      targetStatus: 'ACTIVE',
    });
    assert.equal(payload.status, 'ACTIVE');
  });

  it('derives physical/reserved/available stock metrics and preserves auto status in LegacyEditModal payloads', () => {
    const metrics = getVariantDisplayMetrics({
      inventoryMode: 'VARIANT',
      pStock: 8,
      physicalStock: 8,
      reservedStock: 3,
      availableStock: 5,
      variants: [{ id: 'v1', price: '599.00', stock: 8, reservedStock: 3, availableStock: 5, isActive: true }],
    });
    assert.equal(metrics.physicalStock, 8);
    assert.equal(metrics.reservedStock, 3);
    assert.equal(metrics.availableStock, 5);

    const unchangedStatusPayload = buildLegacyUpdatePayload(
      {
        name: 'Legacy Vase',
        sku: 'TW-VASE-1',
        desc: 'Desc',
        category: 'Tableware',
        price: '500.00',
        pStock: 4,
        status: 'OUT_OF_STOCK',
        isPre: false,
        imageMode: 'LEGACY',
        imgs: ['https://cdn.example.com/vase.jpg'],
        facets: {},
      },
      {
        name: 'Legacy Vase',
        sku: 'TW-VASE-1',
        price: '500.00',
        pStock: '4',
        category: 'Tableware',
        status: 'OUT_OF_STOCK',
        imgs: 'https://cdn.example.com/vase.jpg',
        isPre: false,
      }
    );
    assert.equal('status' in unchangedStatusPayload, false);
  });

  it('formats customer order items & progression states accurately without fabricating refunds or legacy data', () => {
    const itemDisplay = formatOrderItemDisplayFrontend({
      quantity: 2,
      priceAtPurchase: '450.00',
      display: {
        name: 'Snapshot Cushion',
        attributes: { color: 'Sage', size: '16x16' },
        sku: 'CC-SG-16',
        unitPricePaise: 45000,
        lineSubtotalPaise: 90000,
      },
    });
    assert.equal(itemDisplay.name, 'Snapshot Cushion');
    assert.equal(itemDisplay.variantLabel, 'Colour: Sage · Size: 16x16');
    assert.equal(itemDisplay.lineSubtotalPaise, 90000);
    assert.match(itemDisplay.lineSubtotalFormatted, /900/);

    // Paid active order shows 4-step fulfillment bar
    const paidView = classifyCustomerOrderHistoryPresentation({
      status: 'SHIPPED',
      paymentState: 'FINALIZED',
      paymentEnvironment: 'TEST',
    });
    assert.equal(paidView.showProgression, true);
    assert.equal(paidView.activeStepIndex, 2);
    assert.equal(paidView.isTestMode, true);

    // Partial external refund preserves unresolved balance honestly
    const partialRefundView = classifyCustomerOrderHistoryPresentation({
      status: 'CANCELLED',
      paymentState: 'MANUAL_RESOLUTION_REQUIRED',
      paymentEnvironment: 'TEST',
      manualResolution: {
        status: 'PARTIALLY_REFUNDED',
        partiallyRefunded: true,
        requiredAmountPaise: 55000,
        refundedAmountPaise: 20000,
        outstandingAmountPaise: 35000,
      },
    });
    assert.equal(partialRefundView.showProgression, false);
    assert.equal(partialRefundView.badgeLabel, 'Partial Refund Recorded');
    assert.match(partialRefundView.summaryNotice, /200/);
    assert.match(partialRefundView.summaryNotice, /350/);

    // Cancelled order without refund resolution does NOT claim refund
    const unrefundedCancel = classifyCustomerOrderHistoryPresentation({
      status: 'CANCELLED',
      paymentState: 'MANUAL_RESOLUTION_REQUIRED',
      manualResolution: {
        status: 'OPEN',
        partiallyRefunded: false,
        requiredAmountPaise: 55000,
        refundedAmountPaise: 0,
        outstandingAmountPaise: 55000,
      },
    });
    assert.equal(unrefundedCancel.badgeLabel, 'Cancelled — Refund Pending');
    assert.doesNotMatch(unrefundedCancel.summaryNotice, /Refund Verified/i);

    // Post-dispatch refund preserves historical Shipped / Delivered progress alongside financial resolution notice
    const shippedPartialRefund = classifyCustomerOrderHistoryPresentation({
      status: 'SHIPPED',
      paymentState: 'MANUAL_RESOLUTION_REQUIRED',
      paymentEnvironment: 'TEST',
      manualResolution: {
        status: 'PARTIALLY_REFUNDED',
        partiallyRefunded: true,
        requiredAmountPaise: 50000,
        refundedAmountPaise: 15000,
        outstandingAmountPaise: 35000,
      },
    });
    assert.equal(shippedPartialRefund.showProgression, true);
    assert.equal(shippedPartialRefund.activeStepIndex, 2);
    assert.equal(shippedPartialRefund.badgeLabel, 'Shipped');
    assert.match(shippedPartialRefund.summaryNotice, /150/);

    const deliveredFullRefund = classifyCustomerOrderHistoryPresentation({
      status: 'DELIVERED',
      paymentState: 'EXTERNALLY_RESOLVED',
      paymentEnvironment: 'TEST',
      manualResolution: {
        status: 'EXTERNALLY_REFUNDED',
        refundedAmountPaise: 50000,
        outstandingAmountPaise: 0,
      },
    });
    assert.equal(deliveredFullRefund.showProgression, true);
    assert.equal(deliveredFullRefund.activeStepIndex, 3);
    assert.match(deliveredFullRefund.badgeLabel, /Delivered/i);
    assert.match(deliveredFullRefund.summaryNotice, /500/);
  });
});
