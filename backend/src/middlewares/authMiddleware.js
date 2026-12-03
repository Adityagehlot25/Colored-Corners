const jwt = require('jsonwebtoken');
const User = require('../models/User');

/**
 * Middleware to protect routes.
 * Checks for a valid JWT in the Authorization header and re-fetches the user from PostgreSQL.
 */
exports.protect = async (req, res, next) => {
  try {
    let token;

    if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
      token = req.headers.authorization.split(' ')[1];
    }

    if (!token) {
      return res.status(401).json({ message: 'Not authorized to access this route. Please log in.' });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    const currentUser = await User.findByPk(decoded.id);
    if (!currentUser) {
      return res.status(401).json({ message: 'The user belonging to this token no longer exists.' });
    }

    if (currentUser.isSuspended) {
      return res.status(403).json({ message: 'Your account has been suspended by an Administrator.' });
    }

    req.user = currentUser;
    return next();
  } catch (error) {
    console.error('Auth Middleware Error:', error.message);
    return res.status(401).json({ message: 'Invalid or expired token.' });
  }
};

/**
 * Middleware for Role-Based Access Control (RBAC).
 * Must be used AFTER the `protect` middleware.
 */
exports.authorizeRoles = (...allowedRoles) => {
  return (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        message: `Role (${req.user ? req.user.role : 'UNKNOWN'}) is not authorized to perform this action.`,
      });
    }
    return next();
  };
};

/**
 * Middleware enforcing internal-only seller access.
 * - Requires authenticated, non-suspended, email-verified user (enforced by `protect` + check below).
 * - Permits ADMIN users within their authorized scope.
 * - Permits SELLER users ONLY if `isApprovedSeller === true`.
 * - Rejects unapproved legacy self-registered SELLER accounts and CUSTOMER accounts.
 */
exports.requireInternalSeller = (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({ message: 'Not authorized to access this route. Please log in.' });
  }

  if (req.user.emailStatus !== 'VERIFIED') {
    return res.status(403).json({
      message: 'Please verify your email address before accessing seller management.',
    });
  }

  if (req.user.role === 'ADMIN') {
    return next();
  }

  if (req.user.role === 'SELLER' && req.user.isApprovedSeller === true) {
    return next();
  }

  return res.status(403).json({
    message: 'Internal seller approval is required to access seller operations.',
  });
};
