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
const {
  Product,
  ProductVariant,
  Order,
  OrderItem,
  Cart,
  CartItem,
  Review,
  User,
} = require('../../src/models');
const productService = require('../../src/services/productService');

describe('PostgreSQL Integration: Schema, DB Constraints, Transactions & Safe Deletion', () => {
  before(async () => {
    await ensureTestSchema();
  });

  beforeEach(async () => {
    await resetTestData();
  });

  after(async () => {
    await sequelize.close();
  });

  it('verifies actual PostgreSQL constraints on product_variants and dependent tables', async () => {
    const [constraints] = await sequelize.query(`
      SELECT conrelid::regclass::text AS table_name, conname, contype, pg_get_constraintdef(oid) AS def
      FROM pg_constraint
      WHERE connamespace = 'public'::regnamespace
        AND conrelid::regclass::text IN ('product_variants', 'products', 'order_items', 'cart_items', 'reviews')
      ORDER BY 1, 2;
    `);

    const byName = new Map(constraints.map((c) => [c.conname, c]));

    assert.equal(byName.get('product_variants_pkey')?.contype, 'p');
    assert.equal(byName.get('product_variants_sku_key')?.contype, 'u');
    assert.equal(byName.get('product_variants_product_id_combination_key_key')?.contype, 'u');
    assert.match(byName.get('product_variants_price_positive_chk')?.def || '', /price > \(?0\)?/);
    assert.match(byName.get('product_variants_stock_non_negative_chk')?.def || '', /stock >= 0/);
    assert.match(byName.get('product_variants_attributes_object_chk')?.def || '', /jsonb_typeof/);
    assert.match(byName.get('product_variants_productId_fkey')?.def || '', /ON DELETE RESTRICT/);

    assert.match(byName.get('order_items_productId_fkey')?.def || '', /ON DELETE RESTRICT/);
    assert.match(byName.get('cart_items_productId_fkey')?.def || '', /ON DELETE RESTRICT/);
    assert.match(byName.get('reviews_productId_fkey')?.def || '', /ON DELETE RESTRICT/);
  });

  it('rejects malformed writes directly at the PostgreSQL layer bypassing API validation', async () => {
    const { user: seller } = await createTestUser({ role: 'SELLER', isApprovedSeller: true });
    const created = await productService.createManagedProduct({
      sellerId: seller.id,
      payload: {
        name: 'Cotton Runner',
        category: 'Tableware',
        price: '799.00',
        stock: 5,
      },
    });
    const baseVariant = created.variants[0];

    // 1. Price <= 0 via raw SQL
    await assert.rejects(
      () =>
        sequelize.query(
          `INSERT INTO product_variants (id, "productId", sku, attributes, "combinationKey", price, stock, "isActive", "createdAt", "updatedAt")
           VALUES (:id, :productId, :sku, '{}'::jsonb, 'CHK-ZERO', 0.00, 1, true, NOW(), NOW());`,
          { replacements: { id: crypto.randomUUID(), productId: created.id, sku: 'RAW-ZERO-1' } }
        ),
      /product_variants_price_positive_chk/
    );

    // 2. Negative stock via raw SQL
    await assert.rejects(
      () =>
        sequelize.query(
          `INSERT INTO product_variants (id, "productId", sku, attributes, "combinationKey", price, stock, "isActive", "createdAt", "updatedAt")
           VALUES (:id, :productId, :sku, '{}'::jsonb, 'CHK-NEG', 100.00, -1, true, NOW(), NOW());`,
          { replacements: { id: crypto.randomUUID(), productId: created.id, sku: 'RAW-NEG-1' } }
        ),
      /product_variants_stock_non_negative_chk/
    );

    // 3. Duplicate SKU via raw SQL
    await assert.rejects(
      () =>
        sequelize.query(
          `INSERT INTO product_variants (id, "productId", sku, attributes, "combinationKey", price, stock, "isActive", "createdAt", "updatedAt")
           VALUES (:id, :productId, :sku, '{"color":"Blue"}'::jsonb, '[["color","blue"]]', 100.00, 1, true, NOW(), NOW());`,
          { replacements: { id: crypto.randomUUID(), productId: created.id, sku: baseVariant.sku } }
        ),
      (err) => err.parent?.constraint === 'product_variants_sku_key'
    );

    // 4. Duplicate (productId, combinationKey) via raw SQL
    await assert.rejects(
      () =>
        sequelize.query(
          `INSERT INTO product_variants (id, "productId", sku, attributes, "combinationKey", price, stock, "isActive", "createdAt", "updatedAt")
           VALUES (:id, :productId, :sku, '{}'::jsonb, 'DEFAULT', 100.00, 1, true, NOW(), NOW());`,
          { replacements: { id: crypto.randomUUID(), productId: created.id, sku: 'RAW-DUP-COMBO' } }
        ),
      (err) => err.parent?.constraint === 'product_variants_product_id_combination_key_key'
    );

    // 5. Non-object attributes JSONB via raw SQL
    await assert.rejects(
      () =>
        sequelize.query(
          `INSERT INTO product_variants (id, "productId", sku, attributes, "combinationKey", price, stock, "isActive", "createdAt", "updatedAt")
           VALUES (:id, :productId, :sku, '[]'::jsonb, 'RAW-ARR', 100.00, 1, true, NOW(), NOW());`,
          { replacements: { id: crypto.randomUUID(), productId: created.id, sku: 'RAW-ARR-1' } }
        ),
      /product_variants_attributes_object_chk/
    );

    // 6. Invalid productId foreign key via raw SQL
    await assert.rejects(
      () =>
        sequelize.query(
          `INSERT INTO product_variants (id, "productId", sku, attributes, "combinationKey", price, stock, "isActive", "createdAt", "updatedAt")
           VALUES (:id, :productId, :sku, '{}'::jsonb, 'DEFAULT', 100.00, 1, true, NOW(), NOW());`,
          { replacements: { id: crypto.randomUUID(), productId: crypto.randomUUID(), sku: 'RAW-BAD-FK' } }
        ),
      /product_variants_productId_fkey/
    );
  });

  it('rolls back entire creation transaction when an intermediate write fails', async () => {
    const { user: seller } = await createTestUser({ role: 'SELLER', isApprovedSeller: true });
    const existing = await productService.createManagedProduct({
      sellerId: seller.id,
      payload: {
        name: 'Existing Mug',
        category: 'Tableware',
        price: '299.00',
        stock: 5,
        sku: 'TW-TAKEN-01',
      },
    });
    assert.ok(existing.id);

    const beforeProducts = await Product.count();
    const beforeVariants = await ProductVariant.count();

    // Variant 1 has a fresh custom SKU, Variant 2 collides with TW-TAKEN-01
    await assert.rejects(() =>
      productService.createManagedProduct({
        sellerId: seller.id,
        payload: {
          name: 'Should Rollback Completely',
          category: 'Tableware',
          variants: [
            { attributes: { color: 'Red' }, price: '350.00', stock: 3, sku: 'TW-ROLLBACK-OK' },
            { attributes: { color: 'Blue' }, price: '350.00', stock: 4, sku: 'TW-TAKEN-01' },
          ],
        },
      })
    );

    assert.equal(await Product.count(), beforeProducts);
    assert.equal(await ProductVariant.count(), beforeVariants);
    assert.equal(await ProductVariant.findOne({ where: { sku: 'TW-ROLLBACK-OK' } }), null);
  });

  it('preserves stable variant UUIDs on update and enforces RESTRICT FK on delete', async () => {
    const { user: seller } = await createTestUser({ role: 'SELLER', isApprovedSeller: true });
    const { user: customer } = await createTestUser({ role: 'CUSTOMER' });

    const created = await productService.createManagedProduct({
      sellerId: seller.id,
      payload: {
        name: 'Block Bedsheet',
        category: 'Beddings',
        variants: [
          { attributes: { color: 'Green', size: 'Single' }, price: '1499.00', stock: 4 },
          { attributes: { color: 'Green', size: 'King' }, price: '2199.00', stock: 6 },
        ],
      },
    });
    const originalId0 = created.variants[0].id;
    const originalSku0 = created.variants[0].sku;

    const updated = await productService.updateManagedProduct({
      productId: created.id,
      sellerId: seller.id,
      payload: {
        name: 'Block Bedsheet Renamed',
        variants: [{ id: originalId0, price: '1599.00', stock: 8 }],
      },
    });

    const updatedV0 = updated.variants.find((v) => v.id === originalId0);
    assert.equal(updated.variants.length, 2);
    assert.ok(updatedV0);
    assert.equal(updatedV0.id, originalId0);
    assert.equal(updatedV0.sku, originalSku0);
    assert.equal(updatedV0.price, '1599.00');
    assert.equal(updatedV0.stock, 8);
    assert.equal(updated.pStock, 14);
    assert.equal(updated.price, '1599.00');

    // Legacy product with Review, CartItem, OrderItem cannot be deleted even directly
    const legacy = await createLegacyProduct({ sellerId: seller.id, price: '500.00', pStock: 5, status: 'DRAFT' });
    const order = await Order.create({ userId: customer.id, amount: '500.00', status: 'PAID' });
    await OrderItem.create({ orderId: order.id, productId: legacy.id, quantity: 1, priceAtPurchase: '500.00' });
    const cart = await Cart.create({ userId: customer.id });
    await CartItem.create({ cartId: cart.id, productId: legacy.id, quantity: 1 });
    await Review.create({ productId: legacy.id, userId: customer.id, rating: 5, comment: 'Great!' });

    await assert.rejects(() => productService.deleteManagedProduct({ productId: legacy.id, sellerId: seller.id }));
    await assert.rejects(() => sequelize.query('DELETE FROM products WHERE id = :id', { replacements: { id: legacy.id } }));

    // Verify historical records remain intact and user deletion still cascades user's reviews
    assert.equal(await OrderItem.count({ where: { productId: legacy.id } }), 1);
    assert.equal(await Review.count({ where: { productId: legacy.id } }), 1);

    // Deleting a secondary user cascades only their review
    const { user: reviewer2 } = await createTestUser({ role: 'CUSTOMER' });
    await Review.create({ productId: legacy.id, userId: reviewer2.id, rating: 4, comment: 'Nice' });
    assert.equal(await Review.count({ where: { productId: legacy.id } }), 2);
    await User.destroy({ where: { id: reviewer2.id } });
    assert.equal(await Review.count({ where: { productId: legacy.id } }), 1);
  });
});
