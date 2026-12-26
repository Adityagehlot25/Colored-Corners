const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const jwt = require('jsonwebtoken');

const execFileAsync = promisify(execFile);

const {
  sequelize,
  ensureTestSchema,
  resetTestData,
  startTestHttpServer,
  createTestUser,
  createLegacyProduct,
  jsonRequest,
} = require('../helpers/testDb');
const { User, Product, ProductVariant, ProductImage, Cart, CartItem } = require('../../src/models');

async function withVariantStorefrontFlag(enabled, fn) {
  const prev = process.env.VARIANT_STOREFRONT_ENABLED;
  process.env.VARIANT_STOREFRONT_ENABLED = enabled ? 'true' : 'false';
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.VARIANT_STOREFRONT_ENABLED;
    else process.env.VARIANT_STOREFRONT_ENABLED = prev;
  }
}

describe('Authorization & Adversarial Security Tests', () => {
  let srv;
  let customer;
  let sellerA;
  let sellerB;
  let unapprovedSeller;
  let admin;
  let suspendedSeller;
  let unverifiedSeller;

  before(async () => {
    await ensureTestSchema();
    srv = await startTestHttpServer();
  });

  beforeEach(async () => {
    await resetTestData();
    customer = await createTestUser({ role: 'CUSTOMER' });
    sellerA = await createTestUser({ role: 'SELLER', isApprovedSeller: true });
    sellerB = await createTestUser({ role: 'SELLER', isApprovedSeller: true });
    unapprovedSeller = await createTestUser({ role: 'SELLER', isApprovedSeller: false });
    admin = await createTestUser({ role: 'ADMIN' });
    suspendedSeller = await createTestUser({ role: 'SELLER', isApprovedSeller: true, isSuspended: true });
    unverifiedSeller = await createTestUser({
      role: 'SELLER',
      isApprovedSeller: true,
      emailStatus: 'UNVERIFIED',
    });
  });

  after(async () => {
    await srv.close();
    await sequelize.close();
  });

  it('enforces auth & internal-seller authorization matrix across all private product endpoints', async () => {
    const sellerAProductRes = await jsonRequest(srv.baseUrl, 'POST', '/products', {
      token: sellerA.token,
      body: { name: 'Seller A Vase', category: 'Tableware', price: '999.00', stock: 5 },
    });
    assert.equal(sellerAProductRes.status, 201);
    const productA = sellerAProductRes.data;

    const sellerBProductRes = await jsonRequest(srv.baseUrl, 'POST', '/products', {
      token: sellerB.token,
      body: { name: 'Seller B Pouch', category: 'Bags & Pouches', price: '799.00', stock: 3 },
    });
    assert.equal(sellerBProductRes.status, 201);
    const productB = sellerBProductRes.data;

    const expiredToken = jwt.sign(
      { id: sellerA.user.id, role: 'SELLER', emailStatus: 'VERIFIED', isApprovedSeller: true },
      process.env.JWT_SECRET,
      { expiresIn: -10 }
    );

    const authChecks = [
      { label: 'Unauthenticated GET /products/seller', method: 'GET', path: '/products/seller', token: null, expected: 401 },
      { label: 'Invalid JWT POST /products', method: 'POST', path: '/products', token: 'invalid.jwt.here', body: {}, expected: 401 },
      { label: 'Expired JWT GET /products/seller', method: 'GET', path: '/products/seller', token: expiredToken, expected: 401 },
      { label: 'Customer POST /products', method: 'POST', path: '/products', token: customer.token, body: { name: 'X', category: 'Tableware', price: '100', stock: 1 }, expected: 403 },
      { label: 'Unapproved legacy SELLER GET /products/seller', method: 'GET', path: '/products/seller', token: unapprovedSeller.token, expected: 403 },
      { label: 'Unapproved legacy SELLER POST /products', method: 'POST', path: '/products', token: unapprovedSeller.token, body: { name: 'X', category: 'Tableware', price: '100', stock: 1 }, expected: 403 },
      { label: 'Suspended approved seller GET /products/seller', method: 'GET', path: '/products/seller', token: suspendedSeller.token, expected: 403 },
      { label: 'Unverified approved seller POST /products', method: 'POST', path: '/products', token: unverifiedSeller.token, body: { name: 'X', category: 'Tableware', price: '100', stock: 1 }, expected: 403 },
      { label: 'Cross-seller GET /products/seller/:id', method: 'GET', path: `/products/seller/${productA.id}`, token: sellerB.token, expected: 404 },
      { label: 'Cross-seller PUT /products/:id', method: 'PUT', path: `/products/${productA.id}`, token: sellerB.token, body: { name: 'Hijacked' }, expected: 404 },
      { label: 'Cross-seller DELETE /products/:id', method: 'DELETE', path: `/products/${productA.id}`, token: sellerB.token, expected: 404 },
      { label: 'Admin cannot silently mutate Seller A product', method: 'PUT', path: `/products/${productA.id}`, token: admin.token, body: { name: 'Admin Override' }, expected: 404 },
      { label: 'Cross-parent variant ID injection', method: 'PUT', path: `/products/${productA.id}`, token: sellerA.token, body: { variants: [{ id: productB.variants[0].id, price: '1.00' }] }, expected: 404 },
    ];

    for (const check of authChecks) {
      const res = await jsonRequest(srv.baseUrl, check.method, check.path, {
        token: check.token,
        body: check.body,
      });
      assert.equal(res.status, check.expected, `${check.label}: expected ${check.expected}, got ${res.status}`);
    }

    // Verify Admin CAN manage their own products
    const adminOwnRes = await jsonRequest(srv.baseUrl, 'POST', '/products', {
      token: admin.token,
      body: { name: 'Admin Own Cushion', category: 'Beddings', price: '1299.00', stock: 4 },
    });
    assert.equal(adminOwnRes.status, 201);

    // Verify Seller A's product was never altered
    const reloadA = await Product.findByPk(productA.id, { include: [{ model: ProductVariant, as: 'variants' }] });
    assert.equal(reloadA.name, 'Seller A Vase');
    assert.equal(reloadA.variants[0].price, '999.00');
  });

  it('supports live admin seller approval and immediate revocation even with existing JWT', async () => {
    // Initially unapprovedSeller is blocked
    const beforeApprove = await jsonRequest(srv.baseUrl, 'GET', '/products/seller', {
      token: unapprovedSeller.token,
    });
    assert.equal(beforeApprove.status, 403);

    // Customer cannot call admin provisioning endpoint
    const custAttempt = await jsonRequest(srv.baseUrl, 'PUT', `/admin/sellers/${unapprovedSeller.user.id}/approve`, {
      token: customer.token,
    });
    assert.equal(custAttempt.status, 403);

    // Admin approves unapprovedSeller
    const approveRes = await jsonRequest(srv.baseUrl, 'PUT', `/admin/sellers/${unapprovedSeller.user.id}/approve`, {
      token: admin.token,
    });
    assert.equal(approveRes.status, 200);
    assert.equal(approveRes.data.user.isApprovedSeller, true);
    assert.equal(approveRes.data.user.sellerApprovedBy, admin.user.id);

    // Existing token now works immediately because protect re-fetches DB user
    const afterApprove = await jsonRequest(srv.baseUrl, 'GET', '/products/seller', {
      token: unapprovedSeller.token,
    });
    assert.equal(afterApprove.status, 200);

    // Admin revokes access -> immediate 403 without needing JWT expiry, account not deleted/suspended
    const revokeRes = await jsonRequest(srv.baseUrl, 'PUT', `/admin/sellers/${unapprovedSeller.user.id}/revoke`, {
      token: admin.token,
    });
    assert.equal(revokeRes.status, 200);
    assert.equal(revokeRes.data.user.isApprovedSeller, false);

    const afterRevoke = await jsonRequest(srv.baseUrl, 'GET', '/products/seller', {
      token: unapprovedSeller.token,
    });
    assert.equal(afterRevoke.status, 403);

    const dbUser = await User.findByPk(unapprovedSeller.user.id);
    assert.equal(dbUser.isSuspended, false);

    // Also verify controlled CLI script approve & revoke against test DB
    const scriptPath = path.resolve(__dirname, '../../scripts/manage-seller.js');
    const cliEnv = { ...process.env, DATABASE_URL: process.env.DATABASE_URL };

    await execFileAsync(process.execPath, [scriptPath, 'approve', '--email', unapprovedSeller.user.email], {
      env: cliEnv,
    });
    const afterCliApprove = await jsonRequest(srv.baseUrl, 'GET', '/products/seller', {
      token: unapprovedSeller.token,
    });
    assert.equal(afterCliApprove.status, 200);

    await execFileAsync(process.execPath, [scriptPath, 'revoke', '--email', unapprovedSeller.user.email], {
      env: cliEnv,
    });
    const afterCliRevoke = await jsonRequest(srv.baseUrl, 'GET', '/products/seller', {
      token: unapprovedSeller.token,
    });
    assert.equal(afterCliRevoke.status, 403);
  });

  it('blocks public role escalation via /auth/register and /auth/update-role', async () => {
    const initialUserCount = await User.count();

    const regSeller = await jsonRequest(srv.baseUrl, 'POST', '/auth/register', {
      body: {
        email: 'escalate_seller@test.local',
        password: 'BlockedEscalationPass!2026',
        firstName: 'Bad',
        lastName: 'Actor',
        role: 'SELLER',
      },
    });
    assert.equal(regSeller.status, 403);

    const regAdmin = await jsonRequest(srv.baseUrl, 'POST', '/auth/register', {
      body: {
        email: 'escalate_admin@test.local',
        password: 'BlockedEscalationPass!2026',
        firstName: 'Bad',
        lastName: 'Actor',
        role: 'ADMIN',
      },
    });
    assert.equal(regAdmin.status, 403);
    assert.equal(await User.count(), initialUserCount);

    const updateSeller = await jsonRequest(srv.baseUrl, 'PUT', '/auth/update-role', {
      token: customer.token,
      body: { role: 'SELLER' },
    });
    assert.equal(updateSeller.status, 403);

    const updateAdmin = await jsonRequest(srv.baseUrl, 'PUT', '/auth/update-role', {
      token: customer.token,
      body: { role: 'ADMIN' },
    });
    assert.equal(updateAdmin.status, 403);

    const reloadedCustomer = await User.findByPk(customer.user.id);
    assert.equal(reloadedCustomer.role, 'CUSTOMER');
    assert.equal(reloadedCustomer.isApprovedSeller, false);
  });

  it('rejects protected-field tampering, mass assignment, malformed IDs, and unexpected nested payloads', async () => {
    const created = await jsonRequest(srv.baseUrl, 'POST', '/products', {
      token: sellerA.token,
      body: { name: 'Protected Test', category: 'Tableware', price: '500.00', stock: 5 },
    });
    const product = created.data;

    const badPayloads = [
      { sellerId: sellerB.user.id },
      { averageRating: 5.0, totalReviews: 999 },
      { average_rating: 5.0, review_count: 999 },
      { inventoryMode: 'LEGACY' },
      { pStock: 999 },
      { price: '1.00' },
      { sku: 'CUSTOM-PARENT-OVERRIDE' },
      { unknownExtraField: 'evil' },
      { variants: [{ id: product.variants[0].id, productId: product.id, price: '500.00' }] },
      { facets: { badNested: { deep: { object: true } } } },
    ];

    for (const payload of badPayloads) {
      const res = await jsonRequest(srv.baseUrl, 'PUT', `/products/${product.id}`, {
        token: sellerA.token,
        body: payload,
      });
      assert.equal(res.status, 400, `Expected 400 for payload ${JSON.stringify(payload)}, got ${res.status}`);
    }

    // Malformed UUIDs and SQL-like path strings
    for (const badId of ['not-a-uuid', "1' OR '1'='1", '12345']) {
      const getPriv = await jsonRequest(srv.baseUrl, 'GET', `/products/seller/${encodeURIComponent(badId)}`, {
        token: sellerA.token,
      });
      assert.equal(getPriv.status, 400);

      const putPriv = await jsonRequest(srv.baseUrl, 'PUT', `/products/${encodeURIComponent(badId)}`, {
        token: sellerA.token,
        body: { name: 'Test' },
      });
      assert.equal(putPriv.status, 400);
    }

    const reloaded = await Product.findByPk(product.id);
    assert.equal(reloaded.sellerId, sellerA.user.id);
    assert.equal(reloaded.inventoryMode, 'VARIANT');
    assert.equal(Number(reloaded.averageRating), 0);
    assert.equal(reloaded.totalReviews, 0);
  });

  it('prevents variant-managed drafts and unpublished products from entering public catalog, cart, or checkout', async () => {
    const shippingAddress = {
      recipientName: 'Security Test Customer',
      flat: '12A',
      building: 'Rose Residency',
      city: 'Mumbai',
      state: 'Maharashtra',
      pin: '400001',
      phone: '9876543210',
    };

    // 1. REAL DRAFT privacy applies in BOTH modes (never visible, 404 detail, rejected by cart & checkout even with valid variantId)
    const draftCustomer = await createTestUser({ role: 'CUSTOMER', email: 'sec_draft@test.local' });
    const draftRes = await jsonRequest(srv.baseUrl, 'POST', '/products', {
      token: sellerA.token,
      body: { name: 'True Private Draft', category: 'Beddings', price: '1899.00', stock: 10 },
    });
    assert.equal(draftRes.status, 201);
    const trueDraft = draftRes.data;
    const draftVariant = await ProductVariant.findOne({ where: { productId: trueDraft.id } });

    const draftList = await jsonRequest(srv.baseUrl, 'GET', '/products');
    assert.equal(draftList.status, 200);
    assert.equal(draftList.data.some((p) => p.id === trueDraft.id), false);
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', `/products/${trueDraft.id}`)).status, 404);
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
        token: draftCustomer.token,
        body: { productId: trueDraft.id, variantId: draftVariant.id, quantity: 1 },
      })).status,
      409
    );
    const draftCart = await Cart.create({ userId: draftCustomer.user.id });
    const draftCartItem = await CartItem.create({
      cartId: draftCart.id,
      productId: trueDraft.id,
      variantId: draftVariant.id,
      quantity: 1,
    });
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
        token: draftCustomer.token,
        body: { idempotencyKey: crypto.randomUUID(), shippingAddress },
      })).status,
      409
    );
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'POST', '/orders/checkout', {
        token: draftCustomer.token,
        body: { idempotencyKey: crypto.randomUUID(), shippingAddress },
      })).status,
      409
    );
    await draftCartItem.destroy();

    // 2. FLAG OFF: Even if a VARIANT row is forced ACTIVE in SQL, public endpoints, cart, and both checkout endpoints MUST reject it
    const offCustomer = await createTestUser({ role: 'CUSTOMER', email: 'sec_off@test.local' });
    const forcedRes = await jsonRequest(srv.baseUrl, 'POST', '/products', {
      token: sellerA.token,
      body: { name: 'Forced Active Variant', category: 'Beddings', price: '1899.00', stock: 10 },
    });
    const forcedProd = forcedRes.data;
    const forcedVariant = await ProductVariant.findOne({ where: { productId: forcedProd.id } });
    await Product.update({ status: 'ACTIVE' }, { where: { id: forcedProd.id } });

    await withVariantStorefrontFlag(false, async () => {
      const pubList = await jsonRequest(srv.baseUrl, 'GET', '/products');
      assert.equal(pubList.status, 200);
      assert.equal(pubList.data.some((p) => p.id === forcedProd.id), false);
      assert.equal((await jsonRequest(srv.baseUrl, 'GET', `/products/${forcedProd.id}`)).status, 404);
      assert.equal(
        (await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
          token: offCustomer.token,
          body: { productId: forcedProd.id, quantity: 1 },
        })).status,
        409
      );

      const seededCart = await Cart.create({ userId: offCustomer.user.id });
      const seededItem = await CartItem.create({
        cartId: seededCart.id,
        productId: forcedProd.id,
        variantId: forcedVariant.id,
        quantity: 1,
      });
      assert.equal(
        (await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
          token: offCustomer.token,
          body: { idempotencyKey: crypto.randomUUID(), shippingAddress },
        })).status,
        409
      );
      assert.equal(
        (await jsonRequest(srv.baseUrl, 'POST', '/orders/checkout', {
          token: offCustomer.token,
          body: { idempotencyKey: crypto.randomUUID(), shippingAddress },
        })).status,
        409
      );
      await seededItem.destroy();
    });

    // 3. FLAG ON: Legitimately published configurable variant product enforces variantId, ownership, disabled-variant guard, and valid purchase
    const onCustomer = await createTestUser({ role: 'CUSTOMER', email: 'sec_on@test.local' });
    const otherProdRes = await jsonRequest(srv.baseUrl, 'POST', '/products', {
      token: sellerB.token,
      body: { name: 'Foreign Owner Item', category: 'Tableware', price: '299.00', stock: 4 },
    });
    const foreignVariant = otherProdRes.data.variants[0];

    await withVariantStorefrontFlag(true, async () => {
      const cfgRes = await jsonRequest(srv.baseUrl, 'POST', '/products', {
        token: sellerA.token,
        body: {
          name: 'Published Linen Throw',
          category: 'Beddings',
          variants: [
            { attributes: { color: 'Terracotta', size: 'Medium' }, price: '1499.00', stock: 5, isActive: true },
            { attributes: { color: 'Slate', size: 'Large' }, price: '1799.00', stock: 3, isActive: false },
          ],
        },
      });
      assert.equal(cfgRes.status, 201);
      const cfgId = cfgRes.data.id;
      const enabledVar = cfgRes.data.variants.find((v) => v.isActive);
      const disabledVar = cfgRes.data.variants.find((v) => !v.isActive);

      const readyImg = await ProductImage.create({
        uploadedBy: sellerA.user.id,
        publicId: 'coloured-corners/test/products/sec-throw-img',
        assetId: 'mock_asset_sec_throw_1',
        secureUrl: 'https://res.cloudinary.com/test-cloud/image/upload/v1700000002/coloured-corners/test/products/sec-throw-img.png',
        version: '1700000002',
        format: 'png',
        width: 800,
        height: 800,
        bytes: 12345,
        state: 'READY',
      });

      const pubCfg = await jsonRequest(srv.baseUrl, 'PUT', `/products/${cfgId}`, {
        token: sellerA.token,
        body: {
          desc: 'Woven cotton throw.',
          imageAssetIds: [readyImg.id],
          status: 'ACTIVE',
        },
      });
      assert.equal(pubCfg.status, 200);

      // Public visibility once legitimately published
      const pubOnList = await jsonRequest(srv.baseUrl, 'GET', '/products');
      assert.equal(pubOnList.status, 200);
      assert.equal(pubOnList.data.some((p) => p.id === cfgId), true);
      assert.equal((await jsonRequest(srv.baseUrl, 'GET', `/products/${cfgId}`)).status, 200);

      // Missing variantId rejected (400)
      assert.equal(
        (await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
          token: onCustomer.token,
          body: { productId: cfgId, quantity: 1 },
        })).status,
        400
      );

      // Foreign-product variantId rejected (400/404/409)
      const foreignAdd = await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
        token: onCustomer.token,
        body: { productId: cfgId, variantId: foreignVariant.id, quantity: 1 },
      });
      assert.equal([400, 404, 409].includes(foreignAdd.status), true);

      // Disabled variant rejected (409)
      assert.equal(
        (await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
          token: onCustomer.token,
          body: { productId: cfgId, variantId: disabledVar.id, quantity: 1 },
        })).status,
        409
      );

      // Valid enabled variant adds and initiates checkout cleanly
      assert.equal(
        (await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
          token: onCustomer.token,
          body: { productId: cfgId, variantId: enabledVar.id, quantity: 1 },
        })).status,
        200
      );
      const validChk = await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
        token: onCustomer.token,
        body: { idempotencyKey: crypto.randomUUID(), shippingAddress },
      });
      assert.equal(validChk.status, 200);
    });

    // 4. Unpublished legacy product in an existing cart: cart stays intact & removable, checkout blocked
    const legacyProd = await createLegacyProduct({
      sellerId: sellerA.user.id,
      status: 'ACTIVE',
      pStock: 5,
      price: '450.00',
    });
    const addLegacy = await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      token: customer.token,
      body: { productId: legacyProd.id, quantity: 1 },
    });
    assert.equal(addLegacy.status, 200);

    // Seller unpublishes legacy product
    const unpub = await jsonRequest(srv.baseUrl, 'PUT', `/products/${legacyProd.id}`, {
      token: sellerA.token,
      body: { status: 'DRAFT' },
    });
    assert.equal(unpub.status, 200);

    assert.equal((await jsonRequest(srv.baseUrl, 'GET', `/products/${legacyProd.id}`)).status, 404);
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
        token: customer.token,
        body: { productId: legacyProd.id, quantity: 1 },
      })).status,
      409
    );
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'POST', '/payments/checkout', {
        token: customer.token,
        body: {
          idempotencyKey: crypto.randomUUID(),
          shippingAddress,
        },
      })).status,
      409
    );

    // Cart remains readable with unavailability info and item can still be removed
    const cartRead = await jsonRequest(srv.baseUrl, 'GET', '/cart', { token: customer.token });
    assert.equal(cartRead.status, 200);
    assert.equal(cartRead.data.items.length, 1);
    assert.equal(cartRead.data.items[0].isAvailable, false);

    const removeStale = await jsonRequest(srv.baseUrl, 'DELETE', `/cart/remove/${legacyProd.id}`, {
      token: customer.token,
    });
    assert.equal(removeStale.status, 200);
  });
});
