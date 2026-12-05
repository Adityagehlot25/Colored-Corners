const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');
const {
  PAYMENT_ENVIRONMENTS,
  MANUAL_RESOLUTION_STATUSES,
} = require('../constants/commerceConstants');

const PaymentResolution = sequelize.define(
  'PaymentResolution',
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    orderId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: {
        model: 'orders',
        key: 'id',
      },
      onUpdate: 'CASCADE',
      onDelete: 'RESTRICT',
    },
    paymentAttemptId: {
      type: DataTypes.UUID,
      allowNull: true,
      defaultValue: null,
      references: {
        model: 'payment_attempts',
        key: 'id',
      },
      onUpdate: 'CASCADE',
      onDelete: 'RESTRICT',
    },
    rzpOrderId: {
      type: DataTypes.STRING(255),
      allowNull: true,
      defaultValue: null,
    },
    rzpPaymentId: {
      type: DataTypes.STRING(255),
      allowNull: false,
      unique: true,
    },
    amountPaise: {
      type: DataTypes.INTEGER,
      allowNull: false,
      validate: {
        isInt: true,
        min: 1,
      },
    },
    currency: {
      type: DataTypes.STRING(8),
      allowNull: false,
      defaultValue: 'INR',
    },
    environment: {
      type: DataTypes.STRING(16),
      allowNull: false,
      validate: {
        isIn: [Object.values(PAYMENT_ENVIRONMENTS)],
      },
    },
    reason: {
      type: DataTypes.STRING(64),
      allowNull: false,
    },
    details: {
      type: DataTypes.STRING(500),
      allowNull: true,
      defaultValue: null,
    },
    status: {
      type: DataTypes.STRING(32),
      allowNull: false,
      defaultValue: MANUAL_RESOLUTION_STATUSES.OPEN,
      validate: {
        isIn: [Object.values(MANUAL_RESOLUTION_STATUSES)],
      },
    },
    externalRefundId: {
      type: DataTypes.STRING(255),
      allowNull: true,
      defaultValue: null,
    },
    refundedAmountPaise: {
      type: DataTypes.INTEGER,
      allowNull: true,
      defaultValue: null,
    },
    refundRecords: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: {},
    },
    verifiedVia: {
      type: DataTypes.STRING(32),
      allowNull: true,
      defaultValue: null,
    },
    resolvedAt: {
      type: DataTypes.DATE,
      allowNull: true,
      defaultValue: null,
    },
  },
  {
    timestamps: true,
    tableName: 'payment_resolutions',
  }
);

module.exports = PaymentResolution;
