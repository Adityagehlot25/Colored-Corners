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
  Cart,
  CartItem,
  Order,
  OrderItem,
} = require('../../src/models');
const productService = require('../../src/services/productService');
const {
  buildOrderItemSnapshot,
  formatOrderItemDisplay,
  calculateOrderTotals,
} = require('../../src/services/orderFinancialService');

describe('Phase 4A Integration: CartItem Constraints, OrderItem Snapshots & Legacy Compatibility', () => {
  let srv;
  let seller;
  let customerA;
  let customerB;

  before(async () => {
    await ensureTestSchema();
    srv = await startTestHttpServer();
  });

  beforeEach(async () => {
    await resetTestData();
    seller = await createTestUser({ role: 'SELLER', isApprovedSeller: true });
    customerA = await createTestUser({ role: 'CUSTOMER' });
    customerB = await createTestUser({ role: 'CUSTOMER' });
  });

  after(async () => {
    await srv.close();
    await sequelize.close();
  });

  it('enforces CartItem partial uniqueness, composite parent/variant FK, positive quantity, and concurrent duplicate protection in PostgreSQL', async () => {
    const legacyProd = await createLegacyProduct({
      sellerId: seller.user.id,
      status: 'ACTIVE',
      pStock: 10,
      price: '450.00',
    });

    const variantProdA = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: {
        name: 'Bedsheet Set',
        category: 'Beddings',
        variants: [
          { attributes: { color: 'Indigo', size: 'Single' }, price: '1299.00', stock: 5 },
          { attributes: { color: 'Sage', size: 'Queen' }, price: '1699.00', stock: 4 },
        ],
      },
    });
    const variantProdB = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: {
        name: 'Cotton Pouch',
        category: 'Bags & Pouches',
        price: '399.00',
        stock: 8,
      },
    });

    const varA1 = variantProdA.variants[0];
    const varA2 = variantProdA.variants[1];
    const varB1 = variantProdB.variants[0];

    const cartA = await Cart.create({ userId: customerA.user.id });
    const cartB = await Cart.create({ userId: customerB.user.id });

    // 1. Legacy cart line with null variantId succeeds; duplicate legacy line in same cart is rejected
    await CartItem.create({ cartId: cartA.id, productId: legacyProd.id, variantId: null, quantity: 2 });
    await assert.rejects(
      () => CartItem.create({ cartId: cartA.id, productId: legacyProd.id, variantId: null, quantity: 1 }),
      (err) => err.name === 'SequelizeUniqueConstraintError'
    );

    // 2. Multiple distinct variants of the same product in one cart are allowed
    await CartItem.create({ cartId: cartA.id, productId: variantProdA.id, variantId: varA1.id, quantity: 1 });
    await CartItem.create({ cartId: cartA.id, productId: variantProdA.id, variantId: varA2.id, quantity: 2 });

    // 3. Duplicate selected variant in the same cart is rejected
    await assert.rejects(
      () => CartItem.create({ cartId: cartA.id, productId: variantProdA.id, variantId: varA1.id, quantity: 1 }),
      (err) => err.name === 'SequelizeUniqueConstraintError'
    );

    // 4. Same variant in separate carts is allowed
    await CartItem.create({ cartId: cartB.id, productId: variantProdA.id, variantId: varA1.id, quantity: 3 });

    // 5. Invalid UUID, nonexistent variantId, and variant belonging to a different product are rejected by PostgreSQL
    await assert.rejects(
      () =>
        sequelize.query(
          `INSERT INTO cart_items (id, "cartId", "productId", "variantId", quantity, "createdAt", "updatedAt")
           VALUES (:id, :cartId, :productId, 'not-a-uuid', 1, NOW(), NOW());`,
          { replacements: { id: crypto.randomUUID(), cartId: cartA.id, productId: variantProdA.id } }
        ),
      /invalid input syntax for type uuid/i
    );

    await assert.rejects(
      () =>
        CartItem.create({
          cartId: cartA.id,
          productId: variantProdA.id,
          variantId: crypto.randomUUID(),
          quantity: 1,
        }),
      (err) => err.parent?.constraint === 'cart_items_product_variant_fkey'
    );

    await assert.rejects(
      () =>
        CartItem.create({
          cartId: cartA.id,
          productId: variantProdA.id,
          variantId: varB1.id, // belongs to variantProdB, NOT variantProdA!
          quantity: 1,
        }),
      (err) => err.parent?.constraint === 'cart_items_product_variant_fkey'
    );

    // 6. Non-positive quantity rejected at PostgreSQL CHECK layer
    await assert.rejects(
      () =>
        sequelize.query(
          `INSERT INTO cart_items (id, "cartId", "productId", "variantId", quantity, "createdAt", "updatedAt")
           VALUES (:id, :cartId, :productId, NULL, 0, NOW(), NOW());`,
          { replacements: { id: crypto.randomUUID(), cartId: cartB.id, productId: legacyProd.id } }
        ),
      /cart_items_quantity_positive_chk/
    );

    // 7. Concurrent duplicate insertion for same (cartId, variantId) -> exactly 1 succeeds
    const raceResults = await Promise.allSettled([
      CartItem.create({ cartId: cartB.id, productId: variantProdB.id, variantId: varB1.id, quantity: 1 }),
      CartItem.create({ cartId: cartB.id, productId: variantProdB.id, variantId: varB1.id, quantity: 1 }),
    ]);
    assert.equal(raceResults.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(raceResults.filter((r) => r.status === 'rejected').length, 1);
  });

  it('safeguards legacy cart endpoints and login merge when variant-bearing cart lines exist', async () => {
    const legacyProd = await createLegacyProduct({
      sellerId: seller.user.id,
      status: 'ACTIVE',
      pStock: 6,
      price: '500.00',
    });
    const variantProd = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: {
        name: 'Dual Variant Mug',
        category: 'Tableware',
        variants: [
          { attributes: { color: 'Terracotta' }, price: '399.00', stock: 5 },
          { attributes: { color: 'Sand' }, price: '449.00', stock: 5 },
        ],
      },
    });

    const custCart = await Cart.create({ userId: customerA.user.id });
    await CartItem.create({ cartId: custCart.id, productId: variantProd.id, variantId: variantProd.variants[0].id, quantity: 1 });
    await CartItem.create({ cartId: custCart.id, productId: variantProd.id, variantId: variantProd.variants[1].id, quantity: 2 });

    // Legacy product-based remove MUST NOT delete variant-bearing lines
    const removeVariantAttempt = await jsonRequest(srv.baseUrl, 'DELETE', `/cart/remove/${variantProd.id}`, {
      token: customerA.token,
    });
    assert.equal(removeVariantAttempt.status, 200);
    assert.equal(await CartItem.count({ where: { cartId: custCart.id } }), 2);

    // Legacy add/update/remove still works cleanly for LEGACY products alongside variant rows
    const addLegacyRes = await jsonRequest(srv.baseUrl, 'POST', '/cart/add', {
      token: customerA.token,
      body: { productId: legacyProd.id, quantity: 2 },
    });
    assert.equal(addLegacyRes.status, 200);

    const updLegacyRes = await jsonRequest(srv.baseUrl, 'PUT', '/cart/update', {
      token: customerA.token,
      body: { productId: legacyProd.id, quantity: 3 },
    });
    assert.equal(updLegacyRes.status, 200);

    const removeLegacyRes = await jsonRequest(srv.baseUrl, 'DELETE', `/cart/remove/${legacyProd.id}`, {
      token: customerA.token,
    });
    assert.equal(removeLegacyRes.status, 200);
    assert.equal(await CartItem.count({ where: { cartId: custCart.id } }), 2);

    // Local login guest cart merge preserves separate variants without collapsing by productId
    const guestId = `guest_${crypto.randomUUID()}`;
    const guestCart = await Cart.create({ guestId, expiresAt: new Date(Date.now() + 86400000) });
    await CartItem.create({
      cartId: guestCart.id,
      productId: variantProd.id,
      variantId: variantProd.variants[0].id,
      quantity: 2,
    });

    const loginMergeRes = await jsonRequest(srv.baseUrl, 'POST', '/auth/login', {
      body: {
        email: customerA.user.email,
        password: customerA.password,
        guestId,
      },
    });
    assert.equal(loginMergeRes.status, 200);

    const mergedLines = await CartItem.findAll({
      where: { cartId: custCart.id },
      order: [['variantId', 'ASC']],
    });
    assert.equal(mergedLines.length, 2);
    const v0Line = mergedLines.find((i) => i.variantId === variantProd.variants[0].id);
    const v1Line = mergedLines.find((i) => i.variantId === variantProd.variants[1].id);
    assert.equal(v0Line.quantity, 3);
    assert.equal(v1Line.quantity, 2);
  });

  it('persists variant-aware OrderItem snapshots, rejects parent/variant mismatches, and keeps historical data immutable', async () => {
    const legacyProd = await createLegacyProduct({
      sellerId: seller.user.id,
      status: 'ACTIVE',
      price: '325.00',
      pStock: 5,
    });

    const prod1 = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: {
        name: 'Handwoven Linen Runner',
        category: 'Tableware',
        imgs: ['https://example.com/runner-v1.jpg'],
        variants: [{ attributes: { color: 'Oatmeal', size: '6 Seater' }, price: '1199.00', stock: 5, sku: 'TW-RUN-OAT' }],
      },
    });
    const prod2 = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: {
        name: 'Separate Cushion',
        category: 'Beddings',
        price: '799.00',
        stock: 4,
      },
    });

    // Historical legacy order without shippingAmount or snapshot fields remains readable
    const legacyOrder = await Order.create({
      userId: customerA.user.id,
      amount: '325.00',
      status: 'PAID',
    });
    assert.equal(legacyOrder.shippingAmount, null);

    const legacyOi = await OrderItem.create({
      orderId: legacyOrder.id,
      productId: legacyProd.id,
      quantity: 1,
      priceAtPurchase: '325.00',
    });
    assert.equal(legacyOi.variantId, null);
    assert.equal(legacyOi.productNameAtPurchase, null);

    const legacyDisplay = formatOrderItemDisplay({
      ...legacyOi.get({ plain: true }),
      product: legacyProd.get({ plain: true }),
    });
    assert.equal(legacyDisplay.hasPurchaseSnapshot, false);
    assert.equal(legacyDisplay.name, legacyProd.name);

    // Variant-aware order with fixed ₹50 shipping & server snapshot
    const v1 = prod1.variants[0];
    const snapPayload = buildOrderItemSnapshot({ product: prod1, variant: v1, quantity: 2 });
    const totals = calculateOrderTotals({
      items: [{ unitPrice: snapPayload.priceAtPurchase, quantity: snapPayload.quantity }],
    });
    assert.equal(totals.subtotal, '2398.00');
    assert.equal(totals.shippingAmount, '50.00');
    assert.equal(totals.amount, '2448.00');

    const variantOrder = await Order.create({
      userId: customerA.user.id,
      subtotal: totals.subtotal,
      shippingAmount: totals.shippingAmount,
      amount: totals.amount,
      status: 'PENDING',
    });
    const variantOi = await OrderItem.create({
      orderId: variantOrder.id,
      ...snapPayload,
    });

    // Subsequent catalogue name, image, SKU, and price updates MUST NOT rewrite snapshot
    await productService.updateManagedProduct({
      productId: prod1.id,
      sellerId: seller.user.id,
      payload: {
        name: 'Renamed Table Runner',
        imgs: ['https://example.com/runner-v2.jpg'],
        variants: [{ id: v1.id, price: '1899.00', sku: 'TW-RUN-RENAMED' }],
      },
    });

    const reloadedOi = await OrderItem.findByPk(variantOi.id);
    assert.equal(reloadedOi.productNameAtPurchase, 'Handwoven Linen Runner');
    assert.equal(reloadedOi.variantSkuAtPurchase, 'TW-RUN-OAT');
    assert.deepEqual(reloadedOi.variantAttributesAtPurchase, { color: 'Oatmeal', size: '6 Seater' });
    assert.equal(reloadedOi.categoryAtPurchase, 'Tableware');
    assert.equal(reloadedOi.priceAtPurchase, '1199.00');
    assert.equal(reloadedOi.productImageUrlAtPurchase, 'https://example.com/runner-v1.jpg');

    // Legacy order total & null shippingAmount remain completely unchanged
    const reloadedLegacyOrder = await Order.findByPk(legacyOrder.id);
    assert.equal(reloadedLegacyOrder.amount, '325.00');
    assert.equal(reloadedLegacyOrder.shippingAmount, null);

    // Direct PostgreSQL checks reject mismatched parent/variant and incomplete snapshot when variantId IS NOT NULL
    await assert.rejects(
      () =>
        OrderItem.create({
          orderId: variantOrder.id,
          productId: prod1.id,
          variantId: prod2.variants[0].id,
          quantity: 1,
          priceAtPurchase: '799.00',
          productNameAtPurchase: 'Mismatch',
          variantSkuAtPurchase: 'SKU-1',
          variantAttributesAtPurchase: {},
          categoryAtPurchase: 'Beddings',
        }),
      (err) => err.parent?.constraint === 'order_items_product_variant_fkey'
    );

    await assert.rejects(
      () =>
        sequelize.query(
          `INSERT INTO order_items (id, "orderId", "productId", "variantId", quantity, "priceAtPurchase", "createdAt", "updatedAt")
           VALUES (:id, :oid, :pid, :vid, 1, 1199.00, NOW(), NOW());`,
          {
            replacements: {
              id: crypto.randomUUID(),
              oid: variantOrder.id,
              pid: prod1.id,
              vid: v1.id,
            },
          }
        ),
      /order_items_variant_snapshot_complete_chk/
    );
  });
});
