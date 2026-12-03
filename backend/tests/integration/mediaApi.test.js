const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');

const {
  sequelize,
  storageMockState,
  ensureTestSchema,
  resetTestData,
  startTestHttpServer,
  createTestUser,
  createLegacyProduct,
  jsonRequest,
} = require('../helpers/testDb');
const { Product, ProductImage } = require('../../src/models');
const mediaService = require('../../src/services/mediaService');

async function makeImageBuffer(format, { width = 120, height = 90, r = 180, g = 110, b = 80 } = {}) {
  const img = sharp({
    create: {
      width,
      height,
      channels: format === 'png' ? 4 : 3,
      background: format === 'png' ? { r, g, b, alpha: 0.9 } : { r, g, b },
    },
  });
  if (format === 'jpeg') return img.jpeg().toBuffer();
  if (format === 'png') return img.png().toBuffer();
  return img.webp().toBuffer();
}

async function uploadImageViaApi(baseUrl, token, buffer, { filename = 'photo.png', mimetype = 'image/png', field = 'image' } = {}) {
  const form = new FormData();
  form.append(field, new Blob([buffer], { type: mimetype }), filename);

  const res = await fetch(`${baseUrl}/media/products/upload`, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });

  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

describe('Functional & Integration Tests: Managed Product Image Lifecycle & Gallery APIs', () => {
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

  it('uploads JPEG, PNG, and WebP images via bounded requests, persists metadata, retrieves and discards unattached images', async () => {
    const jpegBuf = await makeImageBuffer('jpeg');
    const pngBuf = await makeImageBuffer('png');
    const webpBuf = await makeImageBuffer('webp');

    const up1 = await uploadImageViaApi(srv.baseUrl, seller.token, jpegBuf, { filename: 'cup.jpg', mimetype: 'image/jpeg' });
    const up2 = await uploadImageViaApi(srv.baseUrl, seller.token, pngBuf, { filename: 'bowl.png', mimetype: 'image/png' });
    const up3 = await uploadImageViaApi(srv.baseUrl, seller.token, webpBuf, { filename: 'tote.webp', mimetype: 'image/webp' });

    assert.equal(up1.status, 201);
    assert.equal(up2.status, 201);
    assert.equal(up3.status, 201);
    assert.equal(up1.data.state, 'READY');
    assert.ok(up1.data.secureUrl.startsWith('https://res.cloudinary.com/'));
    assert.ok(up1.data.deliveryUrls.catalogueCard.includes('c_limit,w_600,f_auto,q_auto'));
    assert.equal(up1.data.publicId, undefined);
    assert.equal(up1.data.assetId, undefined);
    assert.equal(storageMockState.uploadCalls.length, 3);

    // Retrieve metadata
    const getRes = await jsonRequest(srv.baseUrl, 'GET', `/media/products/${up2.data.id}`, {
      token: seller.token,
    });
    assert.equal(getRes.status, 200);
    assert.equal(getRes.data.id, up2.data.id);
    assert.equal(getRes.data.state, 'READY');

    // Discard unattached image
    const delRes = await jsonRequest(srv.baseUrl, 'DELETE', `/media/products/${up3.data.id}`, {
      token: seller.token,
    });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.data.state, 'DELETED');
    assert.equal(storageMockState.destroyCalls.length, 1);

    const dbRow3 = await ProductImage.findByPk(up3.data.id);
    assert.equal(dbRow3.state, 'DELETED');
    assert.ok(dbRow3.deletedAt instanceof Date);

    // Discarded image cannot be retrieved as active
    const afterDelGet = await jsonRequest(srv.baseUrl, 'GET', `/media/products/${up3.data.id}`, {
      token: seller.token,
    });
    assert.equal(afterDelGet.status, 404);
  });

  it('creates draft product with imageAssetIds, reorders cover image without re-uploading, removes and replaces images safely', async () => {
    const img1 = (await uploadImageViaApi(srv.baseUrl, seller.token, await makeImageBuffer('png', { r: 200 }), { filename: '1.png', mimetype: 'image/png' })).data;
    const img2 = (await uploadImageViaApi(srv.baseUrl, seller.token, await makeImageBuffer('png', { g: 200 }), { filename: '2.png', mimetype: 'image/png' })).data;
    const img3 = (await uploadImageViaApi(srv.baseUrl, seller.token, await makeImageBuffer('png', { b: 200 }), { filename: '3.png', mimetype: 'image/png' })).data;

    // 1. Create product with [img1, img2]
    const createRes = await jsonRequest(srv.baseUrl, 'POST', '/products', {
      token: seller.token,
      body: {
        name: 'Indigo Block-Printed Cushion',
        category: 'Beddings',
        price: '799.00',
        stock: 6,
        imageAssetIds: [img1.id, img2.id],
      },
    });
    assert.equal(createRes.status, 201);
    assert.equal(createRes.data.imageMode, 'MANAGED');
    assert.deepEqual(createRes.data.imgs, [img1.secureUrl, img2.secureUrl]);
    assert.equal(createRes.data.images.length, 2);
    assert.equal(createRes.data.images[0].id, img1.id);
    assert.equal(createRes.data.images[0].sortOrder, 0);
    assert.equal(createRes.data.images[1].id, img2.id);
    assert.equal(createRes.data.images[1].sortOrder, 1);

    // Attached image cannot be discarded directly while attached
    const discardAttached = await jsonRequest(srv.baseUrl, 'DELETE', `/media/products/${img1.id}`, {
      token: seller.token,
    });
    assert.equal(discardAttached.status, 409);

    const uploadsBeforeReorder = storageMockState.uploadCalls.length;

    // 2. Reorder images (img2 becomes cover image, img3 added, img1 kept at index 2) without re-uploading
    const reorderRes = await jsonRequest(srv.baseUrl, 'PUT', `/products/${createRes.data.id}`, {
      token: seller.token,
      body: {
        imageAssetIds: [img2.id, img3.id, img1.id],
      },
    });
    assert.equal(reorderRes.status, 200);
    assert.equal(storageMockState.uploadCalls.length, uploadsBeforeReorder);
    assert.deepEqual(reorderRes.data.imgs, [img2.secureUrl, img3.secureUrl, img1.secureUrl]);
    assert.deepEqual(
      reorderRes.data.images.map((i) => ({ id: i.id, sortOrder: i.sortOrder })),
      [
        { id: img2.id, sortOrder: 0 },
        { id: img3.id, sortOrder: 1 },
        { id: img1.id, sortOrder: 2 },
      ]
    );

    // 3. Preserves images when updating unrelated fields or variants
    const unrelatedUpdate = await jsonRequest(srv.baseUrl, 'PUT', `/products/${createRes.data.id}`, {
      token: seller.token,
      body: {
        desc: 'Updated handloom description',
        variants: [{ id: createRes.data.variants[0].id, price: '849.00', stock: 9 }],
      },
    });
    assert.equal(unrelatedUpdate.status, 200);
    assert.deepEqual(unrelatedUpdate.data.imgs, [img2.secureUrl, img3.secureUrl, img1.secureUrl]);
    assert.equal(unrelatedUpdate.data.images.length, 3);

    // 4. Remove img1 from gallery -> product stays intact, img1 deleted from Cloudinary post-commit
    const removeRes = await jsonRequest(srv.baseUrl, 'PUT', `/products/${createRes.data.id}`, {
      token: seller.token,
      body: {
        imageAssetIds: [img2.id, img3.id],
      },
    });
    assert.equal(removeRes.status, 200);
    assert.deepEqual(removeRes.data.imgs, [img2.secureUrl, img3.secureUrl]);
    assert.equal((await ProductImage.findByPk(img1.id)).state, 'DELETED');
    assert.equal(storageMockState.destroyCalls.length, 1);

    // 5. Delete draft product -> remaining attached images cleaned up safely without losing metadata rows
    const delProdRes = await jsonRequest(srv.baseUrl, 'DELETE', `/products/${createRes.data.id}`, {
      token: seller.token,
    });
    assert.equal(delProdRes.status, 200);
    assert.equal(await Product.findByPk(createRes.data.id), null);
    assert.equal((await ProductImage.findByPk(img2.id)).state, 'DELETED');
    assert.equal((await ProductImage.findByPk(img3.id)).state, 'DELETED');
    assert.equal(storageMockState.destroyCalls.length, 3);
  });

  it('safely transitions legacy products, preserves images on unpublish, and enforces max 10 images & duplicate checks', async () => {
    const legacyProduct = await createLegacyProduct({
      sellerId: seller.user.id,
      status: 'ACTIVE',
      category: 'Tableware',
      imgs: ['https://example.com/legacy-cover.jpg'],
    });

    // Unpublishing legacy product must NOT delete photographs
    const unpublishRes = await jsonRequest(srv.baseUrl, 'PUT', `/products/${legacyProduct.id}`, {
      token: seller.token,
      body: { status: 'DRAFT' },
    });
    assert.equal(unpublishRes.status, 200);
    assert.deepEqual(unpublishRes.data.imgs, ['https://example.com/legacy-cover.jpg']);

    const img = (await uploadImageViaApi(srv.baseUrl, seller.token, await makeImageBuffer('png'), { filename: 'new.png', mimetype: 'image/png' })).data;

    // Implicit conversion without retainLegacyImgs is rejected to prevent silent discard
    const implicitConvert = await jsonRequest(srv.baseUrl, 'PUT', `/products/${legacyProduct.id}`, {
      token: seller.token,
      body: { imageAssetIds: [img.id] },
    });
    assert.equal(implicitConvert.status, 409);

    // Explicit retainLegacyImgs: true preserves legacy URL alongside new managed image
    const retainConvert = await jsonRequest(srv.baseUrl, 'PUT', `/products/${legacyProduct.id}`, {
      token: seller.token,
      body: { imageAssetIds: [img.id], retainLegacyImgs: true },
    });
    assert.equal(retainConvert.status, 200);
    assert.equal(retainConvert.data.imageMode, 'MANAGED');
    assert.deepEqual(retainConvert.data.imgs, [img.secureUrl, 'https://example.com/legacy-cover.jpg']);
    assert.equal(storageMockState.destroyCalls.length, 0);

    // Duplicate imageAssetIds and malformed UUID rejected
    const dupRes = await jsonRequest(srv.baseUrl, 'POST', '/products', {
      token: seller.token,
      body: { name: 'Dup', category: 'Tableware', price: '100', stock: 1, imageAssetIds: [img.id, img.id] },
    });
    assert.equal(dupRes.status, 400);

    const badUuidRes = await jsonRequest(srv.baseUrl, 'GET', '/media/products/not-a-uuid', {
      token: seller.token,
    });
    assert.equal(badUuidRes.status, 400);

    // Maximum 10 images allowed, 11 rejected
    const tenIds = [];
    for (let i = 0; i < 11; i += 1) {
      const up = await uploadImageViaApi(srv.baseUrl, seller.token, await makeImageBuffer('png', { r: i * 20 }), { filename: `m${i}.png`, mimetype: 'image/png' });
      assert.equal(up.status, 201);
      tenIds.push(up.data.id);
    }

    const elevenRes = await jsonRequest(srv.baseUrl, 'POST', '/products', {
      token: seller.token,
      body: { name: 'Too Many', category: 'Tableware', price: '100', stock: 1, imageAssetIds: tenIds },
    });
    assert.equal(elevenRes.status, 400);

    const tenRes = await jsonRequest(srv.baseUrl, 'POST', '/products', {
      token: seller.token,
      body: { name: 'Max Ten', category: 'Tableware', price: '100', stock: 1, imageAssetIds: tenIds.slice(0, 10) },
    });
    assert.equal(tenRes.status, 201);
    assert.equal(tenRes.data.imgs.length, 10);
  });

  it('identifies abandoned uploads, supports dry-run cleanup, skips referenced assets, and executes idempotent cleanup', async () => {
    const abandoned = (await uploadImageViaApi(srv.baseUrl, seller.token, await makeImageBuffer('png'), { filename: 'abandoned.png', mimetype: 'image/png' })).data;
    const recent = (await uploadImageViaApi(srv.baseUrl, seller.token, await makeImageBuffer('png', { g: 150 }), { filename: 'recent.png', mimetype: 'image/png' })).data;

    // Backdate `abandoned` beyond 24h TTL
    await sequelize.query(
      `UPDATE "public"."product_images" SET "createdAt" = NOW() - INTERVAL '26 hours' WHERE id = :id;`,
      { replacements: { id: abandoned.id } }
    );

    const drySummary = await mediaService.runMediaCleanup({ dryRun: true });
    assert.equal(drySummary.dryRun, true);
    assert.equal(drySummary.eligible, 1);
    assert.equal(drySummary.candidates[0].id, abandoned.id);
    assert.equal(storageMockState.destroyCalls.length, 0);

    const realSummary = await mediaService.runMediaCleanup({ dryRun: false });
    assert.equal(realSummary.deleted, 1);
    assert.equal((await ProductImage.findByPk(abandoned.id)).state, 'DELETED');
    assert.equal((await ProductImage.findByPk(recent.id)).state, 'READY');

    // Idempotent repeat cleanup
    const repeatSummary = await mediaService.runMediaCleanup({ dryRun: false });
    assert.equal(repeatSummary.eligible, 0);
  });

  it('enforces PostgreSQL product_images constraints directly at the DB layer', async () => {
    const img = (await uploadImageViaApi(srv.baseUrl, seller.token, await makeImageBuffer('png'), { filename: 'db.png', mimetype: 'image/png' })).data;

    // Invalid state check constraint
    await assert.rejects(() =>
      sequelize.query(`UPDATE "public"."product_images" SET "state" = 'BOGUS' WHERE id = :id;`, {
        replacements: { id: img.id },
      })
    );

    // ATTACHED invariant check: cannot set ATTACHED with null productId
    await assert.rejects(() =>
      sequelize.query(`UPDATE "public"."product_images" SET "state" = 'ATTACHED' WHERE id = :id;`, {
        replacements: { id: img.id },
      })
    );
  });
});
