const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');
const { RESERVATION_STATES } = require('../constants/commerceConstants');

const InventoryReservation = sequelize.define(
  'InventoryReservation',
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
    orderItemId: {
      type: DataTypes.UUID,
      allowNull: false,
      unique: true,
      references: {
        model: 'order_items',
        key: 'id',
      },
      onUpdate: 'CASCADE',
      onDelete: 'RESTRICT',
    },
    productId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: {
        model: 'products',
        key: 'id',
      },
      onUpdate: 'CASCADE',
      onDelete: 'RESTRICT',
    },
    variantId: {
      type: DataTypes.UUID,
      allowNull: true,
    },
    quantity: {
      type: DataTypes.INTEGER,
      allowNull: false,
      validate: {
        isInt: true,
        min: 1,
      },
    },
    state: {
      type: DataTypes.STRING(16),
      allowNull: false,
      defaultValue: RESERVATION_STATES.HELD,
      validate: {
        isIn: [Object.values(RESERVATION_STATES)],
      },
    },
    expiresAt: {
      type: DataTypes.DATE,
      allowNull: false,
    },
    finalizedAt: {
      type: DataTypes.DATE,
      allowNull: true,
      defaultValue: null,
    },
  },
  {
    timestamps: true,
    tableName: 'inventory_reservations',
  }
);

module.exports = InventoryReservation;
