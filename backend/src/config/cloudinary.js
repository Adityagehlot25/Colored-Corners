const { v2: cloudinary } = require('cloudinary');
const {
  MAX_UPLOAD_FILE_BYTES,
  MAX_DECODED_PIXELS,
  MAX_INPUT_EDGE_PX,
  MAX_RETAINED_EDGE_PX,
  ABANDONED_IMAGE_TTL_HOURS,
  STALE_UPLOADING_TTL_MINUTES,
  UNCERTAIN_RECONCILE_GRACE_MINUTES,
  MAX_DELETE_ATTEMPTS,
  MAX_UNATTACHED_IMAGES_PER_SELLER,
  DAILY_UPLOAD_COUNT_LIMIT,
  DAILY_UPLOAD_BYTE_BUDGET,
  MAX_CONCURRENT_UPLOADS,
  MAX_UPLOAD_QUEUE,
  UPLOAD_QUEUE_TIMEOUT_MS,
  CLOUDINARY_UPLOAD_TIMEOUT_MS,
  CLOUDINARY_DESTROY_TIMEOUT_MS,
  CLOUDINARY_LOOKUP_TIMEOUT_MS,
} = require('../constants/mediaConstants');

function parsePositiveIntEnv(envName, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = process.env[envName];
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return fallback;
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    return fallback;
  }
  return parsed;
}

function sanitizeNamespaceSegment(raw, fallback) {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(trimmed)) {
    return fallback;
  }
  return trimmed;
}

function getEnvNamespace() {
  const defaultEnv =
    process.env.NODE_ENV === 'production'
      ? 'prod'
      : process.env.NODE_ENV === 'test'
        ? 'test'
        : 'dev';
  return sanitizeNamespaceSegment(process.env.CLOUDINARY_ENV_NAMESPACE, defaultEnv);
}

function getFolderRoot() {
  return sanitizeNamespaceSegment(process.env.CLOUDINARY_FOLDER_ROOT, 'coloured-corners');
}

function getProductImageNamespacePrefix() {
  return `${getFolderRoot()}/${getEnvNamespace()}/products/`;
}

function buildProductImagePublicId(imageId) {
  if (typeof imageId !== 'string' || !imageId.trim()) {
    throw new Error('imageId is required to build a Cloudinary public_id.');
  }
  return `${getProductImageNamespacePrefix()}${imageId.trim()}`;
}

function isManagedPublicId(publicId) {
  if (typeof publicId !== 'string') return false;
  const prefix = getProductImageNamespacePrefix();
  if (!publicId.startsWith(prefix)) return false;
  const suffix = publicId.slice(prefix.length);
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:-[a-z0-9]+)?$/i.test(suffix);
}

function getCloudinaryCredentials() {
  const cloudName = typeof process.env.CLOUDINARY_CLOUD_NAME === 'string'
    ? process.env.CLOUDINARY_CLOUD_NAME.trim()
    : '';
  const apiKey = typeof process.env.CLOUDINARY_API_KEY === 'string'
    ? process.env.CLOUDINARY_API_KEY.trim()
    : '';
  const apiSecret = typeof process.env.CLOUDINARY_API_SECRET === 'string'
    ? process.env.CLOUDINARY_API_SECRET.trim()
    : '';

  return { cloudName, apiKey, apiSecret };
}

function validateCloudinaryConfig() {
  const { cloudName, apiKey, apiSecret } = getCloudinaryCredentials();
  const missing = [];
  if (!cloudName) missing.push('CLOUDINARY_CLOUD_NAME');
  if (!apiKey) missing.push('CLOUDINARY_API_KEY');
  if (!apiSecret) missing.push('CLOUDINARY_API_SECRET');

  if (missing.length > 0) {
    return {
      configured: false,
      reason: `Missing Cloudinary environment variables: ${missing.join(', ')}.`,
      cloudName: cloudName || null,
    };
  }

  if (!/^[a-z0-9_-]{2,64}$/i.test(cloudName)) {
    return {
      configured: false,
      reason: 'Invalid CLOUDINARY_CLOUD_NAME format.',
      cloudName: null,
    };
  }

  return {
    configured: true,
    reason: null,
    cloudName,
  };
}

function isCloudinaryConfigured() {
  return validateCloudinaryConfig().configured;
}

function getConfiguredCloudinaryClient() {
  const status = validateCloudinaryConfig();
  if (!status.configured) {
    const err = new Error('Image storage service is currently unavailable.');
    err.status = 503;
    err.isAppError = true;
    throw err;
  }

  const { cloudName, apiKey, apiSecret } = getCloudinaryCredentials();
  cloudinary.config({
    cloud_name: cloudName,
    api_key: apiKey,
    api_secret: apiSecret,
    secure: true,
  });

  return cloudinary;
}

function getMediaLimits() {
  return {
    maxUploadBytes: parsePositiveIntEnv('MEDIA_MAX_UPLOAD_BYTES', MAX_UPLOAD_FILE_BYTES, {
      min: 1024,
      max: 10 * 1024 * 1024,
    }),
    maxDecodedPixels: parsePositiveIntEnv('MEDIA_MAX_DECODED_PIXELS', MAX_DECODED_PIXELS, {
      min: 10_000,
      max: 32_000_000,
    }),
    maxInputEdgePx: parsePositiveIntEnv('MEDIA_MAX_INPUT_EDGE', MAX_INPUT_EDGE_PX, {
      min: 100,
      max: 12_000,
    }),
    maxRetainedEdgePx: parsePositiveIntEnv('MEDIA_MAX_RETAINED_EDGE', MAX_RETAINED_EDGE_PX, {
      min: 200,
      max: 2400,
    }),
    abandonedTtlHours: parsePositiveIntEnv('MEDIA_ABANDONED_TTL_HOURS', ABANDONED_IMAGE_TTL_HOURS, {
      min: 1,
      max: 720,
    }),
    staleUploadingTtlMinutes: parsePositiveIntEnv('MEDIA_STALE_UPLOADING_TTL_MINUTES', STALE_UPLOADING_TTL_MINUTES, {
      min: 5,
      max: 1440,
    }),
    uncertainReconcileGraceMinutes: parsePositiveIntEnv(
      'MEDIA_UNCERTAIN_RECONCILE_MINUTES',
      UNCERTAIN_RECONCILE_GRACE_MINUTES,
      { min: 1, max: 60 }
    ),
    maxDeleteAttempts: parsePositiveIntEnv('MEDIA_MAX_DELETE_ATTEMPTS', MAX_DELETE_ATTEMPTS, {
      min: 1,
      max: 25,
    }),
    maxUnattachedPerSeller: parsePositiveIntEnv(
      'MEDIA_MAX_UNATTACHED_PER_SELLER',
      MAX_UNATTACHED_IMAGES_PER_SELLER,
      { min: 1, max: 100 }
    ),
    dailyUploadCountLimit: parsePositiveIntEnv('MEDIA_DAILY_UPLOAD_LIMIT', DAILY_UPLOAD_COUNT_LIMIT, {
      min: 1,
      max: 1000,
    }),
    dailyUploadByteBudget: parsePositiveIntEnv('MEDIA_DAILY_BYTE_BUDGET', DAILY_UPLOAD_BYTE_BUDGET, {
      min: 1024,
      max: 1024 * 1024 * 1024,
    }),
    maxConcurrentUploads: parsePositiveIntEnv('MEDIA_MAX_CONCURRENT_UPLOADS', MAX_CONCURRENT_UPLOADS, {
      min: 1,
      max: 8,
    }),
    maxUploadQueue: parsePositiveIntEnv('MEDIA_MAX_UPLOAD_QUEUE', MAX_UPLOAD_QUEUE, {
      min: 0,
      max: 16,
    }),
    uploadQueueTimeoutMs: parsePositiveIntEnv('MEDIA_UPLOAD_QUEUE_TIMEOUT_MS', UPLOAD_QUEUE_TIMEOUT_MS, {
      min: 50,
      max: 30_000,
    }),
    uploadTimeoutMs: parsePositiveIntEnv('CLOUDINARY_UPLOAD_TIMEOUT_MS', CLOUDINARY_UPLOAD_TIMEOUT_MS, {
      min: 200,
      max: 60_000,
    }),
    destroyTimeoutMs: parsePositiveIntEnv('CLOUDINARY_DESTROY_TIMEOUT_MS', CLOUDINARY_DESTROY_TIMEOUT_MS, {
      min: 200,
      max: 60_000,
    }),
    lookupTimeoutMs: parsePositiveIntEnv('CLOUDINARY_LOOKUP_TIMEOUT_MS', CLOUDINARY_LOOKUP_TIMEOUT_MS, {
      min: 200,
      max: 30_000,
    }),
  };
}

function sanitizeProviderError(err) {
  const { apiKey, apiSecret } = getCloudinaryCredentials();
  let raw = err && typeof err.message === 'string' ? err.message : String(err || 'Provider operation failed');

  if (apiSecret) {
    raw = raw.split(apiSecret).join('[REDACTED]');
  }
  if (apiKey) {
    raw = raw.split(apiKey).join('[REDACTED]');
  }
  raw = raw.replace(/api_secret=[^&\s]+/gi, 'api_secret=[REDACTED]');
  raw = raw.replace(/api_key=[^&\s]+/gi, 'api_key=[REDACTED]');
  raw = raw.replace(/signature=[^&\s]+/gi, 'signature=[REDACTED]');

  return raw.slice(0, 500);
}

module.exports = {
  getEnvNamespace,
  getFolderRoot,
  getProductImageNamespacePrefix,
  buildProductImagePublicId,
  isManagedPublicId,
  validateCloudinaryConfig,
  isCloudinaryConfigured,
  getConfiguredCloudinaryClient,
  getMediaLimits,
  sanitizeProviderError,
};
