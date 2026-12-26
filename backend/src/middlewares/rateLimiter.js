const { rateLimit, ipKeyGenerator } = require('express-rate-limit');

// 1. Auth Limiter: Prevents Brute Force and Credential Stuffing
exports.authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10, // Limit each IP to 10 requests per window
  message: { message: 'Too many authentication attempts from this IP. Please try again after 15 minutes.' },
  standardHeaders: true, // Return rate limit info in the `RateLimit-*` headers
  legacyHeaders: false, // Disable the `X-RateLimit-*` headers
});

// 2. Checkout Limiter: Prevents DDoS and "Card Testing" Fraud
exports.checkoutLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 20, // Limit each IP to 20 checkout attempts per hour
  message: { message: 'Too many checkout attempts from this IP. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// 3. Global API Limiter: Prevents scraping and general DDoS
exports.globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: process.env.NODE_ENV === 'production' ? 300 : 5000, // Dev-friendly limit (5000) prevents local testing lockouts
  message: { message: 'Too many requests from this IP. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// 4. Media Upload Limiter: Protects server memory, sharp decoder, and Cloudinary free-tier quota
exports.createMediaUploadLimiter = ({ windowMs = 15 * 60 * 1000, max } = {}) => {
  const envMax = Number(process.env.MEDIA_UPLOAD_RATE_LIMIT_MAX);
  const resolvedMax =
    max !== undefined
      ? max
      : Number.isInteger(envMax) && envMax > 0
        ? envMax
        : process.env.NODE_ENV === 'production'
          ? 60
          : 120;

  return rateLimit({
    windowMs,
    max: resolvedMax,
    keyGenerator: (req) => (req.user?.id ? `user:${req.user.id}` : ipKeyGenerator(req.ip)),
    message: { message: 'Too many image upload requests. Please wait before uploading again.' },
    standardHeaders: true,
    legacyHeaders: false,
  });
};

exports.mediaUploadLimiter = exports.createMediaUploadLimiter();

// 5. Password Change Limiters: Throttle by BOTH authenticated account and client IP
exports.createChangePasswordLimiters = ({
  windowMs = 15 * 60 * 1000,
  accountMax,
  ipMax,
} = {}) => {
  const envAccountMax = Number(process.env.CHANGE_PASSWORD_ACCOUNT_RATE_LIMIT_MAX);
  const envIpMax = Number(process.env.CHANGE_PASSWORD_IP_RATE_LIMIT_MAX);

  const resolvedAccountMax =
    accountMax !== undefined
      ? accountMax
      : Number.isInteger(envAccountMax) && envAccountMax > 0
        ? envAccountMax
        : 10;

  const resolvedIpMax =
    ipMax !== undefined
      ? ipMax
      : Number.isInteger(envIpMax) && envIpMax > 0
        ? envIpMax
        : 20;

  const accountLimiter = rateLimit({
    windowMs,
    max: resolvedAccountMax,
    keyGenerator: (req) =>
      req.user?.id ? `pwd-user:${req.user.id}` : `pwd-ip:${ipKeyGenerator(req.ip)}`,
    message: {
      message: 'Too many password change attempts for this account. Please try again after 15 minutes.',
    },
    standardHeaders: true,
    legacyHeaders: false,
  });

  const ipLimiter = rateLimit({
    windowMs,
    max: resolvedIpMax,
    keyGenerator: (req) => `pwd-ip:${ipKeyGenerator(req.ip)}`,
    message: {
      message: 'Too many password change attempts from this network. Please try again after 15 minutes.',
    },
    standardHeaders: true,
    legacyHeaders: false,
  });

  return { accountLimiter, ipLimiter };
};

const defaultChangePasswordLimiters = exports.createChangePasswordLimiters();
exports.changePasswordAccountLimiter = defaultChangePasswordLimiters.accountLimiter;
exports.changePasswordIpLimiter = defaultChangePasswordLimiters.ipLimiter;

// 6. Staff External Refund Check Limiter: Bounds read-only Razorpay GET lookups per staff account
exports.createRefundCheckLimiter = ({ windowMs = 15 * 60 * 1000, max } = {}) => {
  const envMax = Number(process.env.REFUND_CHECK_RATE_LIMIT_MAX);
  const resolvedMax =
    max !== undefined
      ? max
      : Number.isInteger(envMax) && envMax > 0
        ? envMax
        : process.env.NODE_ENV === 'production'
          ? 20
          : 60;

  return rateLimit({
    windowMs,
    max: resolvedMax,
    keyGenerator: (req) =>
      req.user?.id ? `refund-chk:${req.user.id}` : `refund-chk-ip:${ipKeyGenerator(req.ip)}`,
    message: {
      message: 'Too many refund status checks requested. Please wait a few minutes before retrying.',
    },
    standardHeaders: true,
    legacyHeaders: false,
  });
};

exports.refundCheckLimiter = exports.createRefundCheckLimiter();