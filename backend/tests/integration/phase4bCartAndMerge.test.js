const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const axios = require('axios');

const {
  sequelize,
  ensureTestSchema,
  resetTestData,
  startTestHttpServer,
  createTestUser,
  createLegacyProduct,
  jsonRequest,
} = require('../helpers/testDb');
const {
  Product,
  ProductVariant,
  Cart,
  CartItem,
  Order,
  OrderItem,
  InventoryReservation,
} = require('../../src/models');
const productService = require('../../src/services/productService');
const cartService = require('../../src/services/cartService');

describe('Phase 4B Integration: Variant Cart API, Concurrency, Auth/Guest Merge & Checkout Boundary', () => {
  let srv;
  let seller;
  let customerA;
  let customerB;
  let suspendedCustomer;

  before(async () => {
    await ensureTestSchema();
    srv = await startTestHttpServer();
  });

  beforeEach(async () => {
    await resetTestData();
    process.env.VARIANT_STOREFRONT_ENABLED = 'true';
    seller = await createTestUser({ role: 'SELLER', isApprovedSeller: true });
    customerA = await createTestUser({ role: 'CUSTOMER' });
    customerB = await createTestUser({ role: 'CUSTOMER' });
    suspendedCustomer = await createTestUser({ role: 'CUSTOMER', isSuspended: true });
  });

  after(async () => {
    delete process.env.VARIANT_STOREFRONT_ENABLED;
    await srv.close();
    await sequelize.close();
  });

  it('supports legacy, simple default-variant, and multi-variant lines with strict validation and isolation', async () => {
    const legacy = await createLegacyProduct({
      sellerId: seller.user.id,
      status: 'ACTIVE',
      price: '300.00',
      pStock: 5,
    });
    const simple = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: { name: 'Simple Cup', category: 'Tableware', price: '450.00', stock: 4 },
    });
    const configProd = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: {
        name: 'Bedsheet',
        category: 'Beddings',
        variants: [
          { attributes: { color: 'Sage Green', size: 'Single' }, price: '1200.00', stock: 5 },
          { attributes: { color: 'Dusty Pink', size: 'Queen' }, price: '1600.00', stock: 3 },
          { attributes: { color: 'Indigo', size: 'King' }, price: '1800.00', stock: 5, isActive: false },
          { attributes: { color: 'Oatmeal', size: 'King' }, price: '1800.00', stock: 0, isActive: true },
        ],
      },
    });
    const draftProd = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: { name: 'Private Draft', category: 'Tableware', price: '250.00', stock: 10 },
    });

    await Product.update({ status: 'ACTIVE' }, { where: { id: { [require('sequelize').Op.in]: [simple.id, configProd.id] } } });

    const sageVar = configProd.variants[0];
    const pinkVar = configProd.variants[1];
    const disabledVar = configProd.variants[2];
    const zeroStockVar = configProd.variants[3];

    // 1. Add legacy, simple default variant, and two distinct variants of configProd
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
        token: customerA.token,
        body: { productId: legacy.id, quantity: 1 },
      })).status,
      200
    );
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
        token: customerA.token,
        body: { productId: simple.id, variantId: simple.variants[0].id, quantity: 2 },
      })).status,
      200
    );
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
        token: customerA.token,
        body: { productId: configProd.id, variantId: sageVar.id, quantity: 1 },
      })).status,
      200
    );
    // Aggregate same variant
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
        token: customerA.token,
        body: { productId: configProd.id, variantId: sageVar.id, quantity: 2 },
      })).status,
      200
    );
    // Add second variant of same parent
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
        token: customerA.token,
        body: { productId: configProd.id, variantId: pinkVar.id, quantity: 1 },
      })).status,
      200
    );

    const getRes = await jsonRequest(srv.baseUrl, 'GET', '/cart', { token: customerA.token });
    assert.equal(getRes.status, 200);
    assert.equal(getRes.data.items.length, 4);
    assert.equal(getRes.data.subtotal, '6400.00'); // 300 + 900 + 3600 + 1600

    const sageLine = getRes.data.items.find((i) => i.variantId === sageVar.id);
    const pinkLine = getRes.data.items.find((i) => i.variantId === pinkVar.id);
    assert.equal(sageLine.quantity, 3);
    assert.equal(pinkLine.quantity, 1);

    // 2. Rejections: parent/variant mismatch, missing variantId, bad IDs, disabled, zero-stock, draft, protected fields
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
        token: customerA.token,
        body: { productId: configProd.id, variantId: simple.variants[0].id, quantity: 1 },
      })).status,
      400
    );
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
        token: customerA.token,
        body: { productId: configProd.id, quantity: 1 },
      })).status,
      400
    );
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
        token: customerA.token,
        body: { productId: 'bad-uuid', variantId: sageVar.id, quantity: 1 },
      })).status,
      400
    );
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
        token: customerA.token,
        body: { productId: configProd.id, variantId: disabledVar.id, quantity: 1 },
      })).status,
      409
    );
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
        token: customerA.token,
        body: { productId: configProd.id, variantId: zeroStockVar.id, quantity: 1 },
      })).status,
      409
    );
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
        token: customerA.token,
        body: { productId: draftProd.id, variantId: draftProd.variants[0].id, quantity: 1 },
      })).status,
      409
    );
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
        token: customerA.token,
        body: { productId: simple.id, variantId: simple.variants[0].id, quantity: 1, price: '1.00' },
      })).status,
      400
    );
    for (const badQty of [0, -1, 1.5, '2', 1001, true]) {
      assert.equal(
        (await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
          token: customerA.token,
          body: { productId: simple.id, variantId: simple.variants[0].id, quantity: badQty },
        })).status,
        400
      );
    }

    // 3. Cross-user / forged cartItemId / invalid bearer fallback / identity-free mutation
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'PUT', `/cart/items/${sageLine.cartItemId}`, {
        token: customerB.token,
        body: { quantity: 2 },
      })).status,
      404
    );
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'DELETE', `/cart/items/${sageLine.cartItemId}`, {
        token: customerB.token,
      })).status,
      404
    );
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'DELETE', `/cart/items/${crypto.randomUUID()}`, {
        token: customerA.token,
      })).status,
      404
    );

    const guestId = `guest_${crypto.randomUUID()}`;
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'GET', '/cart', {
        token: 'invalid.jwt.token',
        headers: { 'x-guest-id': guestId },
      })).status,
      401
    );
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
        token: suspendedCustomer.token,
        body: { productId: simple.id, variantId: simple.variants[0].id, quantity: 1 },
      })).status,
      403
    );
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
        body: { productId: simple.id, variantId: simple.variants[0].id, quantity: 1 },
      })).status,
      400
    );

    // 4. Removing Sage Green / Single must preserve Dusty Pink / Queen
    const delSage = await jsonRequest(srv.baseUrl, 'DELETE', `/cart/items/${sageLine.cartItemId}`, {
      token: customerA.token,
    });
    assert.equal(delSage.status, 200);
    assert.equal(delSage.data.cart.items.some((i) => i.variantId === sageVar.id), false);
    assert.equal(delSage.data.cart.items.some((i) => i.variantId === pinkVar.id), true);

    // Zero reservations created by cart operations
    assert.equal(await InventoryReservation.count(), 0);
  });

  it('enforces guest identity format and 7-day guest cart expiry on read, add, update, and merge', async () => {
    const prod = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: { name: 'Guest Bowl', category: 'Tableware', price: '400.00', stock: 10 },
    });
    await Product.update({ status: 'ACTIVE' }, { where: { id: prod.id } });
    const varId = prod.variants[0].id;

    // Invalid guestId rejected
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
        headers: { 'x-guest-id': 'not-a-valid-guest-id' },
        body: { productId: prod.id, variantId: varId, quantity: 1 },
      })).status,
      400
    );

    const expiredGuestId = `guest_${crypto.randomUUID()}`;
    const expiredCart = await Cart.create({
      guestId: expiredGuestId,
      expiresAt: new Date(Date.now() - 60 * 1000),
    });
    await CartItem.create({
      cartId: expiredCart.id,
      productId: prod.id,
      variantId: varId,
      quantity: 3,
    });

    // Expired guest cart read cleans up & returns empty
    const readExpired = await jsonRequest(srv.baseUrl, 'GET', '/cart', {
      headers: { 'x-guest-id': expiredGuestId },
    });
    assert.equal(readExpired.status, 200);
    assert.equal(readExpired.data.items.length, 0);
    assert.equal(await Cart.count({ where: { guestId: expiredGuestId } }), 0);

    // Expired guest cart is NOT merged on login/merge
    const expiredMergeGuestId = `guest_${crypto.randomUUID()}`;
    const expiredMergeCart = await Cart.create({
      guestId: expiredMergeGuestId,
      expiresAt: new Date(Date.now() - 5000),
    });
    await CartItem.create({
      cartId: expiredMergeCart.id,
      productId: prod.id,
      variantId: varId,
      quantity: 4,
    });

    const mergeRes = await jsonRequest(srv.baseUrl, 'POST', '/cart/merge', {
      token: customerA.token,
      body: { guestId: expiredMergeGuestId },
    });
    assert.equal(mergeRes.status, 200);
    assert.equal(mergeRes.data.expired, true);
    assert.equal(mergeRes.data.cart.items.length, 0);
    assert.equal(await Cart.count({ where: { guestId: expiredMergeGuestId } }), 0);
  });

  it('serializes concurrent first-time cart creations, concurrent variant additions, and concurrent merges in PostgreSQL', async () => {
    const prod = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: { name: 'Concurrent Mug', category: 'Tableware', price: '500.00', stock: 5 },
    });
    await Product.update({ status: 'ACTIVE' }, { where: { id: prod.id } });
    const varId = prod.variants[0].id;

    // 1. Concurrent first-time cart creation + same-variant additions (5 x +1 where stock=5)
    const addResults = await Promise.all(
      Array.from({ length: 5 }, () =>
        jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
          token: customerA.token,
          body: { productId: prod.id, variantId: varId, quantity: 1 },
        })
      )
    );
    assert.equal(addResults.every((r) => r.status === 200), true);
    assert.equal(await Cart.count({ where: { userId: customerA.user.id } }), 1);

    const itemsAfterAdds = await CartItem.findAll({
      include: [{ model: Cart, as: 'cart', where: { userId: customerA.user.id } }],
    });
    assert.equal(itemsAfterAdds.length, 1);
    assert.equal(itemsAfterAdds[0].quantity, 5);

    // 2. Concurrent guest cart creation + bounded stock check (4 x +2 where stock=5)
    const guestId = `guest_${crypto.randomUUID()}`;
    const guestRace = await Promise.all(
      Array.from({ length: 4 }, () =>
        jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
          headers: { 'x-guest-id': guestId },
          body: { productId: prod.id, variantId: varId, quantity: 2 },
        })
      )
    );
    const guestOk = guestRace.filter((r) => r.status === 200);
    const guestRejected = guestRace.filter((r) => r.status === 409);
    assert.equal(guestOk.length, 2); // 2 + 2 = 4 <= 5
    assert.equal(guestRejected.length, 2); // 4 + 2 = 6 > 5 rejected!
    assert.equal(await Cart.count({ where: { guestId } }), 1);

    // 3. Concurrent merges of the same guest cart into customerB -> atomic, consumed once, qty=4
    const mergeRace = await Promise.all(
      Array.from({ length: 3 }, () =>
        jsonRequest(srv.baseUrl, 'POST', '/cart/merge', {
          token: customerB.token,
          body: { guestId },
        })
      )
    );
    assert.equal(mergeRace.every((r) => r.status === 200), true);
    assert.equal(mergeRace.filter((r) => r.data.merged === true).length, 1);
    assert.equal(await Cart.count({ where: { guestId } }), 0);

    const custBCart = await jsonRequest(srv.baseUrl, 'GET', '/cart', { token: customerB.token });
    assert.equal(custBCart.data.items.length, 1);
    assert.equal(custBCart.data.items[0].quantity, 4);
  });

  it('merges guest cart across Google OAuth flow, reconciles stock caps, retains unavailable lines, and rolls back failed merges', async () => {
    const prod = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: {
        name: 'OAuth Quilt',
        category: 'Beddings',
        variants: [
          { attributes: { color: 'Sage', size: 'Single' }, price: '1200.00', stock: 4 },
          { attributes: { color: 'Rose', size: 'Queen' }, price: '1500.00', stock: 3 },
          { attributes: { color: 'Slate', size: 'King' }, price: '1900.00', stock: 2 },
        ],
      },
    });
    await Product.update({ status: 'ACTIVE' }, { where: { id: prod.id } });
    const [vSage, vRose, vSlate] = prod.variants;

    // Stub axios for Google OAuth callback
    const origPost = axios.post;
    const origGet = axios.get;
    axios.post = async () => ({ data: { access_token: 'mock_google_access_token' } });
    axios.get = async () => ({
      data: {
        id: 'google_sub_merge_1',
        email: 'oauth_merge_cust@test.local',
        given_name: 'Meera',
        family_name: 'Kaur',
        verified_email: true,
      },
    });

    let oauthToken;
    try {
      const cbRes = await fetch(`${srv.baseUrl}/auth/google/callback?code=mock_code`, {
        redirect: 'manual',
      });
      assert.equal(cbRes.status, 302);
      const location = cbRes.headers.get('location');
      assert.ok(location.includes('/oauth-success?token='));
      const parsedUrl = new URL(location);
      oauthToken = parsedUrl.searchParams.get('token');
      // Never pass guestId in redirect URL!
      assert.equal(parsedUrl.searchParams.has('guestId'), false);
    } finally {
      axios.post = origPost;
      axios.get = origGet;
    }

    // Existing OAuth user basket: Sage qty 2, Rose qty 1
    await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      token: oauthToken,
      body: { productId: prod.id, variantId: vSage.id, quantity: 2 },
    });
    await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      token: oauthToken,
      body: { productId: prod.id, variantId: vRose.id, quantity: 1 },
    });

    // Guest basket: Sage qty 4 (2+4=6 > 4 stock -> cap to 4), Slate qty 1 (then Slate disabled -> retain unavailable!)
    const guestId = `guest_${crypto.randomUUID()}`;
    await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      headers: { 'x-guest-id': guestId },
      body: { productId: prod.id, variantId: vSage.id, quantity: 4 },
    });
    await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      headers: { 'x-guest-id': guestId },
      body: { productId: prod.id, variantId: vSlate.id, quantity: 1 },
    });

    // Disable Slate before merge
    await ProductVariant.update({ isActive: false }, { where: { id: vSlate.id } });

    const mergeRes = await jsonRequest(srv.baseUrl, 'POST', '/cart/merge', {
      token: oauthToken,
      body: { guestId },
    });
    assert.equal(mergeRes.status, 200);
    assert.equal(mergeRes.data.merged, true);
    assert.equal(mergeRes.data.adjustments.length, 2);

    const mergedItems = mergeRes.data.cart.items;
    assert.equal(mergedItems.length, 3);
    assert.equal(mergedItems.find((i) => i.variantId === vSage.id).quantity, 4);
    assert.equal(mergedItems.find((i) => i.variantId === vRose.id).quantity, 1);
    const slateLine = mergedItems.find((i) => i.variantId === vSlate.id);
    assert.ok(slateLine);
    assert.equal(slateLine.isAvailable, false);

    // Failed merge rollback check: force CartItem.save failure during merge
    const rollbackGuestId = `guest_${crypto.randomUUID()}`;
    await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      headers: { 'x-guest-id': rollbackGuestId },
      body: { productId: prod.id, variantId: vRose.id, quantity: 1 },
    });
    const origSave = CartItem.prototype.save;
    CartItem.prototype.save = async function () {
      throw new Error('Simulated merge write error');
    };
    try {
      const failMerge = await jsonRequest(srv.baseUrl, 'POST', '/cart/merge', {
        token: oauthToken,
        body: { guestId: rollbackGuestId },
      });
      assert.equal(failMerge.status, 500);
    } finally {
      CartItem.prototype.save = origSave;
    }

    // Guest cart and user cart remain intact after failed merge rollback
    const intactGuest = await jsonRequest(srv.baseUrl, 'GET', '/cart', {
      headers: { 'x-guest-id': rollbackGuestId },
    });
    assert.equal(intactGuest.data.items.length, 1);
    const intactUser = await jsonRequest(srv.baseUrl, 'GET', '/cart', { token: oauthToken });
    assert.equal(intactUser.data.items.find((i) => i.variantId === vRose.id).quantity, 1);
  });

  it('supports Phase 4C persisted mixed variant+legacy checkout with HELD reservations when storefront flag is true, and blocks variant checkout when disabled', async () => {
    const legacy = await createLegacyProduct({
      sellerId: seller.user.id,
      status: 'ACTIVE',
      price: '350.00',
      pStock: 5,
    });
    const variantProd = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: { name: 'Variant Pot', category: 'Tableware', price: '750.00', stock: 5 },
    });
    await Product.update({ status: 'ACTIVE' }, { where: { id: variantProd.id } });

    const addr = {
      recipientName: 'Customer A',
      flat: '10',
      building: 'Rose Villa',
      city: 'Pune',
      state: 'Maharashtra',
      pin: '411001',
      phone: '9876543210',
    };

    // Build persisted mixed basket in DB via /cart/add
    assert.equal(
      (
        await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
          token: customerA.token,
          body: { productId: legacy.id, quantity: 1 },
        })
      ).status,
      200
    );
    assert.equal(
      (
        await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
          token: customerA.token,
          body: { productId: variantProd.id, variantId: variantProd.variants[0].id, quantity: 1 },
        })
      ).status,
      200
    );

    // 1. Client-supplied cartItems payload is rejected (server reads persisted basket only)
    const tamperedPayload = await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
      token: customerA.token,
      body: {
        idempotencyKey: crypto.randomUUID(),
        cartItems: [{ product: { id: legacy.id, name: legacy.name }, qty: 1 }],
        shippingAddress: addr,
      },
    });
    assert.equal(tamperedPayload.status, 400);
    assert.equal(await Order.count(), 0);

    // 2. When VARIANT_STOREFRONT_ENABLED is false, variant-bearing persisted basket is blocked before creating Order
    process.env.VARIANT_STOREFRONT_ENABLED = 'false';
    const disabledVariantCheckout = await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
      token: customerA.token,
      body: {
        idempotencyKey: crypto.randomUUID(),
        shippingAddress: addr,
      },
    });
    assert.equal(disabledVariantCheckout.status, 409);
    assert.equal(await Order.count(), 0);
    assert.equal(await OrderItem.count(), 0);

    // 3. When VARIANT_STOREFRONT_ENABLED is true, persisted mixed basket creates Order + 2 OrderItems + 2 HELD reservations + ₹50 shipping
    process.env.VARIANT_STOREFRONT_ENABLED = 'true';
    const mixedCheckout = await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
      token: customerA.token,
      body: {
        idempotencyKey: crypto.randomUUID(),
        shippingAddress: addr,
      },
    });
    assert.equal(mixedCheckout.status, 200);
    // ₹350 + ₹750 + ₹50 fixed shipping = ₹1150 (115000 paise)
    assert.equal(mixedCheckout.data.amount, 115000);
    assert.equal(await Order.count(), 1);
    assert.equal(await OrderItem.count(), 2);
    const held = await InventoryReservation.findAll({
      where: { orderId: mixedCheckout.data.orderId },
    });
    assert.equal(held.length, 2);
    assert.equal(held.every((r) => r.state === 'HELD'), true);
  });
});
