import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  MAX_SAVED_ADDRESSES,
  areShippingAddressesEqual,
  buildSaveAddressPayload,
  formatAddressLabel,
  formatFullAddressLines,
  normalizeShippingFieldsForForm,
  pickPredictedDefaultAfterDelete,
  sortSavedAddresses,
  validateAddressLabelFields,
} from '../src/utils/addressHelpers.js';
import { classifyAddressApiError } from '../src/utils/addressApi.js';
import {
  captureAuthRequestContext,
  isAuthContextCurrent,
  isProtectedAppRequestUrl,
  notifyExternalTokenChange,
  resetSessionManagerForTests,
  setLocalSessionToken,
  subscribeSessionChanges,
} from '../src/utils/sessionManager.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const deliveryFormSrc = fs.readFileSync(
  path.resolve(__dirname, '../src/components/addresses/DeliveryAddressForm.jsx'),
  'utf8'
);
const savedAddressesSrc = fs.readFileSync(
  path.resolve(__dirname, '../src/components/addresses/SavedAddressesSection.jsx'),
  'utf8'
);
const profileSrc = fs.readFileSync(path.resolve(__dirname, '../src/pages/Profile.jsx'), 'utf8');
const checkoutSrc = fs.readFileSync(path.resolve(__dirname, '../src/pages/Checkout.jsx'), 'utf8');
const checkoutSelectorSrc = fs.readFileSync(
  path.resolve(__dirname, '../src/components/addresses/CheckoutAddressSelector.jsx'),
  'utf8'
);
const orderSuccessSrc = fs.readFileSync(path.resolve(__dirname, '../src/pages/OrderSuccess.jsx'), 'utf8');
const orderFailedSrc = fs.readFileSync(path.resolve(__dirname, '../src/pages/OrderFailed.jsx'), 'utf8');

describe('Batch 02 Frontend: Saved Addresses Helpers, API Errors & Session-Switch Guards', () => {
  it('formats labels, handles blank Other fallback, separates metadata, and reuses checkout validation', () => {
    assert.equal(MAX_SAVED_ADDRESSES, 10);
    assert.equal(formatAddressLabel({ labelType: 'HOME', customLabel: null }), 'Home');
    assert.equal(formatAddressLabel({ labelType: 'WORK', customLabel: null }), 'Work');
    assert.equal(formatAddressLabel({ labelType: 'OTHER', customLabel: '   ' }), 'Other');
    assert.equal(formatAddressLabel({ labelType: 'OTHER', customLabel: 'Parents Flat' }), 'Parents Flat');

    const lines = formatFullAddressLines({
      flat: '12A',
      building: 'Lotus Court',
      line2: 'Opposite Park',
      city: 'Mumbai',
      state: 'Maharashtra',
      pin: '400050',
    });
    assert.equal(lines.streetLine, '12A, Lotus Court');
    assert.equal(lines.line2, 'Opposite Park');
    assert.equal(lines.localityLine, 'Mumbai, Maharashtra - 400050');

    // Label validation
    assert.equal(validateAddressLabelFields({ labelType: 'BAD', customLabel: '' }).isValid, false);
    assert.equal(validateAddressLabelFields({ labelType: 'OTHER', customLabel: 'a'.repeat(41) }).isValid, false);
    assert.equal(validateAddressLabelFields({ labelType: 'OTHER', customLabel: 'Bad\nLabel' }).isValid, false);
    assert.deepEqual(validateAddressLabelFields({ labelType: 'HOME', customLabel: 'Ignored' }), {
      isValid: true,
      errors: {},
      labelType: 'HOME',
      customLabel: null,
    });

    // Save payload strictly separates metadata from shippingAddress
    const createBuilt = buildSaveAddressPayload({
      shippingAddress: {
        recipientName: '  Anika   Desai ',
        phone: '98 7654 3210',
        flat: ' 4C ',
        building: ' Banyan Grove ',
        line2: ' Gate 2 ',
        pin: ' 560001 ',
        city: ' Bengaluru ',
        state: 'Karnataka',
      },
      labelType: 'OTHER',
      customLabel: '  Studio   Annex ',
      isDefault: true,
      isUpdate: false,
    });
    assert.equal(createBuilt.isValid, true);
    assert.equal(createBuilt.payload.labelType, 'OTHER');
    assert.equal(createBuilt.payload.customLabel, 'Studio Annex');
    assert.equal(createBuilt.payload.isDefault, true);
    assert.deepEqual(Object.keys(createBuilt.payload.shippingAddress).sort(), [
      'building',
      'city',
      'country',
      'flat',
      'line2',
      'phone',
      'pin',
      'recipientName',
      'state',
    ]);
    assert.equal(createBuilt.payload.shippingAddress.phone, '9876543210');
    assert.equal(createBuilt.payload.shippingAddress.pin, '560001');

    // Update payload omits isDefault when false, includes expectedVersion
    const updateBuilt = buildSaveAddressPayload({
      shippingAddress: createBuilt.payload.shippingAddress,
      labelType: 'HOME',
      customLabel: 'Should strip',
      isDefault: false,
      expectedVersion: 3,
      isUpdate: true,
    });
    assert.equal(updateBuilt.isValid, true);
    assert.equal(updateBuilt.payload.customLabel, null);
    assert.equal(updateBuilt.payload.expectedVersion, 3);
    assert.equal('isDefault' in updateBuilt.payload, false);

    assert.equal(
      areShippingAddressesEqual(
        createBuilt.payload.shippingAddress,
        normalizeShippingFieldsForForm(createBuilt.payload.shippingAddress)
      ),
      true
    );
  });

  it('sorts default first and predicts default promotion tie-breaker consistently with backend', () => {
    const a1 = { id: '00000000-0000-0000-0000-000000000001', isDefault: true, createdAt: '2026-12-01T10:00:00Z' };
    const a2 = { id: '00000000-0000-0000-0000-000000000002', isDefault: false, createdAt: '2026-12-02T10:00:00Z' };
    const a3 = { id: '00000000-0000-0000-0000-000000000003', isDefault: false, createdAt: '2026-12-02T10:00:00Z' };

    const sorted = sortSavedAddresses([a2, a3, a1]);
    assert.equal(sorted[0].id, a1.id);
    assert.equal(sorted[1].id, a3.id);
    assert.equal(sorted[2].id, a2.id);

    const predicted = pickPredictedDefaultAfterDelete(sorted, a1.id);
    assert.equal(predicted.id, a3.id);
    assert.equal(pickPredictedDefaultAfterDelete([a1], a1.id), null);
  });

  it('classifies 404, 409 ADDRESS_STALE, 409 ADDRESS_LIMIT_REACHED, and network errors accurately', () => {
    const staleErr = classifyAddressApiError({
      response: {
        status: 409,
        data: {
          code: 'ADDRESS_STALE',
          message: 'Changed elsewhere',
          address: { id: 'addr-1', version: 2 },
        },
      },
    });
    assert.equal(staleErr.kind, 'conflict');
    assert.equal(staleErr.code, 'ADDRESS_STALE');
    assert.deepEqual(staleErr.latestAddress, { id: 'addr-1', version: 2 });

    const limitErr = classifyAddressApiError({
      response: { status: 409, data: { code: 'ADDRESS_LIMIT_REACHED', message: 'Limit reached' } },
    });
    assert.equal(limitErr.kind, 'conflict');
    assert.equal(limitErr.code, 'ADDRESS_LIMIT_REACHED');

    const notFoundErr = classifyAddressApiError({
      response: { status: 404, data: { message: 'Saved address not found.' } },
    });
    assert.equal(notFoundErr.kind, 'not_found');

    const netErr = classifyAddressApiError({ code: 'ECONNABORTED' });
    assert.equal(netErr.kind, 'network');
  });

  it('deduplicates cross-tab token change events and protects /addresses URLs', () => {
    const store = new Map();
    const originalStorage = globalThis.localStorage;
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
      clear: () => store.clear(),
    };

    try {
      resetSessionManagerForTests();
      assert.equal(isProtectedAppRequestUrl('http://localhost:8080/addresses', 'http://localhost:8080'), true);
      assert.equal(isProtectedAppRequestUrl('http://localhost:8080/addresses/123/default', 'http://localhost:8080'), true);

      setLocalSessionToken('tok-a');
      const ctxA = captureAuthRequestContext();

      const events = [];
      const unsub = subscribeSessionChanges((evt) => events.push(evt));

      // Simulate multiple mounted storage listeners receiving the same A -> B switch
      store.set('token', 'tok-b');
      const g1 = notifyExternalTokenChange('tok-b', { dedupe: true });
      const g2 = notifyExternalTokenChange('tok-b', { dedupe: true });
      assert.equal(g1, g2);
      assert.equal(events.length, 1);
      assert.equal(events[0].type, 'changed');
      assert.equal(events[0].previousToken, 'tok-a');
      assert.equal(events[0].token, 'tok-b');
      assert.equal(isAuthContextCurrent(ctxA), false);

      unsub();
    } finally {
      if (originalStorage === undefined) delete globalThis.localStorage;
      else globalThis.localStorage = originalStorage;
      resetSessionManagerForTests();
    }
  });

  it('wires reusable DeliveryAddressForm, Profile Saved Addresses, Checkout isolation, and result page redirects', () => {
    // Reusable DeliveryAddressForm invariants
    assert.match(deliveryFormSrc, /INDIAN_STATES_AND_UTS/);
    assert.match(deliveryFormSrc, /does not\s+guarantee delivery coverage/i);
    assert.match(deliveryFormSrc, /never used for\s+sign-in or OTP/i);

    // SavedAddressesSection invariants
    assert.match(savedAddressesSrc, /No saved addresses yet/);
    assert.match(savedAddressesSrc, /ADDRESS_STALE/);
    assert.match(savedAddressesSrc, /ADDRESS_LIMIT_REACHED/);
    assert.match(savedAddressesSrc, /will automatically become your new default/);
    assert.match(savedAddressesSrc, /Refresh list first/);
    assert.equal(savedAddressesSrc.includes('window.confirm'), false);

    // Profile integrates SavedAddressesSection with session generation key & changed handler
    assert.match(profileSrc, /<SavedAddressesSection/);
    assert.match(profileSrc, /event\.type === 'changed'/);

    // Checkout remounts per session generation, decouples save & pay, verifies saved address before checkout,
    // guards Razorpay callbacks with isAuthContextCurrent, and displays active order snapshot
    assert.match(checkoutSrc, /key=\{`\$\{sessionState\.generation\}:\$\{sessionState\.token\}`\}/);
    assert.match(checkoutSrc, /<DeliveryAddressForm/);
    assert.match(checkoutSrc, /<CheckoutAddressSelector/);
    assert.match(checkoutSrc, /Use for this order only/);
    assert.match(checkoutSrc, /Update this saved address/);
    assert.match(checkoutSrc, /Continue without saving/);
    assert.match(checkoutSrc, /Use this address/);
    assert.match(checkoutSrc, /active-order-shipping-snapshot/);
    assert.equal(checkoutSrc.includes("localStorage.getItem('token')"), false);
    assert.match(checkoutSrc, /shippingAddress:\s*shippingPayload/);

    // Inline radio-card CheckoutAddressSelector contracts (Baymard / Amazon / Myntra pattern)
    assert.match(checkoutSelectorSrc, /type="radio"/);
    assert.match(checkoutSelectorSrc, /\+ Add a new address/);
    assert.match(checkoutSelectorSrc, /Show all saved addresses/);
    assert.match(checkoutSelectorSrc, /Delivering here/);
    assert.match(checkoutSelectorSrc, /One-time address \(not saved\)/);

    // OrderSuccess and OrderFailed redirect stale session switches to /orders/history with state: null
    assert.match(orderSuccessSrc, /event\.type === 'changed'/);
    assert.match(orderSuccessSrc, /navigate\('\/orders\/history', \{ replace: true, state: null \}\)/);
    assert.match(orderSuccessSrc, /addEventListener\('storage'/);

    assert.match(orderFailedSrc, /event\.type === 'changed'/);
    assert.match(orderFailedSrc, /navigate\('\/orders\/history', \{ replace: true, state: null \}\)/);
    assert.match(orderFailedSrc, /addEventListener\('storage'/);
  });
});
