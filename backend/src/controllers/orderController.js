const { Op } = require('sequelize');
const {
  sequelize,
  Order,
  OrderItem,
  Product,
  User,
  InventoryReservation,
  PaymentAttempt,
} = require('../models');
const { PAYMENT_STATES, RESERVATION_STATES } = require('../constants/commerceConstants');
const { isValidUuid } = require('../validators/productValidator');
const { formatOrderItemDisplay } = require('../services/orderFinancialService');

/**
 * SELLER / ADMIN: Fetch orders for fulfillment
 * Isolates by sellerId unless user is ADMIN.
 * Excludes unfinalized or manual-resolution Phase 4C orders.
 */
exports.getSellerOrders = async (req, res) => {
  try {
    const currentUserId = req.user.id;
    const currentUserRole = req.user.role; // 'SELLER' or 'ADMIN'

    const productFilter = currentUserRole === 'ADMIN' ? {} : { sellerId: currentUserId };

    const orders = await Order.findAll({
      where: {
        status: ['PAID', 'PROCESSING', 'SHIPPED'],
        [Op.or]: [
          { paymentState: null },
          { paymentState: PAYMENT_STATES.FINALIZED },
        ],
      },
      include: [
        {
          model: User,
          as: 'user',
          attributes: ['id', 'email', 'firstName', 'lastName'],
        },
        {
          model: OrderItem,
          as: 'items',
          required: true,
          include: [
            {
              model: Product,
              as: 'product',
              where: productFilter,
              attributes: ['name', 'sku', 'imgs', 'sellerId'],
            },
          ],
        },
      ],
      order: [['createdAt', 'DESC']],
    });

    res.status(200).json(orders);
  } catch (error) {
    console.error('Fetch Orders Error:', error);
    res.status(500).json({ msg: 'Failed to fetch orders' });
  }
};

/**
 * SELLER / ADMIN: Update order status via strict Finite State Machine.
 * Phase 4C security invariants:
 * - Manual PENDING -> PAID transition is permanently closed for all roles.
 * - Sellers may only update orders containing at least one item belonging to their products.
 * - Phase 4C checkout orders cannot skip verified payment finalization or be cancelled
 *   via fulfillment status without reconciliation (deferred to Phase 4D).
 */
exports.updateStatus = async (req, res) => {
  const { id } = req.params;
  if (!isValidUuid(id)) {
    return res.status(400).json({ msg: 'Invalid order ID format.' });
  }

  const { status: newStatus, carrier, trackingId } = req.body || {};

  const transaction = await sequelize.transaction();
  try {
    const order = await Order.findByPk(id, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!order) {
      await transaction.rollback();
      return res.status(404).json({ msg: 'Order not found' });
    }

    // Verify seller ownership unless ADMIN (CC-001 partial protection without broadening seller scope)
    if (req.user.role !== 'ADMIN') {
      const ownedItemCount = await OrderItem.count({
        where: { orderId: order.id },
        include: [
          {
            model: Product,
            as: 'product',
            required: true,
            where: { sellerId: req.user.id },
          },
        ],
        transaction,
      });
      if (ownedItemCount === 0) {
        await transaction.rollback();
        return res.status(403).json({ msg: 'You are not authorized to update this order.' });
      }
    }

    // Never permit manual PENDING -> PAID confirmation through order status routes
    if (order.status === 'PENDING' && newStatus === 'PAID') {
      await transaction.rollback();
      return res.status(400).json({
        msg: 'Illegal state transition. Payment confirmation can only happen through verified payment processing.',
      });
    }

    const validTransitions = {
      PENDING: ['CANCELLED'],
      PAID: ['PROCESSING', 'SHIPPED', 'CANCELLED'],
      PROCESSING: ['SHIPPED', 'CANCELLED'],
      SHIPPED: ['DELIVERED', 'CANCELLED'],
      DELIVERED: [],
      CANCELLED: [],
    };

    if (!validTransitions[order.status] || !validTransitions[order.status].includes(newStatus)) {
      await transaction.rollback();
      return res.status(400).json({
        msg: `Illegal state transition. Cannot move from ${order.status} to ${newStatus}.`,
      });
    }

    const reservationCount = await InventoryReservation.count({
      where: { orderId: order.id },
      transaction,
    });
    const paymentAttemptCount = await PaymentAttempt.count({
      where: { orderId: order.id },
      transaction,
    });
    const isPhase4cManagedOrder =
      order.paymentState !== null || reservationCount > 0 || paymentAttemptCount > 0;

    if (isPhase4cManagedOrder) {
      // Conservative Phase 4C restriction until Phase 4D centralized fulfillment & cancellation FSM:
      if (order.status === 'PENDING') {
        await transaction.rollback();
        return res.status(409).json({
          msg: 'Cannot manually modify a pending checkout order with active reservations or payment lifecycle.',
        });
      }

      if (newStatus === 'CANCELLED') {
        await transaction.rollback();
        return res.status(409).json({
          msg: 'Manual cancellation of payment-verified orders is restricted until Phase 4D financial reconciliation.',
        });
      }

      // Fulfillment cannot proceed without verified financial finalization & consumed reservations
      if (order.paymentState !== null && order.paymentState !== PAYMENT_STATES.FINALIZED) {
        await transaction.rollback();
        return res.status(409).json({
          msg: 'Fulfillment cannot begin without verified payment finalization.',
        });
      }

      if (reservationCount > 0) {
        const unconsumedCount = await InventoryReservation.count({
          where: {
            orderId: order.id,
            state: { [Op.ne]: RESERVATION_STATES.CONSUMED },
          },
          transaction,
        });
        if (unconsumedCount > 0) {
          await transaction.rollback();
          return res.status(409).json({
            msg: 'Fulfillment cannot begin because inventory reservations have not been consumed.',
          });
        }
      }
    }

    order.status = newStatus;

    if (newStatus === 'SHIPPED') {
      if (carrier) order.carrier = carrier;
      if (trackingId) order.trackingId = trackingId;
    }

    await order.save({ transaction });
    await transaction.commit();
    return res.status(200).json(order);
  } catch (error) {
    if (!transaction.finished) {
      await transaction.rollback();
    }
    console.error('Update Status Error:', error);
    return res.status(500).json({ msg: 'Failed to update order status' });
  }
};

/**
 * CUSTOMER: Fetch personal order history
 */
exports.getCustomerOrders = async (req, res) => {
  try {
    const currentUserId = req.user.id;

    const orders = await Order.findAll({
      where: { userId: currentUserId },
      include: [
        {
          model: OrderItem,
          as: 'items',
          include: [
            {
              model: Product,
              as: 'product',
              attributes: ['name', 'category', 'imgs', 'sku'],
            },
          ],
        },
      ],
      order: [['createdAt', 'DESC']],
    });

    const sanitized = orders.map((order) => {
      const plain = order.get({ plain: true });
      delete plain.rzpSignature;
      delete plain.checkoutRequestHash;
      delete plain.checkoutCartSnapshot;
      if (Array.isArray(plain.items)) {
        plain.items = plain.items.map((item) => ({
          ...item,
          display: formatOrderItemDisplay(item),
        }));
      }
      return plain;
    });

    res.status(200).json(sanitized);
  } catch (error) {
    console.error('Error fetching customer order history:', error);
    res.status(500).json({ message: 'Failed to retrieve your order history.' });
  }
};
