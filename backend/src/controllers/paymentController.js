const crypto = require('crypto');
const { Order, Product, OrderItem, User } = require('../models');
const { createRzpOrder } = require('../services/paymentService');
const { deductStockAtomically } = require('../services/inventoryService');
const { INVENTORY_MODES } = require('../constants/productConstants');
const { isValidUuid, priceStringToPaise } = require('../validators/productValidator');
const sendEmail = require('../utils/sendEmail');

exports.initiateCheckout = async (req, res) => {
  try {
    const { cartItems, shippingAddress } = req.body;
    const currentUserId = req.user.id;

    if (!Array.isArray(cartItems) || cartItems.length === 0) {
      return res.status(400).json({ message: 'Cart must be a non-empty array.' });
    }

    let calculatedPaise = 0;
    const validatedItems = [];
    const requestedQtyByProductId = new Map();

    for (const item of cartItems) {
      if (
        (item?.variantId !== null && item?.variantId !== undefined) ||
        (item?.variant !== null && item?.variant !== undefined) ||
        item?.product?.inventoryMode === INVENTORY_MODES.VARIANT
      ) {
        return res.status(409).json({
          message:
            'Variant-managed items are not yet enabled for checkout. Please remove variant items to continue with legacy checkout.',
        });
      }

      const productId = item?.product?.id ?? item?.productId;
      const qty = item?.qty ?? item?.quantity;

      if (!isValidUuid(productId)) {
        return res.status(400).json({ message: 'Each checkout item must include a valid product ID.' });
      }
      if (!Number.isInteger(qty) || qty <= 0) {
        return res.status(400).json({ message: 'Each checkout item quantity must be a positive integer.' });
      }

      requestedQtyByProductId.set(
        productId,
        (requestedQtyByProductId.get(productId) || 0) + qty
      );
    }

    // 1. Validate availability, compatibility boundary, stock, and totals from DB
    for (const item of cartItems) {
      const productId = item?.product?.id ?? item?.productId;
      const qty = item?.qty ?? item?.quantity;
      const dbProduct = await Product.findByPk(productId);

      if (!dbProduct) {
        return res.status(400).json({ message: `Item ${item?.product?.name || productId} is invalid or no longer available.` });
      }

      if (dbProduct.inventoryMode !== INVENTORY_MODES.LEGACY) {
        return res.status(409).json({
          message: `Item "${dbProduct.name}" uses variant inventory and cannot be purchased through legacy checkout yet.`,
        });
      }

      if (dbProduct.status !== 'ACTIVE') {
        return res.status(409).json({
          message: `Item "${dbProduct.name}" is currently unpublished or unavailable.`,
        });
      }

      const totalQtyForProduct = requestedQtyByProductId.get(dbProduct.id);
      if (!dbProduct.isPre && dbProduct.pStock < totalQtyForProduct) {
        return res.status(400).json({ message: `Item ${dbProduct.name} is invalid or out of stock.` });
      }

      calculatedPaise += priceStringToPaise(dbProduct.price) * qty;

      validatedItems.push({
        productId: dbProduct.id,
        quantity: qty,
        priceAtPurchase: dbProduct.price,
      });
    }

    const calculatedTotalString = (calculatedPaise / 100).toFixed(2);
    const calculatedTotal = calculatedPaise / 100;

    // 2. Create the parent Order
    const newOrder = await Order.create({
      userId: currentUserId,
      amount: calculatedTotalString,
      shippingAddress,
      status: 'PENDING'
    });

    // 3. Bulk insert all cart items into the OrderItem table, linking them to the newOrder
    const orderItemsPayload = validatedItems.map(item => ({
      ...item,
      orderId: newOrder.id
    }));
    await OrderItem.bulkCreate(orderItemsPayload);

    // 4. Request Razorpay Order ID
    const razorpayOrder = await createRzpOrder(calculatedTotal, newOrder.id);
    newOrder.rzpOrderId = razorpayOrder.id;
    await newOrder.save();

    res.status(200).json({
      orderId: newOrder.id,
      rzpOrderId: razorpayOrder.id,
      amount: razorpayOrder.amount,
      currency: razorpayOrder.currency
    });
  } catch (error) {
    console.error('Checkout Initiation Error:', error);
    res.status(500).json({ message: 'Failed to initiate checkout process' });
  }
};

exports.verifyPayment = async (req, res) => {
  try {
    const { rzpOrderId, rzpPaymentId, rzpSig, orderId } = req.body;
    const currentUserId = req.user.id;

    if (!rzpOrderId || !rzpPaymentId || !rzpSig || !orderId) {
      return res.status(400).json({ message: 'Missing required payment parameters' });
    }

    const signatureBody = rzpOrderId + "|" + rzpPaymentId;
    const expectedSignature = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(signatureBody)
      .digest('hex');

    if (Buffer.from(expectedSignature).length !== Buffer.from(rzpSig).length) {
      return res.status(400).json({ message: 'Invalid signature length.' });
    }
    const isSignatureValid = crypto.timingSafeEqual(
      Buffer.from(expectedSignature),
      Buffer.from(rzpSig)
    );

    if (!isSignatureValid) {
      return res.status(400).json({ message: 'Invalid payment signature.' });
    }

    // Update state to PAID
    const [numberOfAffectedRows] = await Order.update(
      { status: 'PAID', rzpPaymentId: rzpPaymentId, rzpSignature: rzpSig },
      { where: { id: orderId, userId: currentUserId, rzpOrderId: rzpOrderId, status: 'PENDING' } }
    );

    if (numberOfAffectedRows === 0) {
      return res.status(400).json({ message: 'Order update failed.' });
    }

    // ==========================================
    // THE ATOMIC DEDUCTION CALL
    // ==========================================
    try {
      await deductStockAtomically(orderId);
    } catch (deductionError) {
      console.error('CRITICAL: Payment successful, but stock deduction failed:', deductionError);
      // NOTE: In a production environment, this is where you would trigger an automated 
      // refund API call to Razorpay because we cannot fulfill the order. 
      // For now, we update the status to alert the admin.
      await Order.update({ status: 'CANCELLED' }, { where: { id: orderId } });
      return res.status(409).json({ message: 'Payment secured, but items sold out during checkout. A refund will be issued.' });
    }

    // 4. Send Order Confirmation Email
    try {
      const user = await User.findByPk(currentUserId);
      const paidOrder = await Order.findByPk(orderId);
      if (user && paidOrder) {
        await sendEmail({
          email: user.email,
          subject: 'Order Confirmed - Coloured Corners',
          message: `Thank you for your purchase, ${user.firstName || 'Customer'}!\n\nYour payment of ₹${paidOrder.amount} has been successfully received.\nWe are now processing your order (ID: ${paidOrder.id}).\n\nWarm regards,\nThe Coloured Corners Team`
        });
      }
    } catch (emailErr) {
      console.error('Failed to send payment confirmation email:', emailErr);
    }

    res.status(200).json({ message: 'Payment verified and stock deducted successfully.' });
  } catch (error) {
    console.error('Payment Verification Error:', error);
    res.status(500).json({ message: 'Internal server error during verification' });
  }
};