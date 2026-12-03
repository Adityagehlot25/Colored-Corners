const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const express = require('express');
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
const { ProductImage } = require('../../src/models');
const { protect, requireInternalSeller } = require('../../src/middlewares/authMiddleware');
const { createMediaUploadLimiter } = require('../../src/middlewares/rateLimiter');
const { uploadSingleProductImage } = require('../../src/middlewares/uploadMiddleware');
const mediaCtrl = require('../../src/controllers/mediaController');

async function makePngBuffer() {
  return sharp({ create: { width: 40, height: 40, channels: 3, background: { r: 120, g: 160, b: 140 } } })
    .png()
    .toBuffer();
}

async function uploadBuffer(baseUrl, token, buffer, { filename = 'img.png', mimetype = 'image/png', field = 'image', extraFields = {} } = {}) {
  const form = new FormData();
  for (const [k, v] of Object.entries(extraFields)) {
    form.append(k, v);
  }
  form.append(field, new Blob([buffer], { type: mimetype }), filename);

  const res = await fetch(`${baseUrl}/media/products/upload`, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });

  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

describe('Security Tests: Media Authorization, File Validation, Bypass Prevention & Resource Guards', () => {
  let srv;
  let customer;
  let sellerA;
  let sellerB;
  let unapprovedSeller;
  let suspendedSeller;
  let unverifiedSeller;
  let admin;

  before(async () => {
    await ensureTestSchema();
    srv = await startTestHttpServer();
  });

  beforeEach(async () => {
    await resetTestData();
    customer = await createTestUser({ role: 'CUSTOMER' });
    sellerA = await createTestUser({ role: 'SELLER', isApprovedSeller: true });
    sellerB = await createTestUser({ role: 'SELLER', isApprovedSeller: true });
    unapprovedSeller = await createTestUser({ role: 'SELLER', isApprovedSeller: false });
    suspendedSeller = await createTestUser({ role: 'SELLER', isApprovedSeller: true, isSuspended: true });
    unverifiedSeller = await createTestUser({ role: 'SELLER', isApprovedSeller: true, emailStatus: 'UNVERIFIED' });
    admin = await createTestUser({ role: 'ADMIN' });
  });

  after(async () => {
    await srv.close();
    await sequelize.close();
  });

  it('enforces authentication, internal-seller policy, and live seller revocation on media routes', async () => {
    const png = await makePngBuffer();
    const expiredToken = jwt.sign(
      { id: sellerA.user.id, role: 'SELLER', emailStatus: 'VERIFIED', isApprovedSeller: true },
      process.env.JWT_SECRET,
      { expiresIn: -10 }
    );

    const uploadChecks = [
      { label: 'Missing JWT', token: null, expected: 401 },
      { label: 'Invalid JWT', token: 'invalid.jwt.token', expected: 401 },
      { label: 'Expired JWT', token: expiredToken, expected: 401 },
      { label: 'Customer', token: customer.token, expected: 403 },
      { label: 'Unapproved seller', token: unapprovedSeller.token, expected: 403 },
      { label: 'Suspended seller', token: suspendedSeller.token, expected: 403 },
      { label: 'Unverified seller', token: unverifiedSeller.token, expected: 403 },
    ];

    for (const chk of uploadChecks) {
      const res = await uploadBuffer(srv.baseUrl, chk.token, png);
      assert.equal(res.status, chk.expected, `${chk.label}: expected ${chk.expected}, got ${res.status}`);
    }

    // Rejected auth requests must never touch Cloudinary or DB
    assert.equal(storageMockState.uploadCalls.length, 0);
    assert.equal(await ProductImage.count(), 0);

    // Live seller revocation blocks subsequent upload even with an existing valid JWT
    await sellerA.user.update({ isApprovedSeller: false });
    const revokedUpload = await uploadBuffer(srv.baseUrl, sellerA.token, png);
    assert.equal(revokedUpload.status, 403);
    assert.equal(storageMockState.uploadCalls.length, 0);
  });

  it('prevents cross-seller image retrieval, deletion, attachment, cross-product reuse, and raw URL bypasses', async () => {
    const png = await makePngBuffer();
    const imgA = (await uploadBuffer(srv.baseUrl, sellerA.token, png)).data;
    assert.ok(imgA?.id);

    // Seller B & Admin cannot inspect or delete Seller A's image (no existence disclosure)
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', `/media/products/${imgA.id}`, { token: sellerB.token })).status, 404);
    assert.equal((await jsonRequest(srv.baseUrl, 'DELETE', `/media/products/${imgA.id}`, { token: sellerB.token })).status, 404);
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', `/media/products/${imgA.id}`, { token: admin.token })).status, 404);

    // Seller B cannot attach Seller A's image to Seller B's product
    const crossCreate = await jsonRequest(srv.baseUrl, 'POST', '/products', {
      token: sellerB.token,
      body: {
        name: 'Hijack Attempt',
        category: 'Tableware',
        price: '500.00',
        stock: 2,
        imageAssetIds: [imgA.id],
      },
    });
    assert.equal(crossCreate.status, 404);
    assert.equal((await ProductImage.findByPk(imgA.id)).state, 'READY');

    // Seller A attaches imgA to Product 1
    const prod1 = await jsonRequest(srv.baseUrl, 'POST', '/products', {
      token: sellerA.token,
      body: {
        name: 'Seller A Product 1',
        category: 'Tableware',
        price: '500.00',
        stock: 2,
        imageAssetIds: [imgA.id],
      },
    });
    assert.equal(prod1.status, 201);

    // Seller A cannot attach imgA simultaneously to Product 2
    const crossProd = await jsonRequest(srv.baseUrl, 'POST', '/products', {
      token: sellerA.token,
      body: {
        name: 'Seller A Product 2',
        category: 'Tableware',
        price: '600.00',
        stock: 2,
        imageAssetIds: [imgA.id],
      },
    });
    assert.equal(crossProd.status, 409);

    // Raw imgs mutation on managed product is rejected
    const rawBypassUpdate = await jsonRequest(srv.baseUrl, 'PUT', `/products/${prod1.data.id}`, {
      token: sellerA.token,
      body: { imgs: ['https://evil.example.com/bypass.jpg'] },
    });
    assert.equal(rawBypassUpdate.status, 409);

    // Raw Cloudinary URL submission in imgs on new product is rejected
    const forgedCloudUrl = await jsonRequest(srv.baseUrl, 'POST', '/products', {
      token: sellerB.token,
      body: {
        name: 'Forged URL Product',
        category: 'Tableware',
        price: '300.00',
        stock: 1,
        imgs: [imgA.secureUrl],
      },
    });
    assert.equal(forgedCloudUrl.status, 400);

    // Client-supplied sellerId or arbitrary publicId rejected
    const forgedId = await jsonRequest(srv.baseUrl, 'POST', '/products', {
      token: sellerB.token,
      body: {
        name: 'Forged Fields',
        category: 'Tableware',
        price: '300.00',
        stock: 1,
        sellerId: sellerA.user.id,
        publicId: 'coloured-corners/prod/products/hack',
      },
    });
    assert.equal(forgedId.status, 400);
  });

  it('rejects malicious, spoofed, oversized, multi-file, unexpected-field, and JSON remote-URL payloads without calling Cloudinary', async () => {
    const png = await makePngBuffer();

    // 1. SVG disguised as PNG & HTML & PDF
    const svgRes = await uploadBuffer(srv.baseUrl, sellerA.token, Buffer.from('<svg onload="alert(1)"></svg>'), {
      filename: 'xss.svg',
      mimetype: 'image/svg+xml',
    });
    assert.equal(svgRes.status, 415);

    const spoofRes = await uploadBuffer(srv.baseUrl, sellerA.token, Buffer.from('<!DOCTYPE html><script>alert(1)</script>'), {
      filename: 'fake.png',
      mimetype: 'image/png',
    });
    assert.equal(spoofRes.status, 415);

    const mimeMismatch = await uploadBuffer(srv.baseUrl, sellerA.token, png, {
      filename: 'real.jpg',
      mimetype: 'image/jpeg',
    });
    assert.equal(mimeMismatch.status, 400);

    // 2. Empty file
    const emptyRes = await uploadBuffer(srv.baseUrl, sellerA.token, Buffer.alloc(0), {
      filename: 'empty.png',
      mimetype: 'image/png',
    });
    assert.equal(emptyRes.status, 400);

    // 3. Oversized (> 5 MiB)
    const oversized = Buffer.concat([png, Buffer.alloc(5 * 1024 * 1024 + 100)]);
    const overRes = await uploadBuffer(srv.baseUrl, sellerA.token, oversized, {
      filename: 'huge.png',
      mimetype: 'image/png',
    });
    assert.equal(overRes.status, 413);

    // 4. Multiple files in one request
    const multiForm = new FormData();
    multiForm.append('image', new Blob([png], { type: 'image/png' }), '1.png');
    multiForm.append('image', new Blob([png], { type: 'image/png' }), '2.png');
    const multiRes = await fetch(`${srv.baseUrl}/media/products/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${sellerA.token}` },
      body: multiForm,
    });
    assert.equal(multiRes.status, 400);

    // 5. Unexpected form field
    const extraFieldRes = await uploadBuffer(srv.baseUrl, sellerA.token, png, {
      extraFields: { publicId: 'attacker-controlled' },
    });
    assert.equal(extraFieldRes.status, 400);

    // 6. Remote URL JSON ingestion attempt on upload endpoint
    const jsonAttempt = await jsonRequest(srv.baseUrl, 'POST', '/media/products/upload', {
      token: sellerA.token,
      body: { url: 'http://169.254.169.254/latest/meta-data/' },
    });
    assert.equal(jsonAttempt.status, 400);

    assert.equal(storageMockState.uploadCalls.length, 0);
    assert.equal(await ProductImage.count(), 0);
  });

  it('enforces upload quota limits, rate limits, and sanitized error responses without leaking credentials', async () => {
    const png = await makePngBuffer();

    // Test per-seller unattached image quota using env override
    const prevQuota = process.env.MEDIA_MAX_UNATTACHED_PER_SELLER;
    process.env.MEDIA_MAX_UNATTACHED_PER_SELLER = '2';
    try {
      assert.equal((await uploadBuffer(srv.baseUrl, sellerA.token, png)).status, 201);
      assert.equal((await uploadBuffer(srv.baseUrl, sellerA.token, png)).status, 201);
      const third = await uploadBuffer(srv.baseUrl, sellerA.token, png);
      assert.equal(third.status, 429);
    } finally {
      if (prevQuota === undefined) delete process.env.MEDIA_MAX_UNATTACHED_PER_SELLER;
      else process.env.MEDIA_MAX_UNATTACHED_PER_SELLER = prevQuota;
    }

    // Test sanitized provider failure response (must not leak CLOUDINARY_API_SECRET)
    setStorageServiceOverrides({
      uploadImageBuffer: async () => {
        throw new Error(`Signature failure with secret=${process.env.CLOUDINARY_API_SECRET}`);
      },
    });
    const failRes = await uploadBuffer(srv.baseUrl, sellerB.token, png);
    assert.equal(failRes.status, 502);
    assert.equal(JSON.stringify(failRes.data).includes(process.env.CLOUDINARY_API_SECRET), false);

    // Verify dedicated upload rate limiter triggers 429 on burst
    const limitedApp = express();
    limitedApp.post(
      '/media/products/upload',
      protect,
      requireInternalSeller,
      createMediaUploadLimiter({ windowMs: 60_000, max: 2 }),
      uploadSingleProductImage,
      mediaCtrl.uploadProductImage
    );
    const limitedServer = await new Promise((resolve) => {
      const s = limitedApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      setStorageServiceOverrides({});
      const url = `http://127.0.0.1:${limitedServer.address().port}`;
      assert.equal((await uploadBuffer(url, sellerB.token, png)).status, 201);
      assert.equal((await uploadBuffer(url, sellerB.token, png)).status, 201);
      assert.equal((await uploadBuffer(url, sellerB.token, png)).status, 429);
    } finally {
      await new Promise((res) => limitedServer.close(res));
    }
  });
});
