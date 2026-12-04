const { DataTypes, Op } = require('sequelize');
const sequelize = require('../config/database');

const CartItem = sequelize.define('CartItem', {
  id: { 
    type: DataTypes.UUID, 
    defaultValue: DataTypes.UUIDV4, 
    primaryKey: true 
  },
  // Links back to the Cart table
  cartId: { 
    type: DataTypes.UUID, 
    allowNull: false 
  },
  // Links to the Product table
  productId: { 
    type: DataTypes.UUID, 
    allowNull: false 
  },
  // Links to a specific ProductVariant (NULL for legacy product lines)
  variantId: {
    type: DataTypes.UUID,
    allowNull: true,
    defaultValue: null,
  },
  // How many they want to buy
  quantity: { 
    type: DataTypes.INTEGER, 
    allowNull: false,
    defaultValue: 1,
    validate: {
      isInt: true,
      min: 1,
    },
  }
}, {
  tableName: 'cart_items',
  indexes: [
    {
      unique: true,
      fields: ['cartId', 'productId'],
      where: { variantId: null },
      name: 'cart_items_cart_product_legacy_uidx',
    },
    {
      unique: true,
      fields: ['cartId', 'variantId'],
      where: { variantId: { [Op.ne]: null } },
      name: 'cart_items_cart_variant_uidx',
    },
    {
      fields: ['variantId'],
      name: 'cart_items_variant_id_idx',
    },
  ]
});

module.exports = CartItem;