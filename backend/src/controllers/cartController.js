const jwt = require('jsonwebtoken');
const { sequelize, Cart, CartItem, Product } = require('../models');
const { INVENTORY_MODES } = require('../constants/productConstants');
const { isValidUuid } = require('../validators/productValidator');

// Helper function to resolve the user identity
const getIdentity = (req) => {
  let userId = null;
  const guestId = req.headers['x-guest-id'] || req.body?.guestId;

  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
    try {
      const token = req.headers.authorization.split(' ')[1];
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      userId = decoded.id;
    } catch (err) {
      // Invalid token, fall back to guest or fail
    }
  }
  return { userId, guestId };
};

// 1. Fetch the active cart
exports.getCart = async (req, res) => {
  try {
    const { userId, guestId } = getIdentity(req);
    if (!userId && !guestId) return res.status(200).json({ items: [] });

    const whereClause = userId ? { userId } : { guestId };

    const cart = await Cart.findOne({
      where: whereClause,
      include: [
        {
          model: CartItem,
          as: 'items',
          include: [
            {
              model: Product,
              as: 'product',
              attributes: ['id', 'name', 'price', 'pStock', 'imgs', 'status', 'isPre', 'inventoryMode'],
            },
          ],
        },
      ],
    });

    if (!cart) return res.status(200).json({ items: [] });

    const plainCart = cart.get({ plain: true });
    plainCart.items = (plainCart.items || []).map((item) => {
      const prod = item.product;
      const isAvailable = Boolean(
        prod &&
          prod.inventoryMode === INVENTORY_MODES.LEGACY &&
          prod.status === 'ACTIVE' &&
          (prod.isPre || prod.pStock > 0)
      );
      return {
        ...item,
        isAvailable,
        unavailableReason: !prod
          ? 'Product no longer exists.'
          : prod.inventoryMode !== INVENTORY_MODES.LEGACY
            ? 'Variant selection is required before purchase.'
            : prod.status !== 'ACTIVE'
              ? 'This item is currently unpublished or unavailable.'
              : !prod.isPre && prod.pStock <= 0
                ? 'Out of stock.'
                : null,
      };
    });

    return res.status(200).json(plainCart);
  } catch (error) {
    console.error('Cart Fetch Error:', error);
    return res.status(500).json({ message: 'Failed to retrieve cart.' });
  }
};

// 2. Add or update an item in the cart
exports.addToCart = async (req, res) => {
  try {
    const { productId, quantity } = req.body;
    const { userId, guestId } = getIdentity(req);

    if (!userId && !guestId) {
      return res.status(400).json({ message: 'A user or guest ID is required.' });
    }

    if (!isValidUuid(productId)) {
      return res.status(400).json({ message: 'Invalid product ID.' });
    }

    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 1000) {
      return res.status(400).json({ message: 'Quantity must be a positive integer.' });
    }

    const product = await Product.findByPk(productId);
    if (!product) {
      return res.status(404).json({ message: 'Product not found.' });
    }

    if (product.inventoryMode !== INVENTORY_MODES.LEGACY) {
      return res.status(409).json({
        message: 'This product uses variants and is not yet available for cart purchase.',
      });
    }

    if (product.status !== 'ACTIVE') {
      return res.status(409).json({
        message: 'This product is currently unavailable for purchase.',
      });
    }

    if (!product.isPre && product.pStock < quantity) {
      return res.status(409).json({ message: `Only ${product.pStock} items left in stock.` });
    }

    const transaction = await sequelize.transaction();
    try {
      let cart = await Cart.findOne({
        where: userId ? { userId } : { guestId },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      if (!cart) {
        cart = await Cart.create(
          {
            userId: userId || null,
            guestId: userId ? null : guestId,
            expiresAt: userId ? null : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
          },
          { transaction }
        );
      }

      let cartItem = await CartItem.findOne({
        where: { cartId: cart.id, productId, variantId: null },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      if (cartItem) {
        if (!product.isPre && cartItem.quantity + quantity > product.pStock) {
          await transaction.rollback();
          return res.status(409).json({
            message: `Cannot add more. You already have ${cartItem.quantity} in cart, and only ${product.pStock} total are available.`,
          });
        }
        cartItem.quantity += quantity;
        await cartItem.save({ transaction });
      } else {
        cartItem = await CartItem.create(
          { cartId: cart.id, productId, variantId: null, quantity },
          { transaction }
        );
      }

      await transaction.commit();
      return res.status(200).json({ message: 'Item added to cart securely.' });
    } catch (txErr) {
      await transaction.rollback();
      throw txErr;
    }
  } catch (error) {
    console.error('Add to Cart Error:', error);
    return res.status(500).json({ message: 'Failed to add item to cart.' });
  }
};

// 3. Update item quantity
exports.updateItemQuantity = async (req, res) => {
  try {
    const { productId, quantity } = req.body;
    const { userId, guestId } = getIdentity(req);
    if (!userId && !guestId) return res.status(400).json({ message: 'Identity required' });

    if (!isValidUuid(productId)) {
      return res.status(400).json({ message: 'Invalid product ID' });
    }

    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 1000) {
      return res.status(400).json({ message: 'Quantity must be a positive integer.' });
    }

    const cart = await Cart.findOne({ where: userId ? { userId } : { guestId } });
    if (!cart) return res.status(404).json({ message: 'Cart not found' });

    const product = await Product.findByPk(productId);
    if (!product) return res.status(404).json({ message: 'Product not found' });

    if (product.inventoryMode !== INVENTORY_MODES.LEGACY) {
      return res.status(409).json({
        message: 'This product uses variants and cannot be updated in legacy cart flow.',
      });
    }

    const cartItem = await CartItem.findOne({
      where: { cartId: cart.id, productId, variantId: null },
    });
    if (!cartItem) return res.status(404).json({ message: 'Item not in cart' });

    if (product.status !== 'ACTIVE') {
      return res.status(409).json({
        message: 'This product is no longer available. Please remove it from your basket.',
      });
    }

    if (!product.isPre && product.pStock < quantity) {
      return res.status(400).json({ message: `Only ${product.pStock} available.` });
    }

    cartItem.quantity = quantity;
    await cartItem.save();
    return res.status(200).json({ message: 'Quantity updated' });
  } catch (error) {
    return res.status(500).json({ message: 'Failed to update quantity' });
  }
};

// 4. Remove single item (remains usable for unpublished/stale cart items)
exports.removeItem = async (req, res) => {
  try {
    const { productId } = req.params;
    const { userId, guestId } = getIdentity(req);

    if (!isValidUuid(productId)) {
      return res.status(400).json({ message: 'Invalid product ID' });
    }

    const cart = await Cart.findOne({ where: userId ? { userId } : { guestId } });
    if (cart) {
      // Safeguard: legacy product-based removal only removes legacy (variantId IS NULL) lines
      await CartItem.destroy({ where: { cartId: cart.id, productId, variantId: null } });
    }
    return res.status(200).json({ message: 'Item removed' });
  } catch (error) {
    return res.status(500).json({ message: 'Failed to remove item' });
  }
};

// 5. Clear entire cart (Used after successful checkout)
exports.clearCart = async (req, res) => {
  try {
    const { userId, guestId } = getIdentity(req);
    const cart = await Cart.findOne({ where: userId ? { userId } : { guestId } });

    if (cart) {
      await CartItem.destroy({ where: { cartId: cart.id } });
    }
    return res.status(200).json({ message: 'Cart cleared' });
  } catch (error) {
    return res.status(500).json({ message: 'Failed to clear cart' });
  }
};
