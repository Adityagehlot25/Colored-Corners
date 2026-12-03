const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');

const {
  detectImageFormatByMagicBytes,
  validateAndNormalizeProductImage,
} = require('../../src/services/imageValidationService');
const {
  buildProductImagePublicId,
  isManagedPublicId,
  validateCloudinaryConfig,
  getMediaLimits,
  sanitizeProviderError,
} = require('../../src/config/cloudinary');
const {
  isTrustedManagedCloudinaryUrl,
  buildOptimizedImageUrl,
  buildDeliveryProfileUrls,
} = require('../../src/utils/mediaDelivery');
const {
  validateCreateProductPayload,
  validateUpdateVariantManagedProductPayload,
  validateImageAssetIds,
} = require('../../src/validators/productValidator');
const { createBoundedSemaphore } = require('../../src/utils/boundedSemaphore');

const ENV_BACKUP = { ...process.env };

describe('Unit Tests: Media Validation, Cloudinary Config, Delivery Profiles & Product Image Contracts', () => {
  afterEach(() => {
    process.env = { ...ENV_BACKUP };
  });

  it('detects allowed magic bytes and identifies dangerous/unsupported signatures', async () => {
    const jpegBuf = await sharp({ create: { width: 20, height: 20, channels: 3, background: { r: 200, g: 100, b: 80 } } }).jpeg().toBuffer();
    const pngBuf = await sharp({ create: { width: 20, height: 20, channels: 4, background: { r: 100, g: 150, b: 200, alpha: 0.5 } } }).png().toBuffer();
    const webpBuf = await sharp({ create: { width: 20, height: 20, channels: 3, background: { r: 50, g: 120, b: 90 } } }).webp().toBuffer();

    assert.equal(detectImageFormatByMagicBytes(jpegBuf), 'jpeg');
    assert.equal(detectImageFormatByMagicBytes(pngBuf), 'png');
    assert.equal(detectImageFormatByMagicBytes(webpBuf), 'webp');

    assert.equal(detectImageFormatByMagicBytes(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), 'svg');
    assert.equal(detectImageFormatByMagicBytes(Buffer.from('<!DOCTYPE html><html></html>')), 'html');
    assert.equal(detectImageFormatByMagicBytes(Buffer.from('%PDF-1.7\n...')), 'pdf');
    assert.equal(detectImageFormatByMagicBytes(Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00')), 'gif');
    assert.equal(detectImageFormatByMagicBytes(Buffer.from('MZ\x90\x00\x03\x00\x00\x00\x04\x00\x00\x00')), 'executable');
    assert.equal(detectImageFormatByMagicBytes(Buffer.from('\x00\x00\x00\x18ftypmp42')), 'video');
  });

  it('rejects empty, oversized, corrupt, spoofed, animated, and oversized-dimension images', async () => {
    await assert.rejects(
      () => validateAndNormalizeProductImage({ buffer: Buffer.alloc(0), mimetype: 'image/png', originalname: 'empty.png' }),
      (err) => err.status === 400
    );

    const validPng = await sharp({ create: { width: 40, height: 30, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 0.5 } } }).png().toBuffer();

    // Oversized bytes via env override
    process.env.MEDIA_MAX_UPLOAD_BYTES = '1024';
    const bigBuf = Buffer.concat([validPng, Buffer.alloc(2048)]);
    await assert.rejects(
      () => validateAndNormalizeProductImage({ buffer: bigBuf, mimetype: 'image/png', originalname: 'big.png' }),
      (err) => err.status === 413
    );
    delete process.env.MEDIA_MAX_UPLOAD_BYTES;

    // Unsupported SVG
    await assert.rejects(
      () => validateAndNormalizeProductImage({ buffer: Buffer.from('<svg><script>alert(1)</script></svg>'), mimetype: 'image/svg+xml', originalname: 'evil.svg' }),
      (err) => err.status === 415
    );

    // Spoofed MIME (PNG bytes claiming image/jpeg)
    await assert.rejects(
      () => validateAndNormalizeProductImage({ buffer: validPng, mimetype: 'image/jpeg', originalname: 'spoof.jpg' }),
      (err) => err.status === 400
    );

    // Spoofed filename extension (PNG bytes + image/png MIME named evil.jpg)
    await assert.rejects(
      () => validateAndNormalizeProductImage({ buffer: validPng, mimetype: 'image/png', originalname: 'evil.jpg' }),
      (err) => err.status === 400
    );

    // Truncated / corrupt PNG
    await assert.rejects(
      () => validateAndNormalizeProductImage({ buffer: validPng.subarray(0, Math.floor(validPng.length / 2)), mimetype: 'image/png', originalname: 'corrupt.png' }),
      (err) => err.status === 400
    );

    // Animated WebP (2 frames)
    const f1 = await sharp({ create: { width: 20, height: 20, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } } }).png().toBuffer();
    const f2 = await sharp({ create: { width: 20, height: 20, channels: 4, background: { r: 0, g: 255, b: 0, alpha: 1 } } }).png().toBuffer();
    const animatedBuf = await sharp([f1, f2], { join: { animated: true } })
      .webp({ delay: [100, 100] })
      .toBuffer();
    await assert.rejects(
      () => validateAndNormalizeProductImage({ buffer: animatedBuf, mimetype: 'image/webp', originalname: 'anim.webp' }),
      (err) => err.status === 400 && /Animated/i.test(err.message)
    );

    // Pixel limit exceeded (test with tightened env limit)
    process.env.MEDIA_MAX_DECODED_PIXELS = '10000';
    const widePng = await sharp({ create: { width: 200, height: 100, channels: 3, background: { r: 200, g: 200, b: 200 } } }).png().toBuffer();
    await assert.rejects(
      () => validateAndNormalizeProductImage({ buffer: widePng, mimetype: 'image/png', originalname: 'bomb.png' }),
      (err) => err.status === 400
    );
  });

  it('normalizes EXIF orientation, strips EXIF/GPS metadata, preserves aspect ratio without upscaling, and downscales oversized edges', async () => {
    // 1. Small image (300x200) with EXIF orientation=6 (90 deg rotation -> becomes 200x300) and sensitive EXIF tag
    const orientedJpeg = await sharp({
      create: { width: 300, height: 200, channels: 3, background: { r: 180, g: 90, b: 60 } },
    })
      .withMetadata({ orientation: 6 })
      .withExifMerge({ IFD0: { Make: 'SecretCamera' }, IFD3: { GPSLatitude: '12/1 30/1 0/1' } })
      .jpeg()
      .toBuffer();

    const smallRes = await validateAndNormalizeProductImage({
      buffer: orientedJpeg,
      mimetype: 'image/jpeg',
      originalname: 'photo.JPG',
    });
    assert.equal(smallRes.format, 'jpeg');
    // Rotated 90 deg without upscaling
    assert.equal(smallRes.width, 200);
    assert.equal(smallRes.height, 300);
    assert.equal(smallRes.exifStripped, true);
    const smallOutMeta = await sharp(smallRes.buffer).metadata();
    assert.equal(smallOutMeta.exif, undefined);

    // 2. Oversized image (3200x1600) downscales proportionally to 2400x1200
    const largeWebp = await sharp({
      create: { width: 3200, height: 1600, channels: 3, background: { r: 100, g: 120, b: 140 } },
    })
      .webp()
      .toBuffer();

    const largeRes = await validateAndNormalizeProductImage({
      buffer: largeWebp,
      mimetype: 'image/webp',
      originalname: 'large.webp',
    });
    assert.equal(largeRes.format, 'webp');
    assert.equal(largeRes.width, 2400);
    assert.equal(largeRes.height, 1200);
  });

  it('generates environment-namespaced Cloudinary public IDs and validates config/redaction', () => {
    process.env.NODE_ENV = 'test';
    process.env.CLOUDINARY_FOLDER_ROOT = 'coloured-corners';
    delete process.env.CLOUDINARY_ENV_NAMESPACE;

    const id = '11111111-1111-4111-8111-111111111111';
    const pubId = buildProductImagePublicId(id);
    assert.equal(pubId, `coloured-corners/test/products/${id}`);
    assert.equal(isManagedPublicId(pubId), true);
    assert.equal(isManagedPublicId('coloured-corners/prod/products/11111111-1111-4111-8111-111111111111'), false);
    assert.equal(isManagedPublicId('other-app/photo'), false);

    process.env.CLOUDINARY_CLOUD_NAME = 'demo-cloud';
    process.env.CLOUDINARY_API_KEY = 'key_999';
    process.env.CLOUDINARY_API_SECRET = 'super_secret_abc';
    assert.equal(validateCloudinaryConfig().configured, true);

    const sanitized = sanitizeProviderError(new Error('Failed auth with key_999 and super_secret_abc signature=sig123'));
    assert.equal(sanitized.includes('super_secret_abc'), false);
    assert.equal(sanitized.includes('key_999'), false);
    assert.equal(sanitized.includes('sig123'), false);

    delete process.env.CLOUDINARY_API_SECRET;
    assert.equal(validateCloudinaryConfig().configured, false);

    process.env.MEDIA_MAX_UNATTACHED_PER_SELLER = '12';
    assert.equal(getMediaLimits().maxUnattachedPerSeller, 12);
  });

  it('builds finite optimized delivery URLs for managed Cloudinary URLs and leaves other URLs untouched', () => {
    const canonical = 'https://res.cloudinary.com/demo-cloud/image/upload/v1733000000/coloured-corners/dev/products/11111111-1111-4111-8111-111111111111.webp';
    assert.equal(isTrustedManagedCloudinaryUrl(canonical), true);
    assert.equal(isTrustedManagedCloudinaryUrl('https://images.unsplash.com/photo-123'), false);
    assert.equal(isTrustedManagedCloudinaryUrl('/TablewareThumbnail.jpg'), false);
    assert.equal(isTrustedManagedCloudinaryUrl('https://res.cloudinary.com/other/image/upload/v1/random/pic.jpg'), false);

    const profiles = buildDeliveryProfileUrls(canonical);
    assert.equal(profiles.original, canonical);
    assert.equal(profiles.inventoryThumbnail, 'https://res.cloudinary.com/demo-cloud/image/upload/c_limit,w_200,f_auto,q_auto/v1733000000/coloured-corners/dev/products/11111111-1111-4111-8111-111111111111.webp');
    assert.equal(profiles.catalogueCard, 'https://res.cloudinary.com/demo-cloud/image/upload/c_limit,w_600,f_auto,q_auto/v1733000000/coloured-corners/dev/products/11111111-1111-4111-8111-111111111111.webp');
    assert.equal(profiles.galleryThumbnail, 'https://res.cloudinary.com/demo-cloud/image/upload/c_limit,w_300,f_auto,q_auto/v1733000000/coloured-corners/dev/products/11111111-1111-4111-8111-111111111111.webp');
    assert.equal(profiles.main, 'https://res.cloudinary.com/demo-cloud/image/upload/c_limit,w_1200,f_auto,q_auto/v1733000000/coloured-corners/dev/products/11111111-1111-4111-8111-111111111111.webp');
    assert.equal(profiles.zoom, 'https://res.cloudinary.com/demo-cloud/image/upload/c_limit,w_2000,f_auto,q_auto/v1733000000/coloured-corners/dev/products/11111111-1111-4111-8111-111111111111.webp');

    // Idempotent normalization if already transformed
    assert.equal(buildOptimizedImageUrl(profiles.catalogueCard, 'ZOOM'), profiles.zoom);

    // Non-Cloudinary URLs preserved verbatim
    assert.equal(buildOptimizedImageUrl('https://example.com/item.jpg', 'CATALOGUE_CARD'), 'https://example.com/item.jpg');
    assert.equal(buildOptimizedImageUrl('/TablewareThumbnail.jpg', 'INVENTORY_THUMBNAIL'), '/TablewareThumbnail.jpg');
  });

  it('validates product imageAssetIds contracts and blocks ambiguous/raw-bypass requests', () => {
    const uuid1 = '11111111-1111-4111-8111-111111111111';
    const uuid2 = '22222222-2222-4222-8222-222222222222';

    assert.equal(validateImageAssetIds([uuid1, uuid2]).ok, true);
    assert.equal(validateImageAssetIds([uuid1, uuid1]).ok, false);
    assert.equal(validateImageAssetIds(['not-a-uuid']).ok, false);
    assert.equal(validateImageAssetIds(new Array(11).fill(uuid1)).ok, false);

    // Ambiguous imgs + imageAssetIds rejected on create
    const ambCreate = validateCreateProductPayload({
      name: 'Bowl',
      category: 'Tableware',
      price: '450.00',
      stock: 5,
      imgs: ['https://example.com/a.jpg'],
      imageAssetIds: [uuid1],
    });
    assert.equal(ambCreate.ok, false);
    assert.equal(ambCreate.status, 400);

    // Managed Cloudinary URL rejected in raw imgs
    const bypassCreate = validateCreateProductPayload({
      name: 'Bowl',
      category: 'Tableware',
      price: '450.00',
      stock: 5,
      imgs: ['https://res.cloudinary.com/demo/image/upload/v1/coloured-corners/dev/products/11111111-1111-4111-8111-111111111111.jpg'],
    });
    assert.equal(bypassCreate.ok, false);

    // Raw imgs rejected on imageMode === 'MANAGED' product update
    const rawUpdateOnManaged = validateUpdateVariantManagedProductPayload(
      { imgs: ['https://example.com/spoof.jpg'] },
      { inventoryMode: 'VARIANT', imageMode: 'MANAGED', status: 'DRAFT' }
    );
    assert.equal(rawUpdateOnManaged.ok, false);
    assert.equal(rawUpdateOnManaged.status, 409);
  });

  it('enforces conservative development defaults and rejects unsafe/unlimited env overrides', () => {
    delete process.env.MEDIA_DAILY_UPLOAD_LIMIT;
    delete process.env.MEDIA_DAILY_BYTE_BUDGET;
    delete process.env.MEDIA_MAX_CONCURRENT_UPLOADS;
    delete process.env.MEDIA_MAX_UPLOAD_QUEUE;
    delete process.env.MEDIA_MAX_UNATTACHED_PER_SELLER;

    const defaults = getMediaLimits();
    assert.equal(defaults.dailyUploadCountLimit, 100);
    assert.equal(defaults.dailyUploadByteBudget, 100 * 1024 * 1024);
    assert.equal(defaults.maxConcurrentUploads, 2);
    assert.equal(defaults.maxUploadQueue, 4);
    assert.equal(defaults.maxUnattachedPerSeller, 30);

    // Unsafe overrides (0, negative, Infinity, above ceiling) fall back safely
    process.env.MEDIA_DAILY_UPLOAD_LIMIT = '0';
    process.env.MEDIA_DAILY_BYTE_BUDGET = '-500';
    process.env.MEDIA_MAX_CONCURRENT_UPLOADS = '999999';
    process.env.MEDIA_MAX_UPLOAD_QUEUE = 'Infinity';
    const safeLimits = getMediaLimits();
    assert.equal(safeLimits.dailyUploadCountLimit, 100);
    assert.equal(safeLimits.dailyUploadByteBudget, 100 * 1024 * 1024);
    assert.equal(safeLimits.maxConcurrentUploads, 2);
    assert.equal(safeLimits.maxUploadQueue, 4);
  });

  it('removes timed-out and cancelled queue entries cleanly without consuming future semaphore slots', async () => {
    const sem = createBoundedSemaphore({
      getMaxConcurrent: () => 1,
      getMaxQueue: () => 2,
      getQueueTimeoutMs: () => 40,
    });

    const permit1 = await sem.acquire();
    assert.deepEqual(sem.getStats(), { active: 1, queued: 0 });

    // 1. Queue waiterA that will time out, and waiterB that cancels via AbortController
    const waiterA = sem.acquire();
    const ac = new AbortController();
    const waiterB = sem.acquire({ signal: ac.signal });
    assert.deepEqual(sem.getStats(), { active: 1, queued: 2 });

    // Queue full (maxQueue=2) rejects third waiter immediately with 429
    await assert.rejects(() => sem.acquire(), (err) => err.status === 429);

    // Cancel waiterB immediately
    ac.abort();
    await assert.rejects(() => waiterB, (err) => err.status === 499);
    assert.deepEqual(sem.getStats(), { active: 1, queued: 1 });

    // Wait for waiterA to time out
    await assert.rejects(() => waiterA, (err) => err.status === 503);
    assert.deepEqual(sem.getStats(), { active: 1, queued: 0 });

    // Enqueue a valid waiterC and release permit1 -> waiterC must immediately get the slot!
    const waiterC = sem.acquire();
    permit1.release();
    // Calling release twice is a safe no-op
    permit1.release();

    const permitC = await waiterC;
    assert.deepEqual(sem.getStats(), { active: 1, queued: 0 });
    permitC.release();
    assert.deepEqual(sem.getStats(), { active: 0, queued: 0 });
  });
});
