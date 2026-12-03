const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');
const { IMAGE_STATES } = require('../constants/mediaConstants');

const ProductImage = sequelize.define(
  'ProductImage',
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    uploadedBy: {
      type: DataTypes.UUID,
      allowNull: false,
      references: {
        model: 'users',
        key: 'id',
      },
      onUpdate: 'CASCADE',
      onDelete: 'RESTRICT',
    },
    productId: {
      type: DataTypes.UUID,
      allowNull: true,
      references: {
        model: 'products',
        key: 'id',
      },
      onUpdate: 'CASCADE',
      onDelete: 'SET NULL',
    },
    sortOrder: {
      type: DataTypes.INTEGER,
      allowNull: true,
      validate: {
        isInt: true,
        min: 0,
      },
    },
    assetId: {
      type: DataTypes.STRING(128),
      allowNull: true,
      unique: true,
    },
    publicId: {
      type: DataTypes.STRING(255),
      allowNull: false,
      unique: true,
    },
    secureUrl: {
      type: DataTypes.STRING(512),
      allowNull: true,
    },
    version: {
      type: DataTypes.STRING(64),
      allowNull: true,
    },
    format: {
      type: DataTypes.STRING(16),
      allowNull: true,
    },
    width: {
      type: DataTypes.INTEGER,
      allowNull: true,
      validate: {
        isInt: true,
        min: 1,
      },
    },
    height: {
      type: DataTypes.INTEGER,
      allowNull: true,
      validate: {
        isInt: true,
        min: 1,
      },
    },
    bytes: {
      type: DataTypes.INTEGER,
      allowNull: true,
      validate: {
        isInt: true,
        min: 0,
      },
    },
    state: {
      type: DataTypes.STRING(24),
      allowNull: false,
      defaultValue: IMAGE_STATES.UPLOADING,
      validate: {
        isIn: [Object.values(IMAGE_STATES)],
      },
    },
    deleteAttempts: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
      validate: {
        isInt: true,
        min: 0,
      },
    },
    lastDeleteError: {
      type: DataTypes.STRING(500),
      allowNull: true,
    },
    deleteRequestedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    deletedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
  },
  {
    timestamps: true,
    tableName: 'product_images',
  }
);

module.exports = ProductImage;
