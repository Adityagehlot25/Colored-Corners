const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const {
  sequelize,
  ensureTestSchema,
  resetTestData,
  createTestUser,
  createLegacyProduct,
} = require('../helpers/testDb');
const { Product, ProductVariant, Order, OrderItem, Review } = require('../../src/models');
const productService = require('../../src/services/productService');

describe('Concurrency & Transaction Safety Tests (Real PostgreSQL)', () => {
  let seller;
  let customer;

  before(async () => {
    await ensureTestSchema();
  });

  beforeEach(async () => {
    await resetTestData();
    seller = await createTestUser({ role: 'SELLER', isApprovedSeller: true });
    customer = await createTestUser({ role: 'CUSTOMER' });
  });

  after(async () => {
    await sequelize.close();
  });

  it('prevents partial writes or duplicate SKUs when two creations race with the same custom SKU', async () => {
    const results = await Promise.allSettled([
      productService.createManagedProduct({
        sellerId: seller.user.id,
        payload: {
          name: 'Race Product 1',
          category: 'Tableware',
          price: '399.00',
          stock: 5,
          sku: 'TW-RACE-CUSTOM',
        },
      }),
      productService.createManagedProduct({
        sellerId: seller.user.id,
        payload: {
          name: 'Race Product 2',
          category: 'Tableware',
          price: '499.00',
          stock: 7,
          sku: 'tw-race-custom',
        },
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.status, 409);
    assert.equal(await Product.count(), 1);
    assert.equal(await ProductVariant.count(), 1);
  });

  it('retries cleanly on simulated automatic SKU collision without leaving partial rows', async () => {
    // First create a product occupying a known auto-looking SKU
    await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: {
        name: 'Occupying Product',
        category: 'Beddings',
        price: '999.00',
        stock: 3,
        sku: 'BD-COLLIDE',
      },
    });

    // Attempt 1 intentionally collides on variant SKU 'BD-COLLIDE'; Attempt 2 succeeds with unique SKU
    const created = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: {
        name: 'Retry Product',
        category: 'Beddings',
        price: '1099.00',
        stock: 6,
      },
      skuGenerator: {
        generateParentReferenceSku: (_cat, attempt) => `PRD-BD-RETRY${attempt}X`,
        generateBaseVariantCode: (_cat, attempt) => (attempt === 1 ? 'BD-COLLIDE' : 'BD-UNIQUE2'),
        generateVariantSku: ({ baseCode }) => baseCode,
      },
    });

    assert.equal(created.variants[0].sku, 'BD-UNIQUE2');
    assert.equal(await Product.count(), 2);
    assert.equal(await ProductVariant.count(), 2);
  });

  it('prevents duplicate normalized variant combinations under concurrent updates', async () => {
    const product = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: {
        name: 'Concurrent Variant Sheet',
        category: 'Beddings',
        variants: [
          { attributes: { color: 'White', size: 'Single' }, price: '1200.00', stock: 5 },
        ],
      },
    });

    const results = await Promise.allSettled([
      productService.updateManagedProduct({
        productId: product.id,
        sellerId: seller.user.id,
        payload: {
          variants: [
            { attributes: { color: 'Sage Green', size: 'Queen' }, price: '1500.00', stock: 4 },
          ],
        },
      }),
      productService.updateManagedProduct({
        productId: product.id,
        sellerId: seller.user.id,
        payload: {
          variants: [
            { attributes: { size: 'queen', color: 'sage   green' }, price: '1550.00', stock: 6 },
          ],
        },
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.status, 409);

    const finalVariants = await ProductVariant.findAll({ where: { productId: product.id } });
    assert.equal(finalVariants.length, 2);
  });

  it('serializes concurrent modifications and detects stale optimistic expectedUpdatedAt conflicts', async () => {
    const product = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: {
        name: 'Optimistic Lock Check',
        category: 'Tableware',
        price: '300.00',
        stock: 5,
      },
    });

    const staleTimestamp = new Date(product.updatedAt).toISOString();

    const first = await productService.updateManagedProduct({
      productId: product.id,
      sellerId: seller.user.id,
      payload: {
        desc: 'Updated first',
        expectedUpdatedAt: staleTimestamp,
      },
    });
    assert.equal(first.desc, 'Updated first');

    await assert.rejects(
      () =>
        productService.updateManagedProduct({
          productId: product.id,
          sellerId: seller.user.id,
          payload: {
            desc: 'Stale overwrite',
            expectedUpdatedAt: staleTimestamp,
          },
        }),
      (err) => err.status === 409
    );

    const reloaded = await Product.findByPk(product.id);
    assert.equal(reloaded.desc, 'Updated first');
  });

  it('rolls back partial variant updates atomically on mid-operation failure', async () => {
    const product = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: {
        name: 'Atomic Update Test',
        category: 'Bags & Pouches',
        variants: [
          { attributes: { color: 'Tan' }, price: '799.00', stock: 4, sku: 'BP-ATOMIC-1' },
          { attributes: { color: 'Olive' }, price: '849.00', stock: 6, sku: 'BP-ATOMIC-2' },
        ],
      },
    });

    const v0 = product.variants[0];

    // Variant 0 changes price to 999.00, while addition tries to duplicate Tan combination -> full rollback!
    await assert.rejects(
      () =>
        productService.updateManagedProduct({
          productId: product.id,
          sellerId: seller.user.id,
          payload: {
            name: 'Should Not Persist',
            variants: [
              { id: v0.id, price: '999.00', stock: 99 },
              { attributes: { color: 'tan' }, price: '500.00', stock: 1 },
            ],
          },
        }),
      (err) => err.status === 409
    );

    const reloaded = await productService.getSellerProductById({
      productId: product.id,
      sellerId: seller.user.id,
    });
    const reloadedV0 = reloaded.variants.find((v) => v.id === v0.id);
    assert.equal(reloaded.name, 'Atomic Update Test');
    assert.equal(reloadedV0.price, '799.00');
    assert.equal(reloadedV0.stock, 4);
    assert.equal(reloaded.pStock, 10);
  });

  it('prevents race-condition corruption between product deletion and dependent record creation', async () => {
    const draft = await createLegacyProduct({
      sellerId: seller.user.id,
      status: 'DRAFT',
      price: '450.00',
      pStock: 3,
    });

    const order = await Order.create({ userId: customer.user.id, amount: '450.00', status: 'PAID' });

    // Race deleting the draft with inserting a Review or OrderItem referencing it
    const results = await Promise.allSettled([
      productService.deleteManagedProduct({ productId: draft.id, sellerId: seller.user.id }),
      Review.create({ productId: draft.id, userId: customer.user.id, rating: 5, comment: 'Race review' }),
      OrderItem.create({
        orderId: order.id,
        productId: draft.id,
        quantity: 1,
        priceAtPurchase: '450.00',
      }),
    ]);

    const deleteOutcome = results[0];
    const reviewOutcome = results[1];
    const orderItemOutcome = results[2];

    const productStillExists = Boolean(await Product.findByPk(draft.id));
    if (deleteOutcome.status === 'fulfilled') {
      // If delete won the race before inserts acquired FK share, both inserts MUST have failed!
      assert.equal(productStillExists, false);
      assert.equal(reviewOutcome.status, 'rejected');
      assert.equal(orderItemOutcome.status, 'rejected');
    } else {
      // Otherwise product MUST still exist and committed children remain intact!
      assert.equal(productStillExists, true);
      assert.equal(deleteOutcome.reason.status, 409);
    }

    // Verify zero orphan rows ever exist in reviews or order_items
    const [orphanReviews] = await sequelize.query(`
      SELECT count(*)::int AS cnt FROM reviews r LEFT JOIN products p ON p.id = r."productId" WHERE p.id IS NULL;
    `);
    const [orphanOrderItems] = await sequelize.query(`
      SELECT count(*)::int AS cnt FROM order_items oi LEFT JOIN products p ON p.id = oi."productId" WHERE p.id IS NULL;
    `);
    assert.equal(orphanReviews[0].cnt, 0);
    assert.equal(orphanOrderItems[0].cnt, 0);
  });
});
