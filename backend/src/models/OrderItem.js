const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const OrderItem = sequelize.define('OrderItem', {
  id: { 
    type: DataTypes.UUID, 
    defaultValue: DataTypes.UUIDV4, 
    primaryKey: true 
  },
  
  // Links back to the parent Order
  orderId: { 
    type: DataTypes.UUID, 
    allowNull: false 
  },
  
  // Links to the specific Product
  productId: { 
    type: DataTypes.UUID, 
    allowNull: false 
  },

  // Links to the specific ProductVariant (NULL for legacy order items)
  variantId: {
    type: DataTypes.UUID,
    allowNull: true,
    defaultValue: null,
  },
  
  // The quantity purchased
  quantity: { 
    type: DataTypes.INTEGER, 
    allowNull: false,
    validate: {
      isInt: true,
      min: 1,
    },
  },
  
  // CRITICAL: We must store the price AT THE TIME OF PURCHASE. 
  // If the product price changes tomorrow, this historic order must not change.
  priceAtPurchase: { 
    type: DataTypes.DECIMAL(10, 2), 
    allowNull: false,
    validate: {
      isDecimal: true,
      min: 0,
    },
  },

  // Server-authoritative historical purchase snapshot (NULL on pre-Phase-4A legacy items)
  productNameAtPurchase: {
    type: DataTypes.STRING(255),
    allowNull: true,
    defaultValue: null,
  },
  variantSkuAtPurchase: {
    type: DataTypes.STRING(255),
    allowNull: true,
    defaultValue: null,
  },
  variantAttributesAtPurchase: {
    type: DataTypes.JSONB,
    allowNull: true,
    defaultValue: null,
  },
  categoryAtPurchase: {
    type: DataTypes.STRING(255),
    allowNull: true,
    defaultValue: null,
  },
  productImageUrlAtPurchase: {
    type: DataTypes.STRING(512),
    allowNull: true,
    defaultValue: null,
  },
}, {
  tableName: 'order_items'
});

module.exports = OrderItem;