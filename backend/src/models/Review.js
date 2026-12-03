const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const Review = sequelize.define('Review', {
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
  userId: {
    type: DataTypes.UUID,
    allowNull: false,
    references: {
      model: 'users',
      key: 'id',
    },
    onDelete: 'CASCADE',
    onUpdate: 'CASCADE',
  },
  rating: {
    type: DataTypes.INTEGER,
    allowNull: false,
    validate: {
      isInt: true,
      min: 1,
      max: 5,
    },
  },
  title: {
    type: DataTypes.STRING(100),
    allowNull: true,
    validate: {
      len: [0, 100],
    },
  },
  comment: {
    type: DataTypes.TEXT,
    allowNull: false,
    validate: {
      notEmpty: true,
      len: [1, 1000],
    },
  },
  isVerifiedPurchase: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
    field: 'is_verified_purchase',
  },
}, {
  timestamps: true,
  tableName: 'reviews',
  indexes: [
    {
      unique: true,
      fields: ['productId', 'userId'],
      name: 'unique_product_user_review',
    },
  ],
});

Review.prototype.toJSON = function () {
  const values = { ...this.get() };
  const isVerified = Boolean(values.isVerifiedPurchase ?? values.is_verified_purchase ?? false);
  values.is_verified_purchase = isVerified;
  values.isVerifiedPurchase = isVerified;
  values.product_id = values.productId;
  values.user_id = values.userId;
  return values;
};

module.exports = Review;
