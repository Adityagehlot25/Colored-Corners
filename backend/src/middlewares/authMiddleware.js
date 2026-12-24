const User = require('../models/User');
const {
  extractBearerToken,
  verifyAuthToken,
  isSessionVersionValid,
  isDatabaseUnavailableError,
} = require('../utils/jwt');

/**
 * Middleware to protect routes.
 * Separates credential/token failures (401) from suspended accounts (403),
 * temporary database outages (503), and unexpected server errors (500).
 */
exports.protect = async (req, res, next) => {
  const bearer = extractBearerToken(req.headers?.authorization);
  if (!bearer.present) {
    return res.status(401).json({ message: 'Not authorized to access this route. Please log in.' });
  }
  if (!bearer.validFormat) {
    return res.status(401).json({ message: 'Invalid or expired token.' });
  }

  const verification = verifyAuthToken(bearer.token);
  if (!verification.ok) {
    if (verification.kind === 'invalid_token') {
      return res.status(401).json({ message: verification.message });
    }
    console.error('Auth Verification Error: unexpected authentication configuration or runtime failure.');
    return res.status(500).json({ message: 'Internal server error.' });
  }

  let currentUser;
  try {
    currentUser = await User.findByPk(verification.decoded.id);
  } catch (dbError) {
    const unavailable = isDatabaseUnavailableError(dbError);
    console.error('Auth User Lookup Error:', dbError?.name || 'Error');
    return res.status(unavailable ? 503 : 500).json({
      message: unavailable
        ? 'Authentication service is temporarily unavailable. Please try again.'
        : 'Internal server error.',
    });
  }

  if (!currentUser) {
    return res.status(401).json({ message: 'The user belonging to this token no longer exists.' });
  }

  const versionCheck = isSessionVersionValid(
    verification.tokenSessionVersion,
    currentUser.sessionVersion
  );
  if (versionCheck.invalidDbState) {
    console.error('Auth Session State Error: invalid user sessionVersion in database.');
    return res.status(500).json({ message: 'Internal server error.' });
  }
  if (!versionCheck.valid) {
    return res.status(401).json({ message: 'Your session is no longer valid. Please sign in again.' });
  }

  if (currentUser.isSuspended) {
    return res.status(403).json({ message: 'Your account has been suspended by an Administrator.' });
  }

  req.user = currentUser;
  req.auth = {
    userId: currentUser.id,
    sessionVersion: currentUser.sessionVersion,
    tokenSessionVersion: verification.tokenSessionVersion,
  };
  return next();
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
