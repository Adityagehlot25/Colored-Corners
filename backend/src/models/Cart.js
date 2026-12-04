const { DataTypes, Op } = require('sequelize');
const sequelize = require('../config/database');

const Cart = sequelize.define('Cart', {
  id: { 
    type: DataTypes.UUID, 
    defaultValue: DataTypes.UUIDV4, 
    primaryKey: true 
  },
  // If the user is logged in
  userId: { 
    type: DataTypes.UUID, 
    allowNull: true 
  },
  // If the user is a guest (we will store this ID in their browser's localStorage)
  guestId: { 
    type: DataTypes.STRING, 
    allowNull: true 
  },
  // BR-CRT-02: Guest carts expire after 7 days
  expiresAt: { 
    type: DataTypes.DATE, 
    allowNull: true 
  }
}, {
  tableName: 'carts',
  indexes: [
    {
      unique: true,
      fields: ['userId'],
      where: { userId: { [Op.ne]: null } },
      name: 'carts_user_id_uidx',
    },
    {
      unique: true,
      fields: ['guestId'],
      where: { guestId: { [Op.ne]: null } },
      name: 'carts_guest_id_uidx',
    },
  ],
});

module.exports = Cart;