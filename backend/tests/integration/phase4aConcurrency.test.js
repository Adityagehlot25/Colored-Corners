const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const {
  sequelize,
  ensureTestSchema,
  resetTestData,
  createTestUser,
} = require('../helpers/testDb');
const {
  Product,
  ProductVariant,
  Order,
  OrderItem,
  InventoryReservation,
} = require('../../src/models');
const productService = require('../../src/services/productService');
const { buildOrderItemSnapshot } = require('../../src/services/orderFinancialService');
const {
  createReservationsForOrder,
  consumeOrderReservations,
  releaseOrderReservations,
} = require('../../src/services/inventoryReservationService');

function createBarrier(count) {
  let arrived = 0;
  let releaseAll;
  const gate = new Promise((resolve) => {
    releaseAll = resolve;
  });
  return async () => {
    arrived += 1;
    if (arrived >= count) {
      releaseAll();
    }
    await gate;
  };
}

async function createPendingOrder(customerId, items) {
  const order = await Order.create({
    userId: customerId,
    amount: '1000.00',
    subtotal: '950.00',
    shippingAmount: '50.00',
    status: 'PENDING',
  });
  await OrderItem.bulkCreate(
    items.map((item) => ({
      orderId: order.id,
      ...item,
    }))
  );
  return order;
}

describe('Phase 4A Real PostgreSQL Concurrency & Deadlock Tests', () => {
  let seller;
  let customerA;
  let customerB;

  before(async () => {
    await ensureTestSchema();
  });

  beforeEach(async () => {
    await resetTestData();
    seller = await createTestUser({ role: 'SELLER', isApprovedSeller: true });
    customerA = await createTestUser({ role: 'CUSTOMER' });
    customerB = await createTestUser({ role: 'CUSTOMER' });
  });

  after(async () => {
    await sequelize.close();
  });

  it('prevents two competing transactions from reserving the last available unit', async () => {
    const product = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: {
        name: 'Last Unit Terracotta Bowl',
        category: 'Tableware',
        price: '599.00',
        stock: 1,
      },
    });
    await Product.update(
      {
        status: 'ACTIVE',
        desc: 'Concurrency stock race test item.',
        imgs: ['https://res.cloudinary.com/demo/image/upload/v1/race.jpg'],
      },
      { where: { id: product.id } }
    );
    const v1 = product.variants[0];

    const orderA = await createPendingOrder(customerA.user.id, [
      buildOrderItemSnapshot({ product, variant: v1, quantity: 1 }),
    ]);
    const orderB = await createPendingOrder(customerB.user.id, [
      buildOrderItemSnapshot({ product, variant: v1, quantity: 1 }),
    ]);

    const barrier = createBarrier(2);
    const runReserve = async (orderId) => {
      const tx = await sequelize.transaction();
      try {
        await barrier();
        const res = await createReservationsForOrder({ orderId, transaction: tx });
        await tx.commit();
        return res;
      } catch (err) {
        if (!tx.finished) await tx.rollback();
        throw err;
      }
    };

    const results = await Promise.allSettled([runReserve(orderA.id), runReserve(orderB.id)]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.status, 409);

    const heldCount = await InventoryReservation.count({ where: { variantId: v1.id, state: 'HELD' } });
    assert.equal(heldCount, 1);
    assert.equal((await ProductVariant.findByPk(v1.id)).stock, 1);
  });

  it('prevents concurrent reservations from exceeding physical stock across 5 parallel buyers', async () => {
    const product = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: {
        name: 'Limited Edition Bedsheet',
        category: 'Beddings',
        price: '1999.00',
        stock: 5,
      },
    });
    await Product.update(
      {
        status: 'ACTIVE',
        desc: 'Concurrency stock race test item.',
        imgs: ['https://res.cloudinary.com/demo/image/upload/v1/race.jpg'],
      },
      { where: { id: product.id } }
    );
    const v1 = product.variants[0];

    const orders = await Promise.all(
      [0, 1, 2, 3, 4].map(() =>
        createPendingOrder(customerA.user.id, [
          buildOrderItemSnapshot({ product, variant: v1, quantity: 2 }),
        ])
      )
    );

    const barrier = createBarrier(5);
    const results = await Promise.allSettled(
      orders.map(async (order) => {
        const tx = await sequelize.transaction();
        try {
          await barrier();
          const res = await createReservationsForOrder({ orderId: order.id, transaction: tx });
          await tx.commit();
          return res;
        } catch (err) {
          if (!tx.finished) await tx.rollback();
          throw err;
        }
      })
    );

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    assert.equal(fulfilled.length, 2);
    assert.equal(rejected.length, 3);

    const totalReserved = await InventoryReservation.sum('quantity', {
      where: { variantId: v1.id, state: 'HELD' },
    });
    assert.equal(totalReserved, 4);
  });

  it('serializes concurrent reservation and seller stock reduction so held quantity never exceeds physical stock', async () => {
    const product = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: {
        name: 'Stock Race Pouch',
        category: 'Bags & Pouches',
        price: '699.00',
        stock: 5,
      },
    });
    await Product.update(
      {
        status: 'ACTIVE',
        desc: 'Concurrency stock race test item.',
        imgs: ['https://res.cloudinary.com/demo/image/upload/v1/race.jpg'],
      },
      { where: { id: product.id } }
    );
    const v1 = product.variants[0];

    const order = await createPendingOrder(customerA.user.id, [
      buildOrderItemSnapshot({ product, variant: v1, quantity: 3 }),
    ]);

    const barrier = createBarrier(2);
    const reserveAttempt = (async () => {
      const tx = await sequelize.transaction();
      try {
        await barrier();
        const res = await createReservationsForOrder({ orderId: order.id, transaction: tx });
        await tx.commit();
        return res;
      } catch (err) {
        if (!tx.finished) await tx.rollback();
        throw err;
      }
    })();

    const sellerReduceAttempt = (async () => {
      await barrier();
      return productService.updateManagedProduct({
        productId: product.id,
        sellerId: seller.user.id,
        payload: { variants: [{ id: v1.id, stock: 2 }] },
      });
    })();

    const [resOutcome, sellerOutcome] = await Promise.allSettled([reserveAttempt, sellerReduceAttempt]);

    const reloadedVar = await ProductVariant.findByPk(v1.id);
    const heldSum =
      (await InventoryReservation.sum('quantity', {
        where: { variantId: v1.id, state: 'HELD' },
      })) || 0;

    // One must win and the other must fail with 409; invariant stock >= heldSum always holds
    assert.equal(
      (resOutcome.status === 'fulfilled' && sellerOutcome.status === 'rejected') ||
        (resOutcome.status === 'rejected' && sellerOutcome.status === 'fulfilled'),
      true
    );
    if (resOutcome.status === 'rejected') assert.equal(resOutcome.reason.status, 409);
    if (sellerOutcome.status === 'rejected') assert.equal(sellerOutcome.reason.status, 409);
    assert.equal(reloadedVar.stock >= heldSum, true);
  });

  it('serializes concurrent variant deletion and reservation without creating invalid references', async () => {
    const product = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: {
        name: 'Delete Race Runner',
        category: 'Tableware',
        variants: [
          { attributes: { color: 'Keep' }, price: '500.00', stock: 5 },
          { attributes: { color: 'Target' }, price: '550.00', stock: 5 },
        ],
      },
    });
    await Product.update(
      {
        status: 'ACTIVE',
        desc: 'Concurrency stock race test item.',
        imgs: ['https://res.cloudinary.com/demo/image/upload/v1/race.jpg'],
      },
      { where: { id: product.id } }
    );
    const vTarget = product.variants.find((v) => v.attributes.color === 'Target');

    // Clean order with NO pre-existing OrderItem referencing vTarget so delete CAN win if it acquires lock first
    const cleanOrder = await Order.create({
      userId: customerA.user.id,
      amount: '600.00',
      subtotal: '550.00',
      shippingAmount: '50.00',
      status: 'PENDING',
    });

    const raceBarrier = createBarrier(2);
    const raceCheckout = (async () => {
      const tx = await sequelize.transaction();
      try {
        await raceBarrier();
        // Acquire Order -> Product -> ProductVariant locks first (matching global lock hierarchy) before inserting OrderItem + reservation
        await Order.findByPk(cleanOrder.id, { transaction: tx, lock: tx.LOCK.UPDATE });
        await Product.findByPk(product.id, { transaction: tx, lock: tx.LOCK.UPDATE });
        const lockedVar = await ProductVariant.findByPk(vTarget.id, {
          transaction: tx,
          lock: tx.LOCK.UPDATE,
        });
        if (!lockedVar) {
          const err = new Error('Variant was deleted before checkout lock.');
          err.status = 404;
          throw err;
        }
        await OrderItem.create(
          {
            orderId: cleanOrder.id,
            ...buildOrderItemSnapshot({ product, variant: lockedVar, quantity: 1 }),
          },
          { transaction: tx }
        );
        const res = await createReservationsForOrder({ orderId: cleanOrder.id, transaction: tx });
        await tx.commit();
        return res;
      } catch (err) {
        if (!tx.finished) await tx.rollback();
        throw err;
      }
    })();

    const raceDelete = (async () => {
      await raceBarrier();
      return productService.updateManagedProduct({
        productId: product.id,
        sellerId: seller.user.id,
        payload: { removeVariantIds: [vTarget.id] },
      });
    })();

    const [checkoutOut, deleteOut] = await Promise.allSettled([raceCheckout, raceDelete]);
    assert.equal(
      (checkoutOut.status === 'fulfilled' && deleteOut.status === 'rejected') ||
        (checkoutOut.status === 'rejected' && deleteOut.status === 'fulfilled'),
      true
    );

    const [[orphans]] = await sequelize.query(`
      SELECT count(*)::int AS cnt
      FROM inventory_reservations ir
      LEFT JOIN product_variants pv ON pv.id = ir."variantId"
      WHERE ir."variantId" IS NOT NULL AND pv.id IS NULL;
    `);
    assert.equal(orphans.cnt, 0);
  });

  it('prevents concurrent consumption from deducting stock twice and resolves concurrent release vs consumption safely', async () => {
    const product = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: {
        name: 'Double Consume Guard',
        category: 'Tableware',
        price: '450.00',
        stock: 6,
      },
    });
    await Product.update(
      {
        status: 'ACTIVE',
        desc: 'Concurrency stock race test item.',
        imgs: ['https://res.cloudinary.com/demo/image/upload/v1/race.jpg'],
      },
      { where: { id: product.id } }
    );
    const v1 = product.variants[0];

    // Part A: Concurrent consume vs consume
    const orderConsume = await createPendingOrder(customerA.user.id, [
      buildOrderItemSnapshot({ product, variant: v1, quantity: 2 }),
    ]);
    const txSeed1 = await sequelize.transaction();
    await createReservationsForOrder({ orderId: orderConsume.id, transaction: txSeed1 });
    await txSeed1.commit();

    const b1 = createBarrier(2);
    const runConsume = async (orderId) => {
      const tx = await sequelize.transaction();
      try {
        await b1();
        const res = await consumeOrderReservations({ orderId, transaction: tx });
        await tx.commit();
        return res;
      } catch (err) {
        if (!tx.finished) await tx.rollback();
        throw err;
      }
    };

    const consumeRace = await Promise.allSettled([
      runConsume(orderConsume.id),
      runConsume(orderConsume.id),
    ]);
    assert.equal(consumeRace.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(consumeRace.filter((r) => r.status === 'rejected').length, 1);
    assert.equal((await ProductVariant.findByPk(v1.id)).stock, 4);

    // Part B: Concurrent release vs consume
    const orderRelVsCon = await createPendingOrder(customerB.user.id, [
      buildOrderItemSnapshot({ product, variant: v1, quantity: 2 }),
    ]);
    const txSeed2 = await sequelize.transaction();
    await createReservationsForOrder({ orderId: orderRelVsCon.id, transaction: txSeed2 });
    await txSeed2.commit();

    const b2 = createBarrier(2);
    const raceConsume = (async () => {
      const tx = await sequelize.transaction();
      try {
        await b2();
        const res = await consumeOrderReservations({ orderId: orderRelVsCon.id, transaction: tx });
        await tx.commit();
        return res;
      } catch (err) {
        if (!tx.finished) await tx.rollback();
        throw err;
      }
    })();
    const raceRelease = (async () => {
      const tx = await sequelize.transaction();
      try {
        await b2();
        const res = await releaseOrderReservations({ orderId: orderRelVsCon.id, transaction: tx });
        await tx.commit();
        return res;
      } catch (err) {
        if (!tx.finished) await tx.rollback();
        throw err;
      }
    })();

    const [conOut, relOut] = await Promise.allSettled([raceConsume, raceRelease]);
    assert.equal(
      (conOut.status === 'fulfilled' && relOut.status === 'rejected') ||
        (conOut.status === 'rejected' && relOut.status === 'fulfilled'),
      true
    );

    const finalRes = await InventoryReservation.findOne({ where: { orderId: orderRelVsCon.id } });
    const finalVar = await ProductVariant.findByPk(v1.id);
    if (finalRes.state === 'CONSUMED') {
      assert.equal(finalVar.stock, 2);
    } else {
      assert.equal(finalRes.state, 'RELEASED');
      assert.equal(finalVar.stock, 4);
    }
  });

  it('avoids lock-order deadlocks and partial reservations when opposing multi-item orders race concurrently', async () => {
    const prodA = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: { name: 'Multi Item A', category: 'Tableware', price: '400.00', stock: 1 },
    });
    const prodB = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: { name: 'Multi Item B', category: 'Beddings', price: '800.00', stock: 2 },
    });
    await Product.update({ status: 'ACTIVE' }, { where: { id: [prodA.id, prodB.id] } });

    const vA = prodA.variants[0];
    const vB = prodB.variants[0];

    // Order 1 specifies [A, B]; Order 2 specifies [B, A] in reverse order
    const order1 = await createPendingOrder(customerA.user.id, [
      buildOrderItemSnapshot({ product: prodA, variant: vA, quantity: 1 }),
      buildOrderItemSnapshot({ product: prodB, variant: vB, quantity: 2 }),
    ]);
    const order2 = await createPendingOrder(customerB.user.id, [
      buildOrderItemSnapshot({ product: prodB, variant: vB, quantity: 2 }),
      buildOrderItemSnapshot({ product: prodA, variant: vA, quantity: 1 }),
    ]);

    const barrier = createBarrier(2);
    const runOrder = async (orderId) => {
      const tx = await sequelize.transaction();
      try {
        await barrier();
        const res = await createReservationsForOrder({ orderId, transaction: tx });
        await tx.commit();
        return res;
      } catch (err) {
        if (!tx.finished) await tx.rollback();
        throw err;
      }
    };

    const [out1, out2] = await Promise.allSettled([runOrder(order1.id), runOrder(order2.id)]);
    const fulfilled = [out1, out2].filter((r) => r.status === 'fulfilled');
    const rejected = [out1, out2].filter((r) => r.status === 'rejected');

    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    // Reject must be business conflict (409), NEVER PostgreSQL deadlock (40P01)
    assert.equal(rejected[0].reason.status, 409);
    assert.notEqual(rejected[0].reason.parent?.code, '40P01');

    // Winner holds 2 reservations, loser holds 0 (no partial reservations)
    const winnerId = out1.status === 'fulfilled' ? order1.id : order2.id;
    const loserId = out1.status === 'fulfilled' ? order2.id : order1.id;
    assert.equal(await InventoryReservation.count({ where: { orderId: winnerId } }), 2);
    assert.equal(await InventoryReservation.count({ where: { orderId: loserId } }), 0);
  });
});
