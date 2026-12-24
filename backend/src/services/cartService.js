const crypto = require('crypto');
const { Op } = require('sequelize');
const {
  sequelize,
  User,
  Cart,
  CartItem,
  Product,
  ProductVariant,
} = require('../models');
const {
  extractBearerToken,
  verifyAuthToken,
  isSessionVersionValid,
  isDatabaseUnavailableError,
} = require('../utils/jwt');
const { INVENTORY_MODES } = require('../constants/productConstants');
const { isVariantStorefrontEnabled } = require('../config/featureFlags');
const { isValidUuid, priceStringToPaise } = require('../validators/productValidator');
const { AppError } = require('../utils/appError');
const {
  resolveInventoryTarget,
  getHeldReservedQuantityMap,
} = require('./inventoryReservationService');
const { paiseToDecimalString } = require('./orderFinancialService');

const MAX_CART_ITEM_QUANTITY = 1000;
const GUEST_CART_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const GUEST_ID_REGEX = /^guest_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidGuestId(value) {
  return typeof value === 'string' && GUEST_ID_REGEX.test(value.trim());
}

function normalizeGuestId(value) {
  return typeof value === 'string' ? value.trim() : null;
}

function isGuestCartExpired(cart, nowDate = new Date()) {
  if (!cart || !cart.guestId) return false;
  if (!cart.expiresAt) return true;
  return new Date(cart.expiresAt).getTime() <= nowDate.getTime();
}

async function getDbNow(transaction = null) {
  const [rows] = await sequelize.query('SELECT clock_timestamp() AS "dbNow";', {
    ...(transaction ? { transaction } : {}),
  });
  return new Date(rows[0].dbNow);
}

/**
 * Resolves caller identity strictly:
 * - If Authorization header is present, it MUST be a valid Bearer JWT for a non-suspended DB user.
 *   Invalid/expired tokens NEVER silently downgrade to guest identity.
 * - Otherwise, validates x-guest-id (or optional fallback guestId) against GUEST_ID_REGEX.
 */
async function resolveCartIdentity(req, { allowBodyGuestId = false } = {}) {
  const bearer = extractBearerToken(req.headers?.authorization);
  if (bearer.present) {
    if (!bearer.validFormat) {
      throw new AppError(401, 'Invalid or expired authentication token.');
    }

    const verification = verifyAuthToken(bearer.token);
    if (!verification.ok) {
      if (verification.kind === 'invalid_token') {
        throw new AppError(401, 'Invalid or expired authentication token.');
      }
      console.error('Cart Auth Verification Error: unexpected authentication failure.');
      throw new AppError(500, 'Internal server error.');
    }

    let user;
    try {
      user = await User.findByPk(verification.decoded.id, {
        attributes: ['id', 'role', 'emailStatus', 'isSuspended', 'sessionVersion'],
      });
    } catch (dbError) {
      const unavailable = isDatabaseUnavailableError(dbError);
      console.error('Cart Auth User Lookup Error:', dbError?.name || 'Error');
      throw new AppError(
        unavailable ? 503 : 500,
        unavailable
          ? 'Authentication service is temporarily unavailable. Please try again.'
          : 'Internal server error.'
      );
    }

    if (!user) {
      throw new AppError(401, 'The user belonging to this token no longer exists.');
    }

    const versionCheck = isSessionVersionValid(
      verification.tokenSessionVersion,
      user.sessionVersion
    );
    if (versionCheck.invalidDbState) {
      console.error('Cart Auth Session State Error: invalid user sessionVersion in database.');
      throw new AppError(500, 'Internal server error.');
    }
    if (!versionCheck.valid) {
      throw new AppError(401, 'Your session is no longer valid. Please sign in again.');
    }

    if (user.isSuspended) {
      throw new AppError(403, 'Your account has been suspended by an Administrator.');
    }

    return { userId: user.id, guestId: null, user };
  }

  const headerGuestId = req.headers?.['x-guest-id'];
  const rawGuestId =
    headerGuestId !== undefined
      ? headerGuestId
      : allowBodyGuestId
        ? req.body?.guestId
        : undefined;

  if (rawGuestId === undefined || rawGuestId === null || rawGuestId === '') {
    return { userId: null, guestId: null, user: null };
  }

  if (!isValidGuestId(rawGuestId)) {
    throw new AppError(400, 'Invalid guest identity format.');
  }

  return { userId: null, guestId: normalizeGuestId(rawGuestId), user: null };
}

async function findOrCreateCartLocked({ userId = null, guestId = null, transaction, now }) {
  if (userId) {
    let cart = await Cart.findOne({
      where: { userId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!cart) {
      await sequelize.query(
        `INSERT INTO "public"."carts" ("id", "userId", "guestId", "expiresAt", "createdAt", "updatedAt")
         VALUES (:id, :userId, NULL, NULL, NOW(), NOW())
         ON CONFLICT ("userId") WHERE "userId" IS NOT NULL DO NOTHING;`,
        {
          replacements: { id: crypto.randomUUID(), userId },
          transaction,
        }
      );
      cart = await Cart.findOne({
        where: { userId },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
    }
    return cart;
  }

  if (guestId) {
    let cart = await Cart.findOne({
      where: { guestId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    if (cart && isGuestCartExpired(cart, now)) {
      await cart.destroy({ transaction });
      cart = null;
    }

    const nextExpiresAt = new Date(now.getTime() + GUEST_CART_TTL_MS);
    if (!cart) {
      await sequelize.query(
        `INSERT INTO "public"."carts" ("id", "userId", "guestId", "expiresAt", "createdAt", "updatedAt")
         VALUES (:id, NULL, :guestId, :expiresAt, NOW(), NOW())
         ON CONFLICT ("guestId") WHERE "guestId" IS NOT NULL DO NOTHING;`,
        {
          replacements: { id: crypto.randomUUID(), guestId, expiresAt: nextExpiresAt },
          transaction,
        }
      );
      cart = await Cart.findOne({
        where: { guestId },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      if (cart && isGuestCartExpired(cart, now)) {
        cart.expiresAt = nextExpiresAt;
        await cart.save({ transaction });
      }
    } else {
      cart.expiresAt = nextExpiresAt;
      await cart.save({ transaction });
    }
    return cart;
  }

  throw new AppError(400, 'A valid user or guest identity is required.');
}

async function formatCartForResponse(cart, { transaction = null } = {}) {
  if (!cart) {
    return {
      items: [],
      totalItems: 0,
      subtotal: '0.00',
      subtotalPaise: 0,
      hasUnavailableItems: false,
    };
  }

  const items = await CartItem.findAll({
    where: { cartId: cart.id },
    include: [
      {
        model: Product,
        as: 'product',
        attributes: [
          'id',
          'name',
          'price',
          'pStock',
          'imgs',
          'status',
          'isPre',
          'inventoryMode',
          'category',
        ],
      },
      {
        model: ProductVariant,
        as: 'variant',
        attributes: ['id', 'productId', 'attributes', 'price', 'stock', 'isActive'],
        required: false,
      },
    ],
    order: [
      ['createdAt', 'ASC'],
      ['id', 'ASC'],
    ],
    ...(transaction ? { transaction } : {}),
  });

  const legacyProductIds = [];
  const variantIds = [];
  for (const item of items) {
    const prod = item.product;
    if (prod && prod.inventoryMode === INVENTORY_MODES.LEGACY) {
      legacyProductIds.push(prod.id);
    } else if (item.variantId) {
      variantIds.push(item.variantId);
    }
  }

  const heldMap = await getHeldReservedQuantityMap({
    legacyProductIds,
    variantIds,
    transaction,
  });

  const variantEnabled = isVariantStorefrontEnabled();
  let totalItems = 0;
  let subtotalPaise = 0;
  let hasUnavailableItems = false;

  const formattedItems = items.map((item) => {
    const prod = item.product ? item.product.get({ plain: true }) : null;
    const variant = item.variant ? item.variant.get({ plain: true }) : null;

    let unitPrice = null;
    let unitPricePaise = 0;
    let availableStock = 0;
    let isAvailable = false;
    let unavailableReason = null;

    if (!prod) {
      unavailableReason = 'Product no longer exists.';
    } else if (prod.inventoryMode === INVENTORY_MODES.VARIANT) {
      const validVariant = variant && variant.productId === prod.id ? variant : null;
      if (validVariant) {
        unitPrice = String(validVariant.price);
        unitPricePaise = priceStringToPaise(unitPrice);
      } else {
        unitPrice = String(prod.price);
        unitPricePaise = priceStringToPaise(unitPrice);
      }

      if (!variantEnabled) {
        unavailableReason = 'Variant purchases are not currently enabled.';
      } else if (prod.status !== 'ACTIVE') {
        unavailableReason = 'This item is currently unpublished or unavailable.';
      } else if (!validVariant || validVariant.isActive === false) {
        unavailableReason = 'This selected option is no longer available.';
      } else {
        const physical = Number(validVariant.stock || 0);
        const held = heldMap.byVariantId.get(validVariant.id) || 0;
        availableStock = Math.max(0, physical - held);
        if (availableStock <= 0) {
          unavailableReason = 'Out of stock.';
        } else if (item.quantity > availableStock) {
          unavailableReason = `Only ${availableStock} left in stock (you have ${item.quantity} in basket).`;
        } else {
          isAvailable = true;
        }
      }
    } else if (prod.inventoryMode === INVENTORY_MODES.LEGACY) {
      unitPrice = String(prod.price);
      unitPricePaise = priceStringToPaise(unitPrice);
      const physical = Number(prod.pStock || 0);
      const held = heldMap.byLegacyProductId.get(prod.id) || 0;
      availableStock = prod.status === 'ACTIVE' ? Math.max(0, physical - held) : 0;

      if (prod.status !== 'ACTIVE') {
        unavailableReason = 'This item is currently unpublished or unavailable.';
      } else if (!prod.isPre && availableStock <= 0) {
        unavailableReason = 'Out of stock.';
      } else if (!prod.isPre && item.quantity > availableStock) {
        unavailableReason = `Only ${availableStock} left in stock (you have ${item.quantity} in basket).`;
      } else {
        isAvailable = true;
      }
    } else {
      unavailableReason = 'Unsupported product inventory mode.';
    }

    if (!isAvailable) {
      hasUnavailableItems = true;
    }

    const lineTotalPaise = unitPricePaise * item.quantity;
    subtotalPaise += lineTotalPaise;
    totalItems += item.quantity;

    const safeVariant = variant
      ? {
          id: variant.id,
          attributes:
            variant.attributes &&
            typeof variant.attributes === 'object' &&
            !Array.isArray(variant.attributes)
              ? { ...variant.attributes }
              : {},
          price: String(variant.price),
          isActive: variant.isActive !== false,
        }
      : null;

    const safeProduct = prod
      ? {
          id: prod.id,
          name: prod.name,
          price: unitPrice ?? String(prod.price),
          pStock: availableStock,
          imgs: Array.isArray(prod.imgs) ? [...prod.imgs] : [],
          status: prod.status,
          isPre: Boolean(prod.isPre),
          inventoryMode: prod.inventoryMode,
          category: prod.category,
        }
      : null;

    return {
      id: item.id,
      cartItemId: item.id,
      cartId: item.cartId,
      productId: item.productId,
      variantId: item.variantId ?? null,
      quantity: item.quantity,
      unitPrice,
      unitPricePaise,
      lineTotal: paiseToDecimalString(lineTotalPaise),
      lineTotalPaise,
      availableStock,
      isAvailable,
      unavailableReason,
      variant: safeVariant,
      product: safeProduct,
    };
  });

  return {
    id: cart.id,
    items: formattedItems,
    totalItems,
    subtotal: paiseToDecimalString(subtotalPaise),
    subtotalPaise,
    hasUnavailableItems,
  };
}

async function getCartForIdentity({ userId, guestId }) {
  if (!userId && !guestId) {
    return await formatCartForResponse(null);
  }

  const whereClause = userId ? { userId } : { guestId };
  const cart = await Cart.findOne({ where: whereClause });
  if (!cart) {
    return await formatCartForResponse(null);
  }

  if (guestId) {
    const dbNow = await getDbNow();
    if (isGuestCartExpired(cart, dbNow)) {
      await sequelize.transaction(async (transaction) => {
        const locked = await Cart.findByPk(cart.id, {
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
        if (locked && isGuestCartExpired(locked, dbNow)) {
          await locked.destroy({ transaction });
        }
      });
      const emptyCart = await formatCartForResponse(null);
      return {
        ...emptyCart,
        expired: true,
      };
    }
  }

  return await formatCartForResponse(cart);
}

async function addItemToCart({ identity, productId, variantId = null, quantity }) {
  const { userId, guestId } = identity;
  if (!userId && !guestId) {
    throw new AppError(400, 'A user or guest ID is required.');
  }

  if (!isValidUuid(productId)) {
    throw new AppError(400, 'Invalid product ID.');
  }

  const hasVariantId = variantId !== null && variantId !== undefined;
  if (hasVariantId && !isValidUuid(variantId)) {
    throw new AppError(400, 'Invalid variant ID.');
  }

  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_CART_ITEM_QUANTITY) {
    throw new AppError(
      400,
      `Quantity must be a positive integer between 1 and ${MAX_CART_ITEM_QUANTITY}.`
    );
  }

  const normalizedVariantId = hasVariantId ? variantId : null;

  return sequelize.transaction(async (transaction) => {
    const dbNow = await getDbNow(transaction);
    const cart = await findOrCreateCartLocked({ userId, guestId, transaction, now: dbNow });

    // Lock CartItem before Product -> ProductVariant to preserve global lock DAG:
    // User -> Order -> Cart -> CartItem -> Product -> ProductVariant -> InventoryReservation
    const existingItem = await CartItem.findOne({
      where: {
        cartId: cart.id,
        productId,
        variantId: normalizedVariantId,
      },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    // Lock Product -> ProductVariant in global hierarchy order
    const product = await Product.findByPk(productId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!product) {
      throw new AppError(404, 'Product not found.');
    }

    if (product.inventoryMode === INVENTORY_MODES.VARIANT && !isVariantStorefrontEnabled()) {
      throw new AppError(
        409,
        'This product uses variants and is not yet available for cart purchase.'
      );
    }

    let variant = null;
    if (product.inventoryMode === INVENTORY_MODES.VARIANT) {
      if (!normalizedVariantId) {
        throw new AppError(400, 'Variant-managed products require a valid variantId.');
      }
      variant = await ProductVariant.findByPk(normalizedVariantId, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!variant) {
        throw new AppError(404, 'Variant not found.');
      }
      if (variant.productId !== product.id) {
        throw new AppError(400, 'Selected variant does not belong to the specified product.');
      }
    } else if (product.inventoryMode === INVENTORY_MODES.LEGACY) {
      if (normalizedVariantId !== null) {
        throw new AppError(400, 'Legacy products cannot target a variantId.');
      }
    } else {
      throw new AppError(400, `Unsupported inventoryMode "${product.inventoryMode}".`);
    }

    if (product.status !== 'ACTIVE') {
      throw new AppError(409, 'This product is currently unavailable for purchase.');
    }

    if (variant && variant.isActive === false) {
      throw new AppError(409, 'This selected variant is currently unavailable.');
    }

    const heldMap = await getHeldReservedQuantityMap({
      legacyProductIds: variant ? [] : [product.id],
      variantIds: variant ? [variant.id] : [],
      transaction,
    });

    const physicalStock = variant ? Number(variant.stock) : Number(product.pStock);
    const heldQty = variant
      ? heldMap.byVariantId.get(variant.id) || 0
      : heldMap.byLegacyProductId.get(product.id) || 0;
    const availableStock = Math.max(0, physicalStock - heldQty);
    const isLegacyPreorder = product.inventoryMode === INVENTORY_MODES.LEGACY && Boolean(product.isPre);

    const nextQuantity = existingItem ? existingItem.quantity + quantity : quantity;
    if (nextQuantity > MAX_CART_ITEM_QUANTITY) {
      throw new AppError(
        400,
        `Cannot exceed maximum quantity of ${MAX_CART_ITEM_QUANTITY} per basket line.`
      );
    }

    if (!isLegacyPreorder && nextQuantity > availableStock) {
      if (availableStock <= 0) {
        throw new AppError(409, 'This item is currently out of stock.');
      }
      if (existingItem) {
        throw new AppError(
          409,
          `Cannot add more. You already have ${existingItem.quantity} in cart, and only ${availableStock} total are available.`
        );
      }
      throw new AppError(409, `Only ${availableStock} items left in stock.`);
    }

    let savedItem;
    if (existingItem) {
      existingItem.quantity = nextQuantity;
      savedItem = await existingItem.save({ transaction });
    } else {
      savedItem = await CartItem.create(
        {
          cartId: cart.id,
          productId: product.id,
          variantId: normalizedVariantId,
          quantity: nextQuantity,
        },
        { transaction }
      );
    }

    const formattedCart = await formatCartForResponse(cart, { transaction });
    return {
      cartItemId: savedItem.id,
      cart: formattedCart,
    };
  });
}

async function updateCartItemQuantity({
  identity,
  cartItemId = null,
  productId = null,
  variantId = null,
  quantity,
}) {
  const { userId, guestId } = identity;
  if (!userId && !guestId) {
    throw new AppError(400, 'Identity required');
  }

  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_CART_ITEM_QUANTITY) {
    throw new AppError(
      400,
      `Quantity must be a positive integer between 1 and ${MAX_CART_ITEM_QUANTITY}.`
    );
  }

  if (cartItemId !== null && cartItemId !== undefined) {
    if (!isValidUuid(cartItemId)) {
      throw new AppError(400, 'Invalid cart item ID.');
    }
  } else {
    if (!isValidUuid(productId)) {
      throw new AppError(400, 'Invalid product ID');
    }
    if (variantId !== null && variantId !== undefined && !isValidUuid(variantId)) {
      throw new AppError(400, 'Invalid variant ID.');
    }
  }

  const txResult = await sequelize.transaction(async (transaction) => {
    const dbNow = await getDbNow(transaction);
    const cart = await Cart.findOne({
      where: userId ? { userId } : { guestId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    if (!cart) {
      return { notFound: 'Cart not found' };
    }

    if (guestId && isGuestCartExpired(cart, dbNow)) {
      await cart.destroy({ transaction });
      return { notFound: 'Cart not found or expired' };
    }

    if (guestId) {
      cart.expiresAt = new Date(dbNow.getTime() + GUEST_CART_TTL_MS);
      await cart.save({ transaction });
    }

    let cartItem;
    if (cartItemId) {
      cartItem = await CartItem.findOne({
        where: { id: cartItemId, cartId: cart.id },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
    } else {
      cartItem = await CartItem.findOne({
        where: {
          cartId: cart.id,
          productId,
          variantId: variantId ?? null,
        },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
    }

    if (!cartItem) {
      // Check if product is VARIANT when caller used legacy productId-only update
      if (!cartItemId && (variantId === null || variantId === undefined)) {
        const maybeProd = await Product.findByPk(productId, { transaction });
        if (maybeProd && maybeProd.inventoryMode === INVENTORY_MODES.VARIANT) {
          throw new AppError(
            409,
            'This product uses variants and cannot be updated without a variant or cart line ID.'
          );
        }
      }
      throw new AppError(404, 'Item not in cart');
    }

    const target = await resolveInventoryTarget({
      productId: cartItem.productId,
      variantId: cartItem.variantId ?? null,
      transaction,
      lock: true,
    });

    if (
      target.inventoryMode === INVENTORY_MODES.VARIANT &&
      !isVariantStorefrontEnabled()
    ) {
      throw new AppError(
        409,
        'This product uses variants and cannot be updated while variant storefront is disabled.'
      );
    }

    if (target.product.status !== 'ACTIVE') {
      throw new AppError(
        409,
        'This product is no longer available. Please remove it from your basket.'
      );
    }

    if (target.variant && target.variant.isActive === false) {
      throw new AppError(
        409,
        'This selected variant is no longer available. Please remove it from your basket.'
      );
    }

    const heldMap = await getHeldReservedQuantityMap({
      legacyProductIds: target.variant ? [] : [target.product.id],
      variantIds: target.variant ? [target.variant.id] : [],
      transaction,
    });

    const heldQty = target.variant
      ? heldMap.byVariantId.get(target.variant.id) || 0
      : heldMap.byLegacyProductId.get(target.product.id) || 0;
    const availableStock = Math.max(0, target.physicalStock - heldQty);
    const isLegacyPreorder =
      target.inventoryMode === INVENTORY_MODES.LEGACY && Boolean(target.product.isPre);

    if (!isLegacyPreorder && quantity > availableStock) {
      throw new AppError(409, `Only ${availableStock} available.`);
    }

    cartItem.quantity = quantity;
    await cartItem.save({ transaction });

    const formattedCart = await formatCartForResponse(cart, { transaction });
    return { cart: formattedCart };
  });

  if (txResult?.notFound) {
    throw new AppError(404, txResult.notFound);
  }
  return txResult;
}

async function removeCartLineById({ identity, cartItemId }) {
  const { userId, guestId } = identity;
  if (!userId && !guestId) {
    throw new AppError(400, 'Identity required');
  }
  if (!isValidUuid(cartItemId)) {
    throw new AppError(400, 'Invalid cart item ID.');
  }

  const result = await sequelize.transaction(async (transaction) => {
    const dbNow = await getDbNow(transaction);
    const cart = await Cart.findOne({
      where: userId ? { userId } : { guestId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!cart) {
      return { notFound: 'Cart item not found.' };
    }
    if (guestId && isGuestCartExpired(cart, dbNow)) {
      await cart.destroy({ transaction });
      return { notFound: 'Cart item not found.' };
    }

    const deletedCount = await CartItem.destroy({
      where: { id: cartItemId, cartId: cart.id },
      transaction,
    });

    if (deletedCount === 0) {
      return { notFound: 'Cart item not found.' };
    }

    const formattedCart = await formatCartForResponse(cart, { transaction });
    return { cart: formattedCart };
  });

  if (result?.notFound) {
    throw new AppError(404, result.notFound);
  }
  return result;
}

async function removeLegacyProductFromCart({ identity, productId }) {
  const { userId, guestId } = identity;
  if (!userId && !guestId) {
    throw new AppError(400, 'Identity required');
  }
  if (!isValidUuid(productId)) {
    throw new AppError(400, 'Invalid product ID');
  }

  return sequelize.transaction(async (transaction) => {
    const dbNow = await getDbNow(transaction);
    const cart = await Cart.findOne({
      where: userId ? { userId } : { guestId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (cart) {
      if (guestId && isGuestCartExpired(cart, dbNow)) {
        await cart.destroy({ transaction });
      } else {
        await CartItem.destroy({
          where: { cartId: cart.id, productId, variantId: null },
          transaction,
        });
      }
    }
    return { removed: true };
  });
}

async function clearCartForIdentity({ identity }) {
  const { userId, guestId } = identity;
  if (!userId && !guestId) {
    return { cleared: true };
  }

  return sequelize.transaction(async (transaction) => {
    const dbNow = await getDbNow(transaction);
    const cart = await Cart.findOne({
      where: userId ? { userId } : { guestId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (cart) {
      if (guestId && isGuestCartExpired(cart, dbNow)) {
        await cart.destroy({ transaction });
      } else {
        await CartItem.destroy({ where: { cartId: cart.id }, transaction });
      }
    }
    return { cleared: true };
  });
}

/**
 * Atomically merges an active (non-expired) guest cart into an authenticated user's cart.
 * Lock order:
 *   1. userCart (findOrCreateCartLocked) -> 2. guestCart (FOR UPDATE) ->
 *   3. Product (id ASC, FOR UPDATE) -> 4. ProductVariant (id ASC, FOR UPDATE) ->
 *   5. CartItem mutations -> 6. Destroy guestCart.
 */
async function mergeGuestCart({ userId, guestId }) {
  if (!isValidUuid(userId)) {
    throw new AppError(400, 'Valid user ID is required for cart merge.');
  }
  if (!isValidGuestId(guestId)) {
    throw new AppError(400, 'Invalid guest identity format.');
  }
  const normalizedGuestId = normalizeGuestId(guestId);

  return sequelize.transaction(async (transaction) => {
    const dbNow = await getDbNow(transaction);
    const userCart = await findOrCreateCartLocked({
      userId,
      transaction,
      now: dbNow,
    });

    const guestCart = await Cart.findOne({
      where: { guestId: normalizedGuestId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    if (!guestCart) {
      return { merged: false, expired: false, adjustments: [] };
    }

    if (isGuestCartExpired(guestCart, dbNow)) {
      await guestCart.destroy({ transaction });
      return { merged: false, expired: true, adjustments: [] };
    }

    const guestItems = await CartItem.findAll({
      where: { cartId: guestCart.id },
      order: [
        ['createdAt', 'ASC'],
        ['id', 'ASC'],
      ],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    const userItems = await CartItem.findAll({
      where: { cartId: userCart.id },
      order: [
        ['createdAt', 'ASC'],
        ['id', 'ASC'],
      ],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    if (guestItems.length === 0) {
      await guestCart.destroy({ transaction });
      return { merged: true, expired: false, adjustments: [] };
    }

    const allProductIds = Array.from(
      new Set([...guestItems, ...userItems].map((i) => i.productId).filter(Boolean))
    ).sort();
    const allVariantIds = Array.from(
      new Set([...guestItems, ...userItems].map((i) => i.variantId).filter(Boolean))
    ).sort();

    const lockedProducts =
      allProductIds.length > 0
        ? await Product.findAll({
            where: { id: { [Op.in]: allProductIds } },
            order: [['id', 'ASC']],
            transaction,
            lock: transaction.LOCK.UPDATE,
          })
        : [];
    const productById = new Map(lockedProducts.map((p) => [p.id, p]));

    const lockedVariants =
      allVariantIds.length > 0
        ? await ProductVariant.findAll({
            where: { id: { [Op.in]: allVariantIds } },
            order: [['id', 'ASC']],
            transaction,
            lock: transaction.LOCK.UPDATE,
          })
        : [];
    const variantById = new Map(lockedVariants.map((v) => [v.id, v]));

    const legacyProductIds = lockedProducts
      .filter((p) => p.inventoryMode === INVENTORY_MODES.LEGACY)
      .map((p) => p.id);
    const heldMap = await getHeldReservedQuantityMap({
      legacyProductIds,
      variantIds: allVariantIds,
      transaction,
    });

    const userItemByKey = new Map();
    for (const item of userItems) {
      const key = `${item.productId}::${item.variantId ?? 'LEGACY'}`;
      userItemByKey.set(key, item);
    }

    const variantEnabled = isVariantStorefrontEnabled();
    const adjustments = [];

    for (const guestItem of guestItems) {
      const product = productById.get(guestItem.productId) || null;
      const variant = guestItem.variantId ? variantById.get(guestItem.variantId) || null : null;

      let cap = 0;
      let isPurchasable = false;

      if (product && product.status === 'ACTIVE') {
        if (product.inventoryMode === INVENTORY_MODES.LEGACY && !guestItem.variantId) {
          const physical = Number(product.pStock || 0);
          const held = heldMap.byLegacyProductId.get(product.id) || 0;
          const avail = Math.max(0, physical - held);
          if (product.isPre) {
            isPurchasable = true;
            cap = MAX_CART_ITEM_QUANTITY;
          } else if (avail > 0) {
            isPurchasable = true;
            cap = Math.min(MAX_CART_ITEM_QUANTITY, avail);
          }
        } else if (
          product.inventoryMode === INVENTORY_MODES.VARIANT &&
          variantEnabled &&
          variant &&
          variant.productId === product.id &&
          variant.isActive !== false
        ) {
          const physical = Number(variant.stock || 0);
          const held = heldMap.byVariantId.get(variant.id) || 0;
          const avail = Math.max(0, physical - held);
          if (avail > 0) {
            isPurchasable = true;
            cap = Math.min(MAX_CART_ITEM_QUANTITY, avail);
          }
        }
      }

      const key = `${guestItem.productId}::${guestItem.variantId ?? 'LEGACY'}`;
      const existingUserItem = userItemByKey.get(key);

      if (existingUserItem) {
        const combined = existingUserItem.quantity + guestItem.quantity;
        if (isPurchasable) {
          const finalQty = Math.min(combined, cap);
          if (finalQty !== combined) {
            adjustments.push({
              productId: guestItem.productId,
              variantId: guestItem.variantId ?? null,
              productName: product?.name || 'Item',
              requestedQuantity: combined,
              finalQuantity: finalQty,
              reason:
                combined > MAX_CART_ITEM_QUANTITY && cap === MAX_CART_ITEM_QUANTITY
                  ? 'CAPPED_TO_MAX_LIMIT'
                  : 'CAPPED_TO_AVAILABLE_STOCK',
            });
          }
          if (existingUserItem.quantity !== finalQty) {
            existingUserItem.quantity = finalQty;
            await existingUserItem.save({ transaction });
          }
        } else {
          // Item is currently unavailable: retain combined quantity (up to max limit) as an unavailable line the customer can remove
          const finalQty = Math.min(combined, MAX_CART_ITEM_QUANTITY);
          if (existingUserItem.quantity !== finalQty) {
            existingUserItem.quantity = finalQty;
            await existingUserItem.save({ transaction });
          }
          adjustments.push({
            productId: guestItem.productId,
            variantId: guestItem.variantId ?? null,
            productName: product?.name || 'Item',
            requestedQuantity: combined,
            finalQuantity: finalQty,
            reason: 'RETAINED_UNAVAILABLE',
          });
        }
        await guestItem.destroy({ transaction });
      } else {
        if (isPurchasable) {
          const finalQty = Math.min(guestItem.quantity, cap);
          if (finalQty !== guestItem.quantity) {
            adjustments.push({
              productId: guestItem.productId,
              variantId: guestItem.variantId ?? null,
              productName: product?.name || 'Item',
              requestedQuantity: guestItem.quantity,
              finalQuantity: finalQty,
              reason: 'CAPPED_TO_AVAILABLE_STOCK',
            });
          }
          guestItem.cartId = userCart.id;
          guestItem.quantity = finalQty;
          await guestItem.save({ transaction });
          userItemByKey.set(key, guestItem);
        } else {
          // Retain unavailable item as an explicit unavailable line the customer can remove
          const finalQty = Math.min(guestItem.quantity, MAX_CART_ITEM_QUANTITY);
          guestItem.cartId = userCart.id;
          guestItem.quantity = finalQty;
          await guestItem.save({ transaction });
          userItemByKey.set(key, guestItem);
          adjustments.push({
            productId: guestItem.productId,
            variantId: guestItem.variantId ?? null,
            productName: product?.name || 'Item',
            requestedQuantity: guestItem.quantity,
            finalQuantity: finalQty,
            reason: 'RETAINED_UNAVAILABLE',
          });
        }
      }
    }

    await guestCart.destroy({ transaction });
    return {
      merged: true,
      expired: false,
      adjustments,
    };
  });
}

/**
 * Reconciles ONLY the exact purchased basket lines recorded at checkout initiation,
 * running at most once per order inside the caller's locked transaction.
 * Caller MUST already hold Order -> Cart -> CartItem locks in global DAG order.
 */
async function reconcileCheckoutCartInTransaction({
  order,
  lockedCart = null,
  lockedCartItems = [],
  dbNow,
  transaction,
}) {
  if (!transaction || typeof transaction !== 'object' || transaction.finished) {
    throw new Error('reconcileCheckoutCartInTransaction requires an active caller transaction.');
  }
  if (!order) {
    return { reconciled: false, skippedReason: 'MISSING_ORDER' };
  }
  if (order.cartReconciledAt) {
    return { reconciled: false, alreadyReconciled: true };
  }

  const snapshot = Array.isArray(order.checkoutCartSnapshot) ? order.checkoutCartSnapshot : [];
  const effectiveNow = dbNow || (await getDbNow(transaction));

  if (!lockedCart || lockedCart.userId !== order.userId || snapshot.length === 0) {
    order.cartReconciledAt = effectiveNow;
    return {
      reconciled: false,
      skippedReason: !lockedCart
        ? 'CART_NOT_FOUND'
        : lockedCart.userId !== order.userId
          ? 'SESSION_OWNER_MISMATCH'
          : 'EMPTY_SNAPSHOT',
    };
  }

  const cartItemById = new Map((lockedCartItems || []).map((item) => [item.id, item]));
  const removedLines = [];
  const decrementedLines = [];
  const preservedLines = [];

  for (const snap of snapshot) {
    const snapQty = Number(snap?.quantity || 0);
    if (!snap?.cartItemId || !Number.isInteger(snapQty) || snapQty <= 0) {
      continue;
    }

    const cartItem = cartItemById.get(snap.cartItemId);
    if (!cartItem) {
      preservedLines.push({
        cartItemId: snap.cartItemId,
        reason: 'LINE_NO_LONGER_PRESENT',
      });
      continue;
    }

    const sameProduct = String(cartItem.productId) === String(snap.productId);
    const sameVariant =
      (cartItem.variantId ?? null) === (snap.variantId ?? null);

    if (!sameProduct || !sameVariant) {
      preservedLines.push({
        cartItemId: cartItem.id,
        reason: 'LINE_TARGET_CHANGED',
      });
      continue;
    }

    if (cartItem.quantity === snapQty) {
      await cartItem.destroy({ transaction });
      cartItemById.delete(cartItem.id);
      removedLines.push({
        cartItemId: cartItem.id,
        productId: cartItem.productId,
        variantId: cartItem.variantId ?? null,
        quantity: snapQty,
      });
    } else if (cartItem.quantity > snapQty) {
      cartItem.quantity -= snapQty;
      await cartItem.save({ transaction });
      decrementedLines.push({
        cartItemId: cartItem.id,
        productId: cartItem.productId,
        variantId: cartItem.variantId ?? null,
        removedQty: snapQty,
        remainingQty: cartItem.quantity,
      });
    } else {
      // Customer explicitly reduced or altered the cart line below checkout qty:
      // preserve rather than deleting potentially newly-intended contents.
      preservedLines.push({
        cartItemId: cartItem.id,
        productId: cartItem.productId,
        variantId: cartItem.variantId ?? null,
        reason: 'REDUCED_BELOW_CHECKOUT_QTY',
      });
    }
  }

  order.cartReconciledAt = effectiveNow;
  return {
    reconciled: true,
    removedLines,
    decrementedLines,
    preservedLines,
  };
}

module.exports = {
  MAX_CART_ITEM_QUANTITY,
  GUEST_CART_TTL_MS,
  GUEST_ID_REGEX,
  isValidGuestId,
  normalizeGuestId,
  isGuestCartExpired,
  resolveCartIdentity,
  getCartForIdentity,
  addItemToCart,
  updateCartItemQuantity,
  removeCartLineById,
  removeLegacyProductFromCart,
  clearCartForIdentity,
  mergeGuestCart,
  reconcileCheckoutCartInTransaction,
  formatCartForResponse,
};
