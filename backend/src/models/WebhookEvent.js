const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');
const { WEBHOOK_EVENT_STATUSES } = require('../constants/commerceConstants');

const WebhookEvent = sequelize.define(
  'WebhookEvent',
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    provider: {
      type: DataTypes.STRING(32),
      allowNull: false,
      defaultValue: 'RAZORPAY',
    },
    providerEventId: {
      type: DataTypes.STRING(255),
      allowNull: true,
      defaultValue: null,
    },
    eventType: {
      type: DataTypes.STRING(64),
      allowNull: false,
    },
    payloadHash: {
      type: DataTypes.STRING(64),
      allowNull: false,
    },
    rzpOrderId: {
      type: DataTypes.STRING(255),
      allowNull: true,
      defaultValue: null,
    },
    rzpPaymentId: {
      type: DataTypes.STRING(255),
      allowNull: true,
      defaultValue: null,
    },
    rzpRefundId: {
      type: DataTypes.STRING(255),
      allowNull: true,
      defaultValue: null,
    },
    orderId: {
      type: DataTypes.UUID,
      allowNull: true,
      defaultValue: null,
      references: {
        model: 'orders',
        key: 'id',
      },
      onUpdate: 'CASCADE',
      onDelete: 'SET NULL',
    },
    status: {
      type: DataTypes.STRING(32),
      allowNull: false,
      defaultValue: WEBHOOK_EVENT_STATUSES.RECEIVED,
      validate: {
        isIn: [Object.values(WEBHOOK_EVENT_STATUSES)],
      },
    },
    attempts: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
    },
    lastError: {
      type: DataTypes.STRING(500),
      allowNull: true,
      defaultValue: null,
    },
    sanitizedSummary: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: {},
    },
    receivedAt: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
    },
    processedAt: {
      type: DataTypes.DATE,
      allowNull: true,
      defaultValue: null,
    },
  },
  {
    timestamps: true,
    tableName: 'webhook_events',
  }
);

module.exports = WebhookEvent;
