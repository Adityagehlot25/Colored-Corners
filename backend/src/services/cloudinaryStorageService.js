const {
  getConfiguredCloudinaryClient,
  isCloudinaryConfigured,
  isManagedPublicId,
  getMediaLimits,
  sanitizeProviderError,
} = require('../config/cloudinary');
const { CLOUDINARY_ALLOWED_FORMATS } = require('../constants/mediaConstants');

class ProviderStorageError extends Error {
  constructor(status, message, { isTimeout = false, rawMessage = null } = {}) {
    super(message);
    this.status = status;
    this.isAppError = true;
    this.isTimeout = isTimeout;
    this.rawMessage = rawMessage || message;
  }
}

function isConfigured() {
  return isCloudinaryConfigured();
}

function assertConfigured() {
  getConfiguredCloudinaryClient();
}

function withTimeout(promise, timeoutMs, timeoutMessage) {
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new ProviderStorageError(504, timeoutMessage, { isTimeout: true });
      reject(err);
    }, timeoutMs);
  });

  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function uploadImageBuffer({ buffer, publicId, format, timeoutMs } = {}) {
  const cloudinary = getConfiguredCloudinaryClient();
  const limits = getMediaLimits();
  const effectiveTimeout = timeoutMs || limits.uploadTimeoutMs;

  if (!isManagedPublicId(publicId)) {
    throw new ProviderStorageError(400, 'Invalid managed Cloudinary public identifier.');
  }

  const uploadPromise = new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        public_id: publicId,
        resource_type: 'image',
        type: 'upload',
        overwrite: false,
        unique_filename: false,
        use_filename: false,
        format,
        timeout: effectiveTimeout,
      },
      (err, result) => {
        if (err) {
          return reject(err);
        }
        return resolve(result);
      }
    );

    stream.on('error', (streamErr) => reject(streamErr));
    stream.end(buffer);
  });

  let result;
  try {
    result = await withTimeout(
      uploadPromise,
      effectiveTimeout + 1000,
      'Image upload to cloud storage timed out.'
    );
  } catch (err) {
    if (err instanceof ProviderStorageError) {
      throw err;
    }
    const sanitized = sanitizeProviderError(err);
    const isTimeout =
      err?.name === 'TimeoutError' ||
      err?.http_code === 499 ||
      /timeout/i.test(sanitized);
    throw new ProviderStorageError(
      isTimeout ? 504 : 502,
      isTimeout
        ? 'Image upload to cloud storage timed out.'
        : 'Image upload failed due to a cloud storage provider error.',
      { isTimeout, rawMessage: sanitized }
    );
  }

  if (
    !result ||
    typeof result.asset_id !== 'string' ||
    !result.asset_id ||
    typeof result.public_id !== 'string' ||
    result.public_id !== publicId ||
    typeof result.secure_url !== 'string' ||
    !result.secure_url.startsWith('https://') ||
    !CLOUDINARY_ALLOWED_FORMATS.includes(String(result.format || '').toLowerCase()) ||
    !Number.isInteger(result.width) ||
    result.width <= 0 ||
    !Number.isInteger(result.height) ||
    result.height <= 0
  ) {
    throw new ProviderStorageError(
      502,
      'Cloud storage returned unexpected or incomplete asset metadata.'
    );
  }

  return {
    assetId: result.asset_id,
    publicId: result.public_id,
    secureUrl: result.secure_url,
    version: result.version !== undefined && result.version !== null ? String(result.version) : null,
    format: String(result.format).toLowerCase(),
    width: result.width,
    height: result.height,
    bytes: Number.isInteger(result.bytes) ? result.bytes : buffer.length,
  };
}

async function destroyImageAsset({ publicId, timeoutMs } = {}) {
  const cloudinary = getConfiguredCloudinaryClient();
  const limits = getMediaLimits();
  const effectiveTimeout = timeoutMs || limits.destroyTimeoutMs;

  if (!isManagedPublicId(publicId)) {
    throw new ProviderStorageError(400, 'Refusing to delete asset outside managed product namespace.');
  }

  try {
    const res = await withTimeout(
      cloudinary.uploader.destroy(publicId, {
        resource_type: 'image',
        type: 'upload',
        invalidate: true,
        timeout: effectiveTimeout,
      }),
      effectiveTimeout + 1000,
      'Cloud storage asset deletion timed out.'
    );

    const status = res?.result;
    if (status === 'ok' || status === 'not found') {
      return {
        deleted: status === 'ok',
        notFound: status === 'not found',
        result: status,
      };
    }

    throw new ProviderStorageError(
      502,
      `Cloud storage deletion returned unexpected status: ${String(status || 'unknown')}.`
    );
  } catch (err) {
    if (err instanceof ProviderStorageError) {
      throw err;
    }
    const sanitized = sanitizeProviderError(err);
    const isTimeout = /timeout/i.test(sanitized);
    throw new ProviderStorageError(
      isTimeout ? 504 : 502,
      isTimeout ? 'Cloud storage asset deletion timed out.' : 'Cloud storage asset deletion failed.',
      { isTimeout, rawMessage: sanitized }
    );
  }
}

module.exports = {
  ProviderStorageError,
  isConfigured,
  assertConfigured,
  uploadImageBuffer,
  destroyImageAsset,
};
