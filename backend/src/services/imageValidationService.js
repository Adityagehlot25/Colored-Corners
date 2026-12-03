const path = require('path');
const sharp = require('sharp');
const {
  ALLOWED_IMAGE_MIME_TYPES,
  ALLOWED_IMAGE_FORMATS,
} = require('../constants/mediaConstants');
const { getMediaLimits } = require('../config/cloudinary');

const MIME_TO_FORMAT = Object.freeze({
  'image/jpeg': 'jpeg',
  'image/png': 'png',
  'image/webp': 'webp',
});

const EXT_TO_FORMAT = Object.freeze({
  '.jpg': 'jpeg',
  '.jpeg': 'jpeg',
  '.png': 'png',
  '.webp': 'webp',
});

class ImageValidationError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.isAppError = true;
  }
}

function detectImageFormatByMagicBytes(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) {
    return null;
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'png';
  }

  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp';
  }

  // Explicit dangerous / unsupported signatures for clear diagnostics
  if (buffer.subarray(0, 4).toString('ascii') === '%PDF') {
    return 'pdf';
  }
  if (buffer.subarray(0, 6).toString('ascii') === 'GIF87a' || buffer.subarray(0, 6).toString('ascii') === 'GIF89a') {
    return 'gif';
  }
  if (buffer.subarray(0, 2).toString('ascii') === 'MZ' || (buffer[0] === 0x7f && buffer.subarray(1, 4).toString('ascii') === 'ELF')) {
    return 'executable';
  }
  if (buffer.subarray(4, 8).toString('ascii') === 'ftyp') {
    return 'video';
  }

  const headText = buffer.subarray(0, Math.min(256, buffer.length)).toString('utf8').trimStart().toLowerCase();
  if (headText.startsWith('<svg') || (headText.startsWith('<?xml') && headText.includes('<svg'))) {
    return 'svg';
  }
  if (headText.startsWith('<!doctype html') || headText.startsWith('<html') || headText.startsWith('<script')) {
    return 'html';
  }

  return null;
}

async function validateAndNormalizeProductImage({ buffer, mimetype, originalname } = {}) {
  const limits = getMediaLimits();

  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new ImageValidationError(400, 'Uploaded image file is empty.');
  }

  if (buffer.length > limits.maxUploadBytes) {
    throw new ImageValidationError(
      413,
      `Image file exceeds the maximum allowed size of ${Math.round(limits.maxUploadBytes / (1024 * 1024))} MiB.`
    );
  }

  const normalizedMime = typeof mimetype === 'string' ? mimetype.trim().toLowerCase() : '';
  if (!ALLOWED_IMAGE_MIME_TYPES.includes(normalizedMime)) {
    throw new ImageValidationError(
      415,
      'Unsupported image MIME type. Accepted formats are JPEG, PNG, and WebP.'
    );
  }

  const magicFormat = detectImageFormatByMagicBytes(buffer);
  if (!magicFormat || !ALLOWED_IMAGE_FORMATS.includes(magicFormat)) {
    throw new ImageValidationError(
      415,
      'Unsupported or invalid image file signature. Only valid JPEG, PNG, and WebP images are accepted.'
    );
  }

  const mimeFormat = MIME_TO_FORMAT[normalizedMime];
  if (mimeFormat !== magicFormat) {
    throw new ImageValidationError(
      400,
      'Declared MIME type does not match the actual image file content.'
    );
  }

  if (typeof originalname === 'string' && originalname.trim()) {
    const ext = path.extname(originalname.trim()).toLowerCase();
    if (ext) {
      const extFormat = EXT_TO_FORMAT[ext];
      if (!extFormat || extFormat !== magicFormat) {
        throw new ImageValidationError(
          400,
          'Filename extension does not match the actual image format.'
        );
      }
    }
  }

  let metadata;
  try {
    metadata = await sharp(buffer, {
      limitInputPixels: limits.maxDecodedPixels,
      failOn: 'error',
    }).metadata();
  } catch (err) {
    const msg = String(err?.message || '').toLowerCase();
    if (msg.includes('pixel limit') || msg.includes('exceeds image size')) {
      throw new ImageValidationError(
        400,
        `Image dimensions exceed the maximum allowed ${Math.round(limits.maxDecodedPixels / 1_000_000)} megapixel limit.`
      );
    }
    throw new ImageValidationError(400, 'Invalid, corrupt, or unreadable image file.');
  }

  if (!metadata || !ALLOWED_IMAGE_FORMATS.includes(metadata.format) || metadata.format !== magicFormat) {
    throw new ImageValidationError(415, 'Decoded image format is unsupported or does not match file signature.');
  }

  if (metadata.pages && metadata.pages > 1) {
    throw new ImageValidationError(400, 'Animated images are not supported. Upload a single-frame photograph.');
  }

  const { width, height } = metadata;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new ImageValidationError(400, 'Image dimensions are invalid.');
  }

  if (width > limits.maxInputEdgePx || height > limits.maxInputEdgePx) {
    throw new ImageValidationError(
      400,
      `Image width and height must not exceed ${limits.maxInputEdgePx}px.`
    );
  }

  if (width * height > limits.maxDecodedPixels) {
    throw new ImageValidationError(
      400,
      `Image pixel count exceeds the maximum allowed ${Math.round(limits.maxDecodedPixels / 1_000_000)} megapixels.`
    );
  }

  let outputBuffer;
  let outputInfo;
  try {
    // `.rotate()` applies EXIF orientation to pixel data; re-encoding without keepMetadata strips EXIF/GPS/XMP.
    let pipeline = sharp(buffer, {
      limitInputPixels: limits.maxDecodedPixels,
      failOn: 'error',
    })
      .rotate()
      .resize({
        width: limits.maxRetainedEdgePx,
        height: limits.maxRetainedEdgePx,
        fit: 'inside',
        withoutEnlargement: true,
      });

    if (magicFormat === 'jpeg') {
      pipeline = pipeline.jpeg({ quality: 88, mozjpeg: false });
    } else if (magicFormat === 'png') {
      pipeline = pipeline.png({ compressionLevel: 9 });
    } else {
      pipeline = pipeline.webp({ quality: 88 });
    }

    const result = await pipeline.toBuffer({ resolveWithObject: true });
    outputBuffer = result.data;
    outputInfo = result.info;
  } catch (err) {
    const msg = String(err?.message || '').toLowerCase();
    if (msg.includes('pixel limit') || msg.includes('exceeds image size')) {
      throw new ImageValidationError(
        400,
        `Image dimensions exceed the maximum allowed ${Math.round(limits.maxDecodedPixels / 1_000_000)} megapixel limit.`
      );
    }
    throw new ImageValidationError(400, 'Image file is corrupt, truncated, or could not be decoded safely.');
  }

  if (!Buffer.isBuffer(outputBuffer) || outputBuffer.length === 0) {
    throw new ImageValidationError(400, 'Processed image output was empty.');
  }

  if (outputBuffer.length > limits.maxUploadBytes) {
    throw new ImageValidationError(413, 'Processed image exceeds the maximum permitted byte size.');
  }

  let verifiedMeta;
  try {
    verifiedMeta = await sharp(outputBuffer, {
      limitInputPixels: limits.maxDecodedPixels,
      failOn: 'error',
    }).metadata();
  } catch {
    throw new ImageValidationError(400, 'Processed image failed post-normalization verification.');
  }

  if (
    !verifiedMeta ||
    verifiedMeta.format !== magicFormat ||
    !verifiedMeta.width ||
    !verifiedMeta.height ||
    verifiedMeta.width > limits.maxRetainedEdgePx ||
    verifiedMeta.height > limits.maxRetainedEdgePx
  ) {
    throw new ImageValidationError(400, 'Processed image failed dimension or format verification.');
  }

  return {
    buffer: outputBuffer,
    format: magicFormat,
    width: outputInfo.width || verifiedMeta.width,
    height: outputInfo.height || verifiedMeta.height,
    bytes: outputBuffer.length,
    originalWidth: width,
    originalHeight: height,
    exifStripped: !verifiedMeta.exif,
  };
}

module.exports = {
  ImageValidationError,
  detectImageFormatByMagicBytes,
  validateAndNormalizeProductImage,
};
