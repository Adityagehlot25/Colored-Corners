const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');
const {
  PAYMENT_STATES,
  PAYMENT_ENVIRONMENTS,
} = require('../constants/commerceConstants');

const Order = sequelize.define('Order', {
  // Use UUIDs for orders to prevent sequential guessing attacks by malicious users
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },

  // Link the order directly to the authenticated user
  userId: {
    type: DataTypes.UUID,
    allowNull: false,
  },

  // Financial data: Stored as a DECIMAL to prevent JavaScript floating-point math errors
  amount: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: false,
  },

  // --- MATH PIPELINE COLUMNS ---
  subtotal: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: false,
    defaultValue: 0,
  },
  taxAmount: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: false,
    defaultValue: 0,
  },
  discountAmount: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: false,
    defaultValue: 0.00,
  },
  shippingAmount: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: true,
    defaultValue: null,
    validate: {
      isDecimal: true,
      min: 0,
    },
  },
  couponCode: {
    type: DataTypes.STRING,
    allowNull: true,
  },

  // Store the validated geographic address object submitted during checkout
  shippingAddress: {
    type: DataTypes.JSON,
    allowNull: true,
  },

  // BR-ORD-01: Strict Finite State Machine (FSM) Fulfillment Status
  status: {
    type: DataTypes.ENUM(
      'PENDING',
      'PAID',
      'PROCESSING',
      'SHIPPED',
      'DELIVERED',
      'CANCELLED'
    ),
    defaultValue: 'PENDING',
  },
  carrier: { type: DataTypes.STRING, allowNull: true },
  trackingId: { type: DataTypes.STRING, allowNull: true },

  // Razorpay Specific Identifiers
  rzpOrderId: { type: DataTypes.STRING, allowNull: true },
  rzpPaymentId: { type: DataTypes.STRING, allowNull: true },
  rzpSignature: { type: DataTypes.STRING, allowNull: true },

  // --- Phase 4C Financial & Checkout Lifecycle Columns (NULL on historical orders) ---
  paymentState: {
    type: DataTypes.STRING(40),
    allowNull: true,
    defaultValue: null,
    validate: {
      isIn: [Object.values(PAYMENT_STATES)],
    },
  },
  paymentEnvironment: {
    type: DataTypes.STRING(16),
    allowNull: true,
    defaultValue: null,
    validate: {
      isIn: [Object.values(PAYMENT_ENVIRONMENTS)],
    },
  },
  currency: {
    type: DataTypes.STRING(8),
    allowNull: false,
    defaultValue: 'INR',
  },
  idempotencyKey: {
    type: DataTypes.STRING(128),
    allowNull: true,
    defaultValue: null,
  },
  checkoutRequestHash: {
    type: DataTypes.STRING(64),
    allowNull: true,
    defaultValue: null,
  },
  providerReceipt: {
    type: DataTypes.STRING(40),
    allowNull: true,
    defaultValue: null,
  },
  checkoutCartId: {
    type: DataTypes.UUID,
    allowNull: true,
    defaultValue: null,
  },
  checkoutCartSnapshot: {
    type: DataTypes.JSONB,
    allowNull: true,
    defaultValue: null,
  },
  cartReconciledAt: {
    type: DataTypes.DATE,
    allowNull: true,
    defaultValue: null,
  },
  confirmationEmailSentAt: {
    type: DataTypes.DATE,
    allowNull: true,
    defaultValue: null,
  },
  reservationExpiresAt: {
    type: DataTypes.DATE,
    allowNull: true,
    defaultValue: null,
  },
  providerOrderLeaseUntil: {
    type: DataTypes.DATE,
    allowNull: true,
    defaultValue: null,
  },
  providerOrderAttempts: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 0,
  },
  providerOrderError: {
    type: DataTypes.STRING(500),
    allowNull: true,
    defaultValue: null,
  },
  paidAt: {
    type: DataTypes.DATE,
    allowNull: true,
    defaultValue: null,
  },
  expiredAt: {
    type: DataTypes.DATE,
    allowNull: true,
    defaultValue: null,
  },
  reconcilePendingCheck: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false,
  },
  lastReconcileAttemptAt: {
    type: DataTypes.DATE,
    allowNull: true,
    defaultValue: null,
  },
  lastReconcileError: {
    type: DataTypes.STRING(500),
    allowNull: true,
    defaultValue: null,
  },
  // --- Phase 4D Controlled Cancellation & Inventory Restoration Tracking ---
  cancelledAt: {
    type: DataTypes.DATE,
    allowNull: true,
    defaultValue: null,
  },
  cancelledBy: {
    type: DataTypes.UUID,
    allowNull: true,
    defaultValue: null,
  },
  cancellationReason: {
    type: DataTypes.STRING(500),
    allowNull: true,
    defaultValue: null,
  },
  inventoryRestoredAt: {
    type: DataTypes.DATE,
    allowNull: true,
    defaultValue: null,
  },
  inventoryRestoredBy: {
    type: DataTypes.UUID,
    allowNull: true,
    defaultValue: null,
  },
  inventoryRestorationSummary: {
    type: DataTypes.JSONB,
    allowNull: true,
    defaultValue: null,
  },
}, {
  tableName: 'orders',
});

module.exports = Order;
