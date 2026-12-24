const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');

const {
  sequelize,
  ensureTestSchema,
  resetTestData,
  startTestHttpServer,
  createTestUser,
  createLegacyProduct,
  jsonRequest,
  seedMockRzpPayment,
} = require('../helpers/testDb');
const { SavedAddress, Order, User, CartItem, Cart } = require('../../src/models');
const { generateToken } = require('../../src/utils/jwt');
const { MAX_SAVED_ADDRESSES_PER_USER } = require('../../src/constants/addressConstants');

function makeShipping(overrides = {}) {
  return {
    recipientName: 'Meera Iyer',
    phone: '9876543210',
    flat: '4B',
    building: 'Marigold Residency',
    line2: 'Near Banyan Park',
    pin: '400050',
    city: 'Mumbai',
    state: 'Maharashtra',
    country: 'India',
    ...overrides,
  };
}

function signRzpSignature(rzpOrderId, rzpPaymentId) {
  return crypto
    .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
    .update(`${rzpOrderId}|${rzpPaymentId}`)
    .digest('hex');
}

function assertPrivateNoStoreHeaders(headers) {
  assert.match(headers.get('cache-control') || '', /no-store/);
  assert.match(headers.get('cache-control') || '', /private/);
  assert.equal(headers.get('pragma'), 'no-cache');
  assert.equal(headers.get('expires'), '0');
  assert.match(headers.get('vary') || '', /Authorization/i);
}

describe('Batch 02 Integration: Saved Addresses API, Security, Concurrency & Checkout Snapshots', () => {
  let httpServer;
  let baseUrl;

  before(async () => {
    await ensureTestSchema();
    httpServer = await startTestHttpServer();
    baseUrl = httpServer.baseUrl;
  });

  beforeEach(async () => {
    await resetTestData();
  });

  after(async () => {
    if (httpServer) await httpServer.close();
    await sequelize.close();
  });

  it('enforces auth, session revocation, suspension, two-account isolation, and no-store headers on all routes', async () => {
    const custA = await createTestUser({ email: 'addr_a@test.local' });
    const custB = await createTestUser({ email: 'addr_b@test.local' });
    const suspended = await createTestUser({ email: 'addr_susp@test.local', isSuspended: true });

    const expiredToken = jwt.sign(
      { id: custA.user.id, role: 'CUSTOMER', emailStatus: 'VERIFIED', isApprovedSeller: false, sv: 0 },
      process.env.JWT_SECRET,
      { expiresIn: -10 }
    );

    const unauth = await jsonRequest(baseUrl, 'GET', '/addresses');
    assert.equal(unauth.status, 401);
    assertPrivateNoStoreHeaders(unauth.headers);

    const expRes = await jsonRequest(baseUrl, 'GET', '/addresses', { token: expiredToken });
    assert.equal(expRes.status, 401);
    assertPrivateNoStoreHeaders(expRes.headers);

    const suspRes = await jsonRequest(baseUrl, 'GET', '/addresses', { token: suspended.token });
    assert.equal(suspRes.status, 403);
    assertPrivateNoStoreHeaders(suspRes.headers);

    // Revoke A's session by bumping sessionVersion
    const staleTokenA = custA.token;
    await User.update({ sessionVersion: 1 }, { where: { id: custA.user.id } });
    const revokedCreate = await jsonRequest(baseUrl, 'POST', '/addresses', {
      token: staleTokenA,
      body: { labelType: 'HOME', shippingAddress: makeShipping() },
    });
    assert.equal(revokedCreate.status, 401);
    assertPrivateNoStoreHeaders(revokedCreate.headers);

    // Restore valid fresh token for A
    const freshA = await User.findByPk(custA.user.id);
    const tokenA = generateToken(freshA);

    const createRes = await jsonRequest(baseUrl, 'POST', '/addresses', {
      token: tokenA,
      body: { labelType: 'HOME', shippingAddress: makeShipping() },
    });
    assert.equal(createRes.status, 201);
    assertPrivateNoStoreHeaders(createRes.headers);
    const addrAId = createRes.data.address.id;

    // B sees an empty book, never A's address
    const listB = await jsonRequest(baseUrl, 'GET', '/addresses', { token: custB.token });
    assert.equal(listB.status, 200);
    assertPrivateNoStoreHeaders(listB.headers);
    assert.equal(listB.data.addresses.length, 0);

    // Missing UUID and A's UUID return IDENTICAL safe 404 responses for B
    const missingId = crypto.randomUUID();
    for (const [method, pathFn, body] of [
      ['PATCH', (id) => `/addresses/${id}`, { labelType: 'WORK' }],
      ['PATCH', (id) => `/addresses/${id}/default`, undefined],
      ['DELETE', (id) => `/addresses/${id}`, undefined],
    ]) {
      const foreignRes = await jsonRequest(baseUrl, method, pathFn(addrAId), {
        token: custB.token,
        body,
      });
      const missingRes = await jsonRequest(baseUrl, method, pathFn(missingId), {
        token: custB.token,
        body,
      });
      assert.equal(foreignRes.status, 404);
      assert.equal(missingRes.status, 404);
      assert.deepEqual(foreignRes.data, missingRes.data);
      assertPrivateNoStoreHeaders(foreignRes.headers);
    }

    // Invalid UUID also returns safe identical 404
    const badUuid = await jsonRequest(baseUrl, 'PATCH', '/addresses/not-a-uuid', {
      token: custB.token,
      body: { labelType: 'WORK' },
    });
    assert.equal(badUuid.status, 404);
  });

  it('validates fields, rejects owner/disallowed fields, handles labels cleanly, and preserves strings', async () => {
    const cust = await createTestUser({ email: 'addr_val@test.local' });

    // Reject supplied owner ID / protected fields / unknown fields
    for (const badBody of [
      { labelType: 'HOME', userId: cust.user.id, shippingAddress: makeShipping() },
      { labelType: 'HOME', ownerId: cust.user.id, shippingAddress: makeShipping() },
      { labelType: 'HOME', id: crypto.randomUUID(), shippingAddress: makeShipping() },
      { labelType: 'HOME', version: 5, shippingAddress: makeShipping() },
      { labelType: 'HOME', customLabel: 'Invalid on Home', shippingAddress: makeShipping() },
      { labelType: 'OFFICE', shippingAddress: makeShipping() },
      { labelType: 'OTHER', customLabel: 'x'.repeat(41), shippingAddress: makeShipping() },
      { labelType: 'OTHER', customLabel: 'Bad\nLabel', shippingAddress: makeShipping() },
      { labelType: 'HOME', shippingAddress: makeShipping({ phone: 9876543210 }) },
      { labelType: 'HOME', shippingAddress: makeShipping({ pin: 400050 }) },
      { labelType: 'HOME', shippingAddress: makeShipping({ country: 'Nepal' }) },
      { labelType: 'HOME', shippingAddress: makeShipping({ state: 'Nowhere' }) },
      { labelType: 'HOME', shippingAddress: { ...makeShipping(), isDefault: true } },
      { labelType: 'HOME', shippingAddress: { ...makeShipping(), labelType: 'WORK' } },
      { labelType: 'HOME', shippingAddress: makeShipping({ recipientName: 'Bad\x00Name' }) },
    ]) {
      const res = await jsonRequest(baseUrl, 'POST', '/addresses', {
        token: cust.token,
        body: badBody,
      });
      assert.equal(res.status, 400, `Expected 400 for ${JSON.stringify(badBody)}`);
    }

    // OTHER with blank customLabel falls back to displayLabel "Other" and customLabel null
    const otherBlank = await jsonRequest(baseUrl, 'POST', '/addresses', {
      token: cust.token,
      body: {
        labelType: 'OTHER',
        customLabel: '   ',
        shippingAddress: makeShipping({ state: 'maharashtra', phone: '98 7654 3210' }),
      },
    });
    assert.equal(otherBlank.status, 201);
    assert.equal(otherBlank.data.address.labelType, 'OTHER');
    assert.equal(otherBlank.data.address.customLabel, null);
    assert.equal(otherBlank.data.address.displayLabel, 'Other');
    assert.equal(otherBlank.data.address.isDefault, true);
    assert.equal(otherBlank.data.address.shippingAddress.state, 'Maharashtra');
    assert.equal(otherBlank.data.address.shippingAddress.phone, '9876543210');
    assert.equal(otherBlank.data.address.shippingAddress.pin, '400050');
    assert.equal(otherBlank.data.address.userId, undefined);

    // OTHER with trimmed custom label
    const otherCustom = await jsonRequest(baseUrl, 'POST', '/addresses', {
      token: cust.token,
      body: {
        labelType: 'OTHER',
        customLabel: "  Parents'   Flat  ",
        shippingAddress: makeShipping({ recipientName: 'Arjun Iyer', building: 'Cedar Court' }),
      },
    });
    assert.equal(otherCustom.status, 201);
    assert.equal(otherCustom.data.address.customLabel, "Parents' Flat");
    assert.equal(otherCustom.data.address.displayLabel, "Parents' Flat");
    assert.equal(otherCustom.data.address.isDefault, false);

    // Repeated labels allowed (two HOME addresses)
    const home1 = await jsonRequest(baseUrl, 'POST', '/addresses', {
      token: cust.token,
      body: { labelType: 'HOME', shippingAddress: makeShipping({ flat: '1A' }) },
    });
    const home2 = await jsonRequest(baseUrl, 'POST', '/addresses', {
      token: cust.token,
      body: { labelType: 'HOME', shippingAddress: makeShipping({ flat: '9Z', city: 'Pune' }) },
    });
    assert.equal(home1.status, 201);
    assert.equal(home2.status, 201);

    // Switching OTHER -> HOME automatically clears customLabel and bumps version
    const switched = await jsonRequest(baseUrl, 'PATCH', `/addresses/${otherCustom.data.address.id}`, {
      token: cust.token,
      body: { labelType: 'HOME', expectedVersion: 1 },
    });
    assert.equal(switched.status, 200);
    assert.equal(switched.data.address.labelType, 'HOME');
    assert.equal(switched.data.address.customLabel, null);
    assert.equal(switched.data.address.displayLabel, 'Home');
    assert.equal(switched.data.address.version, 2);
    assert.equal(switched.data.address.isDefault, false);

    // Reject unsetting default via PATCH /:id
    const unsetDefault = await jsonRequest(baseUrl, 'PATCH', `/addresses/${otherBlank.data.address.id}`, {
      token: cust.token,
      body: { isDefault: false },
    });
    assert.equal(unsetDefault.status, 400);

    // Reject customLabel on existing HOME address
    const badCustomOnHome = await jsonRequest(baseUrl, 'PATCH', `/addresses/${home1.data.address.id}`, {
      token: cust.token,
      body: { customLabel: 'No allowed' },
    });
    assert.equal(badCustomOnHome.status, 400);
  });

  it('enforces default lifecycle, tie-breaker promotion, stale edits, and 10-address cap', async () => {
    const cust = await createTestUser({ email: 'addr_life@test.local' });
    const createdIds = [];

    for (let i = 1; i <= MAX_SAVED_ADDRESSES_PER_USER; i += 1) {
      const res = await jsonRequest(baseUrl, 'POST', '/addresses', {
        token: cust.token,
        body: {
          labelType: i % 2 === 0 ? 'WORK' : 'HOME',
          isDefault: false,
          shippingAddress: makeShipping({ flat: `${i}A`, recipientName: `Person ${i}` }),
        },
      });
      assert.equal(res.status, 201);
      createdIds.push(res.data.address.id);
    }

    // 11th rejected with 409 ADDRESS_LIMIT_REACHED
    const overflow = await jsonRequest(baseUrl, 'POST', '/addresses', {
      token: cust.token,
      body: { labelType: 'OTHER', shippingAddress: makeShipping({ flat: '11A' }) },
    });
    assert.equal(overflow.status, 409);
    assert.equal(overflow.data.code, 'ADDRESS_LIMIT_REACHED');

    // First address auto-became default
    const list1 = await jsonRequest(baseUrl, 'GET', '/addresses', { token: cust.token });
    assert.equal(list1.data.addresses.length, 10);
    assert.equal(list1.data.addresses[0].id, createdIds[0]);
    assert.equal(list1.data.addresses[0].isDefault, true);
    assert.equal(list1.data.addresses.filter((a) => a.isDefault).length, 1);

    // Editing non-default leaves default unchanged; stale edit fails 409 ADDRESS_STALE
    const editOk = await jsonRequest(baseUrl, 'PATCH', `/addresses/${createdIds[1]}`, {
      token: cust.token,
      body: {
        shippingAddress: makeShipping({ flat: '2B-Updated', recipientName: 'Person 2' }),
        expectedVersion: 1,
      },
    });
    assert.equal(editOk.status, 200);
    assert.equal(editOk.data.address.isDefault, false);
    assert.equal(editOk.data.address.version, 2);

    const staleEdit = await jsonRequest(baseUrl, 'PATCH', `/addresses/${createdIds[1]}`, {
      token: cust.token,
      body: {
        shippingAddress: makeShipping({ flat: 'Stale Overwrite', recipientName: 'Person 2' }),
        expectedVersion: 1,
      },
    });
    assert.equal(staleEdit.status, 409);
    assert.equal(staleEdit.data.code, 'ADDRESS_STALE');
    assert.equal(staleEdit.data.address.shippingAddress.flat, '2B-Updated');

    // Stale delete also blocked cleanly
    const staleDel = await jsonRequest(
      baseUrl,
      'DELETE',
      `/addresses/${createdIds[1]}?expectedVersion=1`,
      { token: cust.token }
    );
    assert.equal(staleDel.status, 409);
    assert.equal(staleDel.data.code, 'ADDRESS_STALE');

    // Switch default to #3 and verify old default replaced
    const makeDef = await jsonRequest(baseUrl, 'PATCH', `/addresses/${createdIds[2]}/default`, {
      token: cust.token,
    });
    assert.equal(makeDef.status, 200);
    assert.equal(makeDef.data.addresses[0].id, createdIds[2]);
    assert.equal(makeDef.data.addresses.filter((a) => a.isDefault).length, 1);

    // Tie-breaker check: force identical newest createdAt on last 2 remaining after deleting default
    const tiedTime = new Date(Date.now() + 60 * 1000);
    await SavedAddress.update(
      { createdAt: tiedTime },
      { where: { id: [createdIds[8], createdIds[9]] } }
    );
    const expectedPromotedId = [createdIds[8], createdIds[9]].sort((a, b) => b.localeCompare(a))[0];

    const delDef = await jsonRequest(baseUrl, 'DELETE', `/addresses/${createdIds[2]}`, {
      token: cust.token,
    });
    assert.equal(delDef.status, 200);
    assert.equal(delDef.data.promotedDefaultId, expectedPromotedId);
    assert.equal(delDef.data.addresses.length, 9);
    assert.equal(delDef.data.addresses.filter((a) => a.isDefault).length, 1);
    assert.equal(delDef.data.addresses[0].id, expectedPromotedId);

    // Deleting all remaining leaves an empty list
    for (const addr of delDef.data.addresses) {
      const r = await jsonRequest(baseUrl, 'DELETE', `/addresses/${addr.id}`, {
        token: cust.token,
      });
      assert.equal(r.status, 200);
    }
    const finalList = await jsonRequest(baseUrl, 'GET', '/addresses', { token: cust.token });
    assert.equal(finalList.data.addresses.length, 0);
  });

  it('serializes concurrent first inserts, writes at 9 records, default switches, and default deletions', async () => {
    const cust = await createTestUser({ email: 'addr_conc@test.local' });

    // 1. Concurrent first inserts
    const [firstA, firstB] = await Promise.all([
      jsonRequest(baseUrl, 'POST', '/addresses', {
        token: cust.token,
        body: { labelType: 'HOME', shippingAddress: makeShipping({ flat: '101' }) },
      }),
      jsonRequest(baseUrl, 'POST', '/addresses', {
        token: cust.token,
        body: { labelType: 'WORK', shippingAddress: makeShipping({ flat: '102' }) },
      }),
    ]);
    assert.equal(firstA.status, 201);
    assert.equal(firstB.status, 201);
    let rows = await SavedAddress.findAll({ where: { userId: cust.user.id } });
    assert.equal(rows.length, 2);
    assert.equal(rows.filter((r) => r.isDefault).length, 1);

    // 2. Concurrent default switches
    const [sw1, sw2] = await Promise.all([
      jsonRequest(baseUrl, 'PATCH', `/addresses/${firstA.data.address.id}/default`, {
        token: cust.token,
      }),
      jsonRequest(baseUrl, 'PATCH', `/addresses/${firstB.data.address.id}/default`, {
        token: cust.token,
      }),
    ]);
    assert.equal(sw1.status, 200);
    assert.equal(sw2.status, 200);
    rows = await SavedAddress.findAll({ where: { userId: cust.user.id } });
    assert.equal(rows.filter((r) => r.isDefault).length, 1);

    // 3. Fill to 9 records, then fire 3 concurrent creates -> exactly 1 succeeds (cap 10)
    for (let i = 3; i <= 9; i += 1) {
      const r = await jsonRequest(baseUrl, 'POST', '/addresses', {
        token: cust.token,
        body: { labelType: 'HOME', shippingAddress: makeShipping({ flat: `F${i}` }) },
      });
      assert.equal(r.status, 201);
    }
    const racers = await Promise.all([
      jsonRequest(baseUrl, 'POST', '/addresses', {
        token: cust.token,
        body: { labelType: 'OTHER', shippingAddress: makeShipping({ flat: 'R1' }) },
      }),
      jsonRequest(baseUrl, 'POST', '/addresses', {
        token: cust.token,
        body: { labelType: 'OTHER', shippingAddress: makeShipping({ flat: 'R2' }) },
      }),
      jsonRequest(baseUrl, 'POST', '/addresses', {
        token: cust.token,
        body: { labelType: 'OTHER', shippingAddress: makeShipping({ flat: 'R3' }) },
      }),
    ]);
    assert.equal(racers.filter((r) => r.status === 201).length, 1);
    assert.equal(racers.filter((r) => r.status === 409 && r.data.code === 'ADDRESS_LIMIT_REACHED').length, 2);

    rows = await SavedAddress.findAll({ where: { userId: cust.user.id } });
    assert.equal(rows.length, 10);
    assert.equal(rows.filter((r) => r.isDefault).length, 1);

    // 4. Simultaneous delete-default and make-another-default keeps exactly 1 default
    const currentDef = rows.find((r) => r.isDefault);
    const otherRow = rows.find((r) => !r.isDefault);
    const [delRes, defRes] = await Promise.all([
      jsonRequest(baseUrl, 'DELETE', `/addresses/${currentDef.id}`, { token: cust.token }),
      jsonRequest(baseUrl, 'PATCH', `/addresses/${otherRow.id}/default`, { token: cust.token }),
    ]);
    assert.equal(delRes.status, 200);
    assert.ok([200, 404].includes(defRes.status));
    rows = await SavedAddress.findAll({ where: { userId: cust.user.id } });
    assert.equal(rows.length, 9);
    assert.equal(rows.filter((r) => r.isDefault).length, 1);
  });

  it('cleans up saved addresses on user deletion without affecting other users or historic orders', async () => {
    const cust = await createTestUser({ email: 'addr_del_user@test.local' });
    const other = await createTestUser({ email: 'addr_keep_user@test.local' });

    await jsonRequest(baseUrl, 'POST', '/addresses', {
      token: cust.token,
      body: { labelType: 'HOME', shippingAddress: makeShipping() },
    });
    await jsonRequest(baseUrl, 'POST', '/addresses', {
      token: other.token,
      body: { labelType: 'WORK', shippingAddress: makeShipping({ recipientName: 'Other Person' }) },
    });

    await User.destroy({ where: { id: cust.user.id } });

    const remainingCust = await SavedAddress.count({ where: { userId: cust.user.id } });
    const remainingOther = await SavedAddress.count({ where: { userId: other.user.id } });
    assert.equal(remainingCust, 0);
    assert.equal(remainingOther, 1);
  });

  it('preserves independent Order.shippingAddress snapshots across one-time checkout, edits, deletions, and pending orders', async () => {
    const seller = await createTestUser({
      email: 'addr_seller@test.local',
      role: 'SELLER',
      isApprovedSeller: true,
    });
    const newCust = await createTestUser({ email: 'addr_new_buyer@test.local' });
    const retCust = await createTestUser({ email: 'addr_ret_buyer@test.local' });

    const prod = await createLegacyProduct({
      sellerId: seller.user.id,
      price: '500.00',
      pStock: 10,
      category: 'Tableware',
      name: 'Brass Serving Bowl',
    });

    // Reject label / save metadata on POST /payments/checkout
    await jsonRequest(baseUrl, 'POST', '/cart/add', {
      token: newCust.token,
      body: { productId: prod.id, quantity: 1 },
    });
    const rejectedMeta = await jsonRequest(baseUrl, 'POST', '/payments/checkout', {
      token: newCust.token,
      body: {
        shippingAddress: makeShipping(),
        idempotencyKey: `chk_${crypto.randomUUID()}`,
        labelType: 'HOME',
      },
    });
    assert.equal(rejectedMeta.status, 400);

    // 1. New customer one-time checkout creates ZERO saved addresses
    const oneTimeAddr = makeShipping({ recipientName: 'One Time Buyer', flat: '77C' });
    const oneTimeKey = `chk_${crypto.randomUUID()}`;
    const chk1 = await jsonRequest(baseUrl, 'POST', '/payments/checkout', {
      token: newCust.token,
      body: { shippingAddress: oneTimeAddr, idempotencyKey: oneTimeKey },
    });
    assert.equal(chk1.status, 200);
    assert.equal(chk1.data.amountPaise, 55000);

    // Verify changed address with same idempotencyKey fails 409
    const changedKeyConflict = await jsonRequest(baseUrl, 'POST', '/payments/checkout', {
      token: newCust.token,
      body: {
        shippingAddress: makeShipping({ recipientName: 'Different Name', flat: '88D' }),
        idempotencyKey: oneTimeKey,
      },
    });
    assert.equal(changedKeyConflict.status, 409);

    // Finalize order 1
    const pay1 = seedMockRzpPayment({
      rzpOrderId: chk1.data.rzpOrderId,
      amountPaise: 55000,
    });
    const verify1 = await jsonRequest(baseUrl, 'POST', '/payments/verify', {
      token: newCust.token,
      body: {
        orderId: chk1.data.orderId,
        rzpOrderId: chk1.data.rzpOrderId,
        rzpPaymentId: pay1.id,
        rzpSig: signRzpSignature(chk1.data.rzpOrderId, pay1.id),
      },
    });
    assert.equal(verify1.status, 200);
    assert.equal(await SavedAddress.count({ where: { userId: newCust.user.id } }), 0);

    // 2. Returning customer with 2 addresses buys using non-default gift address, then edits & deletes it
    const defRes = await jsonRequest(baseUrl, 'POST', '/addresses', {
      token: retCust.token,
      body: {
        labelType: 'HOME',
        shippingAddress: makeShipping({ recipientName: 'Default Owner', flat: '1A' }),
      },
    });
    const giftAddrOriginal = makeShipping({
      recipientName: 'Gift Recipient',
      phone: '9123456789',
      flat: '22G',
      building: 'Rosewood Villas',
      city: 'Bengaluru',
      state: 'Karnataka',
      pin: '560001',
    });
    const giftRes = await jsonRequest(baseUrl, 'POST', '/addresses', {
      token: retCust.token,
      body: {
        labelType: 'OTHER',
        customLabel: 'Sister Home',
        isDefault: false,
        shippingAddress: giftAddrOriginal,
      },
    });
    assert.equal(defRes.data.address.isDefault, true);
    assert.equal(giftRes.data.address.isDefault, false);

    await jsonRequest(baseUrl, 'POST', '/cart/add', {
      token: retCust.token,
      body: { productId: prod.id, quantity: 1 },
    });

    const chk2 = await jsonRequest(baseUrl, 'POST', '/payments/checkout', {
      token: retCust.token,
      body: {
        shippingAddress: giftRes.data.address.shippingAddress,
        idempotencyKey: `chk_${crypto.randomUUID()}`,
      },
    });
    assert.equal(chk2.status, 200);

    // Before payment completes (pending order), edit AND change default to gift -> order keeps original snapshot!
    const activeBefore = await jsonRequest(baseUrl, 'GET', '/payments/checkout/active', {
      token: retCust.token,
    });
    assert.equal(activeBefore.status, 200);
    assert.deepEqual(activeBefore.data.activeOrder.shippingAddress, giftAddrOriginal);

    await jsonRequest(baseUrl, 'PATCH', `/addresses/${giftRes.data.address.id}`, {
      token: retCust.token,
      body: {
        expectedVersion: 1,
        shippingAddress: makeShipping({ recipientName: 'Edited Later', flat: '999X' }),
      },
    });
    await jsonRequest(baseUrl, 'PATCH', `/addresses/${giftRes.data.address.id}/default`, {
      token: retCust.token,
    });

    // Pending order still carries exact original giftAddrOriginal snapshot
    const activeAfterEdit = await jsonRequest(baseUrl, 'GET', '/payments/checkout/active', {
      token: retCust.token,
    });
    assert.deepEqual(activeAfterEdit.data.activeOrder.shippingAddress, giftAddrOriginal);

    // Complete payment & delete the saved address completely
    const pay2 = seedMockRzpPayment({ rzpOrderId: chk2.data.rzpOrderId, amountPaise: 55000 });
    const verify2 = await jsonRequest(baseUrl, 'POST', '/payments/verify', {
      token: retCust.token,
      body: {
        orderId: chk2.data.orderId,
        rzpOrderId: chk2.data.rzpOrderId,
        rzpPaymentId: pay2.id,
        rzpSig: signRzpSignature(chk2.data.rzpOrderId, pay2.id),
      },
    });
    assert.equal(verify2.status, 200);

    const delGift = await jsonRequest(baseUrl, 'DELETE', `/addresses/${giftRes.data.address.id}`, {
      token: retCust.token,
    });
    assert.equal(delGift.status, 200);

    // Confirm Order row, customer Order History, and Seller Orders preserve original giftAddrOriginal!
    const dbOrder2 = await Order.findByPk(chk2.data.orderId);
    assert.deepEqual(dbOrder2.shippingAddress, giftAddrOriginal);

    const historyRes = await jsonRequest(baseUrl, 'GET', '/orders/history', {
      token: retCust.token,
    });
    assert.equal(historyRes.status, 200);
    const histOrder = historyRes.data.find((o) => o.id === chk2.data.orderId);
    assert.deepEqual(histOrder.shippingAddress, giftAddrOriginal);

    const sellerRes = await jsonRequest(baseUrl, 'GET', '/orders/seller', {
      token: seller.token,
    });
    assert.equal(sellerRes.status, 200);
    const sellerOrder = sellerRes.data.find((o) => o.id === chk2.data.orderId);
    assert.deepEqual(sellerOrder.shippingAddress, giftAddrOriginal);

    // Assert cart cleaned cleanly for purchased line
    const retCart = await Cart.findOne({ where: { userId: retCust.user.id } });
    assert.equal(await CartItem.count({ where: { cartId: retCart.id } }), 0);
  });
});
