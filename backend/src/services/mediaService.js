const crypto = require('crypto');
const { Op } = require('sequelize');
const { sequelize, User, Product, ProductImage } = require('../models');
const { IMAGE_STATES } = require('../constants/mediaConstants');
const { MAX_IMAGE_URL_LENGTH } = require('../constants/productConstants');
const {
  buildProductImagePublicId,
  isManagedPublicId,
  getMediaLimits,
  sanitizeProviderError,
} = require('../config/cloudinary');
const { serializeProductImage } = require('../utils/mediaDelivery');
const { validateAndNormalizeProductImage } = require('./imageValidationService');
const defaultStorageService = require('./cloudinaryStorageService');

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class MediaServiceError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.isAppError = true;
  }
}

// Bounded in-process concurrency guard to prevent simultaneous sharp/buffer memory spikes
let activeUploadCount = 0;
const uploadWaitQueue = [];

async function withBoundedUploadConcurrency(fn) {
  const { maxConcurrentUploads, maxUploadQueue } = getMediaLimits();

  if (activeUploadCount >= maxConcurrentUploads) {
    if (uploadWaitQueue.length >= maxUploadQueue) {
      throw new MediaServiceError(
        429,
        'Image upload processor is busy. Please wait a moment and try again.'
      );
    }
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = uploadWaitQueue.findIndex((entry) => entry.resolve === resolve);
        if (idx !== -1) uploadWaitQueue.splice(idx, 1);
        reject(new MediaServiceError(503, 'Image upload queue timed out. Please retry.'));
      }, 15_000);

      uploadWaitQueue.push({
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject,
      });
    });
  }

  activeUploadCount += 1;
  try {
    return await fn();
  } finally {
    activeUploadCount = Math.max(0, activeUploadCount - 1);
    const next = uploadWaitQueue.shift();
    if (next) next.resolve();
  }
}

function isValidImageUuid(id) {
  return typeof id === 'string' && UUID_REGEX.test(id);
}

async function uploadProductImage({ sellerId, file, storageService = defaultStorageService }) {
  // 1. Fail fast if Cloudinary configuration is absent/invalid
  storageService.assertConfigured();

  // 2. Validate & normalize actual image content under bounded concurrency before DB/cloud calls
  const normalized = await withBoundedUploadConcurrency(() =>
    validateAndNormalizeProductImage(file)
  );

  const limits = getMediaLimits();
  const imageId = crypto.randomUUID();
  const publicId = buildProductImagePublicId(imageId);

  // 3. Serialize seller quota checks & persist durable UPLOADING intent before network upload
  const quotaTx = await sequelize.transaction();
  try {
    const sellerRow = await User.findByPk(sellerId, {
      transaction: quotaTx,
      lock: quotaTx.LOCK.UPDATE,
    });
    if (!sellerRow) {
      await quotaTx.rollback();
      throw new MediaServiceError(401, 'Authenticated user not found.');
    }

    const unattachedCount = await ProductImage.count({
      where: {
        uploadedBy: sellerId,
        state: { [Op.in]: [IMAGE_STATES.UPLOADING, IMAGE_STATES.READY] },
      },
      transaction: quotaTx,
    });

    if (unattachedCount >= limits.maxUnattachedPerSeller) {
      await quotaTx.rollback();
      throw new MediaServiceError(
        429,
        `You have reached the limit of ${limits.maxUnattachedPerSeller} unattached images. Attach or discard existing images before uploading more.`
      );
    }

    const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [dailyRows] = await sequelize.query(
      `SELECT COUNT(*)::int AS upload_count, COALESCE(SUM("bytes"), 0)::bigint AS total_bytes
       FROM "public"."product_images"
       WHERE "createdAt" >= :dayAgo;`,
      {
        replacements: { dayAgo },
        transaction: quotaTx,
      }
    );

    const dailyCount = Number(dailyRows[0]?.upload_count || 0);
    const dailyBytes = Number(dailyRows[0]?.total_bytes || 0);

    if (dailyCount >= limits.dailyUploadCountLimit) {
      await quotaTx.rollback();
      throw new MediaServiceError(
        429,
        'Daily image upload count budget reached. Please try again later.'
      );
    }

    if (dailyBytes + normalized.bytes > limits.dailyUploadByteBudget) {
      await quotaTx.rollback();
      throw new MediaServiceError(
        429,
        'Daily image upload bandwidth/storage budget reached. Please try again later.'
      );
    }

    await ProductImage.create(
      {
        id: imageId,
        uploadedBy: sellerId,
        productId: null,
        sortOrder: null,
        assetId: null,
        publicId,
        secureUrl: null,
        version: null,
        format: normalized.format,
        width: normalized.width,
        height: normalized.height,
        bytes: normalized.bytes,
        state: IMAGE_STATES.UPLOADING,
      },
      { transaction: quotaTx }
    );

    await quotaTx.commit();
  } catch (err) {
    if (!quotaTx.finished) {
      await quotaTx.rollback();
    }
    throw err;
  }

  // 4. Upload normalized image buffer to Cloudinary outside PostgreSQL locks
  let uploaded;
  try {
    uploaded = await storageService.uploadImageBuffer({
      buffer: normalized.buffer,
      publicId,
      format: normalized.format,
      timeoutMs: limits.uploadTimeoutMs,
    });
  } catch (uploadErr) {
    // Transition UPLOADING -> DELETE_PENDING so ambiguous/timed-out uploads remain reconcilable
    await ProductImage.update(
      {
        state: IMAGE_STATES.DELETE_PENDING,
        deleteRequestedAt: new Date(),
        lastDeleteError: sanitizeProviderError(uploadErr),
      },
      {
        where: { id: imageId, state: IMAGE_STATES.UPLOADING },
      }
    ).catch(() => {});

    if (uploadErr.isAppError) {
      throw uploadErr;
    }
    throw new MediaServiceError(502, 'Image upload failed due to a cloud storage provider error.');
  }

  if (uploaded.secureUrl.length > MAX_IMAGE_URL_LENGTH) {
    // Best-effort compensation if canonical URL exceeds Product.imgs VARCHAR(255) budget
    await storageService.destroyImageAsset({ publicId }).catch(() => {});
    await ProductImage.update(
      {
        state: IMAGE_STATES.DELETE_PENDING,
        deleteRequestedAt: new Date(),
        lastDeleteError: 'Canonical delivery URL exceeded maximum 255-character limit.',
      },
      { where: { id: imageId, state: IMAGE_STATES.UPLOADING } }
    ).catch(() => {});
    throw new MediaServiceError(
      502,
      'Generated image delivery URL exceeded the permitted URL length.'
    );
  }

  // 5. Persist authoritative provider metadata in PostgreSQL
  try {
    const [affectedCount, updatedRows] = await ProductImage.update(
      {
        assetId: uploaded.assetId,
        publicId: uploaded.publicId,
        secureUrl: uploaded.secureUrl,
        version: uploaded.version,
        format: uploaded.format,
        width: uploaded.width,
        height: uploaded.height,
        bytes: uploaded.bytes,
        state: IMAGE_STATES.READY,
      },
      {
        where: { id: imageId, state: IMAGE_STATES.UPLOADING },
        returning: true,
      }
    );

    if (affectedCount !== 1 || !updatedRows[0]) {
      throw new Error('Image record state changed unexpectedly during upload finalization.');
    }

    return serializeProductImage(updatedRows[0]);
  } catch (persistErr) {
    // Best-effort provider rollback + durable DELETE_PENDING fallback so no orphaned asset leaks
    let compensationFailed = false;
    try {
      await storageService.destroyImageAsset({ publicId: uploaded.publicId });
    } catch {
      compensationFailed = true;
    }

    await ProductImage.update(
      {
        assetId: uploaded.assetId,
        secureUrl: uploaded.secureUrl,
        version: uploaded.version,
        state: compensationFailed ? IMAGE_STATES.DELETE_PENDING : IMAGE_STATES.DELETED,
        deleteRequestedAt: new Date(),
        deletedAt: compensationFailed ? null : new Date(),
        lastDeleteError: compensationFailed ? sanitizeProviderError(persistErr) : null,
      },
      { where: { id: imageId } }
    ).catch(() => {});

    throw new MediaServiceError(500, 'Failed to save uploaded image metadata. Please retry.');
  }
}

async function getSellerProductImage({ imageId, sellerId }) {
  if (!isValidImageUuid(imageId)) {
    throw new MediaServiceError(400, 'Invalid image ID format.');
  }

  const record = await ProductImage.findOne({
    where: {
      id: imageId,
      uploadedBy: sellerId,
      state: { [Op.ne]: IMAGE_STATES.DELETED },
    },
  });

  if (!record) {
    throw new MediaServiceError(404, 'Image asset not found or unauthorized.');
  }

  return serializeProductImage(record);
}

async function hasProtectedReferences(imageRecord, { transaction } = {}) {
  const otherActiveCount = await ProductImage.count({
    where: {
      publicId: imageRecord.publicId,
      id: { [Op.ne]: imageRecord.id },
      state: {
        [Op.in]: [IMAGE_STATES.UPLOADING, IMAGE_STATES.READY, IMAGE_STATES.ATTACHED],
      },
    },
    transaction,
  });

  if (otherActiveCount > 0) {
    return true;
  }

  if (imageRecord.secureUrl) {
    const productRefCount = await Product.count({
      where: {
        imgs: { [Op.contains]: [imageRecord.secureUrl] },
      },
      transaction,
    });
    if (productRefCount > 0) {
      return true;
    }
  }

  return false;
}

async function safelyDeletePendingImages(imageIds, { storageService = defaultStorageService } = {}) {
  if (!Array.isArray(imageIds) || imageIds.length === 0) {
    return { deleted: 0, alreadyMissing: 0, skippedReferenced: 0, failed: 0 };
  }

  const summary = {
    deleted: 0,
    alreadyMissing: 0,
    skippedReferenced: 0,
    failed: 0,
  };

  for (const imageId of imageIds) {
    let candidate = null;

    // Step 1: Lock and revalidate reference safety before calling Cloudinary
    const checkTx = await sequelize.transaction();
    try {
      const row = await ProductImage.findByPk(imageId, {
        transaction: checkTx,
        lock: checkTx.LOCK.UPDATE,
      });

      if (!row || row.state !== IMAGE_STATES.DELETE_PENDING || row.productId !== null) {
        await checkTx.rollback();
        summary.skippedReferenced += 1;
        continue;
      }

      if (!isManagedPublicId(row.publicId)) {
        row.lastDeleteError = 'Asset publicId is outside the active managed environment namespace.';
        row.deleteAttempts += 1;
        await row.save({ transaction: checkTx });
        await checkTx.commit();
        summary.failed += 1;
        continue;
      }

      const referenced = await hasProtectedReferences(row, { transaction: checkTx });
      if (referenced) {
        await checkTx.rollback();
        summary.skippedReferenced += 1;
        continue;
      }

      candidate = { id: row.id, publicId: row.publicId };
      await checkTx.commit();
    } catch {
      if (!checkTx.finished) await checkTx.rollback();
      summary.failed += 1;
      continue;
    }

    // Step 2: Destroy provider asset outside DB transaction/locks
    try {
      const destroyRes = await storageService.destroyImageAsset({
        publicId: candidate.publicId,
      });

      const finalizeTx = await sequelize.transaction();
      try {
        const row = await ProductImage.findByPk(candidate.id, {
          transaction: finalizeTx,
          lock: finalizeTx.LOCK.UPDATE,
        });
        if (row && row.state === IMAGE_STATES.DELETE_PENDING && row.productId === null) {
          row.state = IMAGE_STATES.DELETED;
          row.deletedAt = new Date();
          row.lastDeleteError = null;
          await row.save({ transaction: finalizeTx });
        }
        await finalizeTx.commit();
      } catch (err) {
        if (!finalizeTx.finished) await finalizeTx.rollback();
        throw err;
      }

      if (destroyRes.notFound) {
        summary.alreadyMissing += 1;
      } else {
        summary.deleted += 1;
      }
    } catch (err) {
      summary.failed += 1;
      const errTx = await sequelize.transaction();
      try {
        const row = await ProductImage.findByPk(candidate.id, {
          transaction: errTx,
          lock: errTx.LOCK.UPDATE,
        });
        if (row && row.state === IMAGE_STATES.DELETE_PENDING) {
          row.deleteAttempts += 1;
          row.lastDeleteError = sanitizeProviderError(err);
          await row.save({ transaction: errTx });
        }
        await errTx.commit();
      } catch {
        if (!errTx.finished) await errTx.rollback();
      }
    }
  }

  return summary;
}

async function discardUnattachedImage({ imageId, sellerId, storageService = defaultStorageService }) {
  if (!isValidImageUuid(imageId)) {
    throw new MediaServiceError(400, 'Invalid image ID format.');
  }

  const tx = await sequelize.transaction();
  try {
    const row = await ProductImage.findOne({
      where: { id: imageId, uploadedBy: sellerId },
      transaction: tx,
      lock: tx.LOCK.UPDATE,
    });

    if (!row) {
      await tx.rollback();
      throw new MediaServiceError(404, 'Image asset not found or unauthorized.');
    }

    if (row.state === IMAGE_STATES.DELETED) {
      await tx.commit();
      return { id: row.id, state: IMAGE_STATES.DELETED, deleted: true };
    }

    if (row.state === IMAGE_STATES.ATTACHED || row.productId !== null) {
      await tx.rollback();
      throw new MediaServiceError(
        409,
        'Cannot discard an image while it is attached to a product. Remove it from the product gallery first.'
      );
    }

    if (row.state === IMAGE_STATES.UPLOADING) {
      await tx.rollback();
      throw new MediaServiceError(409, 'Image upload is currently in progress.');
    }

    const referenced = await hasProtectedReferences(row, { transaction: tx });
    if (referenced) {
      await tx.rollback();
      throw new MediaServiceError(
        409,
        'Cannot discard image because it is still referenced by a product.'
      );
    }

    row.state = IMAGE_STATES.DELETE_PENDING;
    row.deleteRequestedAt = row.deleteRequestedAt || new Date();
    await row.save({ transaction: tx });
    await tx.commit();
  } catch (err) {
    if (!tx.finished) await tx.rollback();
    throw err;
  }

  await safelyDeletePendingImages([imageId], { storageService });
  const reloaded = await ProductImage.findByPk(imageId);

  return {
    id: imageId,
    state: reloaded ? reloaded.state : IMAGE_STATES.DELETE_PENDING,
    deleted: reloaded ? reloaded.state === IMAGE_STATES.DELETED : false,
  };
}

async function runMediaCleanup({
  dryRun = false,
  limit = 50,
  ttlHours,
  uploadingTtlMinutes,
  storageService = defaultStorageService,
} = {}) {
  const limits = getMediaLimits();
  const effectiveLimit = Math.min(Math.max(1, Number(limit) || 50), 200);
  const effectiveTtlHours = ttlHours !== undefined ? Number(ttlHours) : limits.abandonedTtlHours;
  const effectiveUploadingTtlMinutes =
    uploadingTtlMinutes !== undefined ? Number(uploadingTtlMinutes) : limits.staleUploadingTtlMinutes;

  const abandonedCutoff = new Date(Date.now() - effectiveTtlHours * 60 * 60 * 1000);
  const staleUploadingCutoff = new Date(Date.now() - effectiveUploadingTtlMinutes * 60 * 1000);

  const rawCandidates = await ProductImage.findAll({
    where: {
      [Op.or]: [
        {
          state: IMAGE_STATES.DELETE_PENDING,
          deleteAttempts: { [Op.lt]: limits.maxDeleteAttempts },
        },
        {
          state: IMAGE_STATES.READY,
          productId: null,
          createdAt: { [Op.lt]: abandonedCutoff },
        },
        {
          state: IMAGE_STATES.UPLOADING,
          createdAt: { [Op.lt]: staleUploadingCutoff },
        },
      ],
    },
    order: [['createdAt', 'ASC']],
    limit: effectiveLimit,
  });

  const scopedCandidates = rawCandidates.filter((row) => isManagedPublicId(row.publicId));

  const summary = {
    dryRun: Boolean(dryRun),
    scanned: rawCandidates.length,
    eligible: scopedCandidates.length,
    deleted: 0,
    alreadyMissing: 0,
    skippedReferenced: 0,
    failed: 0,
    candidates: scopedCandidates.map((row) => ({
      id: row.id,
      state: row.state,
      format: row.format,
      bytes: row.bytes,
      deleteAttempts: row.deleteAttempts,
      createdAt: row.createdAt,
    })),
  };

  if (dryRun || scopedCandidates.length === 0) {
    return summary;
  }

  const readyToDeleteIds = [];

  for (const candidate of scopedCandidates) {
    const tx = await sequelize.transaction();
    try {
      const row = await ProductImage.findByPk(candidate.id, {
        transaction: tx,
        lock: tx.LOCK.UPDATE,
      });

      if (!row || row.state === IMAGE_STATES.ATTACHED || row.state === IMAGE_STATES.DELETED || row.productId !== null) {
        await tx.rollback();
        summary.skippedReferenced += 1;
        continue;
      }

      const stillAbandoned =
        (row.state === IMAGE_STATES.DELETE_PENDING && row.deleteAttempts < limits.maxDeleteAttempts) ||
        (row.state === IMAGE_STATES.READY && row.createdAt < abandonedCutoff) ||
        (row.state === IMAGE_STATES.UPLOADING && row.createdAt < staleUploadingCutoff);

      if (!stillAbandoned) {
        await tx.rollback();
        summary.skippedReferenced += 1;
        continue;
      }

      const referenced = await hasProtectedReferences(row, { transaction: tx });
      if (referenced) {
        await tx.rollback();
        summary.skippedReferenced += 1;
        continue;
      }

      if (row.state !== IMAGE_STATES.DELETE_PENDING) {
        row.state = IMAGE_STATES.DELETE_PENDING;
        row.deleteRequestedAt = new Date();
        await row.save({ transaction: tx });
      }
      await tx.commit();
      readyToDeleteIds.push(row.id);
    } catch {
      if (!tx.finished) await tx.rollback();
      summary.failed += 1;
    }
  }

  const deleteResult = await safelyDeletePendingImages(readyToDeleteIds, { storageService });
  summary.deleted += deleteResult.deleted;
  summary.alreadyMissing += deleteResult.alreadyMissing;
  summary.skippedReferenced += deleteResult.skippedReferenced;
  summary.failed += deleteResult.failed;

  return summary;
}

module.exports = {
  MediaServiceError,
  isValidImageUuid,
  uploadProductImage,
  getSellerProductImage,
  discardUnattachedImage,
  safelyDeletePendingImages,
  runMediaCleanup,
  hasProtectedReferences,
};
