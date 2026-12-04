const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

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
  ProductImage,
  Order,
  OrderItem,
  InventoryReservation,
} = require('../../src/models');
const productService = require('../../src/services/productService');
const { isVariantStorefrontEnabled } = require('../../src/config/featureFlags');

describe('Phase 4B Integration: Public Product Catalogue, Rollout Boundary & Allowlists', () => {
  let srv;
  let seller;
  let customer;

  before(async () => {
    await ensureTestSchema();
    srv = await startTestHttpServer();
  });

  beforeEach(async () => {
    await resetTestData();
    delete process.env.VARIANT_STOREFRONT_ENABLED;
    seller = await createTestUser({ role: 'SELLER', isApprovedSeller: true });
    customer = await createTestUser({ role: 'CUSTOMER' });
  });

  after(async () => {
    delete process.env.VARIANT_STOREFRONT_ENABLED;
    await srv.close();
    await sequelize.close();
  });

  it('keeps variant storefront fail-closed by default and on invalid env or client bypass attempts', async () => {
    const prod = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: {
        name: 'Rollout Gated Bowl',
        category: 'Tableware',
        price: '550.00',
        stock: 6,
      },
    });
    // Published fixture in isolated test DB
    await Product.update({ status: 'ACTIVE' }, { where: { id: prod.id } });

    assert.equal(isVariantStorefrontEnabled(), false);

    for (const invalidVal of ['', 'false', '1', 'yes', 'on', 'enabled', 'TRUE_ISH']) {
      process.env.VARIANT_STOREFRONT_ENABLED = invalidVal;
      assert.equal(isVariantStorefrontEnabled(), false);

      const listRes = await jsonRequest(
        srv.baseUrl,
        'GET',
        '/products?variantStorefront=true&enableVariants=1',
        { headers: { 'x-variant-storefront': 'true' } }
      );
      assert.equal(listRes.status, 200);
      assert.equal(listRes.data.some((p) => p.id === prod.id), false);

      const detailRes = await jsonRequest(
        srv.baseUrl,
        'GET',
        `/products/${prod.id}?variantStorefront=true`,
        { headers: { 'x-variant-storefront': 'true' } }
      );
      assert.equal(detailRes.status, 404);
    }
  });

  it('excludes DRAFT products, exposes published variant products when enabled, and enforces strict public allowlists', async () => {
    process.env.VARIANT_STOREFRONT_ENABLED = 'true';

    // Create a managed ProductImage and attach it to verify zero uploader/Cloudinary metadata leakage
    const imgRecord = await ProductImage.create({
      uploadedBy: seller.user.id,
      assetId: 'asset_secret_123',
      publicId: 'coloured-corners/test/products/secret-public-id',
      secureUrl: 'https://res.cloudinary.com/test-cloud/image/upload/v1/coloured-corners/test/products/secret-public-id.png',
      format: 'png',
      width: 800,
      height: 800,
      bytes: 12345,
      state: 'READY',
    });

    const draftProd = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: {
        name: 'Private Unpublished Draft',
        category: 'Tableware',
        price: '499.00',
        stock: 10,
      },
    });

    const pubProd = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: {
        name: 'Artisan Block Bedsheet',
        category: 'Beddings',
        desc: 'Hand-block printed bedding.',
        imageAssetIds: [imgRecord.id],
        facets: {
          material: '100% Cotton',
          dimensions: '90 x 108 inches',
          careInstructions: 'Gentle wash',
          countryOfOrigin: 'India',
        },
        variants: [
          { attributes: { color: 'Sage Green', size: 'Single' }, price: '1499.00', stock: 5 },
          { attributes: { color: 'Sage Green', size: 'Queen' }, price: '1899.00', stock: 2 },
          { attributes: { color: 'Dusty Pink', size: 'Queen' }, price: '1999.00', stock: 0, isActive: false },
        ],
      },
    });
    await Product.update({ status: 'ACTIVE' }, { where: { id: pubProd.id } });

    // Create a HELD reservation of 1 on Queen variant (stock 2 -> availableStock 1)
    const queenVar = pubProd.variants.find((v) => v.attributes.size === 'Queen' && v.isActive);
    const dummyOrder = await Order.create({
      userId: customer.user.id,
      amount: '1899.00',
      status: 'PENDING',
    });
    const dummyOrderItem = await OrderItem.create({
      orderId: dummyOrder.id,
      productId: pubProd.id,
      variantId: queenVar.id,
      quantity: 1,
      priceAtPurchase: '1899.00',
      productNameAtPurchase: pubProd.name,
      variantSkuAtPurchase: queenVar.sku,
      variantAttributesAtPurchase: queenVar.attributes,
      categoryAtPurchase: pubProd.category,
    });
    await InventoryReservation.create({
      orderId: dummyOrder.id,
      orderItemId: dummyOrderItem.id,
      productId: pubProd.id,
      variantId: queenVar.id,
      quantity: 1,
      state: 'HELD',
      expiresAt: new Date(Date.now() + 15 * 60 * 1000),
    });

    // Public list checks
    const listRes = await jsonRequest(srv.baseUrl, 'GET', '/products');
    assert.equal(listRes.status, 200);
    assert.equal(listRes.data.some((p) => p.id === draftProd.id), false);

    const card = listRes.data.find((p) => p.id === pubProd.id);
    assert.ok(card);
    assert.equal(card.productType, 'CONFIGURABLE');
    assert.equal(card.defaultVariantId, null);
    assert.equal(card.minPrice, '1499.00');
    assert.equal(card.maxPrice, '1899.00');
    assert.equal(card.hasPriceRange, true);
    assert.equal(card.availableStock, 6); // 5 + (2 - 1 held)
    assert.equal(card.isSoldOut, false);
    assert.equal(card.imgs.length, 1);

    // Public allowlist & zero leakage checks on list item
    for (const forbiddenKey of [
      'sellerId',
      'imageMode',
      'images',
      'pStock',
      'physicalStock',
      'reservedStock',
      'reservations',
      'uploadedBy',
      'assetId',
      'publicId',
    ]) {
      assert.equal(Object.prototype.hasOwnProperty.call(card, forbiddenKey), false, `Leaked key: ${forbiddenKey}`);
    }

    // Draft detail must still return 404
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', `/products/${draftProd.id}`)).status, 404);

    // Public detail checks
    const detailRes = await jsonRequest(srv.baseUrl, 'GET', `/products/${pubProd.id}`);
    assert.equal(detailRes.status, 200);
    const detail = detailRes.data;
    assert.equal(detail.productType, 'CONFIGURABLE');
    assert.equal(detail.variants.length, 2); // Disabled Dusty Pink variant excluded!
    assert.deepEqual(detail.availableOptions.colors, ['Sage Green']);
    assert.deepEqual(detail.availableOptions.sizes, ['Single', 'Queen']);
    assert.deepEqual(detail.facets, {
      material: '100% Cotton',
      dimensions: '90 x 108 inches',
      careInstructions: 'Gentle wash',
      countryOfOrigin: 'India',
    });

    const publicQueen = detail.variants.find((v) => v.id === queenVar.id);
    assert.ok(publicQueen);
    assert.equal(publicQueen.availableStock, 1);
    assert.equal(publicQueen.inStock, true);

    for (const forbiddenVariantKey of ['combinationKey', 'stock', 'physicalStock', 'reservedStock', 'reservations']) {
      assert.equal(
        Object.prototype.hasOwnProperty.call(publicQueen, forbiddenVariantKey),
        false,
        `Leaked variant key: ${forbiddenVariantKey}`
      );
    }
  });

  it('orders purchasable products before sold-out products (including fully reserved ones) while preserving search and category filters', async () => {
    process.env.VARIANT_STOREFRONT_ENABLED = 'true';

    // 1. Simple product (equal prices, defaultVariantId)
    const simpleProd = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: { name: 'Ceramic Tea Cup', category: 'Tableware', price: '399.00', stock: 4 },
    });
    await Product.update({ status: 'ACTIVE', createdAt: new Date(Date.now() - 30000) }, { where: { id: simpleProd.id } });

    // 2. OUT_OF_STOCK status product (newer createdAt, but sold out!)
    const oosProd = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: { name: 'Ceramic Sugar Bowl', category: 'Tableware', price: '499.00', stock: 0 },
    });
    await Product.update({ status: 'OUT_OF_STOCK', createdAt: new Date(Date.now() - 10000) }, { where: { id: oosProd.id } });

    // 3. ACTIVE product that is temporarily fully reserved (physical stock 2, held 2 -> 0 available)
    const reservedProd = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: { name: 'Ceramic Serving Jug', category: 'Tableware', price: '899.00', stock: 2 },
    });
    await Product.update({ status: 'ACTIVE', createdAt: new Date(Date.now() - 5000) }, { where: { id: reservedProd.id } });

    const rOrder = await Order.create({ userId: customer.user.id, amount: '1798.00', status: 'PENDING' });
    const rOrderItem = await OrderItem.create({
      orderId: rOrder.id,
      productId: reservedProd.id,
      variantId: reservedProd.variants[0].id,
      quantity: 2,
      priceAtPurchase: '899.00',
      productNameAtPurchase: reservedProd.name,
      variantSkuAtPurchase: reservedProd.variants[0].sku,
      variantAttributesAtPurchase: {},
      categoryAtPurchase: reservedProd.category,
    });
    await InventoryReservation.create({
      orderId: rOrder.id,
      orderItemId: rOrderItem.id,
      productId: reservedProd.id,
      variantId: reservedProd.variants[0].id,
      quantity: 2,
      state: 'HELD',
      expiresAt: new Date(Date.now() + 15 * 60 * 1000),
    });

    // 4. Configurable product with 1 remaining enabled variant retains CONFIGURABLE type
    const singleRemainingConfig = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: {
        name: 'Ceramic Vase',
        category: 'Tableware',
        variants: [
          { attributes: { color: 'Terracotta' }, price: '750.00', stock: 3, isActive: true },
          { attributes: { color: 'Slate' }, price: '750.00', stock: 2, isActive: false },
        ],
      },
    });
    await Product.update({ status: 'ACTIVE', createdAt: new Date(Date.now() - 20000) }, { where: { id: singleRemainingConfig.id } });

    // 5. Different category product
    const bagProd = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: { name: 'Jute Tote', category: 'Bags & Pouches', price: '650.00', stock: 5 },
    });
    await Product.update({ status: 'ACTIVE' }, { where: { id: bagProd.id } });

    const tablewareRes = await jsonRequest(srv.baseUrl, 'GET', '/products?category=Tableware&q=Ceramic');
    assert.equal(tablewareRes.status, 200);
    assert.equal(tablewareRes.data.length, 4);

    // In-stock items come first (newest first: singleRemainingConfig, then simpleProd), then sold-out (newest first: reservedProd, then oosProd)
    assert.equal(tablewareRes.data[0].id, singleRemainingConfig.id);
    assert.equal(tablewareRes.data[0].productType, 'CONFIGURABLE');
    assert.equal(tablewareRes.data[0].hasPriceRange, false);

    assert.equal(tablewareRes.data[1].id, simpleProd.id);
    assert.equal(tablewareRes.data[1].productType, 'SIMPLE');
    assert.equal(tablewareRes.data[1].defaultVariantId, simpleProd.variants[0].id);

    assert.equal(tablewareRes.data[2].id, reservedProd.id);
    assert.equal(tablewareRes.data[2].isSoldOut, true);
    assert.equal(tablewareRes.data[2].availableStock, 0);

    assert.equal(tablewareRes.data[3].id, oosProd.id);
    assert.equal(tablewareRes.data[3].isSoldOut, true);

    // Persisted DB status on reservedProd must NOT have been mutated
    const reloadedReserved = await Product.findByPk(reservedProd.id);
    assert.equal(reloadedReserved.status, 'ACTIVE');
  });
});
