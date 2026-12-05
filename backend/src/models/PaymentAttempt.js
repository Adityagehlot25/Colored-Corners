const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');
const {
  PAYMENT_ENVIRONMENTS,
  PAYMENT_ATTEMPT_STATUSES,
  PAYMENT_ATTEMPT_SOURCES,
} = require('../constants/commerceConstants');

const PaymentAttempt = sequelize.define(
  'PaymentAttempt',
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
    userId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: {
        model: 'users',
        key: 'id',
      },
      onUpdate: 'CASCADE',
      onDelete: 'RESTRICT',
    },
    rzpOrderId: {
      type: DataTypes.STRING(255),
      allowNull: false,
    },
    rzpPaymentId: {
      type: DataTypes.STRING(255),
      allowNull: false,
      unique: true,
    },
    rzpSignature: {
      type: DataTypes.STRING(255),
      allowNull: true,
      defaultValue: null,
    },
    signatureVerified: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    providerVerified: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    environment: {
      type: DataTypes.STRING(16),
      allowNull: false,
      validate: {
        isIn: [Object.values(PAYMENT_ENVIRONMENTS)],
      },
    },
    status: {
      type: DataTypes.STRING(32),
      allowNull: false,
      validate: {
        isIn: [Object.values(PAYMENT_ATTEMPT_STATUSES)],
      },
    },
    captured: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    amountPaise: {
      type: DataTypes.INTEGER,
      allowNull: false,
      validate: {
        isInt: true,
        min: 0,
      },
    },
    currency: {
      type: DataTypes.STRING(8),
      allowNull: false,
      defaultValue: 'INR',
    },
    method: {
      type: DataTypes.STRING(64),
      allowNull: true,
      defaultValue: null,
    },
    amountRefundedPaise: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
      validate: {
        isInt: true,
        min: 0,
      },
    },
    refundStatus: {
      type: DataTypes.STRING(32),
      allowNull: true,
      defaultValue: null,
    },
    refundRecords: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: {},
    },
    errorCode: {
      type: DataTypes.STRING(128),
      allowNull: true,
      defaultValue: null,
    },
    errorDescription: {
      type: DataTypes.STRING(500),
      allowNull: true,
      defaultValue: null,
    },
    source: {
      type: DataTypes.STRING(32),
      allowNull: false,
      validate: {
        isIn: [Object.values(PAYMENT_ATTEMPT_SOURCES)],
      },
    },
    authorizedAt: {
      type: DataTypes.DATE,
      allowNull: true,
      defaultValue: null,
    },
    capturedAt: {
      type: DataTypes.DATE,
      allowNull: true,
      defaultValue: null,
    },
    failedAt: {
      type: DataTypes.DATE,
      allowNull: true,
      defaultValue: null,
    },
  },
  {
    timestamps: true,
    tableName: 'payment_attempts',
  }
);

module.exports = PaymentAttempt;
