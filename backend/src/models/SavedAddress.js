const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');
const {
  ADDRESS_LABEL_TYPES,
  MAX_CUSTOM_LABEL_LENGTH,
} = require('../constants/addressConstants');

const SavedAddress = sequelize.define(
  'SavedAddress',
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    userId: {
      type: DataTypes.UUID,
      allowNull: false,
    },
    labelType: {
      type: DataTypes.STRING(16),
      allowNull: false,
      validate: {
        isIn: [ADDRESS_LABEL_TYPES],
      },
    },
    customLabel: {
      type: DataTypes.STRING(MAX_CUSTOM_LABEL_LENGTH),
      allowNull: true,
      defaultValue: null,
    },
    recipientName: {
      type: DataTypes.STRING(100),
      allowNull: false,
    },
    phone: {
      type: DataTypes.STRING(10),
      allowNull: false,
    },
    flat: {
      type: DataTypes.STRING(60),
      allowNull: false,
    },
    building: {
      type: DataTypes.STRING(150),
      allowNull: false,
    },
    line2: {
      type: DataTypes.STRING(150),
      allowNull: false,
      defaultValue: '',
    },
    pin: {
      type: DataTypes.STRING(6),
      allowNull: false,
    },
    city: {
      type: DataTypes.STRING(80),
      allowNull: false,
    },
    state: {
      type: DataTypes.STRING(80),
      allowNull: false,
    },
    country: {
      type: DataTypes.STRING(40),
      allowNull: false,
      defaultValue: 'India',
    },
    isDefault: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    version: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 1,
      validate: {
        isInt: true,
        min: 1,
      },
    },
  },
  {
    tableName: 'saved_addresses',
    timestamps: true,
  }
);

module.exports = SavedAddress;
