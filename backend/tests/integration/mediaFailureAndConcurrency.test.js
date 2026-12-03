const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');

const {
  sequelize,
  storageMockState,
  setStorageServiceOverrides,
  ensureTestSchema,
  resetTestData,
  startTestHttpServer,
  createTestUser,
  jsonRequest,
} = require('../helpers/testDb');
const { Product, ProductImage } = require('../../src/models');
const mediaService = require('../../src/services/mediaService');
const productService = require('../../src/services/productService');

async function makePngBuffer(r = 150) {
  return sharp({ create: { width: 48, height: 48, channels: 3, background: { r, g: 120, b: 100 } } })
    .png()
    .toBuffer();
}

async function uploadBuffer(baseUrl, token, buffer) {
  const form = new FormData();
  form.append('image', new Blob([buffer], { type: 'image/png' }), 'test.png');
  const res = await fetch(`${baseUrl}/media/products/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  return { status: res.status, data: await res.json().catch(() => null) };
}

describe('Failure Recovery & Real-PostgreSQL Concurrency Tests: Media Infrastructure', () => {
  let srv;
  let seller;

  before(async () => {
    await ensureTestSchema();
    srv = await startTestHttpServer();
  });

  beforeEach(async () => {
    await resetTestData();
    seller = await createTestUser({ role: 'SELLER', isApprovedSeller: true });
  });

  after(async () => {
    await srv.close();
    await sequelize.close();
  });

  it('handles provider upload failure, upload timeout, and DB metadata-persistence failure recoverably', async () => {
    const png = await makePngBuffer();

    // 1. Provider timeout leaves recoverable DELETE_PENDING record with uncertain marker
    setStorageServiceOverrides({
      uploadImageBuffer: async () => {
        const err = new Error('Simulated timeout');
        err.status = 504;
        err.isAppError = true;
        err.isTimeout = true;
        err.isUncertain = true;
        throw err;
      },
    });
    const timeoutRes = await uploadBuffer(srv.baseUrl, seller.token, png);
    assert.equal(timeoutRes.status, 504);

    const pendingRows = await ProductImage.findAll({ where: { uploadedBy: seller.user.id } });
    assert.equal(pendingRows.length, 1);
    assert.equal(pendingRows[0].state, 'DELETE_PENDING');
    assert.equal(pendingRows[0].assetId, null);

    // Early cleanup within reconciliation window must NOT prematurely conclude DELETED
    setStorageServiceOverrides({});
    const earlyCleanupRes = await mediaService.runMediaCleanup({
      dryRun: false,
      uncertainReconcileGraceMinutes: 5,
    });
    assert.equal(earlyCleanupRes.pendingReconcile, 1);
    assert.equal(earlyCleanupRes.alreadyMissing, 0);
    assert.equal((await ProductImage.findByPk(pendingRows[0].id)).state, 'DELETE_PENDING');

    // Scenario 1a: Late provider completion appears -> subsequent cleanup destroys it and marks DELETED
    storageMockState.assets.set(pendingRows[0].publicId, {
      assetId: 'late_asset_1',
      publicId: pendingRows[0].publicId,
    });
    const lateCleanupRes = await mediaService.runMediaCleanup({
      dryRun: false,
      uncertainReconcileGraceMinutes: 5,
    });
    assert.equal(lateCleanupRes.deleted, 1);
    assert.equal((await ProductImage.findByPk(pendingRows[0].id)).state, 'DELETED');
    assert.equal(storageMockState.assets.has(pendingRows[0].publicId), false);

    // Scenario 1b: Timeout where provider NEVER creates an asset -> finalized after grace window elapses
    setStorageServiceOverrides({
      uploadImageBuffer: async () => {
        const err = new Error('Simulated timeout 2');
        err.status = 504;
        err.isAppError = true;
        err.isTimeout = true;
        err.isUncertain = true;
        throw err;
      },
    });
    const timeoutRes2 = await uploadBuffer(srv.baseUrl, seller.token, png);
    assert.equal(timeoutRes2.status, 504);
    const pending2 = await ProductImage.findOne({
      where: { uploadedBy: seller.user.id, state: 'DELETE_PENDING' },
    });
    setStorageServiceOverrides({});
    const postGraceRes = await mediaService.runMediaCleanup({
      dryRun: false,
      uncertainReconcileGraceMinutes: 0,
    });
    assert.equal(postGraceRes.alreadyMissing, 1);
    assert.equal((await ProductImage.findByPk(pending2.id)).state, 'DELETED');

    // 2. Upload succeeds on Cloudinary, DB finalization fails -> compensating destroy called
    storageMockState.uploadCalls.length = 0;
    storageMockState.destroyCalls.length = 0;
    const origUpdate = ProductImage.update;
    let firstCall = true;
    ProductImage.update = async (...args) => {
      if (firstCall && args[0]?.state === 'READY') {
        firstCall = false;
        throw new Error('Simulated DB connection loss during metadata persistence');
      }
      return origUpdate.apply(ProductImage, args);
    };

    try {
      const dbFailRes = await uploadBuffer(srv.baseUrl, seller.token, png);
      assert.equal(dbFailRes.status, 500);
      assert.equal(storageMockState.uploadCalls.length, 1);
      assert.equal(storageMockState.destroyCalls.length, 1);
      assert.equal(storageMockState.assets.size, 0);
    } finally {
      ProductImage.update = origUpdate;
    }
  });

  it('preserves existing gallery images when product update fails or provider deletion fails, and recovers on retry', async () => {
    const img1 = (await uploadBuffer(srv.baseUrl, seller.token, await makePngBuffer(100))).data;
    const img2 = (await uploadBuffer(srv.baseUrl, seller.token, await makePngBuffer(200))).data;

    const prod = (
      await jsonRequest(srv.baseUrl, 'POST', '/products', {
        token: seller.token,
        body: {
          name: 'Recovery Vase',
          category: 'Tableware',
          price: '600.00',
          stock: 4,
          imageAssetIds: [img1.id],
        },
      })
    ).data;

    // 1. Stale optimistic expectedUpdatedAt replacement fails -> img1 stays ATTACHED, img2 stays READY, destroy NOT called
    const staleReplace = await jsonRequest(srv.baseUrl, 'PUT', `/products/${prod.id}`, {
      token: seller.token,
      body: {
        imageAssetIds: [img2.id],
        expectedUpdatedAt: '2020-01-01T00:00:00.000Z',
      },
    });
    assert.equal(staleReplace.status, 409);
    assert.equal(storageMockState.destroyCalls.length, 0);
    assert.equal((await ProductImage.findByPk(img1.id)).state, 'ATTACHED');
    assert.equal((await ProductImage.findByPk(img2.id)).state, 'READY');

    // 2. Replace img1 with img2 while Cloudinary destroy fails -> DB update succeeds, img1 remains DELETE_PENDING with attempts=1
    setStorageServiceOverrides({
      destroyImageAsset: async () => {
        throw new Error('Temporary Cloudinary 503');
      },
    });

    const replaceOk = await jsonRequest(srv.baseUrl, 'PUT', `/products/${prod.id}`, {
      token: seller.token,
      body: { imageAssetIds: [img2.id] },
    });
    assert.equal(replaceOk.status, 200);
    assert.deepEqual(replaceOk.data.imgs, [img2.secureUrl]);

    const img1AfterFail = await ProductImage.findByPk(img1.id);
    assert.equal(img1AfterFail.state, 'DELETE_PENDING');
    assert.equal(img1AfterFail.deleteAttempts, 1);

    // 3. Provider recovers -> cleanup deletes img1 cleanly
    setStorageServiceOverrides({});
    const retryCleanup = await mediaService.runMediaCleanup({ dryRun: false });
    assert.equal(retryCleanup.deleted, 1);
    assert.equal((await ProductImage.findByPk(img1.id)).state, 'DELETED');
  });

  it('returns 503 on upload when Cloudinary config is absent while preserving non-media APIs', async () => {
    setStorageServiceOverrides({
      assertConfigured: () => {
        const err = new Error('Image storage service is currently unavailable.');
        err.status = 503;
        err.isAppError = true;
        throw err;
      },
    });

    const uploadRes = await uploadBuffer(srv.baseUrl, seller.token, await makePngBuffer());
    assert.equal(uploadRes.status, 503);

    const pingRes = await fetch(`${srv.baseUrl}/ping`);
    assert.equal(pingRes.status, 200);

    const catalogRes = await jsonRequest(srv.baseUrl, 'GET', '/products');
    assert.equal(catalogRes.status, 200);
  });

  it('prevents concurrent attachment of the same image to two products and serializes deletion vs attachment', async () => {
    const img = (await uploadBuffer(srv.baseUrl, seller.token, await makePngBuffer())).data;

    // 1. Race: two products trying to attach the same READY image simultaneously
    const attachRace = await Promise.allSettled([
      productService.createManagedProduct({
        sellerId: seller.user.id,
        payload: { name: 'Race Prod A', category: 'Tableware', price: '100', stock: 1, imageAssetIds: [img.id] },
      }),
      productService.createManagedProduct({
        sellerId: seller.user.id,
        payload: { name: 'Race Prod B', category: 'Tableware', price: '200', stock: 1, imageAssetIds: [img.id] },
      }),
    ]);

    const fulfilled = attachRace.filter((r) => r.status === 'fulfilled');
    const rejected = attachRace.filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.status, 409);

    const attachedRow = await ProductImage.findByPk(img.id);
    assert.equal(attachedRow.state, 'ATTACHED');
    assert.equal(attachedRow.productId, fulfilled[0].value.id);

    // 2. Race: image attachment vs discard & orphan cleanup
    const img2 = (await uploadBuffer(srv.baseUrl, seller.token, await makePngBuffer(220))).data;
    await sequelize.query(
      `UPDATE "public"."product_images" SET "createdAt" = NOW() - INTERVAL '26 hours' WHERE id = :id;`,
      { replacements: { id: img2.id } }
    );

    const [updateOutcome, discardOutcome] = await Promise.allSettled([
      productService.updateManagedProduct({
        productId: fulfilled[0].value.id,
        sellerId: seller.user.id,
        payload: { imageAssetIds: [img.id, img2.id] },
      }),
      mediaService.discardUnattachedImage({ imageId: img2.id, sellerId: seller.user.id }),
    ]);

    const refreshedImg2 = await ProductImage.findByPk(img2.id);
    const refreshedProd = await Product.findByPk(fulfilled[0].value.id);

    // Invariant: img2 CANNOT be DELETED while also present in Product.imgs!
    if (refreshedImg2.state === 'ATTACHED') {
      assert.equal(updateOutcome.status, 'fulfilled');
      assert.equal(discardOutcome.status, 'rejected');
      assert.equal(refreshedProd.imgs.includes(img2.secureUrl), true);
    } else {
      assert.equal(refreshedImg2.state, 'DELETED');
      assert.equal(updateOutcome.status, 'rejected');
      assert.equal(refreshedProd.imgs.includes(img2.secureUrl), false);
    }

    // 3. Race: cleanup vs attachment when backdated READY image is targeted concurrently
    const img3 = (await uploadBuffer(srv.baseUrl, seller.token, await makePngBuffer(50))).data;
    await sequelize.query(
      `UPDATE "public"."product_images" SET "createdAt" = NOW() - INTERVAL '30 hours' WHERE id = :id;`,
      { replacements: { id: img3.id } }
    );
    await Promise.allSettled([
      productService.createManagedProduct({
        sellerId: seller.user.id,
        payload: { name: 'Cleanup Race Prod', category: 'Beddings', price: '900', stock: 2, imageAssetIds: [img3.id] },
      }),
      mediaService.runMediaCleanup({ dryRun: false }),
    ]);
    const finalImg3 = await ProductImage.findByPk(img3.id);
    if (finalImg3.state === 'ATTACHED') {
      const ownerProd = await Product.findByPk(finalImg3.productId);
      assert.ok(ownerProd);
      assert.equal(ownerProd.imgs.includes(finalImg3.secureUrl), true);
    } else {
      assert.equal(finalImg3.state, 'DELETED');
    }
  });

  it('enforces unattached quota strictly across simultaneous concurrent upload requests', async () => {
    const png = await makePngBuffer();
    const prevQuota = process.env.MEDIA_MAX_UNATTACHED_PER_SELLER;
    process.env.MEDIA_MAX_UNATTACHED_PER_SELLER = '3';

    try {
      const results = await Promise.all([
        uploadBuffer(srv.baseUrl, seller.token, png),
        uploadBuffer(srv.baseUrl, seller.token, png),
        uploadBuffer(srv.baseUrl, seller.token, png),
        uploadBuffer(srv.baseUrl, seller.token, png),
        uploadBuffer(srv.baseUrl, seller.token, png),
      ]);

      const okCount = results.filter((r) => r.status === 201).length;
      const quotaRejectedCount = results.filter((r) => r.status === 429).length;
      assert.equal(okCount, 3);
      assert.equal(quotaRejectedCount, 2);
      assert.equal(await ProductImage.count({ where: { uploadedBy: seller.user.id, state: 'READY' } }), 3);
    } finally {
      if (prevQuota === undefined) delete process.env.MEDIA_MAX_UNATTACHED_PER_SELLER;
      else process.env.MEDIA_MAX_UNATTACHED_PER_SELLER = prevQuota;
    }
  });

  it('enforces application-wide daily upload count and byte budgets atomically across different sellers', async () => {
    const sellerB = await createTestUser({ role: 'SELLER', isApprovedSeller: true });
    const sellerC = await createTestUser({ role: 'SELLER', isApprovedSeller: true });
    const png = await makePngBuffer(175);

    // 1. Global daily count limit = 2 across 3 distinct sellers racing concurrently
    const prevCountLimit = process.env.MEDIA_DAILY_UPLOAD_LIMIT;
    const prevConc = process.env.MEDIA_MAX_CONCURRENT_UPLOADS;
    const prevQueue = process.env.MEDIA_MAX_UPLOAD_QUEUE;
    process.env.MEDIA_DAILY_UPLOAD_LIMIT = '2';
    process.env.MEDIA_MAX_CONCURRENT_UPLOADS = '4';
    process.env.MEDIA_MAX_UPLOAD_QUEUE = '6';

    try {
      const countRace = await Promise.all([
        uploadBuffer(srv.baseUrl, seller.token, png),
        uploadBuffer(srv.baseUrl, sellerB.token, png),
        uploadBuffer(srv.baseUrl, sellerC.token, png),
        uploadBuffer(srv.baseUrl, seller.token, png),
      ]);

      assert.equal(countRace.filter((r) => r.status === 201).length, 2);
      assert.equal(countRace.filter((r) => r.status === 429).length, 2);
      assert.equal(await ProductImage.count(), 2);

      // Failed/rejected uploads (e.g. corrupt image) do not consume quota or leave inconsistent rows
      const badUpload = await uploadBuffer(srv.baseUrl, sellerB.token, Buffer.from('not-an-image'));
      assert.equal(badUpload.status, 415);
      assert.equal(await ProductImage.count(), 2);
    } finally {
      if (prevCountLimit === undefined) delete process.env.MEDIA_DAILY_UPLOAD_LIMIT;
      else process.env.MEDIA_DAILY_UPLOAD_LIMIT = prevCountLimit;
      if (prevConc === undefined) delete process.env.MEDIA_MAX_CONCURRENT_UPLOADS;
      else process.env.MEDIA_MAX_CONCURRENT_UPLOADS = prevConc;
      if (prevQueue === undefined) delete process.env.MEDIA_MAX_UPLOAD_QUEUE;
      else process.env.MEDIA_MAX_UPLOAD_QUEUE = prevQueue;
    }

    // 2. Global daily byte budget across distinct sellers (use noisy >1 KiB PNG so budget >= 1024 min)
    await resetTestData();
    const s1 = await createTestUser({ role: 'SELLER', isApprovedSeller: true });
    const s2 = await createTestUser({ role: 'SELLER', isApprovedSeller: true });
    const rawPixels = require('crypto').randomBytes(128 * 128 * 3);
    const noisyPng = await sharp(rawPixels, { raw: { width: 128, height: 128, channels: 3 } })
      .png()
      .toBuffer();
    const sample = await uploadBuffer(srv.baseUrl, s1.token, noisyPng);
    assert.equal(sample.status, 201);
    const singleBytes = sample.data.bytes;
    assert.ok(singleBytes >= 1024);

    const prevByteBudget = process.env.MEDIA_DAILY_BYTE_BUDGET;
    process.env.MEDIA_DAILY_BYTE_BUDGET = String(singleBytes * 2 + Math.floor(singleBytes / 2));
    process.env.MEDIA_MAX_CONCURRENT_UPLOADS = '4';
    process.env.MEDIA_MAX_UPLOAD_QUEUE = '6';

    try {
      // Only 1 additional upload fits inside 2.5x byte budget across s1 and s2
      const byteRace = await Promise.all([
        uploadBuffer(srv.baseUrl, s1.token, noisyPng),
        uploadBuffer(srv.baseUrl, s2.token, noisyPng),
        uploadBuffer(srv.baseUrl, s2.token, noisyPng),
      ]);

      assert.equal(byteRace.filter((r) => r.status === 201).length, 1);
      assert.equal(byteRace.filter((r) => r.status === 429).length, 2);
      const totalPersistedBytes = (await ProductImage.findAll()).reduce((sum, r) => sum + r.bytes, 0);
      assert.ok(totalPersistedBytes <= Number(process.env.MEDIA_DAILY_BYTE_BUDGET));
    } finally {
      if (prevByteBudget === undefined) delete process.env.MEDIA_DAILY_BYTE_BUDGET;
      else process.env.MEDIA_DAILY_BYTE_BUDGET = prevByteBudget;
      if (prevConc === undefined) delete process.env.MEDIA_MAX_CONCURRENT_UPLOADS;
      else process.env.MEDIA_MAX_CONCURRENT_UPLOADS = prevConc;
      if (prevQueue === undefined) delete process.env.MEDIA_MAX_UPLOAD_QUEUE;
      else process.env.MEDIA_MAX_UPLOAD_QUEUE = prevQueue;
    }
  });

  it('recovers stale interrupted UPLOADING rows and provider deletion timeouts idempotently', async () => {
    const staleId = require('crypto').randomUUID();
    const stalePublicId = `coloured-corners/test/products/${staleId}`;
    await ProductImage.create({
      id: staleId,
      uploadedBy: seller.user.id,
      productId: null,
      sortOrder: null,
      assetId: null,
      publicId: stalePublicId,
      secureUrl: null,
      version: null,
      format: 'png',
      width: 48,
      height: 48,
      bytes: 256,
      state: 'UPLOADING',
    });
    await sequelize.query(
      `UPDATE "public"."product_images" SET "createdAt" = NOW() - INTERVAL '90 minutes' WHERE id = :id;`,
      { replacements: { id: staleId } }
    );

    // 1. Deletion times out during cleanup -> stays DELETE_PENDING with deleteAttempts=1
    setStorageServiceOverrides({
      destroyImageAsset: async () => {
        const err = new Error('Destroy timed out');
        err.status = 504;
        err.isAppError = true;
        err.isTimeout = true;
        throw err;
      },
    });
    const firstCleanup = await mediaService.runMediaCleanup({ dryRun: false });
    assert.equal(firstCleanup.failed, 1);
    const afterTimeout = await ProductImage.findByPk(staleId);
    assert.equal(afterTimeout.state, 'DELETE_PENDING');
    assert.equal(afterTimeout.deleteAttempts, 1);

    // 2. Subsequent cleanup succeeds cleanly (stale age > grace window)
    setStorageServiceOverrides({});
    const secondCleanup = await mediaService.runMediaCleanup({ dryRun: false });
    assert.equal(secondCleanup.alreadyMissing, 1);
    assert.equal((await ProductImage.findByPk(staleId)).state, 'DELETED');
  });

  it('bounds HTTP upload concurrency, releases slots on validation/provider/client errors, and never leaks queue capacity', async () => {
    const png = await makePngBuffer();
    const prevConc = process.env.MEDIA_MAX_CONCURRENT_UPLOADS;
    const prevQueue = process.env.MEDIA_MAX_UPLOAD_QUEUE;
    const prevQueueTimeout = process.env.MEDIA_UPLOAD_QUEUE_TIMEOUT_MS;

    process.env.MEDIA_MAX_CONCURRENT_UPLOADS = '1';
    process.env.MEDIA_MAX_UPLOAD_QUEUE = '1';
    process.env.MEDIA_UPLOAD_QUEUE_TIMEOUT_MS = '80';

    try {
      // 1. Validation & provider errors release slots cleanly
      const invalidRes = await uploadBuffer(srv.baseUrl, seller.token, Buffer.from('<svg></svg>'));
      assert.equal(invalidRes.status, 415);

      setStorageServiceOverrides({
        uploadImageBuffer: async () => {
          throw new Error('Provider 500');
        },
      });
      const providerErrRes = await uploadBuffer(srv.baseUrl, seller.token, png);
      assert.equal(providerErrRes.status, 502);
      assert.deepEqual(mediaService.getUploadAdmissionStats(), { active: 0, queued: 0 });

      // 2. Hold slot 1 via slow upload, queue slot 2 (times out), reject slot 3 (429 queue full), cancel aborted client
      let releaseHolder;
      const holderGate = new Promise((res) => {
        releaseHolder = res;
      });
      setStorageServiceOverrides({
        uploadImageBuffer: async (params, state) => {
          await holderGate;
          const seqNum = state.assetCounter++;
          return {
            assetId: `slow_${seqNum}`,
            publicId: params.publicId,
            secureUrl: `https://res.cloudinary.com/test-cloud/image/upload/v1/${params.publicId}.png`,
            version: '1',
            format: 'png',
            width: 48,
            height: 48,
            bytes: params.buffer.length,
          };
        },
      });

      const req1Promise = uploadBuffer(srv.baseUrl, seller.token, png);
      // Wait briefly for req1 to enter active provider upload
      await new Promise((r) => setTimeout(r, 30));

      const req2TimedOutPromise = uploadBuffer(srv.baseUrl, seller.token, png);
      await new Promise((r) => setTimeout(r, 15));

      // req3 hits queue full (maxQueue=1) -> 429 immediately
      const req3Rejected = await uploadBuffer(srv.baseUrl, seller.token, png);
      assert.equal(req3Rejected.status, 429);

      // Wait for req2 to time out in queue (503)
      const req2TimedOut = await req2TimedOutPromise;
      assert.equal(req2TimedOut.status, 503);

      // Client cancellation while queued does not consume slot
      const ac = new AbortController();
      const formCancel = new FormData();
      formCancel.append('image', new Blob([png], { type: 'image/png' }), 'cancel.png');
      const reqCancelledPromise = fetch(`${srv.baseUrl}/media/products/upload`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${seller.token}` },
        body: formCancel,
        signal: ac.signal,
      }).catch((e) => e);
      await new Promise((r) => setTimeout(r, 15));
      ac.abort();
      await reqCancelledPromise;

      // Release req1 and ensure subsequent upload succeeds immediately without leaked slot
      releaseHolder();
      const req1Res = await req1Promise;
      assert.equal(req1Res.status, 201);

      const followUp = await uploadBuffer(srv.baseUrl, seller.token, png);
      assert.equal(followUp.status, 201);
      assert.deepEqual(mediaService.getUploadAdmissionStats(), { active: 0, queued: 0 });
    } finally {
      if (prevConc === undefined) delete process.env.MEDIA_MAX_CONCURRENT_UPLOADS;
      else process.env.MEDIA_MAX_CONCURRENT_UPLOADS = prevConc;
      if (prevQueue === undefined) delete process.env.MEDIA_MAX_UPLOAD_QUEUE;
      else process.env.MEDIA_MAX_UPLOAD_QUEUE = prevQueue;
      if (prevQueueTimeout === undefined) delete process.env.MEDIA_UPLOAD_QUEUE_TIMEOUT_MS;
      else process.env.MEDIA_UPLOAD_QUEUE_TIMEOUT_MS = prevQueueTimeout;
    }
  });
});
