const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const ProductVariant = sequelize.define(
  'ProductVariant',
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    productId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: {
        model: 'products',
        key: 'id',
      },
      onDelete: 'RESTRICT',
      onUpdate: 'CASCADE',
    },
    sku: {
      type: DataTypes.STRING(64),
      allowNull: false,
      unique: true,
    },
    attributes: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: {},
    },
    combinationKey: {
      type: DataTypes.STRING(512),
      allowNull: false,
    },
    price: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: false,
      validate: {
        isDecimal: true,
        min: 0.01,
      },
    },
    stock: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
      validate: {
        isInt: true,
        min: 0,
      },
    },
    isActive: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    },
  },
  {
    timestamps: true,
    tableName: 'product_variants',
    indexes: [
      {
        unique: true,
        fields: ['sku'],
        name: 'product_variants_sku_key',
      },
      {
        unique: true,
        fields: ['productId', 'combinationKey'],
        name: 'product_variants_product_id_combination_key_key',
      },
      {
        unique: true,
        fields: ['productId', 'id'],
        name: 'product_variants_product_id_id_key',
      },
    ],
  }
);

ProductVariant.prototype.toJSON = function () {
  const values = { ...this.get() };
  delete values.combinationKey;
  return values;
};

module.exports = ProductVariant;
