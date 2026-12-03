const User = require('../models/User');
const { sequelize, Order } = require('../models');

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function sanitizeUserSummary(user) {
  return {
    id: user.id,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    role: user.role,
    emailStatus: user.emailStatus,
    isSuspended: Boolean(user.isSuspended),
    isApprovedSeller: Boolean(user.isApprovedSeller),
    sellerApprovedAt: user.sellerApprovedAt,
    sellerApprovedBy: user.sellerApprovedBy,
    createdAt: user.createdAt,
  };
}

exports.elevateToAdmin = async (req, res) => {
  try {
    const { targetUserId } = req.body;

    if (!targetUserId || !UUID_REGEX.test(targetUserId)) {
      return res.status(400).json({ message: 'Valid targetUserId is required.' });
    }

    const user = await User.findByPk(targetUserId);
    if (!user) {
      return res.status(404).json({ message: 'User not found.' });
    }

    if (user.role === 'ADMIN') {
      return res.status(400).json({ message: 'User is already an Admin.' });
    }

    user.role = 'ADMIN';
    await user.save();

    return res.status(200).json({
      message: `Success! ${user.email} has been elevated to ADMIN status.`,
    });
  } catch (error) {
    console.error('Elevation Error:', error);
    return res.status(500).json({ message: 'Failed to elevate user.' });
  }
};

// 1. Get Platform Stats
exports.getPlatformStats = async (req, res) => {
  try {
    const totalUsers = await User.count();
    const totalSellers = await User.count({
      where: { role: 'SELLER', isApprovedSeller: true },
    });
    const unapprovedSellers = await User.count({
      where: { role: 'SELLER', isApprovedSeller: false },
    });

    const salesTotal = await Order.sum('amount', {
      where: { status: ['PAID', 'PROCESSING', 'SHIPPED', 'DELIVERED'] },
    });

    return res.status(200).json({
      totalUsers,
      totalSellers,
      unapprovedSellers,
      totalRevenue: salesTotal || 0,
    });
  } catch (error) {
    return res.status(500).json({ message: 'Failed to load stats' });
  }
};

// 2. Get All Users (For the Management Table)
exports.getAllUsers = async (req, res) => {
  try {
    const users = await User.findAll({
      attributes: [
        'id',
        'firstName',
        'lastName',
        'email',
        'role',
        'emailStatus',
        'isSuspended',
        'isApprovedSeller',
        'sellerApprovedAt',
        'createdAt',
      ],
      order: [['createdAt', 'DESC']],
    });
    return res.status(200).json(users);
  } catch (error) {
    return res.status(500).json({ message: 'Failed to fetch users' });
  }
};

// 3. Toggle User Suspension
exports.toggleUserSuspension = async (req, res) => {
  try {
    const { userId } = req.params;
    if (!UUID_REGEX.test(userId)) {
      return res.status(400).json({ message: 'Invalid user ID format.' });
    }
    const user = await User.findByPk(userId);

    if (!user) {
      return res.status(404).json({ message: 'User not found.' });
    }

    user.isSuspended = !user.isSuspended;
    await user.save();

    return res.status(200).json({
      message: `User ${user.isSuspended ? 'suspended' : 'unsuspended'} successfully.`,
      user: sanitizeUserSummary(user),
    });
  } catch (error) {
    console.error('Suspension Error:', error);
    return res.status(500).json({ message: 'Failed to update user suspension status.' });
  }
};

// 4. Approve an internal team member for Seller Management
exports.approveInternalSeller = async (req, res) => {
  const transaction = await sequelize.transaction();
  try {
    const { userId } = req.params;
    if (!UUID_REGEX.test(userId)) {
      await transaction.rollback();
      return res.status(400).json({ message: 'Invalid user ID format.' });
    }

    const user = await User.findByPk(userId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    if (!user) {
      await transaction.rollback();
      return res.status(404).json({ message: 'User not found.' });
    }

    if (user.isSuspended) {
      await transaction.rollback();
      return res.status(409).json({ message: 'Cannot grant internal seller access to a suspended account.' });
    }

    if (user.emailStatus !== 'VERIFIED') {
      await transaction.rollback();
      return res.status(409).json({ message: 'Account email must be verified before approving internal seller access.' });
    }

    if (user.role !== 'ADMIN') {
      user.role = 'SELLER';
    }
    user.isApprovedSeller = true;
    user.sellerApprovedAt = new Date();
    user.sellerApprovedBy = req.user.id;

    await user.save({ transaction });
    await transaction.commit();

    return res.status(200).json({
      message: `Internal seller access approved for ${user.email}.`,
      user: sanitizeUserSummary(user),
    });
  } catch (error) {
    await transaction.rollback();
    console.error('Approve Internal Seller Error:', error);
    return res.status(500).json({ message: 'Failed to approve internal seller access.' });
  }
};

// 5. Revoke internal seller privileges without deleting or suspending the account
exports.revokeInternalSeller = async (req, res) => {
  const transaction = await sequelize.transaction();
  try {
    const { userId } = req.params;
    if (!UUID_REGEX.test(userId)) {
      await transaction.rollback();
      return res.status(400).json({ message: 'Invalid user ID format.' });
    }

    const user = await User.findByPk(userId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    if (!user) {
      await transaction.rollback();
      return res.status(404).json({ message: 'User not found.' });
    }

    user.isApprovedSeller = false;
    user.sellerApprovedAt = null;
    user.sellerApprovedBy = null;

    await user.save({ transaction });
    await transaction.commit();

    return res.status(200).json({
      message: `Internal seller access revoked for ${user.email}.`,
      user: sanitizeUserSummary(user),
    });
  } catch (error) {
    await transaction.rollback();
    console.error('Revoke Internal Seller Error:', error);
    return res.status(500).json({ message: 'Failed to revoke internal seller access.' });
  }
};
