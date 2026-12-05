const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');

const {
  sequelize,
  ensureTestSchema,
  resetTestData,
  startTestHttpServer,
  createTestUser,
  createLegacyProduct,
  jsonRequest,
} = require('../helpers/testDb');
const { Order, OrderItem, Product, ProductImage, User } = require('../../src/models');
const productService = require('../../src/services/productService');

describe('Phase 3A Seller Workspace & Order Management Regression Tests', () => {
  let srv;
  let sellerA;
  let sellerB;
  let customer;
  let unapprovedSeller;
  let suspendedSeller;
  let admin;

  before(async () => {
    await ensureTestSchema();
    srv = await startTestHttpServer();
  });

  beforeEach(async () => {
    await resetTestData();
    sellerA = await createTestUser({ role: 'SELLER', isApprovedSeller: true, firstName: 'Asha', lastName: 'Artisan' });
    sellerB = await createTestUser({ role: 'SELLER', isApprovedSeller: true, firstName: 'Vikram', lastName: 'Maker' });
    customer = await createTestUser({ role: 'CUSTOMER', firstName: 'Meera', lastName: 'Buyer' });
    unapprovedSeller = await createTestUser({ role: 'SELLER', isApprovedSeller: false });
    suspendedSeller = await createTestUser({ role: 'SELLER', isApprovedSeller: true, isSuspended: true });
    admin = await createTestUser({ role: 'ADMIN' });
  });

  after(async () => {
    await srv.close();
    await sequelize.close();
  });

  it('enforces seller inventory isolation, mixed legacy/variant retrieval, safe deletion, and legacy managed-image guard', async () => {
    const legacyA = await createLegacyProduct({
      sellerId: sellerA.user.id,
      sku: 'LEG-CER-01',
      name: 'Legacy Ceramic Bowl',
      category: 'Ceramics',
      price: '550.00',
      pStock: 4,
      status: 'ACTIVE',
      imgs: ['/bowl.jpg', 'https://example.com/bowl-2.jpg'],
    });

    const variantDraftA = await jsonRequest(srv.baseUrl, 'POST', '/products', {
      token: sellerA.token,
      body: {
        name: 'Block Printed Cushion Cover',
        category: 'Beddings',
        variants: [
          { attributes: { color: 'Indigo', size: '16x16' }, price: '499.00', stock: 8, isActive: true },
          { attributes: { color: 'Clay', size: '16x16' }, price: '649.00', stock: 10, isActive: false },
        ],
      },
    });
    assert.equal(variantDraftA.status, 201);

    const sellerBProduct = await jsonRequest(srv.baseUrl, 'POST', '/products', {
      token: sellerB.token,
      body: { name: 'Seller B Runner', category: 'Tableware', price: '999.00', stock: 3 },
    });
    assert.equal(sellerBProduct.status, 201);

    // Inventory returns only caller's products with variants included
    const invA = await jsonRequest(srv.baseUrl, 'GET', '/products/seller', { token: sellerA.token });
    assert.equal(invA.status, 200);
    assert.equal(invA.data.length, 2);
    assert.equal(invA.data.some((p) => p.id === sellerBProduct.data.id), false);

    // Cross-seller product detail and delete are blocked
    const crossDetail = await jsonRequest(srv.baseUrl, 'GET', `/products/seller/${variantDraftA.data.id}`, {
      token: sellerB.token,
    });
    assert.equal(crossDetail.status, 404);

    const crossDelete = await jsonRequest(srv.baseUrl, 'DELETE', `/products/${variantDraftA.data.id}`, {
      token: sellerB.token,
    });
    assert.equal(crossDelete.status, 404);

    // Unpublish legacy product preserving historical category & extra images
    const unpublishRes = await jsonRequest(srv.baseUrl, 'PUT', `/products/${legacyA.id}`, {
      token: sellerA.token,
      body: {
        status: 'DRAFT',
        expectedUpdatedAt: legacyA.updatedAt.toISOString(),
      },
    });
    assert.equal(unpublishRes.status, 200);
    assert.equal(unpublishRes.data.status, 'DRAFT');
    assert.equal(unpublishRes.data.category, 'Ceramics');
    assert.deepEqual(unpublishRes.data.imgs, ['/bowl.jpg', 'https://example.com/bowl-2.jpg']);

    // Simulate legacy product upgraded to imageMode='MANAGED': raw imgs edit must be blocked (409), non-img edit succeeds
    await ProductImage.create({
      uploadedBy: sellerA.user.id,
      productId: legacyA.id,
      sortOrder: 0,
      assetId: 'asset-legacy-managed-1',
      publicId: 'coloured-corners/test/products/legacy-managed-1',
      secureUrl: 'https://res.cloudinary.com/test-cloud/image/upload/v1/coloured-corners/test/products/legacy-managed-1.png',
      state: 'ATTACHED',
    });
    await Product.update(
      {
        imageMode: 'MANAGED',
        imgs: ['https://res.cloudinary.com/test-cloud/image/upload/v1/coloured-corners/test/products/legacy-managed-1.png'],
      },
      { where: { id: legacyA.id } }
    );

    const rawOverwriteAttempt = await jsonRequest(srv.baseUrl, 'PUT', `/products/${legacyA.id}`, {
      token: sellerA.token,
      body: { imgs: ['https://example.com/hacked.jpg'] },
    });
    assert.equal(rawOverwriteAttempt.status, 409);

    const safeManagedLegacyUpdate = await jsonRequest(srv.baseUrl, 'PUT', `/products/${legacyA.id}`, {
      token: sellerA.token,
      body: { name: 'Legacy Ceramic Bowl v2', pStock: 7 },
    });
    assert.equal(safeManagedLegacyUpdate.status, 200);
    assert.equal(safeManagedLegacyUpdate.data.name, 'Legacy Ceramic Bowl v2');

    // Protected draft deletion refusal when linked to an OrderItem
    const protectedOrder = await Order.create({
      userId: customer.user.id,
      amount: '550.00',
      status: 'PAID',
      shippingAddress: {
        flat: '10B',
        building: 'Terracotta Heights',
        city: 'Jaipur',
        state: 'Rajasthan',
        pin: '302001',
        phone: '9876543210',
      },
    });
    await OrderItem.create({
      orderId: protectedOrder.id,
      productId: legacyA.id,
      quantity: 1,
      priceAtPurchase: '550.00',
    });

    const deleteConflict = await jsonRequest(srv.baseUrl, 'DELETE', `/products/${legacyA.id}`, {
      token: sellerA.token,
    });
    assert.equal(deleteConflict.status, 409);
    assert.ok(await Product.findByPk(legacyA.id));

    // Eligible draft deletion succeeds cleanly
    const deleteOk = await jsonRequest(srv.baseUrl, 'DELETE', `/products/${variantDraftA.data.id}`, {
      token: sellerA.token,
    });
    assert.equal(deleteOk.status, 200);
    assert.equal(deleteOk.data.deleted, true);
    assert.equal(await Product.findByPk(variantDraftA.data.id), null);
  });

  it('preserves seller order retrieval, fulfillment FSM, tracking updates, and auth boundaries', async () => {
    const productA = await createLegacyProduct({
      sellerId: sellerA.user.id,
      sku: 'ORD-TW-01',
      name: 'Stoneware Pitcher',
      category: 'Tableware',
      price: '1200.00',
      pStock: 10,
      status: 'ACTIVE',
    });
    const productB = await createLegacyProduct({
      sellerId: sellerB.user.id,
      sku: 'ORD-BP-02',
      name: 'Canvas Pouch',
      category: 'Bags & Pouches',
      price: '400.00',
      pStock: 10,
      status: 'ACTIVE',
    });

    const orderA = await Order.create({
      userId: customer.user.id,
      amount: '2400.00',
      status: 'PAID',
      shippingAddress: {
        flat: '402',
        building: 'Banyan Residency',
        city: 'Pune',
        state: 'Maharashtra',
        pin: '411001',
        phone: '9988776655',
      },
    });
    await OrderItem.create({
      orderId: orderA.id,
      productId: productA.id,
      quantity: 2,
      priceAtPurchase: '1200.00',
    });

    const orderB = await Order.create({
      userId: customer.user.id,
      amount: '400.00',
      status: 'PAID',
      shippingAddress: {
        flat: '11',
        building: 'Palm Grove',
        city: 'Kochi',
        state: 'Kerala',
        pin: '682001',
        phone: '9911223344',
      },
    });
    await OrderItem.create({
      orderId: orderB.id,
      productId: productB.id,
      quantity: 1,
      priceAtPurchase: '400.00',
    });

    const expiredToken = jwt.sign(
      { id: sellerA.user.id, role: 'SELLER', emailStatus: 'VERIFIED', isApprovedSeller: true },
      process.env.JWT_SECRET,
      { expiresIn: -10 }
    );

    // Order endpoint auth checks
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/orders/seller')).status, 401);
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/orders/seller', { token: expiredToken })).status, 401);
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/orders/seller', { token: customer.token })).status, 403);
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/orders/seller', { token: unapprovedSeller.token })).status, 403);
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/orders/seller', { token: suspendedSeller.token })).status, 403);

    // Centralized internal fulfillment: both approved Seller A and Admin receive all studio orders (Order A & Order B)
    const sellerOrdersRes = await jsonRequest(srv.baseUrl, 'GET', '/orders/seller', { token: sellerA.token });
    assert.equal(sellerOrdersRes.status, 200);
    assert.equal(sellerOrdersRes.data.length, 2);
    const sellerOrderA = sellerOrdersRes.data.find((o) => o.id === orderA.id);
    assert.ok(sellerOrderA);
    assert.equal(sellerOrderA.items[0].product.sku, 'ORD-TW-01');

    const adminOrdersRes = await jsonRequest(srv.baseUrl, 'GET', '/orders/seller', { token: admin.token });
    assert.equal(adminOrdersRes.status, 200);
    assert.equal(adminOrdersRes.data.length, 2);

    // Fulfillment FSM: PAID -> PROCESSING -> SHIPPED (with carrier/trackingId) -> DELIVERED
    const procRes = await jsonRequest(srv.baseUrl, 'PUT', `/orders/${orderA.id}/status`, {
      token: sellerA.token,
      body: { status: 'PROCESSING' },
    });
    assert.equal(procRes.status, 200);
    assert.equal(procRes.data.status, 'PROCESSING');

    const shipRes = await jsonRequest(srv.baseUrl, 'PUT', `/orders/${orderA.id}/status`, {
      token: sellerA.token,
      body: { status: 'SHIPPED', carrier: 'BlueDart', trackingId: 'BD-998877' },
    });
    assert.equal(shipRes.status, 200);
    assert.equal(shipRes.data.status, 'SHIPPED');
    assert.equal(shipRes.data.carrier, 'BlueDart');
    assert.equal(shipRes.data.trackingId, 'BD-998877');

    const delivRes = await jsonRequest(srv.baseUrl, 'PUT', `/orders/${orderA.id}/status`, {
      token: sellerA.token,
      body: { status: 'DELIVERED' },
    });
    assert.equal(delivRes.status, 200);
    assert.equal(delivRes.data.status, 'DELIVERED');

    // Terminal state rejects further transitions
    const illegalRes = await jsonRequest(srv.baseUrl, 'PUT', `/orders/${orderA.id}/status`, {
      token: sellerA.token,
      body: { status: 'SHIPPED' },
    });
    assert.equal(illegalRes.status, 400);

    // Live seller revocation immediately blocks order & product operations
    await User.update({ isApprovedSeller: false }, { where: { id: sellerA.user.id } });
    const revokedOrdersRes = await jsonRequest(srv.baseUrl, 'GET', '/orders/seller', { token: sellerA.token });
    assert.equal(revokedOrdersRes.status, 403);
  });

  it('enforces aggregate variant stock INT4 boundaries cleanly on create and update without partial writes', async () => {
    const MAX_PG_INT = 2147483647;

    // 1. Valid boundary: enabled sum === MAX_PG_INT while a disabled variant also holds stock
    const atBoundaryRes = await jsonRequest(srv.baseUrl, 'POST', '/products', {
      token: sellerA.token,
      body: {
        name: 'Boundary Stock Product',
        category: 'Tableware',
        facets: { material: 'Clay', weave: 'Hand-spun' },
        variants: [
          { attributes: { color: 'Sand' }, price: '299.00', stock: 2147483640, isActive: true },
          { attributes: { color: 'Clay' }, price: '349.00', stock: 7, isActive: true },
          { attributes: { color: 'Obsidian' }, price: '399.00', stock: 500, isActive: false },
        ],
      },
    });
    assert.equal(atBoundaryRes.status, 201);
    assert.equal(atBoundaryRes.data.pStock, MAX_PG_INT);

    const sandVariant = atBoundaryRes.data.variants.find((v) => v.attributes.color === 'Sand');
    const clayVariant = atBoundaryRes.data.variants.find((v) => v.attributes.color === 'Clay');
    const obsidianVariant = atBoundaryRes.data.variants.find((v) => v.attributes.color === 'Obsidian');

    // 2. Overflow on POST /products (enabled sum > MAX_PG_INT) returns 400 with zero partial rows
    const postOverflow = await jsonRequest(srv.baseUrl, 'POST', '/products', {
      token: sellerA.token,
      body: {
        name: 'Overflow Creation Attempt',
        category: 'Tableware',
        variants: [
          { attributes: { color: 'A' }, price: '100.00', stock: 2147483640, isActive: true },
          { attributes: { color: 'B' }, price: '100.00', stock: 8, isActive: true },
        ],
      },
    });
    assert.equal(postOverflow.status, 400);
    assert.match(postOverflow.data.message, /cannot exceed 2147483647/);

    const invAfterOverflowCreate = await jsonRequest(srv.baseUrl, 'GET', '/products/seller', {
      token: sellerA.token,
    });
    assert.equal(invAfterOverflowCreate.data.length, 1);

    // 3. Overflow on PUT /products/:id (re-enabling Obsidian or increasing Clay stock) fails atomically with 400
    const putOverflow = await jsonRequest(srv.baseUrl, 'PUT', `/products/${atBoundaryRes.data.id}`, {
      token: sellerA.token,
      body: {
        expectedUpdatedAt: atBoundaryRes.data.updatedAt,
        variants: [
          { id: clayVariant.id, stock: 8 },
        ],
      },
    });
    assert.equal(putOverflow.status, 400);
    assert.match(putOverflow.data.message, /cannot exceed 2147483647/);

    const reloaded = await jsonRequest(srv.baseUrl, 'GET', `/products/seller/${atBoundaryRes.data.id}`, {
      token: sellerA.token,
    });
    assert.equal(reloaded.status, 200);
    assert.equal(reloaded.data.pStock, MAX_PG_INT);
    assert.equal(reloaded.data.variants.find((v) => v.id === clayVariant.id).stock, 7);

    // 4. Valid update preserving unknown facets, null-deleting material, and removing one variant
    const validUpdate = await jsonRequest(srv.baseUrl, 'PUT', `/products/${atBoundaryRes.data.id}`, {
      token: sellerA.token,
      body: {
        expectedUpdatedAt: reloaded.data.updatedAt,
        facets: { material: null, countryOfOrigin: 'India' },
        variants: [{ id: sandVariant.id, stock: 10 }],
        removeVariantIds: [obsidianVariant.id],
      },
    });
    assert.equal(validUpdate.status, 200);
    assert.equal(validUpdate.data.pStock, 17);
    assert.equal(validUpdate.data.variants.length, 2);
    assert.deepEqual(validUpdate.data.facets, { weave: 'Hand-spun', countryOfOrigin: 'India' });
    assert.equal(validUpdate.data.variants.find((v) => v.id === sandVariant.id).sku, sandVariant.sku);
  });

  it('persists simple isActive=false availability, sparse configurable matrices, stale-version 409, and revoked seller 403', async () => {
    // 1. Simple product created with disabled default variant (isActive: false)
    const createDisabledSimple = await jsonRequest(srv.baseUrl, 'POST', '/products', {
      token: sellerA.token,
      body: {
        name: 'Disabled Simple Cushion',
        category: 'Beddings',
        variants: [
          {
            attributes: {},
            price: '549.00',
            stock: 15,
            isActive: false,
          },
        ],
      },
    });
    assert.equal(createDisabledSimple.status, 201, JSON.stringify(createDisabledSimple.data));
    assert.equal(createDisabledSimple.data.status, 'DRAFT');
    assert.equal(createDisabledSimple.data.pStock, 0);
    assert.equal(createDisabledSimple.data.variants.length, 1);
    assert.equal(createDisabledSimple.data.variants[0].isActive, false);
    assert.equal(createDisabledSimple.data.variants[0].stock, 15);

    const originalSimpleVar = createDisabledSimple.data.variants[0];

    // Excluded from public /products while DRAFT
    const publicList = await jsonRequest(srv.baseUrl, 'GET', '/products');
    assert.equal(publicList.status, 200);
    assert.equal(
      publicList.data.some((p) => p.id === createDisabledSimple.data.id),
      false
    );

    // Update keeping isActive: false (preserving UUID and SKU), then re-enable
    const stillDisabledUpdate = await jsonRequest(
      srv.baseUrl,
      'PUT',
      `/products/${createDisabledSimple.data.id}`,
      {
        token: sellerA.token,
        body: {
          expectedUpdatedAt: createDisabledSimple.data.updatedAt,
          variants: [
            {
              id: originalSimpleVar.id,
              price: '575.00',
              stock: 15,
              isActive: false,
            },
          ],
        },
      }
    );
    assert.equal(stillDisabledUpdate.status, 200);
    assert.equal(stillDisabledUpdate.data.pStock, 0);
    assert.equal(stillDisabledUpdate.data.variants[0].isActive, false);
    assert.equal(stillDisabledUpdate.data.variants[0].sku, originalSimpleVar.sku);

    const reEnableUpdate = await jsonRequest(
      srv.baseUrl,
      'PUT',
      `/products/${createDisabledSimple.data.id}`,
      {
        token: sellerA.token,
        body: {
          expectedUpdatedAt: stillDisabledUpdate.data.updatedAt,
          variants: [
            {
              id: originalSimpleVar.id,
              isActive: true,
            },
          ],
        },
      }
    );
    assert.equal(reEnableUpdate.status, 200);
    assert.equal(reEnableUpdate.data.pStock, 15);
    assert.equal(reEnableUpdate.data.variants[0].isActive, true);

    // 2. Stale expectedUpdatedAt concurrency conflict (409)
    const staleUpdateRes = await jsonRequest(
      srv.baseUrl,
      'PUT',
      `/products/${createDisabledSimple.data.id}`,
      {
        token: sellerA.token,
        body: {
          expectedUpdatedAt: createDisabledSimple.data.updatedAt,
          name: 'Should Fail Stale Version',
        },
      }
    );
    assert.equal(staleUpdateRes.status, 409);
    assert.match(staleUpdateRes.data.message, /modified since it was loaded/i);

    // 3. Sparse configurable product round-trip (Red/Blue x S/M excluding Blue+M)
    const sparseCreate = await jsonRequest(srv.baseUrl, 'POST', '/products', {
      token: sellerA.token,
      body: {
        name: 'Sparse Ceramic Vase Set',
        category: 'Tableware',
        variants: [
          { attributes: { color: 'Red', size: 'S' }, price: '700.00', stock: 3, isActive: true },
          { attributes: { color: 'Red', size: 'M' }, price: '900.00', stock: 2, isActive: true },
          { attributes: { color: 'Blue', size: 'S' }, price: '750.00', stock: 5, isActive: true },
        ],
      },
    });
    assert.equal(sparseCreate.status, 201, JSON.stringify(sparseCreate.data));
    assert.equal(sparseCreate.data.variants.length, 3);
    assert.equal(sparseCreate.data.pStock, 10);

    const fetchedSparse = await jsonRequest(srv.baseUrl, 'GET', `/products/seller/${sparseCreate.data.id}`, {
      token: sellerA.token,
    });
    assert.equal(fetchedSparse.status, 200);
    assert.equal(fetchedSparse.data.variants.length, 3);

    // 4. Mid-session seller privilege revocation returns 403 and fails closed
    await User.update({ isApprovedSeller: false }, { where: { id: sellerB.user.id } });
    const afterRevokeRes = await jsonRequest(srv.baseUrl, 'GET', '/products/seller', {
      token: sellerB.token,
    });
    assert.equal(afterRevokeRes.status, 403);
  });

  it('handles post-commit product creation and update retrieval failures without rolling back committed transactions', async () => {
    // 1. Simulate post-commit getSellerProductById failure on createManagedProduct
    const createdFromFallback = await productService.createManagedProduct({
      sellerId: sellerA.user.id,
      payload: {
        name: 'Post-Commit Fallback Vessel',
        category: 'Tableware',
        variants: [
          {
            attributes: {},
            price: '799.00',
            stock: 9,
            isActive: true,
          },
        ],
      },
      retrieveProduct: async () => {
        throw new Error('Simulated transient post-commit read failure');
      },
    });

    assert.ok(createdFromFallback.id);
    assert.equal(createdFromFallback.name, 'Post-Commit Fallback Vessel');
    assert.equal(createdFromFallback.toJSON().variants.length, 1);

    // Must commit exactly 1 product (zero duplicate SKU retries and zero rollback crash)
    const createdCount = await Product.count({
      where: { sellerId: sellerA.user.id, name: 'Post-Commit Fallback Vessel' },
    });
    assert.equal(createdCount, 1);

    // 2. Simulate post-commit retrieval failure on updateManagedProduct (with LEGACY imageMode fallback -> returns updated product)
    const legacyUpdated = await productService.updateManagedProduct({
      productId: createdFromFallback.id,
      sellerId: sellerA.user.id,
      payload: {
        expectedUpdatedAt: new Date(createdFromFallback.updatedAt).toISOString(),
        name: 'Post-Commit Updated Vessel',
      },
      retrieveProduct: async () => {
        throw new Error('Simulated update read timeout');
      },
    });
    assert.equal(legacyUpdated.name, 'Post-Commit Updated Vessel');

    // 3. When MANAGED images were not reloaded in update transaction, committed update still persists cleanly and throws 503 committed=true
    const createdManaged = await Product.findByPk(createdFromFallback.id);
    createdManaged.imageMode = 'MANAGED';
    await createdManaged.save();

    let thrownUpdateErr = null;
    try {
      await productService.updateManagedProduct({
        productId: createdFromFallback.id,
        sellerId: sellerA.user.id,
        payload: {
          expectedUpdatedAt: new Date(createdManaged.updatedAt).toISOString(),
          name: 'Post-Commit Managed No-Reload',
        },
        retrieveProduct: async () => {
          throw new Error('Simulated post-commit read error');
        },
      });
    } catch (err) {
      thrownUpdateErr = err;
    }

    assert.ok(thrownUpdateErr);
    assert.equal(thrownUpdateErr.isAppError, true);
    assert.equal(thrownUpdateErr.status, 503);
    assert.equal(thrownUpdateErr.committed, true);
    assert.match(thrownUpdateErr.message, /changes were saved/i);

    const persistedAfter503 = await Product.findByPk(createdFromFallback.id);
    assert.equal(persistedAfter503.name, 'Post-Commit Managed No-Reload');
  });
});
