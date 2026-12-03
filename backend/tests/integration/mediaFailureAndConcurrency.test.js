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

    // 1. Provider timeout leaves recoverable DELETE_PENDING record
    setStorageServiceOverrides({
      uploadImageBuffer: async () => {
        const err = new Error('Simulated timeout');
        err.status = 504;
        err.isAppError = true;
        err.isTimeout = true;
        throw err;
      },
    });
    const timeoutRes = await uploadBuffer(srv.baseUrl, seller.token, png);
    assert.equal(timeoutRes.status, 504);

    const pendingRows = await ProductImage.findAll({ where: { uploadedBy: seller.user.id } });
    assert.equal(pendingRows.length, 1);
    assert.equal(pendingRows[0].state, 'DELETE_PENDING');

    // Cleanup recovers timed-out record idempotently (even when provider returns 'not found')
    setStorageServiceOverrides({});
    const cleanupRes = await mediaService.runMediaCleanup({ dryRun: false });
    assert.equal(cleanupRes.alreadyMissing, 1);
    assert.equal((await ProductImage.findByPk(pendingRows[0].id)).state, 'DELETED');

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
});
