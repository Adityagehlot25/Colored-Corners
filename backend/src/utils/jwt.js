const jwt = require('jsonwebtoken');

const generateToken = (user) => {
  // Encode only safe, internal identifiers and authorization hints (DB remains authoritative)
  const payload = {
    id: user.id,
    role: user.role,
    emailStatus: user.emailStatus,
    isApprovedSeller: Boolean(user.isApprovedSeller),
  };

  return jwt.sign(payload, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
  });
};

module.exports = { generateToken };
