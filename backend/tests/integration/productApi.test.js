const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const {
  sequelize,
  ensureTestSchema,
  resetTestData,
  startTestHttpServer,
  createTestUser,
  createLegacyProduct,
  jsonRequest,
} = require('../helpers/testDb');
const { Product, ProductVariant, ProductImage, Order, OrderItem, Cart, CartItem, Review } = require('../../src/models');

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

describe('Functional API Tests: Product & Variant Management', () => {
  let srv;
  let seller;
  let customer;

  before(async () => {
    await ensureTestSchema();
    srv = await startTestHttpServer();
  });

  beforeEach(async () => {
    await resetTestData();
    seller = await createTestUser({ role: 'SELLER', isApprovedSeller: true });
    customer = await createTestUser({ role: 'CUSTOMER' });
  });

  after(async () => {
    await srv.close();
    await sequelize.close();
  });

  it('creates simple, color-only, size-only, and selected size+color products with persistence reload', async () => {
    // 1. Simple product (default variant)
    const simpleRes = await jsonRequest(srv.baseUrl, 'POST', '/products', {
      token: seller.token,
      body: {
        name: 'Terracotta Tea Cup',
        category: 'Tableware',
        desc: 'Hand-glazed mug',
        price: '450.00',
        stock: 12,
      },
    });
    assert.equal(simpleRes.status, 201);
    assert.equal(simpleRes.data.inventoryMode, 'VARIANT');
    assert.equal(simpleRes.data.status, 'DRAFT');
    assert.equal(simpleRes.data.isPre, false);
    assert.match(simpleRes.data.sku, /^PRD-TW-/);
    assert.equal(simpleRes.data.variants.length, 1);
    assert.deepEqual(simpleRes.data.variants[0].attributes, {});
    assert.equal(simpleRes.data.variants[0].price, '450.00');
    assert.equal(simpleRes.data.variants[0].stock, 12);
    assert.match(simpleRes.data.variants[0].sku, /^TW-/);

    // 2. Colour-only product
    const colorOnlyRes = await jsonRequest(srv.baseUrl, 'POST', '/products', {
      token: seller.token,
      body: {
        name: 'Woven Jute Tote',
        category: 'Bags & Pouches',
        variants: [
          { attributes: { color: 'Natural Jute' }, price: '650.00', stock: 8 },
          { attributes: { color: 'Terracotta' }, price: '700.00', stock: 5 },
        ],
      },
    });
    assert.equal(colorOnlyRes.status, 201);
    assert.equal(colorOnlyRes.data.variants.length, 2);
    assert.equal(colorOnlyRes.data.price, '650.00');
    assert.equal(colorOnlyRes.data.pStock, 13);

    // 3. Size-only product
    const sizeOnlyRes = await jsonRequest(srv.baseUrl, 'POST', '/products', {
      token: seller.token,
      body: {
        name: 'Quilted Table Mat Set',
        category: 'Tableware',
        variants: [
          { attributes: { size: 'Set of 4' }, price: '899.00', stock: 10 },
          { attributes: { size: 'Set of 6' }, price: '1199.00', stock: 4 },
        ],
      },
    });
    assert.equal(sizeOnlyRes.status, 201);
    assert.equal(sizeOnlyRes.data.variants.length, 2);

    // 4. Size-and-colour subset product
    const comboRes = await jsonRequest(srv.baseUrl, 'POST', '/products', {
      token: seller.token,
      body: {
        name: 'Floral Cotton Bedsheet',
        category: 'Beddings',
        desc: 'Handcrafted block printed cotton bedsheet.',
        imgs: ['https://example.com/sheet1.jpg', 'https://example.com/sheet2.jpg'],
        facets: { material: 'Cotton', weave: 'Percale' },
        variants: [
          { attributes: { color: 'Green', size: 'Single' }, price: '1499.00', stock: 10 },
          { attributes: { color: 'Green', size: 'King' }, price: '2199.00', stock: 3 },
          { attributes: { color: 'Pink', size: 'King' }, price: '2199.00', stock: 0 },
        ],
      },
    });
    assert.equal(comboRes.status, 201);
    assert.equal(comboRes.data.variants.length, 3);
    assert.equal(comboRes.data.imgs.length, 2);
    assert.equal(comboRes.data.price, '1499.00');
    assert.equal(comboRes.data.pStock, 13);

    // Retrieve private seller inventory & private detail
    const invRes = await jsonRequest(srv.baseUrl, 'GET', '/products/seller', { token: seller.token });
    assert.equal(invRes.status, 200);
    assert.equal(Array.isArray(invRes.data), true);
    assert.equal(invRes.data.length, 4);

    const detailRes = await jsonRequest(srv.baseUrl, 'GET', `/products/seller/${comboRes.data.id}`, {
      token: seller.token,
    });
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.data.variants.length, 3);
    assert.deepEqual(detailRes.data.facets, { material: 'Cotton', weave: 'Percale' });
  });

  it('updates product description, facets, variant price/stock, adds/disables/removes variants cleanly', async () => {
    const created = await jsonRequest(srv.baseUrl, 'POST', '/products', {
      token: seller.token,
      body: {
        name: 'Cotton Pillow Covers',
        category: 'Beddings',
        desc: 'Initial desc',
        facets: { material: 'Cotton', preserveMe: 'tag-1' },
        variants: [
          { attributes: { color: 'Sage Green', size: 'Standard' }, price: '599.00', stock: 5, sku: 'BD-PC-SAG' },
          { attributes: { color: 'Ivory', size: 'Standard' }, price: '649.00', stock: 7, sku: 'BD-PC-IVR' },
        ],
      },
    });
    assert.equal(created.status, 201);
    const v0 = created.data.variants[0];
    const v1 = created.data.variants[1];

    // Update description, merge facets, update v0 price/stock, disable v1, add v2
    const updateRes = await jsonRequest(srv.baseUrl, 'PUT', `/products/${created.data.id}`, {
      token: seller.token,
      body: {
        desc: 'Updated hand-block description',
        facets: { threadCount: '220 TC' },
        variants: [
          { id: v0.id, price: '549.00', stock: 9 },
          { id: v1.id, isActive: false },
          { attributes: { color: 'Rose', size: 'Standard' }, price: '699.00', stock: 4 },
        ],
      },
    });
    assert.equal(updateRes.status, 200);
    assert.equal(updateRes.data.desc, 'Updated hand-block description');
    assert.deepEqual(updateRes.data.facets, {
      material: 'Cotton',
      preserveMe: 'tag-1',
      threadCount: '220 TC',
    });
    assert.equal(updateRes.data.variants.length, 3);
    const updatedV0 = updateRes.data.variants.find((v) => v.id === v0.id);
    const updatedV1 = updateRes.data.variants.find((v) => v.id === v1.id);
    assert.equal(updatedV0.id, v0.id);
    assert.equal(updatedV0.sku, 'BD-PC-SAG');
    assert.equal(updatedV0.price, '549.00');
    assert.equal(updatedV0.stock, 9);
    assert.equal(updatedV1.isActive, false);
    // Derived stock counts ONLY active variants (9 + 4 = 13; v1 disabled)
    assert.equal(updateRes.data.pStock, 13);
    assert.equal(updateRes.data.price, '549.00');

    // Omitting variants on partial update does NOT delete existing variants
    const partialRes = await jsonRequest(srv.baseUrl, 'PUT', `/products/${created.data.id}`, {
      token: seller.token,
      body: { name: 'Cotton Pillow Covers V2' },
    });
    assert.equal(partialRes.status, 200);
    assert.equal(partialRes.data.variants.length, 3);

    // Explicitly removing v1 leaves 2 variants
    const removeRes = await jsonRequest(srv.baseUrl, 'PUT', `/products/${created.data.id}`, {
      token: seller.token,
      body: { removeVariantIds: [v1.id] },
    });
    assert.equal(removeRes.status, 200);
    assert.equal(removeRes.data.variants.length, 2);

    // Reload directly from DB to confirm persistence
    const reloaded = await jsonRequest(srv.baseUrl, 'GET', `/products/seller/${created.data.id}`, {
      token: seller.token,
    });
    assert.equal(reloaded.status, 200);
    assert.equal(reloaded.data.variants.length, 2);
  });

  it('rejects invalid payloads, duplicates, bad prices/stock, pre-orders, and Phase 1 publishing without partial writes', async () => {
    const legacyProd = await createLegacyProduct({ sellerId: seller.user.id, sku: 'LEG-UNIQ-1', category: 'Apparel' });

    const invalidCases = [
      {
        label: 'Unsupported category',
        body: { name: 'Shirt', category: 'Apparel', price: '500.00', stock: 5 },
        expectedStatus: 400,
      },
      {
        label: 'Negative stock',
        body: { name: 'Bowl', category: 'Tableware', price: '500.00', stock: -2 },
        expectedStatus: 400,
      },
      {
        label: 'Fractional stock',
        body: { name: 'Bowl', category: 'Tableware', price: '500.00', stock: 2.5 },
        expectedStatus: 400,
      },
      {
        label: 'Zero price',
        body: { name: 'Bowl', category: 'Tableware', price: '0.00', stock: 2 },
        expectedStatus: 400,
      },
      {
        label: 'Excessive decimal precision',
        body: { name: 'Bowl', category: 'Tableware', price: '199.999', stock: 2 },
        expectedStatus: 400,
      },
      {
        label: 'Duplicate logical combination',
        body: {
          name: 'Sheet',
          category: 'Beddings',
          variants: [
            { attributes: { color: 'Sage Green', size: 'King' }, price: '1000.00', stock: 2 },
            { attributes: { size: 'king', color: 'sage   green' }, price: '1200.00', stock: 3 },
          ],
        },
        expectedStatus: 409,
      },
      {
        label: 'Cross-table duplicate SKU with legacy product',
        body: { name: 'Pouch', category: 'Bags & Pouches', price: '300.00', stock: 4, sku: 'LEG-UNIQ-1' },
        expectedStatus: 409,
      },
      {
        label: 'Pre-order attempt',
        body: { name: 'Pouch', category: 'Bags & Pouches', price: '300.00', stock: 4, isPre: true },
        expectedStatus: 400,
      },
      {
        label: 'Direct ACTIVE creation',
        body: { name: 'Pouch', category: 'Bags & Pouches', price: '300.00', stock: 4, status: 'ACTIVE' },
        expectedStatus: 409,
      },
      {
        label: 'Invalid second variant rejects entire batch',
        body: {
          name: 'Pouch',
          category: 'Bags & Pouches',
          variants: [
            { attributes: { color: 'Red' }, price: '300.00', stock: 4 },
            { attributes: { color: 'Blue' }, price: '-50.00', stock: 4 },
          ],
        },
        expectedStatus: 400,
      },
    ];

    for (const tc of invalidCases) {
      const res = await jsonRequest(srv.baseUrl, 'POST', '/products', {
        token: seller.token,
        body: tc.body,
      });
      assert.equal(res.status, tc.expectedStatus, `${tc.label}: got ${res.status} (${JSON.stringify(res.data)})`);
    }

    // Only the initial legacy product should exist in DB
    assert.equal(await Product.count(), 1);
    assert.equal(await ProductVariant.count(), 0);
    assert.equal(legacyProd.sku, 'LEG-UNIQ-1');

    // Create valid variant draft lacking description & photo and test publishing under BOTH flag modes
    const draftRes = await jsonRequest(srv.baseUrl, 'POST', '/products', {
      token: seller.token,
      body: { name: 'Linen Pouch', category: 'Bags & Pouches', price: '499.00', stock: 5, sku: 'BP-DUP-CHECK' },
    });
    assert.equal(draftRes.status, 201);

    // Flag OFF: rollout gate blocks publishing with 409; draft stays private and unchanged
    await withVariantStorefrontFlag(false, async () => {
      const pubOff = await jsonRequest(srv.baseUrl, 'PUT', `/products/${draftRes.data.id}`, {
        token: seller.token,
        body: { status: 'ACTIVE' },
      });
      assert.equal(pubOff.status, 409);
      assert.equal((await jsonRequest(srv.baseUrl, 'GET', `/products/${draftRes.data.id}`)).status, 404);
      const afterOff = await Product.findByPk(draftRes.data.id);
      assert.equal(afterOff.status, 'DRAFT');
      assert.equal(afterOff.name, 'Linen Pouch');
    });

    // Flag ON: missing description fails with 400; missing photo fails with 400; eligible draft publishes
    await withVariantStorefrontFlag(true, async () => {
      const pubNoDesc = await jsonRequest(srv.baseUrl, 'PUT', `/products/${draftRes.data.id}`, {
        token: seller.token,
        body: { status: 'ACTIVE' },
      });
      assert.equal(pubNoDesc.status, 400);
      assert.match(pubNoDesc.data.message || '', /description/i);
      assert.equal((await jsonRequest(srv.baseUrl, 'GET', `/products/${draftRes.data.id}`)).status, 404);
      assert.equal((await Product.findByPk(draftRes.data.id)).status, 'DRAFT');

      const pubNoPhoto = await jsonRequest(srv.baseUrl, 'PUT', `/products/${draftRes.data.id}`, {
        token: seller.token,
        body: { desc: 'Hand-stitched natural linen pouch.', status: 'ACTIVE' },
      });
      assert.equal(pubNoPhoto.status, 400);
      assert.match(pubNoPhoto.data.message || '', /photograph|image/i);
      assert.equal((await jsonRequest(srv.baseUrl, 'GET', `/products/${draftRes.data.id}`)).status, 404);
      assert.equal((await Product.findByPk(draftRes.data.id)).status, 'DRAFT');

      const readyImg = await ProductImage.create({
        uploadedBy: seller.user.id,
        publicId: 'coloured-corners/test/products/linen-pouch-img',
        assetId: 'mock_asset_linen_pouch_1',
        secureUrl: 'https://res.cloudinary.com/test-cloud/image/upload/v1700000001/coloured-corners/test/products/linen-pouch-img.png',
        version: '1700000001',
        format: 'png',
        width: 800,
        height: 800,
        bytes: 12345,
        state: 'READY',
      });
      const pubOk = await jsonRequest(srv.baseUrl, 'PUT', `/products/${draftRes.data.id}`, {
        token: seller.token,
        body: {
          desc: 'Hand-stitched natural linen pouch.',
          imageAssetIds: [readyImg.id],
          status: 'ACTIVE',
        },
      });
      assert.equal(pubOk.status, 200);
      assert.equal(pubOk.data.status, 'ACTIVE');
      assert.equal((await jsonRequest(srv.baseUrl, 'GET', `/products/${draftRes.data.id}`)).status, 200);
    });

    // Duplicate SKU on second product creation returns 409
    const dupSkuRes = await jsonRequest(srv.baseUrl, 'POST', '/products', {
      token: seller.token,
      body: { name: 'Other Pouch', category: 'Bags & Pouches', price: '599.00', stock: 5, sku: 'bp-dup-check' },
    });
    assert.equal(dupSkuRes.status, 409);
  });

  it('safely deletes eligible drafts, supports unpublishing legacy items, and blocks deleting protected records', async () => {
    // 1. Eligible draft deletes cleanly
    const draftRes = await jsonRequest(srv.baseUrl, 'POST', '/products', {
      token: seller.token,
      body: { name: 'Disposable Draft', category: 'Tableware', price: '299.00', stock: 2 },
    });
    assert.equal(draftRes.status, 201);

    const delRes = await jsonRequest(srv.baseUrl, 'DELETE', `/products/${draftRes.data.id}`, {
      token: seller.token,
    });
    assert.equal(delRes.status, 200);
    assert.equal(await Product.findByPk(draftRes.data.id), null);

    // 2. Active legacy product cannot be deleted; must unpublish first
    const activeLegacy = await createLegacyProduct({
      sellerId: seller.user.id,
      status: 'ACTIVE',
      pStock: 5,
      price: '399.00',
    });
    const delActiveRes = await jsonRequest(srv.baseUrl, 'DELETE', `/products/${activeLegacy.id}`, {
      token: seller.token,
    });
    assert.equal(delActiveRes.status, 409);

    // Unpublish legacy product safely
    const unpublishRes = await jsonRequest(srv.baseUrl, 'PUT', `/products/${activeLegacy.id}`, {
      token: seller.token,
      body: { status: 'DRAFT' },
    });
    assert.equal(unpublishRes.status, 200);
    assert.equal(unpublishRes.data.status, 'DRAFT');

    // Attach order item / review / cart item -> deletion must still be rejected (409)
    const order = await Order.create({ userId: customer.user.id, amount: '399.00', status: 'PAID' });
    await OrderItem.create({
      orderId: order.id,
      productId: activeLegacy.id,
      quantity: 1,
      priceAtPurchase: '399.00',
    });

    const delWithOrderRes = await jsonRequest(srv.baseUrl, 'DELETE', `/products/${activeLegacy.id}`, {
      token: seller.token,
    });
    assert.equal(delWithOrderRes.status, 409);

    // Legacy product with review only
    const revDraft = await createLegacyProduct({ sellerId: seller.user.id, status: 'DRAFT', pStock: 2 });
    await Review.create({ productId: revDraft.id, userId: customer.user.id, rating: 5, comment: 'Lovely' });
    const delWithReviewRes = await jsonRequest(srv.baseUrl, 'DELETE', `/products/${revDraft.id}`, {
      token: seller.token,
    });
    assert.equal(delWithReviewRes.status, 409);

    // Legacy product with cart item only
    const cartDraft = await createLegacyProduct({ sellerId: seller.user.id, status: 'DRAFT', pStock: 2 });
    const cart = await Cart.create({ userId: customer.user.id });
    await CartItem.create({ cartId: cart.id, productId: cartDraft.id, quantity: 1 });
    const delWithCartRes = await jsonRequest(srv.baseUrl, 'DELETE', `/products/${cartDraft.id}`, {
      token: seller.token,
    });
    assert.equal(delWithCartRes.status, 409);
  });

  it('returns 413 for oversized request bodies', async () => {
    const hugeDesc = 'A'.repeat(120 * 1024);
    const res = await jsonRequest(srv.baseUrl, 'POST', '/products', {
      token: seller.token,
      body: {
        name: 'Huge Payload Test',
        category: 'Tableware',
        desc: hugeDesc,
        price: '100.00',
        stock: 1,
      },
    });
    assert.equal(res.status, 413);
  });
});
