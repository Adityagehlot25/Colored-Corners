const { sequelize, Order, Product, OrderItem, InventoryReservation } = require('../models');
const { INVENTORY_MODES } = require('../constants/productConstants');
const { getHeldReservedQuantityMap } = require('./inventoryReservationService');

/**
 * Legacy-only inventory deduction fallback.
 * Strictly isolated from Phase 4C checkout orders (which MUST use InventoryReservation)
 * and always accounts for HELD reservations so legacy paths can never oversell reserved stock.
 *
 * @deprecated For Phase 4C+ orders, use `inventoryReservationService.consumeOrFulfillOrderReservations`.
 * @param {string} orderId - The UUID of a pre-Phase-4C legacy order
 */
exports.deductStockAtomically = async (orderId) => {
  const transaction = await sequelize.transaction();

  try {
    // Lock Order first in global DAG order: Order -> Product(id ASC)
    const order = await Order.findByPk(orderId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!order) {
      throw new Error('Order not found.');
    }

    if (order.paymentState !== null && order.paymentState !== undefined) {
      throw new Error(
        `Order ${orderId} uses Phase 4C reservation lifecycle (${order.paymentState}) and cannot bypass reservations via legacy deductStockAtomically.`
      );
    }

    const reservationCount = await InventoryReservation.count({
      where: { orderId },
      transaction,
    });
    if (reservationCount > 0) {
      throw new Error(
        `Order ${orderId} has inventory reservations and cannot bypass them via legacy deductStockAtomically.`
      );
    }

    const itemsToDeduct = await OrderItem.findAll({
      where: { orderId },
      order: [
        ['productId', 'ASC'],
        ['id', 'ASC'],
      ],
      transaction,
    });

    if (!itemsToDeduct || itemsToDeduct.length === 0) {
      throw new Error('No items found for this order.');
    }

    const sortedProductIds = Array.from(new Set(itemsToDeduct.map((i) => i.productId))).sort();
    const lockedProducts = [];
    const productById = new Map();

    for (const pid of sortedProductIds) {
      const product = await Product.findByPk(pid, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!product) {
        throw new Error(`Product ${pid} no longer exists.`);
      }
      lockedProducts.push(product);
      productById.set(pid, product);
    }

    const heldMap = await getHeldReservedQuantityMap({
      legacyProductIds: sortedProductIds,
      transaction,
    });

    const requestedByProduct = new Map();
    for (const item of itemsToDeduct) {
      if (item.variantId !== null && item.variantId !== undefined) {
        throw new Error(
          `Order item ${item.id} references a variant and cannot be deducted by legacy inventory service.`
        );
      }
      const product = productById.get(item.productId);
      if (product.inventoryMode !== INVENTORY_MODES.LEGACY) {
        throw new Error(
          `Product ${product.name} uses variants and cannot be deducted by legacy inventory service.`
        );
      }
      requestedByProduct.set(
        product.id,
        (requestedByProduct.get(product.id) || 0) + Number(item.quantity)
      );
    }

    for (const product of lockedProducts) {
      const totalRequested = requestedByProduct.get(product.id) || 0;
      const heldQty = heldMap.byLegacyProductId.get(product.id) || 0;
      const available = Number(product.pStock) - heldQty;

      if (!product.isPre && available < totalRequested) {
        throw new Error(`Insufficient available stock for ${product.name}.`);
      }
      if (Number(product.pStock) - totalRequested < heldQty) {
        throw new Error(
          `Cannot deduct stock for ${product.name} below active HELD reservation quantity (${heldQty}).`
        );
      }

      product.pStock = Number(product.pStock) - totalRequested;
      if (product.pStock === 0 && !product.isPre && product.status === 'ACTIVE') {
        product.status = 'OUT_OF_STOCK';
      }
      await product.save({ transaction });
    }

    await transaction.commit();
    return true;
  } catch (error) {
    if (!transaction.finished) {
      await transaction.rollback();
    }
    throw error;
  }
};
