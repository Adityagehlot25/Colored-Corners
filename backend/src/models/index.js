const sequelize = require('../config/database');

// 1. Import all individual models
const User = require('./User');
const Product = require('./Product');
const ProductVariant = require('./ProductVariant');
const ProductImage = require('./ProductImage');
const Order = require('./Order');
const OrderItem = require('./OrderItem');
const Cart = require('./Cart');
const CartItem = require('./CartItem');
const Review = require('./Review');
const InventoryReservation = require('./InventoryReservation');
const PaymentAttempt = require('./PaymentAttempt');
const WebhookEvent = require('./WebhookEvent');
const PaymentResolution = require('./PaymentResolution');
const SavedAddress = require('./SavedAddress');

// 2. Define Relationships (The Associations)

// User <-> Order (One-to-Many)
User.hasMany(Order, { foreignKey: 'userId', as: 'orders' });
Order.belongsTo(User, { foreignKey: 'userId', as: 'user' });

// Order <-> OrderItem (One-to-Many)
Order.hasMany(OrderItem, { foreignKey: 'orderId', as: 'items' });
OrderItem.belongsTo(Order, { foreignKey: 'orderId', as: 'order' });

// Product <-> OrderItem (One-to-Many, protected against destructive product deletion cascades)
Product.hasMany(OrderItem, { foreignKey: 'productId', as: 'orderItems', onDelete: 'RESTRICT', onUpdate: 'CASCADE' });
OrderItem.belongsTo(Product, { foreignKey: 'productId', as: 'product' });

// ProductVariant <-> OrderItem (One-to-Many, protected against destructive variant deletion)
ProductVariant.hasMany(OrderItem, { foreignKey: 'variantId', as: 'orderItems', onDelete: 'RESTRICT', onUpdate: 'CASCADE' });
OrderItem.belongsTo(ProductVariant, { foreignKey: 'variantId', as: 'variant' });

// Product <-> ProductVariant (One-to-Many)
Product.hasMany(ProductVariant, { foreignKey: 'productId', as: 'variants', onDelete: 'RESTRICT', onUpdate: 'CASCADE' });
ProductVariant.belongsTo(Product, { foreignKey: 'productId', as: 'product' });

// Product <-> ProductImage (One-to-Many; SET NULL preserves cleanup metadata on product delete)
Product.hasMany(ProductImage, { foreignKey: 'productId', as: 'images', onDelete: 'SET NULL', onUpdate: 'CASCADE' });
ProductImage.belongsTo(Product, { foreignKey: 'productId', as: 'product' });

// User <-> ProductImage (One-to-Many; uploader ownership)
User.hasMany(ProductImage, { foreignKey: 'uploadedBy', as: 'uploadedImages', onDelete: 'RESTRICT', onUpdate: 'CASCADE' });
ProductImage.belongsTo(User, { foreignKey: 'uploadedBy', as: 'uploader' });

// --- Cart Relationships ---

// A Cart belongs to a User (if they are logged in)
User.hasOne(Cart, { foreignKey: 'userId', as: 'cart' });
Cart.belongsTo(User, { foreignKey: 'userId', as: 'user' });

// A Cart has many CartItems
Cart.hasMany(CartItem, { foreignKey: 'cartId', as: 'items' });
CartItem.belongsTo(Cart, { foreignKey: 'cartId', as: 'cart' });

// A CartItem belongs to a Product (protected against destructive product deletion cascades)
Product.hasMany(CartItem, { foreignKey: 'productId', as: 'cartItemDetails', onDelete: 'RESTRICT', onUpdate: 'CASCADE' });
CartItem.belongsTo(Product, { foreignKey: 'productId', as: 'product' });

// A CartItem optionally belongs to a ProductVariant (protected against variant deletion)
ProductVariant.hasMany(CartItem, { foreignKey: 'variantId', as: 'cartItems', onDelete: 'RESTRICT', onUpdate: 'CASCADE' });
CartItem.belongsTo(ProductVariant, { foreignKey: 'variantId', as: 'variant' });

// --- Inventory Reservation Relationships ---

Order.hasMany(InventoryReservation, { foreignKey: 'orderId', as: 'reservations', onDelete: 'RESTRICT', onUpdate: 'CASCADE' });
InventoryReservation.belongsTo(Order, { foreignKey: 'orderId', as: 'order' });

OrderItem.hasOne(InventoryReservation, { foreignKey: 'orderItemId', as: 'reservation', onDelete: 'RESTRICT', onUpdate: 'CASCADE' });
InventoryReservation.belongsTo(OrderItem, { foreignKey: 'orderItemId', as: 'orderItem' });

Product.hasMany(InventoryReservation, { foreignKey: 'productId', as: 'reservations', onDelete: 'RESTRICT', onUpdate: 'CASCADE' });
InventoryReservation.belongsTo(Product, { foreignKey: 'productId', as: 'product' });

ProductVariant.hasMany(InventoryReservation, { foreignKey: 'variantId', as: 'reservations', onDelete: 'RESTRICT', onUpdate: 'CASCADE' });
InventoryReservation.belongsTo(ProductVariant, { foreignKey: 'variantId', as: 'variant' });

// --- Phase 4C Payment, Webhook & Resolution Relationships ---

Order.hasMany(PaymentAttempt, { foreignKey: 'orderId', as: 'paymentAttempts', onDelete: 'RESTRICT', onUpdate: 'CASCADE' });
PaymentAttempt.belongsTo(Order, { foreignKey: 'orderId', as: 'order' });

User.hasMany(PaymentAttempt, { foreignKey: 'userId', as: 'paymentAttempts', onDelete: 'RESTRICT', onUpdate: 'CASCADE' });
PaymentAttempt.belongsTo(User, { foreignKey: 'userId', as: 'user' });

Order.hasMany(WebhookEvent, { foreignKey: 'orderId', as: 'webhookEvents', onDelete: 'SET NULL', onUpdate: 'CASCADE' });
WebhookEvent.belongsTo(Order, { foreignKey: 'orderId', as: 'order' });

Order.hasMany(PaymentResolution, { foreignKey: 'orderId', as: 'paymentResolutions', onDelete: 'RESTRICT', onUpdate: 'CASCADE' });
PaymentResolution.belongsTo(Order, { foreignKey: 'orderId', as: 'order' });

PaymentAttempt.hasOne(PaymentResolution, { foreignKey: 'paymentAttemptId', as: 'resolution', onDelete: 'RESTRICT', onUpdate: 'CASCADE' });
PaymentResolution.belongsTo(PaymentAttempt, { foreignKey: 'paymentAttemptId', as: 'paymentAttempt' });

// User <-> SavedAddress (One-to-Many; cascades cleanup on user deletion without affecting Orders)
User.hasMany(SavedAddress, { foreignKey: 'userId', as: 'savedAddresses', onDelete: 'CASCADE', onUpdate: 'CASCADE' });
SavedAddress.belongsTo(User, { foreignKey: 'userId', as: 'user' });

// --- Review Relationships ---

// Product <-> Review (One-to-Many, protected against destructive product deletion cascades)
Product.hasMany(Review, { foreignKey: 'productId', as: 'reviews', onDelete: 'RESTRICT', onUpdate: 'CASCADE' });
Review.belongsTo(Product, { foreignKey: 'productId', as: 'product' });

// User <-> Review (One-to-Many, preserves existing user-deletion cascade behavior)
User.hasMany(Review, { foreignKey: 'userId', as: 'reviews', onDelete: 'CASCADE', hooks: true });
Review.belongsTo(User, { foreignKey: 'userId', as: 'user' });

// 3. Export everything centrally
module.exports = {
  sequelize,
  User,
  Product,
  ProductVariant,
  ProductImage,
  Order,
  OrderItem,
  Cart,
  CartItem,
  Review,
  InventoryReservation,
  PaymentAttempt,
  WebhookEvent,
  PaymentResolution,
  SavedAddress,
};
