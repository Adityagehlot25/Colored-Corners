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
  Cart,
  CartItem,
  Order,
  OrderItem,
  InventoryReservation,
  User,
} = require('../../src/models');
const productService = require('../../src/services/productService');
const { buildOrderItemSnapshot } = require('../../src/services/orderFinancialService');
const {
  createReservationsForOrder,
  consumeOrderReservations,
  releaseOrderReservations,
} = require('../../src/services/inventoryReservationService');

describe('Phase 4A Integration: Reference Protection, Safe Deletion & Reservation Stock Guards', () => {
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

  it('protects cart-referenced, order-referenced, and reservation-referenced variants from deletion with atomic rollback', async () => {
    const product = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: {
        name: 'Artisan Table Mats',
        category: 'Tableware',
        imgs: ['https://example.com/mats.jpg'],
        variants: [
          { attributes: { color: 'Indigo' }, price: '599.00', stock: 10, sku: 'TW-MAT-IND' },
          { attributes: { color: 'Terracotta' }, price: '649.00', stock: 8, sku: 'TW-MAT-TER' },
          { attributes: { color: 'Ochre' }, price: '699.00', stock: 6, sku: 'TW-MAT-OCH' },
          { attributes: { color: 'Unreferenced' }, price: '549.00', stock: 3, sku: 'TW-MAT-UNR' },
        ],
      },
    });

    const vCart = product.variants.find((v) => v.sku === 'TW-MAT-IND');
    const vOrder = product.variants.find((v) => v.sku === 'TW-MAT-TER');
    const vReserved = product.variants.find((v) => v.sku === 'TW-MAT-OCH');
    const vUnref = product.variants.find((v) => v.sku === 'TW-MAT-UNR');

    // 1. Delete unreferenced variant succeeds cleanly
    const delUnrefRes = await jsonRequest(srv.baseUrl, 'PUT', `/products/${product.id}`, {
      token: seller.token,
      body: { removeVariantIds: [vUnref.id] },
    });
    assert.equal(delUnrefRes.status, 200);
    assert.equal(delUnrefRes.data.variants.length, 3);
    assert.equal(await ProductVariant.findByPk(vUnref.id), null);

    // 2. Cart-referenced variant cannot be deleted (and simultaneous price/image edit rolls back completely)
    const managedImg = await ProductImage.create({
      uploadedBy: seller.user.id,
      productId: product.id,
      sortOrder: 0,
      assetId: 'ref-prot-asset-1',
      publicId: 'coloured-corners/test/products/ref-prot-1',
      secureUrl: 'https://res.cloudinary.com/test-cloud/image/upload/v1/coloured-corners/test/products/ref-prot-1.png',
      state: 'ATTACHED',
    });
    await Product.update(
      { imageMode: 'MANAGED', imgs: [managedImg.secureUrl] },
      { where: { id: product.id } }
    );

    const cart = await Cart.create({ userId: customer.user.id });
    await CartItem.create({
      cartId: cart.id,
      productId: product.id,
      variantId: vCart.id,
      quantity: 1,
    });

    const delCartRes = await jsonRequest(srv.baseUrl, 'PUT', `/products/${product.id}`, {
      token: seller.token,
      body: {
        name: 'Should Rollback On Conflict',
        imageAssetIds: [],
        variants: [{ id: vOrder.id, price: '999.00' }],
        removeVariantIds: [vCart.id],
      },
    });
    assert.equal(delCartRes.status, 409);
    assert.match(delCartRes.data.message, /disable the variant instead/i);

    const afterCartRollback = await Product.findByPk(product.id, {
      include: [{ model: ProductVariant, as: 'variants' }],
    });
    assert.equal(afterCartRollback.name, 'Artisan Table Mats');
    assert.equal(afterCartRollback.variants.find((v) => v.id === vOrder.id).price, '649.00');
    assert.ok(afterCartRollback.variants.find((v) => v.id === vCart.id));
    assert.equal(afterCartRollback.variants.find((v) => v.id === vCart.id).isActive, true);
    assert.equal((await ProductImage.findByPk(managedImg.id)).state, 'ATTACHED');
    assert.deepEqual(afterCartRollback.imgs, [managedImg.secureUrl]);

    // Disabling the cart-referenced variant IS allowed explicitly
    const disableCartVarRes = await jsonRequest(srv.baseUrl, 'PUT', `/products/${product.id}`, {
      token: seller.token,
      body: { variants: [{ id: vCart.id, isActive: false }] },
    });
    assert.equal(disableCartVarRes.status, 200);
    assert.equal(disableCartVarRes.data.variants.find((v) => v.id === vCart.id).isActive, false);

    // 3. Order-referenced variant cannot be deleted via API or SQL
    const order1 = await Order.create({
      userId: customer.user.id,
      amount: '699.00',
      subtotal: '649.00',
      shippingAmount: '50.00',
      status: 'PAID',
    });
    await OrderItem.create({
      orderId: order1.id,
      ...buildOrderItemSnapshot({ product, variant: vOrder, quantity: 1 }),
    });

    const delOrderVarRes = await jsonRequest(srv.baseUrl, 'PUT', `/products/${product.id}`, {
      token: seller.token,
      body: { removeVariantIds: [vOrder.id] },
    });
    assert.equal(delOrderVarRes.status, 409);
    assert.match(delOrderVarRes.data.message, /existing orders/i);

    await assert.rejects(
      () => sequelize.query('DELETE FROM product_variants WHERE id = :id;', { replacements: { id: vOrder.id } }),
      (err) => err.parent?.code === '23001' || err.parent?.code === '23503'
    );

    // 4. Held reservation protects variant deletion and whole-product deletion
    await Product.update(
      {
        status: 'ACTIVE',
        desc: 'Handcrafted ceramic platter for reservation test.',
        imgs: ['https://res.cloudinary.com/demo/image/upload/v1/platter.jpg'],
      },
      { where: { id: product.id } }
    );
    const order2 = await Order.create({
      userId: customer.user.id,
      amount: '1448.00',
      subtotal: '1398.00',
      shippingAmount: '50.00',
      status: 'PENDING',
    });
    await OrderItem.create({
      orderId: order2.id,
      ...buildOrderItemSnapshot({ product, variant: vReserved, quantity: 2 }),
    });

    const tx = await sequelize.transaction();
    try {
      await createReservationsForOrder({ orderId: order2.id, transaction: tx });
      await tx.commit();
    } catch (err) {
      await tx.rollback();
      throw err;
    }

    const delReservedVarRes = await jsonRequest(srv.baseUrl, 'PUT', `/products/${product.id}`, {
      token: seller.token,
      body: { removeVariantIds: [vReserved.id] },
    });
    assert.equal(delReservedVarRes.status, 409);
    assert.match(delReservedVarRes.data.message, /active checkout inventory reservations/i);

    // Even direct SQL deletion of Order, OrderItem, User, or ProductVariant with reservation is blocked by RESTRICT
    await assert.rejects(
      () => sequelize.query('DELETE FROM orders WHERE id = :id;', { replacements: { id: order2.id } }),
      (err) => err.parent?.code === '23001' || err.parent?.code === '23503'
    );
    await assert.rejects(
      () => User.destroy({ where: { id: customer.user.id } }),
      (err) => err.parent?.code === '23001' || err.parent?.code === '23503'
    );

    // Whole-product delete rejected even if reverted to DRAFT
    await Product.update({ status: 'DRAFT' }, { where: { id: product.id } });
    const delProductRes = await jsonRequest(srv.baseUrl, 'DELETE', `/products/${product.id}`, {
      token: seller.token,
    });
    assert.equal(delProductRes.status, 409);
  });

  it('prevents seller stock reduction below held reservations and blocks destructive attribute/SKU edits on held variants', async () => {
    const product = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: {
        name: 'Reserved Ceramic Platter',
        category: 'Tableware',
        variants: [
          { attributes: { color: 'Cream', size: 'Large' }, price: '899.00', stock: 5, sku: 'TW-PLAT-CRM' },
        ],
      },
    });
    await Product.update(
      {
        status: 'ACTIVE',
        desc: 'Handcrafted ceramic platter for reservation test.',
        imgs: ['https://res.cloudinary.com/demo/image/upload/v1/platter.jpg'],
      },
      { where: { id: product.id } }
    );
    const v1 = product.variants[0];

    const legacyProd = await createLegacyProduct({
      sellerId: seller.user.id,
      sku: 'LEG-PLAT-01',
      status: 'ACTIVE',
      pStock: 6,
      price: '499.00',
    });

    const order = await Order.create({
      userId: customer.user.id,
      amount: '3745.00',
      subtotal: '3695.00',
      shippingAmount: '50.00',
      status: 'PENDING',
    });
    await OrderItem.bulkCreate([
      { orderId: order.id, ...buildOrderItemSnapshot({ product, variant: v1, quantity: 3 }) },
      { orderId: order.id, ...buildOrderItemSnapshot({ product: legacyProd, quantity: 2 }) },
    ]);

    const tx = await sequelize.transaction();
    try {
      await createReservationsForOrder({ orderId: order.id, transaction: tx });
      await tx.commit();
    } catch (err) {
      await tx.rollback();
      throw err;
    }

    // 1. Reducing variant stock below held (3) fails with 409; reducing to exactly 3 succeeds
    const belowHeldVar = await jsonRequest(srv.baseUrl, 'PUT', `/products/${product.id}`, {
      token: seller.token,
      body: { variants: [{ id: v1.id, stock: 2 }] },
    });
    assert.equal(belowHeldVar.status, 409);
    assert.match(belowHeldVar.data.message, /currently reserved/i);

    const exactHeldVar = await jsonRequest(srv.baseUrl, 'PUT', `/products/${product.id}`, {
      token: seller.token,
      body: { variants: [{ id: v1.id, stock: 3 }] },
    });
    assert.equal(exactHeldVar.status, 200);
    assert.equal(exactHeldVar.data.variants[0].stock, 3);

    // 2. Changing attributes or SKU while HELD fails with 409
    const changeAttr = await jsonRequest(srv.baseUrl, 'PUT', `/products/${product.id}`, {
      token: seller.token,
      body: {
        variants: [{ id: v1.id, attributes: { color: 'Black', size: 'Small' } }],
      },
    });
    assert.equal(changeAttr.status, 409);

    const changeSku = await jsonRequest(srv.baseUrl, 'PUT', `/products/${product.id}`, {
      token: seller.token,
      body: {
        variants: [{ id: v1.id, sku: 'TW-PLAT-NEW' }],
      },
    });
    assert.equal(changeSku.status, 409);

    // Sending identical attributes alongside allowed stock/price/isActive update succeeds
    const disableWhileHeld = await jsonRequest(srv.baseUrl, 'PUT', `/products/${product.id}`, {
      token: seller.token,
      body: {
        variants: [
          {
            id: v1.id,
            attributes: { color: 'Cream', size: 'Large' },
            price: '999.00',
            stock: 3,
            isActive: false,
          },
        ],
      },
    });
    assert.equal(disableWhileHeld.status, 200);

    // 3. Legacy product stock reduction below held (2) and SKU change fail with 409; unpublish to DRAFT preserves held reservation
    const belowHeldLeg = await jsonRequest(srv.baseUrl, 'PUT', `/products/${legacyProd.id}`, {
      token: seller.token,
      body: { pStock: 1 },
    });
    assert.equal(belowHeldLeg.status, 409);

    const changeSkuLeg = await jsonRequest(srv.baseUrl, 'PUT', `/products/${legacyProd.id}`, {
      token: seller.token,
      body: { sku: 'LEG-PLAT-CHANGED' },
    });
    assert.equal(changeSkuLeg.status, 409);

    const unpublishLeg = await jsonRequest(srv.baseUrl, 'PUT', `/products/${legacyProd.id}`, {
      token: seller.token,
      body: { status: 'DRAFT' },
    });
    assert.equal(unpublishLeg.status, 200);

    // Existing HELD reservation can STILL be consumed after seller disabled variant & unpublished legacy item!
    const consumeTx = await sequelize.transaction();
    try {
      const consumed = await consumeOrderReservations({ orderId: order.id, transaction: consumeTx });
      assert.equal(consumed.length, 2);
      await consumeTx.commit();
    } catch (err) {
      await consumeTx.rollback();
      throw err;
    }

    assert.equal((await ProductVariant.findByPk(v1.id)).stock, 0);
    assert.equal((await Product.findByPk(legacyProd.id)).pStock, 4);

    // Check historical OrderItem snapshot retained original pre-edit price & name
    const oiRows = await OrderItem.findAll({ where: { orderId: order.id } });
    const varOi = oiRows.find((r) => r.variantId === v1.id);
    assert.equal(varOi.priceAtPurchase, '899.00');
    assert.equal(varOi.variantSkuAtPurchase, 'TW-PLAT-CRM');
  });

  it('releases reservation cleanly without deleting physical stock and allows subsequent seller stock edits', async () => {
    const product = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: {
        name: 'Linen Tote',
        category: 'Bags & Pouches',
        price: '799.00',
        stock: 4,
      },
    });
    await Product.update(
      {
        status: 'ACTIVE',
        desc: 'Handcrafted ceramic platter for reservation test.',
        imgs: ['https://res.cloudinary.com/demo/image/upload/v1/platter.jpg'],
      },
      { where: { id: product.id } }
    );
    const v1 = product.variants[0];

    const order = await Order.create({
      userId: customer.user.id,
      amount: '2447.00',
      subtotal: '2397.00',
      shippingAmount: '50.00',
      status: 'PENDING',
    });
    await OrderItem.create({
      orderId: order.id,
      ...buildOrderItemSnapshot({ product, variant: v1, quantity: 3 }),
    });

    const tx1 = await sequelize.transaction();
    try {
      await createReservationsForOrder({ orderId: order.id, transaction: tx1 });
      await tx1.commit();
    } catch (err) {
      await tx1.rollback();
      throw err;
    }

    const tx2 = await sequelize.transaction();
    try {
      await releaseOrderReservations({ orderId: order.id, transaction: tx2 });
      await tx2.commit();
    } catch (err) {
      await tx2.rollback();
      throw err;
    }

    // Seller can now reduce stock to 1 since held reservation was released
    const reduceRes = await jsonRequest(srv.baseUrl, 'PUT', `/products/${product.id}`, {
      token: seller.token,
      body: { variants: [{ id: v1.id, stock: 1 }] },
    });
    assert.equal(reduceRes.status, 200);
    assert.equal(reduceRes.data.variants[0].stock, 1);

    const resRow = await InventoryReservation.findOne({ where: { orderId: order.id } });
    assert.equal(resRow.state, 'RELEASED');
  });
});
