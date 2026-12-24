const jwt = require('jsonwebtoken');

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const TOKEN_ERROR_NAMES = new Set([
  'JsonWebTokenError',
  'TokenExpiredError',
  'NotBeforeError',
]);

const DB_UNAVAILABLE_ERROR_NAMES = new Set([
  'SequelizeConnectionError',
  'SequelizeConnectionRefusedError',
  'SequelizeHostNotFoundError',
  'SequelizeHostNotReachableError',
  'SequelizeInvalidConnectionError',
  'SequelizeConnectionTimedOutError',
  'SequelizeConnectionAcquireTimeoutError',
  'SequelizeTimeoutError',
]);

const TRANSIENT_PG_CODES = new Set([
  '57P01', // admin_shutdown
  '57P02', // crash_shutdown
  '57P03', // cannot_connect_now
  '08000', // connection_exception
  '08001', // sqlclient_unable_to_establish_sqlconnection
  '08003', // connection_does_not_exist
  '08004', // sqlserver_rejected_establishment_of_sqlconnection
  '08006', // connection_failure
  '08007', // transaction_resolution_unknown
  '08P01', // protocol_violation
  '53300', // too_many_connections
  '40001', // serialization_failure
  '40P01', // deadlock_detected
]);

const TRANSIENT_NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENOTFOUND',
  'EPIPE',
]);

function isValidNonNegativeSafeInt(value) {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    Number.isSafeInteger(value) &&
    value >= 0
  );
}

function getValidatedSessionVersionForSigning(user) {
  const raw = user?.sessionVersion;
  if (raw === undefined) {
    return 0;
  }
  if (!isValidNonNegativeSafeInt(raw)) {
    throw new Error('Invalid user sessionVersion when signing JWT.');
  }
  return raw;
}

const generateToken = (user) => {
  const secret = process.env.JWT_SECRET;
  if (typeof secret !== 'string' || secret.length === 0) {
    throw new Error('JWT signing secret is not configured.');
  }

  // Encode only safe, internal identifiers, authorization hints, and session version (DB remains authoritative)
  const payload = {
    id: user.id,
    role: user.role,
    emailStatus: user.emailStatus,
    isApprovedSeller: Boolean(user.isApprovedSeller),
    sv: getValidatedSessionVersionForSigning(user),
  };

  return jwt.sign(payload, secret, {
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
  });
};

function extractBearerToken(authHeader) {
  if (authHeader === undefined) {
    return { present: false, validFormat: false, token: null };
  }
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    return { present: true, validFormat: false, token: null };
  }
  const token = authHeader.slice(7).trim();
  if (!token || /\s/.test(token)) {
    return { present: true, validFormat: false, token: null };
  }
  return { present: true, validFormat: true, token };
}

/**
 * Verifies a JWT strictly and extracts `{ id, tokenSessionVersion }`:
 * - Only an absent `sv` claim maps to `null` (legacy token, permitted only when DB sessionVersion === 0).
 * - Explicit `sv: null`, non-integer, negative, string, boolean, float, or non-finite values are rejected.
 * - Missing JWT_SECRET and non-JWT runtime failures are surfaced as server errors (never 401).
 */
function verifyAuthToken(token) {
  const secret = process.env.JWT_SECRET;
  if (typeof secret !== 'string' || secret.length === 0) {
    return { ok: false, kind: 'server_error', message: 'Internal server error.' };
  }

  let decoded;
  try {
    decoded = jwt.verify(token, secret);
  } catch (error) {
    if (error && TOKEN_ERROR_NAMES.has(error.name)) {
      return { ok: false, kind: 'invalid_token', message: 'Invalid or expired token.' };
    }
    return { ok: false, kind: 'server_error', message: 'Internal server error.' };
  }

  if (
    !decoded ||
    typeof decoded !== 'object' ||
    Array.isArray(decoded) ||
    typeof decoded.id !== 'string' ||
    !UUID_REGEX.test(decoded.id)
  ) {
    return { ok: false, kind: 'invalid_token', message: 'Invalid or expired token.' };
  }

  const hasSvClaim =
    Object.prototype.hasOwnProperty.call(decoded, 'sv') && decoded.sv !== undefined;
  let tokenSessionVersion = null;
  if (hasSvClaim) {
    if (!isValidNonNegativeSafeInt(decoded.sv)) {
      return { ok: false, kind: 'invalid_token', message: 'Invalid or expired token.' };
    }
    tokenSessionVersion = decoded.sv;
  }

  return {
    ok: true,
    decoded,
    tokenSessionVersion,
  };
}

function isSessionVersionValid(tokenSessionVersion, dbSessionVersion) {
  if (!isValidNonNegativeSafeInt(dbSessionVersion)) {
    return { valid: false, invalidDbState: true };
  }
  if (tokenSessionVersion === null) {
    return { valid: dbSessionVersion === 0, invalidDbState: false };
  }
  if (!isValidNonNegativeSafeInt(tokenSessionVersion)) {
    return { valid: false, invalidDbState: false };
  }
  return { valid: tokenSessionVersion === dbSessionVersion, invalidDbState: false };
}

function isDatabaseUnavailableError(error) {
  if (!error || typeof error !== 'object') return false;
  if (DB_UNAVAILABLE_ERROR_NAMES.has(error.name)) {
    return true;
  }

  const candidateCodes = [
    error.code,
    error.parent?.code,
    error.original?.code,
    error.parent?.errno,
    error.original?.errno,
  ];
  for (const code of candidateCodes) {
    if (typeof code === 'string') {
      if (TRANSIENT_PG_CODES.has(code) || TRANSIENT_NETWORK_CODES.has(code)) {
        return true;
      }
    }
  }

  return false;
}

module.exports = {
  generateToken,
  extractBearerToken,
  verifyAuthToken,
  isSessionVersionValid,
  isDatabaseUnavailableError,
  isValidNonNegativeSafeInt,
};
