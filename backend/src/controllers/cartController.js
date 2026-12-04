const {
  isPlainObject,
  findDisallowedFields,
} = require('../validators/productValidator');
const cartService = require('../services/cartService');

const ADD_TO_CART_ALLOWED_FIELDS = Object.freeze([
  'productId',
  'variantId',
  'quantity',
  'guestId',
]);

const UPDATE_CART_ALLOWED_FIELDS = Object.freeze([
  'cartItemId',
  'productId',
  'variantId',
  'quantity',
  'guestId',
]);

const UPDATE_CART_LINE_ALLOWED_FIELDS = Object.freeze([
  'quantity',
  'guestId',
]);

const MERGE_CART_ALLOWED_FIELDS = Object.freeze(['guestId']);

function handleCartError(res, error, fallbackMessage) {
  if (error && error.isAppError) {
    return res.status(error.status).json({ message: error.message });
  }
  if (error && error.name === 'SequelizeUniqueConstraintError') {
    return res.status(409).json({ message: 'Cart state conflict. Please refresh and try again.' });
  }
  console.error(`${fallbackMessage}:`, error);
  return res.status(500).json({ message: fallbackMessage });
}

function validateAllowedBody(body, allowedFields) {
  if (!isPlainObject(body)) {
    return { ok: false, message: 'Request body must be a JSON object.' };
  }
  const disallowed = findDisallowedFields(body, allowedFields);
  if (disallowed.length > 0) {
    return {
      ok: false,
      message: `Unsupported or protected fields in cart request: ${disallowed.join(', ')}.`,
    };
  }
  return { ok: true };
}

// 1. Fetch the active cart
exports.getCart = async (req, res) => {
  try {
    const identity = await cartService.resolveCartIdentity(req);
    const cart = await cartService.getCartForIdentity(identity);
    return res.status(200).json(cart);
  } catch (error) {
    return handleCartError(res, error, 'Failed to retrieve cart.');
  }
};

// 2. Add an item (legacy or variant-managed) to the cart
exports.addToCart = async (req, res) => {
  try {
    const bodyCheck = validateAllowedBody(req.body, ADD_TO_CART_ALLOWED_FIELDS);
    if (!bodyCheck.ok) {
      return res.status(400).json({ message: bodyCheck.message });
    }

    const identity = await cartService.resolveCartIdentity(req, { allowBodyGuestId: true });
    const { productId, variantId = null, quantity } = req.body;
    const result = await cartService.addItemToCart({
      identity,
      productId,
      variantId,
      quantity,
    });

    return res.status(200).json({
      message: 'Item added to cart securely.',
      cartItemId: result.cartItemId,
      cart: result.cart,
    });
  } catch (error) {
    return handleCartError(res, error, 'Failed to add item to cart.');
  }
};

// 3. Update item quantity (legacy compatible or by cartItemId / variantId)
exports.updateItemQuantity = async (req, res) => {
  try {
    const bodyCheck = validateAllowedBody(req.body, UPDATE_CART_ALLOWED_FIELDS);
    if (!bodyCheck.ok) {
      return res.status(400).json({ message: bodyCheck.message });
    }

    const identity = await cartService.resolveCartIdentity(req, { allowBodyGuestId: true });
    const { cartItemId = null, productId = null, variantId = null, quantity } = req.body;
    const result = await cartService.updateCartItemQuantity({
      identity,
      cartItemId,
      productId,
      variantId,
      quantity,
    });

    return res.status(200).json({
      message: 'Quantity updated',
      cart: result.cart,
    });
  } catch (error) {
    return handleCartError(res, error, 'Failed to update quantity.');
  }
};

// 3b. Update item quantity by stable cartItemId
exports.updateCartLine = async (req, res) => {
  try {
    const bodyCheck = validateAllowedBody(req.body, UPDATE_CART_LINE_ALLOWED_FIELDS);
    if (!bodyCheck.ok) {
      return res.status(400).json({ message: bodyCheck.message });
    }

    const identity = await cartService.resolveCartIdentity(req, { allowBodyGuestId: true });
    const { cartItemId } = req.params;
    const { quantity } = req.body;
    const result = await cartService.updateCartItemQuantity({
      identity,
      cartItemId,
      quantity,
    });

    return res.status(200).json({
      message: 'Quantity updated',
      cart: result.cart,
    });
  } catch (error) {
    return handleCartError(res, error, 'Failed to update quantity.');
  }
};

// 4. Remove single line by stable cartItemId
exports.removeCartLine = async (req, res) => {
  try {
    const identity = await cartService.resolveCartIdentity(req);
    const { cartItemId } = req.params;
    const result = await cartService.removeCartLineById({ identity, cartItemId });

    return res.status(200).json({
      message: 'Item removed',
      cart: result.cart,
    });
  } catch (error) {
    return handleCartError(res, error, 'Failed to remove item.');
  }
};

// 4b. Legacy product-ID removal (strictly scoped to variantId: null)
exports.removeItem = async (req, res) => {
  try {
    const identity = await cartService.resolveCartIdentity(req);
    const { productId } = req.params;
    await cartService.removeLegacyProductFromCart({ identity, productId });
    return res.status(200).json({ message: 'Item removed' });
  } catch (error) {
    return handleCartError(res, error, 'Failed to remove item.');
  }
};

// 5. Clear entire cart
exports.clearCart = async (req, res) => {
  try {
    const identity = await cartService.resolveCartIdentity(req);
    await cartService.clearCartForIdentity({ identity });
    return res.status(200).json({ message: 'Cart cleared' });
  } catch (error) {
    return handleCartError(res, error, 'Failed to clear cart.');
  }
};

// 6. Post-authentication guest cart merge (used by Google OAuth & explicit merge clients)
exports.mergeGuestCart = async (req, res) => {
  try {
    const rawBody = req.body === undefined ? {} : req.body;
    const bodyCheck = validateAllowedBody(rawBody, MERGE_CART_ALLOWED_FIELDS);
    if (!bodyCheck.ok) {
      return res.status(400).json({ message: bodyCheck.message });
    }

    const guestId = rawBody.guestId ?? req.headers?.['x-guest-id'];
    if (!cartService.isValidGuestId(guestId)) {
      return res.status(400).json({ message: 'A valid guest identity is required to merge.' });
    }

    const mergeResult = await cartService.mergeGuestCart({
      userId: req.user.id,
      guestId,
    });
    const cart = await cartService.getCartForIdentity({ userId: req.user.id, guestId: null });

    return res.status(200).json({
      message: mergeResult.expired
        ? 'Guest basket had expired and was not merged.'
        : mergeResult.merged
          ? 'Guest basket merged successfully.'
          : 'No active guest basket to merge.',
      ...mergeResult,
      cart,
    });
  } catch (error) {
    return handleCartError(res, error, 'Failed to merge guest cart.');
  }
};
