const {
  getConfiguredCloudinaryClient,
  isCloudinaryConfigured,
  isManagedPublicId,
  getMediaLimits,
  sanitizeProviderError,
} = require('../config/cloudinary');
const { CLOUDINARY_ALLOWED_FORMATS } = require('../constants/mediaConstants');

class ProviderStorageError extends Error {
  constructor(status, message, { isTimeout = false, isUncertain = false, rawMessage = null } = {}) {
    super(message);
    this.status = status;
    this.isAppError = true;
    this.isTimeout = isTimeout;
    this.isUncertain = isUncertain;
    this.rawMessage = rawMessage || message;
  }
}

function isConfigured() {
  return isCloudinaryConfigured();
}

function assertConfigured() {
  getConfiguredCloudinaryClient();
}

function withTimeout(promise, timeoutMs, timeoutMessage, { onTimeout, signal } = {}) {
  let timer = null;
  let cleanupAbort = null;

  const racePromise = new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      if (typeof onTimeout === 'function') {
        onTimeout();
      }
      reject(
        new ProviderStorageError(504, timeoutMessage, {
          isTimeout: true,
          isUncertain: true,
        })
      );
    }, timeoutMs);

    if (signal && typeof signal.addEventListener === 'function') {
      const onAbort = () => {
        if (typeof onTimeout === 'function') {
          onTimeout();
        }
        reject(
          new ProviderStorageError(499, 'Cloud storage operation was cancelled by client.', {
            isTimeout: false,
            isUncertain: true,
          })
        );
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
      cleanupAbort = () => signal.removeEventListener('abort', onAbort);
    }

    promise.then(resolve, reject);
  });

  return racePromise.finally(() => {
    if (timer) clearTimeout(timer);
    if (cleanupAbort) cleanupAbort();
  });
}

function destroyUploadStream(stream) {
  if (!stream) return;
  try {
    const pipedReq = stream._readableState?.pipes;
    if (pipedReq && typeof pipedReq.destroy === 'function') {
      pipedReq.destroy(new Error('Upload aborted'));
    }
    if (typeof stream.destroy === 'function') {
      stream.destroy();
    }
  } catch {
    // Ignore teardown failures
  }
}

function classifyProviderUploadError(err) {
  if (err instanceof ProviderStorageError) {
    return err;
  }

  const sanitized = sanitizeProviderError(err);
  const httpCode = Number(err?.http_code || err?.statusCode || 0);
  const isTimeout =
    err?.name === 'TimeoutError' ||
    httpCode === 499 ||
    /timeout|etimedout|esockettimedout/i.test(sanitized);

  // Confirmed non-persisted rejections before asset storage (400/401/403/404/413/415)
  const isConfirmedPrePersistError =
    !isTimeout && [400, 401, 403, 404, 413, 415].includes(httpCode);

  return new ProviderStorageError(
    isTimeout ? 504 : 502,
    isTimeout
      ? 'Image upload to cloud storage timed out.'
      : 'Image upload failed due to a cloud storage provider error.',
    {
      isTimeout,
      isUncertain: !isConfirmedPrePersistError,
      rawMessage: sanitized,
    }
  );
}

async function uploadImageBuffer({ buffer, publicId, format, timeoutMs, signal } = {}) {
  const cloudinary = getConfiguredCloudinaryClient();
  const limits = getMediaLimits();
  const effectiveTimeout = timeoutMs || limits.uploadTimeoutMs;

  if (!isManagedPublicId(publicId)) {
    throw new ProviderStorageError(400, 'Invalid managed Cloudinary public identifier.');
  }

  if (signal?.aborted) {
    throw new ProviderStorageError(499, 'Image upload was cancelled before transmission.', {
      isUncertain: false,
    });
  }

  let uploadStream = null;
  const uploadPromise = new Promise((resolve, reject) => {
    uploadStream = cloudinary.uploader.upload_stream(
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

    uploadStream.on('error', (streamErr) => reject(streamErr));
    uploadStream.end(buffer);
  });

  let result;
  try {
    result = await withTimeout(
      uploadPromise,
      effectiveTimeout + 1000,
      'Image upload to cloud storage timed out.',
      {
        onTimeout: () => destroyUploadStream(uploadStream),
        signal,
      }
    );
  } catch (err) {
    throw classifyProviderUploadError(err);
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
      'Cloud storage returned unexpected or incomplete asset metadata.',
      { isUncertain: true }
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

async function lookupImageAsset({ publicId, timeoutMs } = {}) {
  const cloudinary = getConfiguredCloudinaryClient();
  const limits = getMediaLimits();
  const effectiveTimeout = timeoutMs || limits.lookupTimeoutMs;

  if (!isManagedPublicId(publicId)) {
    throw new ProviderStorageError(400, 'Refusing to inspect asset outside managed product namespace.');
  }

  try {
    const resource = await withTimeout(
      cloudinary.api.resource(publicId, {
        resource_type: 'image',
        type: 'upload',
      }),
      effectiveTimeout,
      'Cloud storage asset lookup timed out.'
    );

    return {
      exists: true,
      asset: {
        assetId: resource.asset_id,
        publicId: resource.public_id,
        secureUrl: resource.secure_url,
        version: resource.version !== undefined && resource.version !== null ? String(resource.version) : null,
        format: String(resource.format || '').toLowerCase(),
        width: resource.width,
        height: resource.height,
        bytes: resource.bytes,
      },
    };
  } catch (err) {
    const httpCode = Number(err?.error?.http_code || err?.http_code || 0);
    if (httpCode === 404) {
      return { exists: false };
    }
    if (err instanceof ProviderStorageError) {
      throw err;
    }
    const sanitized = sanitizeProviderError(err);
    const isTimeout = /timeout|etimedout/i.test(sanitized);
    throw new ProviderStorageError(
      isTimeout ? 504 : 502,
      isTimeout ? 'Cloud storage asset lookup timed out.' : 'Cloud storage asset lookup failed.',
      { isTimeout, isUncertain: true, rawMessage: sanitized }
    );
  }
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
      `Cloud storage deletion returned unexpected status: ${String(status || 'unknown')}.`,
      { isUncertain: true }
    );
  } catch (err) {
    if (err instanceof ProviderStorageError) {
      throw err;
    }
    const sanitized = sanitizeProviderError(err);
    const isTimeout = /timeout|etimedout/i.test(sanitized);
    throw new ProviderStorageError(
      isTimeout ? 504 : 502,
      isTimeout ? 'Cloud storage asset deletion timed out.' : 'Cloud storage asset deletion failed.',
      { isTimeout, isUncertain: true, rawMessage: sanitized }
    );
  }
}

module.exports = {
  ProviderStorageError,
  isConfigured,
  assertConfigured,
  uploadImageBuffer,
  lookupImageAsset,
  destroyImageAsset,
};
