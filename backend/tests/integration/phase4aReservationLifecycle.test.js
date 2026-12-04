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
  InventoryReservation,
} = require('../../src/models');
const productService = require('../../src/services/productService');
const { buildOrderItemSnapshot } = require('../../src/services/orderFinancialService');
const {
  resolveInventoryTarget,
  getAvailableInventory,
  getProductAvailableInventorySummary,
  createReservationsForOrder,
  consumeOrderReservations,
  releaseOrderReservations,
  expireOrderReservations,
  releaseReservation,
  expireReservation,
  findExpiredHeldReservations,
} = require('../../src/services/inventoryReservationService');

async function createPendingOrderWithItems(customerId, items) {
  const order = await Order.create({
    userId: customerId,
    amount: '1000.00',
    subtotal: '950.00',
    shippingAmount: '50.00',
    status: 'PENDING',
  });
  const createdItems = await OrderItem.bulkCreate(
    items.map((item) => ({
      orderId: order.id,
      ...item,
    })),
    { returning: true }
  );
  return { order, orderItems: createdItems };
}

describe('Phase 4A Integration: Inventory Reservation Lifecycle & PostgreSQL Invariants', () => {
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

  it('requires caller-owned transactions and supports reserve -> available -> consume lifecycle without double deduction', async () => {
    const product = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: {
        name: 'Glazed Ceramic Bowl',
        category: 'Tableware',
        variants: [
          { attributes: { color: 'Slate' }, price: '500.00', stock: 10 },
          { attributes: { color: 'Sand' }, price: '650.00', stock: 4 },
        ],
      },
    });
    await Product.update({ status: 'ACTIVE' }, { where: { id: product.id } });
    const vSlate = product.variants.find((v) => v.attributes.color === 'Slate');

    // Mutating primitive MUST reject when caller transaction is missing
    await assert.rejects(
      () => createReservationsForOrder({ orderId: crypto.randomUUID() }),
      /requires an active caller-owned Sequelize transaction/
    );

    const { order } = await createPendingOrderWithItems(customer.user.id, [
      buildOrderItemSnapshot({ product, variant: vSlate, quantity: 3 }),
    ]);

    const txReserve = await sequelize.transaction();
    let reservations;
    try {
      reservations = await createReservationsForOrder({
        orderId: order.id,
        ttlSeconds: 900,
        transaction: txReserve,
      });
      await txReserve.commit();
    } catch (err) {
      await txReserve.rollback();
      throw err;
    }

    assert.equal(reservations.length, 1);
    assert.equal(reservations[0].state, 'HELD');
    assert.equal(reservations[0].finalizedAt, null);

    // Physical stock MUST NOT be deducted during reservation; parent pStock stays physical sum (14)
    const afterReserveVariant = await ProductVariant.findByPk(vSlate.id);
    const afterReserveProduct = await Product.findByPk(product.id);
    assert.equal(afterReserveVariant.stock, 10);
    assert.equal(afterReserveProduct.pStock, 14);

    const availMid = await getAvailableInventory({ productId: product.id, variantId: vSlate.id });
    assert.equal(availMid.physicalStock, 10);
    assert.equal(availMid.reservedStock, 3);
    assert.equal(availMid.availableStock, 7);
    assert.equal(availMid.purchasableStock, 7);

    const summaryMid = await getProductAvailableInventorySummary({ productId: product.id });
    assert.equal(summaryMid.physicalStockTotal, 14);
    assert.equal(summaryMid.reservedStockTotal, 3);
    assert.equal(summaryMid.availableStockTotal, 11);

    // Consume reservation once -> physical stock drops 10 -> 7, parent pStock updates 14 -> 11, status untouched
    const txConsume = await sequelize.transaction();
    try {
      const consumed = await consumeOrderReservations({ orderId: order.id, transaction: txConsume });
      assert.equal(consumed[0].state, 'CONSUMED');
      assert.ok(consumed[0].finalizedAt);
      await txConsume.commit();
    } catch (err) {
      await txConsume.rollback();
      throw err;
    }

    assert.equal((await ProductVariant.findByPk(vSlate.id)).stock, 7);
    assert.equal((await Product.findByPk(product.id)).pStock, 11);
    assert.equal((await Product.findByPk(product.id)).status, 'ACTIVE');

    const availAfter = await getAvailableInventory({ productId: product.id, variantId: vSlate.id });
    assert.equal(availAfter.physicalStock, 7);
    assert.equal(availAfter.reservedStock, 0);
    assert.equal(availAfter.availableStock, 7);

    // Duplicate consumption or release MUST be rejected with 409 and never deduct stock twice
    const txDupConsume = await sequelize.transaction();
    await assert.rejects(
      () => consumeOrderReservations({ orderId: order.id, transaction: txDupConsume }),
      (err) => err.status === 409
    );
    await txDupConsume.rollback();

    const txDupRelease = await sequelize.transaction();
    await assert.rejects(
      () => releaseOrderReservations({ orderId: order.id, transaction: txDupRelease }),
      (err) => err.status === 409
    );
    await txDupRelease.rollback();

    assert.equal((await ProductVariant.findByPk(vSlate.id)).stock, 7);
  });

  it('handles release, expiry eligibility, explicit expiry, and prevents post-release/expiry consumption', async () => {
    const product = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: {
        name: 'Cotton Sling Bag',
        category: 'Bags & Pouches',
        price: '799.00',
        stock: 5,
      },
    });
    await Product.update({ status: 'ACTIVE' }, { where: { id: product.id } });
    const v1 = product.variants[0];

    // 1. Release lifecycle
    const { order: orderRelease } = await createPendingOrderWithItems(customer.user.id, [
      buildOrderItemSnapshot({ product, variant: v1, quantity: 3 }),
    ]);

    const tx1 = await sequelize.transaction();
    const [resRel] = await createReservationsForOrder({ orderId: orderRelease.id, transaction: tx1 });
    await tx1.commit();

    const tx2 = await sequelize.transaction();
    const released = await releaseReservation({ reservationId: resRel.id, transaction: tx2 });
    assert.equal(released.state, 'RELEASED');
    await tx2.commit();

    // Duplicate release rejected; consumption after release rejected; physical stock unchanged
    const tx3 = await sequelize.transaction();
    await assert.rejects(
      () => releaseReservation({ reservationId: resRel.id, transaction: tx3 }),
      (err) => err.status === 409
    );
    await tx3.rollback();

    const tx4 = await sequelize.transaction();
    await assert.rejects(
      () => consumeOrderReservations({ orderId: orderRelease.id, transaction: tx4 }),
      (err) => err.status === 409
    );
    await tx4.rollback();
    assert.equal((await ProductVariant.findByPk(v1.id)).stock, 5);

    // 2. Expiry eligibility & conservative HELD semantics
    const { order: orderExp } = await createPendingOrderWithItems(customer.user.id, [
      buildOrderItemSnapshot({ product, variant: v1, quantity: 4 }),
    ]);

    const pastTime = new Date(Date.now() - 120000);
    const tx5 = await sequelize.transaction();
    const [resExp] = await createReservationsForOrder({
      orderId: orderExp.id,
      ttlSeconds: 60,
      now: pastTime, // expiresAt = pastTime + 60s (< now)
      transaction: tx5,
    });
    await tx5.commit();

    // Even with elapsed expiresAt, while still HELD it counts against availableStock!
    const availBeforeExplicitExpire = await getAvailableInventory({ productId: product.id, variantId: v1.id });
    assert.equal(availBeforeExplicitExpire.reservedStock, 4);
    assert.equal(availBeforeExplicitExpire.availableStock, 1);

    // Premature expiry check (before expiresAt) rejects when onlyIfExpired=true
    const txEarlyExp = await sequelize.transaction();
    await assert.rejects(
      () =>
        expireOrderReservations({
          orderId: orderExp.id,
          now: new Date(pastTime.getTime() + 10000),
          onlyIfExpired: true,
          transaction: txEarlyExp,
        }),
      (err) => err.status === 409
    );
    await txEarlyExp.rollback();

    // findExpiredHeldReservations returns the eligible reservation
    const expiredList = await findExpiredHeldReservations();
    assert.equal(expiredList.length, 1);
    assert.equal(expiredList[0].id, resExp.id);

    // Explicit expiry transition restores available stock and blocks subsequent consumption
    const txExpire = await sequelize.transaction();
    const expiredRes = await expireReservation({ reservationId: resExp.id, transaction: txExpire });
    assert.equal(expiredRes.state, 'EXPIRED');
    await txExpire.commit();

    const availAfterExpire = await getAvailableInventory({ productId: product.id, variantId: v1.id });
    assert.equal(availAfterExpire.reservedStock, 0);
    assert.equal(availAfterExpire.availableStock, 5);

    const txLateConsume = await sequelize.transaction();
    await assert.rejects(
      () => consumeOrderReservations({ orderId: orderExp.id, transaction: txLateConsume }),
      (err) => err.status === 409
    );
    await txLateConsume.rollback();
  });

  it('aggregates duplicate inventory targets, enforces all-or-nothing multi-item reservation, handles legacy+variant mixed orders, and rolls back cleanly', async () => {
    const legacyProd = await createLegacyProduct({
      sellerId: seller.user.id,
      status: 'ACTIVE',
      pStock: 4,
      price: '250.00',
    });

    const variantProd = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: {
        name: 'Disabled & Zero Variant Check',
        category: 'Beddings',
        variants: [
          { attributes: { color: 'ActiveLow' }, price: '999.00', stock: 5, isActive: true },
          { attributes: { color: 'ZeroStock' }, price: '999.00', stock: 0, isActive: true },
          { attributes: { color: 'Disabled' }, price: '999.00', stock: 10, isActive: false },
        ],
      },
    });
    await Product.update({ status: 'ACTIVE' }, { where: { id: variantProd.id } });

    const vActive = variantProd.variants.find((v) => v.attributes.color === 'ActiveLow');
    const vZero = variantProd.variants.find((v) => v.attributes.color === 'ZeroStock');
    const vDisabled = variantProd.variants.find((v) => v.attributes.color === 'Disabled');

    // 1. Duplicate target lines exceeding stock (3 + 3 = 6 > 5) must reject cleanly
    const { order: dupTargetOrder } = await createPendingOrderWithItems(customer.user.id, [
      buildOrderItemSnapshot({ product: variantProd, variant: vActive, quantity: 3 }),
      buildOrderItemSnapshot({ product: variantProd, variant: vActive, quantity: 3 }),
    ]);
    const txDupTarget = await sequelize.transaction();
    await assert.rejects(
      () => createReservationsForOrder({ orderId: dupTargetOrder.id, transaction: txDupTarget }),
      (err) => err.status === 409 && /Available: 5, requested: 6/.test(err.message)
    );
    await txDupTarget.rollback();
    assert.equal(await InventoryReservation.count(), 0);

    // 2. Multi-item order where item 1 has stock (legacy 2 <= 4) and item 2 is zero-stock -> zero partial reservations
    const { order: partialFailOrder } = await createPendingOrderWithItems(customer.user.id, [
      buildOrderItemSnapshot({ product: legacyProd, quantity: 2 }),
      buildOrderItemSnapshot({ product: variantProd, variant: vZero, quantity: 1 }),
    ]);
    const txPartialFail = await sequelize.transaction();
    await assert.rejects(
      () => createReservationsForOrder({ orderId: partialFailOrder.id, transaction: txPartialFail }),
      (err) => err.status === 409
    );
    await txPartialFail.rollback();
    assert.equal(await InventoryReservation.count(), 0);

    // 3. Disabled variant rejected even when physical stock = 10; DRAFT product rejected when requireActiveListing=true
    const availDisabled = await getAvailableInventory({ productId: variantProd.id, variantId: vDisabled.id });
    assert.equal(availDisabled.physicalStock, 10);
    assert.equal(availDisabled.isVariantActive, false);
    assert.equal(availDisabled.purchasableStock, 0);

    const { order: disabledOrder } = await createPendingOrderWithItems(customer.user.id, [
      buildOrderItemSnapshot({ product: variantProd, variant: vDisabled, quantity: 1 }),
    ]);
    const txDisabled = await sequelize.transaction();
    await assert.rejects(
      () => createReservationsForOrder({ orderId: disabledOrder.id, transaction: txDisabled }),
      (err) => err.status === 409 && /disabled/i.test(err.message)
    );
    await txDisabled.rollback();

    // 4. Mixed legacy + variant order reserve & caller rollback test
    const { order: mixedOrder } = await createPendingOrderWithItems(customer.user.id, [
      buildOrderItemSnapshot({ product: legacyProd, quantity: 2 }),
      buildOrderItemSnapshot({ product: variantProd, variant: vActive, quantity: 3 }),
    ]);

    const txMixedReserve = await sequelize.transaction();
    await createReservationsForOrder({ orderId: mixedOrder.id, transaction: txMixedReserve });
    await txMixedReserve.commit();

    // Caller opens transaction, consumes reservations, then rolls back -> stock and state MUST stay unconsumed!
    const txAbortConsume = await sequelize.transaction();
    await consumeOrderReservations({ orderId: mixedOrder.id, transaction: txAbortConsume });
    await txAbortConsume.rollback();

    assert.equal((await Product.findByPk(legacyProd.id)).pStock, 4);
    assert.equal((await ProductVariant.findByPk(vActive.id)).stock, 5);
    const heldRows = await InventoryReservation.findAll({ where: { orderId: mixedOrder.id } });
    assert.equal(heldRows.every((r) => r.state === 'HELD'), true);

    // Now commit consumption properly
    const txCommitConsume = await sequelize.transaction();
    await consumeOrderReservations({ orderId: mixedOrder.id, transaction: txCommitConsume });
    await txCommitConsume.commit();

    assert.equal((await Product.findByPk(legacyProd.id)).pStock, 2);
    assert.equal((await ProductVariant.findByPk(vActive.id)).stock, 2);
    assert.equal((await Product.findByPk(variantProd.id)).pStock, 2);

    // resolveInventoryTarget rejects wrong mode combinations
    await assert.rejects(
      () => resolveInventoryTarget({ productId: legacyProd.id, variantId: vActive.id }),
      (err) => err.status === 400
    );
    await assert.rejects(
      () => resolveInventoryTarget({ productId: variantProd.id, variantId: null }),
      (err) => err.status === 400
    );
  });

  it('enforces InventoryReservation PostgreSQL CHECK, UNIQUE, and consistency constraints directly in SQL', async () => {
    const product = await productService.createManagedProduct({
      sellerId: seller.user.id,
      payload: {
        name: 'Constraint Check Mug',
        category: 'Tableware',
        variants: [
          { attributes: { color: 'Blue' }, price: '300.00', stock: 5 },
          { attributes: { color: 'Red' }, price: '300.00', stock: 5 },
        ],
      },
    });
    const vBlue = product.variants[0];
    const vRed = product.variants[1];

    const { order, orderItems } = await createPendingOrderWithItems(customer.user.id, [
      buildOrderItemSnapshot({ product, variant: vBlue, quantity: 2 }),
    ]);
    const oi = orderItems[0];

    // 1. Negative/zero quantity rejected
    await assert.rejects(
      () =>
        sequelize.query(
          `INSERT INTO inventory_reservations (id, "orderId", "orderItemId", "productId", "variantId", quantity, state, "expiresAt", "createdAt", "updatedAt")
           VALUES (:id, :oid, :oiId, :pid, :vid, 0, 'HELD', NOW() + interval '15 min', NOW(), NOW());`,
          { replacements: { id: crypto.randomUUID(), oid: order.id, oiId: oi.id, pid: product.id, vid: vBlue.id } }
        ),
      /inventory_reservations_quantity_positive_chk/
    );

    // 2. Invalid state rejected
    await assert.rejects(
      () =>
        sequelize.query(
          `INSERT INTO inventory_reservations (id, "orderId", "orderItemId", "productId", "variantId", quantity, state, "expiresAt", "finalizedAt", "createdAt", "updatedAt")
           VALUES (:id, :oid, :oiId, :pid, :vid, 2, 'BOGUS', NOW() + interval '15 min', NOW(), NOW(), NOW());`,
          { replacements: { id: crypto.randomUUID(), oid: order.id, oiId: oi.id, pid: product.id, vid: vBlue.id } }
        ),
      /inventory_reservations_state_chk/
    );

    // 3. HELD with non-null finalizedAt rejected
    await assert.rejects(
      () =>
        sequelize.query(
          `INSERT INTO inventory_reservations (id, "orderId", "orderItemId", "productId", "variantId", quantity, state, "expiresAt", "finalizedAt", "createdAt", "updatedAt")
           VALUES (:id, :oid, :oiId, :pid, :vid, 2, 'HELD', NOW() + interval '15 min', NOW(), NOW(), NOW());`,
          { replacements: { id: crypto.randomUUID(), oid: order.id, oiId: oi.id, pid: product.id, vid: vBlue.id } }
        ),
      /inventory_reservations_finalized_state_chk/
    );

    // 4. Quantity mismatch vs order_items rejected by composite FK
    await assert.rejects(
      () =>
        sequelize.query(
          `INSERT INTO inventory_reservations (id, "orderId", "orderItemId", "productId", "variantId", quantity, state, "expiresAt", "createdAt", "updatedAt")
           VALUES (:id, :oid, :oiId, :pid, :vid, 1, 'HELD', NOW() + interval '15 min', NOW(), NOW());`,
          { replacements: { id: crypto.randomUUID(), oid: order.id, oiId: oi.id, pid: product.id, vid: vBlue.id } }
        ),
      /inventory_reservations_order_item_consistency_fkey/
    );

    // 5. variantId mismatch vs order_items rejected by trigger
    await assert.rejects(
      () =>
        sequelize.query(
          `INSERT INTO inventory_reservations (id, "orderId", "orderItemId", "productId", "variantId", quantity, state, "expiresAt", "createdAt", "updatedAt")
           VALUES (:id, :oid, :oiId, :pid, :vid, 2, 'HELD', NOW() + interval '15 min', NOW(), NOW());`,
          { replacements: { id: crypto.randomUUID(), oid: order.id, oiId: oi.id, pid: product.id, vid: vRed.id } }
        ),
      (err) => err.parent?.constraint === 'inventory_reservations_variant_consistency_chk'
    );

    // 6. Valid insert succeeds; duplicate reservation for same orderItemId rejected; mutating orderItem.variantId rejected
    await InventoryReservation.create({
      orderId: order.id,
      orderItemId: oi.id,
      productId: product.id,
      variantId: vBlue.id,
      quantity: 2,
      state: 'HELD',
      expiresAt: new Date(Date.now() + 900000),
    });

    await assert.rejects(
      () =>
        InventoryReservation.create({
          orderId: order.id,
          orderItemId: oi.id,
          productId: product.id,
          variantId: vBlue.id,
          quantity: 2,
          state: 'HELD',
          expiresAt: new Date(Date.now() + 900000),
        }),
      (err) => err.name === 'SequelizeUniqueConstraintError'
    );

    // Phase 4C trigger blocks OrderItem snapshot mutation before FK triggers run; pre-snapshot legacy lines still hit RESTRICT FK
    await assert.rejects(
      () =>
        sequelize.query(
          `UPDATE order_items SET "variantId" = :vid WHERE id = :oiId;`,
          { replacements: { vid: vRed.id, oiId: oi.id } }
        ),
      (err) =>
        err.parent?.constraint === 'inventory_reservations_orderItemId_fkey' ||
        err.parent?.constraint === 'order_items_immutable_snapshot_chk'
    );
  });
});
