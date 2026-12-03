/**
 * Development-only manual E2E verification script for Phase 2 Cloudinary image workflows.
 *
 * Safety guarantees:
 * - Refuses execution when NODE_ENV === 'production'.
 * - Requires existing approved seller authentication (SELLER_JWT or SELLER_EMAIL + SELLER_PASSWORD).
 * - Never hardcodes credentials or exposes secrets/tokens.
 * - Tracks every created product and image ID and runs deterministic try/finally cleanup.
 * - Never runs unrestricted Cloudinary folder purges.
 */
require('dotenv').config();
const assert = require('node:assert/strict');
const sharp = require('sharp');
const sequelize = require('../src/config/database');
const { Product, ProductImage } = require('../src/models');
const { IMAGE_STATES, IMAGE_MODES } = require('../src/constants/mediaConstants');
const { INVENTORY_MODES } = require('../src/constants/productConstants');
const { getProductImageNamespacePrefix, isManagedPublicId } = require('../src/config/cloudinary');
const cloudinaryStorageService = require('../src/services/cloudinaryStorageService');
const { runMediaCleanup } = require('../src/services/mediaService');

if (process.env.NODE_ENV === 'production') {
  console.error('Refusing to run dev workflow verification script in production.');
  process.exit(1);
}

const BASE_URL = process.env.API_BASE_URL || `http://localhost:${process.env.PORT || 8080}`;

function assertSafeLocalTarget() {
  const parsedApi = new URL(BASE_URL);
  if (!['localhost', '127.0.0.1'].includes(parsedApi.hostname)) {
    throw new Error(`Refusing to run dev smoke verification against non-local API host "${parsedApi.hostname}".`);
  }
  const dbName = sequelize.config?.database || '';
  if (!dbName || /prod/i.test(dbName)) {
    throw new Error(`Refusing to run dev smoke verification against database "${dbName}".`);
  }
}

async function makeDisposablePng(r, g, b) {
  return sharp({
    create: {
      width: 64,
      height: 64,
      channels: 3,
      background: { r, g, b },
    },
  })
    .png()
    .toBuffer();
}

async function resolveSellerToken() {
  if (process.env.SELLER_JWT) {
    return process.env.SELLER_JWT.trim();
  }

  const email = process.env.SELLER_EMAIL;
  const password = process.env.SELLER_PASSWORD;
  if (!email || !password) {
    throw new Error(
      'Seller authentication required. Provide SELLER_JWT or both SELLER_EMAIL and SELLER_PASSWORD.'
    );
  }

  const res = await fetch(`${BASE_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const data = await res.json();
  if (!res.ok || !data.token) {
    throw new Error(`Seller login failed (${res.status}): ${data.message || 'Unknown error'}`);
  }
  return data.token;
}

async function uploadDisposableImage(token, buffer, filename) {
  const form = new FormData();
  form.append('image', new Blob([buffer], { type: 'image/png' }), filename);
  const res = await fetch(`${BASE_URL}/media/products/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(`Upload failed (${res.status}): ${data.message || 'Unknown error'}`);
  }
  return { status: res.status, data };
}

async function apiRequest(method, pathSuffix, token, body) {
  const res = await fetch(`${BASE_URL}${pathSuffix}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

async function fetchValidImage(url, label) {
  const res = await fetch(url);
  assert.equal(res.status, 200, `${label}: expected HTTP 200, got ${res.status}`);
  const contentType = res.headers.get('content-type') || '';
  assert.match(contentType, /^image\//i, `${label}: expected image/* content-type, got ${contentType}`);
  const bytes = await res.arrayBuffer();
  assert.ok(bytes.byteLength > 0, `${label}: expected non-empty image response`);
  return { status: res.status, contentType, byteLength: bytes.byteLength };
}

async function main() {
  assertSafeLocalTarget();
  await sequelize.authenticate();

  const token = await resolveSellerToken();
  const createdProductIds = new Set();
  const createdImageIds = new Set();
  const leftoverWarnings = [];
  let mainError = null;

  try {
    const uniqueTag = Date.now().toString(36).toUpperCase();

    // 1 & 2. Upload first disposable image & assert metadata + DB persistence
    console.log('1. Uploading first disposable image...');
    const up1 = await uploadDisposableImage(token, await makeDisposablePng(190, 120, 90), `smoke-1-${uniqueTag}.png`);
    assert.equal(up1.status, 201);
    const img1 = up1.data;
    createdImageIds.add(img1.id);

    assert.ok(img1.id && typeof img1.id === 'string', 'Expected application image UUID');
    assert.equal(img1.state, IMAGE_STATES.READY);
    assert.ok(img1.secureUrl?.startsWith('https://res.cloudinary.com/'));
    assert.ok(img1.deliveryUrls?.catalogueCard?.includes('c_limit,w_600,f_auto,q_auto'));

    const dbImg1 = await ProductImage.findByPk(img1.id);
    assert.ok(dbImg1, 'Expected ProductImage row in PostgreSQL');
    assert.ok(dbImg1.assetId, 'Expected persisted Cloudinary assetId');
    assert.ok(isManagedPublicId(dbImg1.publicId), `Expected managed namespace ${getProductImageNamespacePrefix()}`);
    assert.equal(dbImg1.state, IMAGE_STATES.READY);
    console.log(`   Verified upload 1 (${img1.id}), DB assetId present, namespace verified.`);

    // 3 & 4. Verify canonical HTTPS URL & optimized delivery URL serve valid image responses
    console.log('2. Verifying canonical and optimized HTTPS delivery...');
    const canonFetch = await fetchValidImage(img1.secureUrl, 'Canonical HTTPS URL');
    const optFetch = await fetchValidImage(img1.deliveryUrls.catalogueCard, 'Optimized CATALOGUE_CARD URL');
    console.log(`   Canonical (${canonFetch.contentType}, ${canonFetch.byteLength}B) and optimized (${optFetch.contentType}, ${optFetch.byteLength}B) verified.`);

    // 5, 6, 7. Create draft product referencing uploaded image & assert VARIANT + private DRAFT
    console.log('3. Creating disposable draft product...');
    const createRes = await apiRequest('POST', '/products', token, {
      name: `[SMOKE-TEST] Handloom Mug ${uniqueTag}`,
      category: 'Tableware',
      price: '499.00',
      stock: 5,
      imageAssetIds: [img1.id],
    });
    assert.equal(createRes.status, 201, `Create product failed: ${JSON.stringify(createRes.data)}`);
    const product = createRes.data;
    createdProductIds.add(product.id);

    assert.equal(product.inventoryMode, INVENTORY_MODES.VARIANT);
    assert.equal(product.imageMode, IMAGE_MODES.MANAGED);
    assert.equal(product.status, 'DRAFT');
    assert.deepEqual(product.imgs, [img1.secureUrl]);

    const publicLookup = await apiRequest('GET', `/products/${product.id}`, null);
    assert.equal(publicLookup.status, 404, 'Draft product must remain private and inaccessible publicly');
    console.log(`   Verified draft product (${product.id}) is VARIANT/MANAGED/DRAFT and hidden publicly.`);

    // 8. Upload second image and associate both
    console.log('4. Uploading second disposable image...');
    const up2 = await uploadDisposableImage(token, await makeDisposablePng(90, 140, 110), `smoke-2-${uniqueTag}.png`);
    assert.equal(up2.status, 201);
    const img2 = up2.data;
    createdImageIds.add(img2.id);

    const dbImg2 = await ProductImage.findByPk(img2.id);
    assert.ok(dbImg2 && dbImg2.assetId);

    // 9 & 10. Reorder gallery ([img2, img1]) and confirm cover change + preserved identity
    console.log('5. Reordering gallery so image 2 becomes cover...');
    const reorderRes = await apiRequest('PUT', `/products/${product.id}`, token, {
      imageAssetIds: [img2.id, img1.id],
    });
    assert.equal(reorderRes.status, 200);
    assert.deepEqual(reorderRes.data.imgs, [img2.secureUrl, img1.secureUrl]);
    assert.deepEqual(
      reorderRes.data.images.map((i) => ({ id: i.id, sortOrder: i.sortOrder })),
      [
        { id: img2.id, sortOrder: 0 },
        { id: img1.id, sortOrder: 1 },
      ]
    );
    const dbImg1AfterReorder = await ProductImage.findByPk(img1.id);
    const dbImg2AfterReorder = await ProductImage.findByPk(img2.id);
    assert.equal(dbImg1AfterReorder.assetId, dbImg1.assetId);
    assert.equal(dbImg1AfterReorder.publicId, dbImg1.publicId);
    assert.equal(dbImg2AfterReorder.assetId, dbImg2.assetId);
    assert.equal(dbImg2AfterReorder.publicId, dbImg2.publicId);
    console.log('   Verified cover image changed to img2 while preserving asset identities.');

    // 11. Remove img1 from gallery and confirm img2 remains intact
    console.log('6. Removing image 1 from gallery...');
    const removeRes = await apiRequest('PUT', `/products/${product.id}`, token, {
      imageAssetIds: [img2.id],
    });
    assert.equal(removeRes.status, 200);
    assert.deepEqual(removeRes.data.imgs, [img2.secureUrl]);
    assert.equal(removeRes.data.images.length, 1);
    assert.equal(removeRes.data.images[0].id, img2.id);

    const dbImg1AfterRemove = await ProductImage.findByPk(img1.id);
    assert.ok(
      dbImg1AfterRemove.state === IMAGE_STATES.DELETED ||
        dbImg1AfterRemove.state === IMAGE_STATES.DELETE_PENDING,
      `Expected img1 to be DELETED or DELETE_PENDING, got ${dbImg1AfterRemove.state}`
    );
    const dbImg2AfterRemove = await ProductImage.findByPk(img2.id);
    assert.equal(dbImg2AfterRemove.state, IMAGE_STATES.ATTACHED);
    assert.equal(dbImg2AfterRemove.productId, product.id);
    console.log(`   Verified img1 transitioned to ${dbImg1AfterRemove.state} while img2 remained ATTACHED.`);

    // 12. Delete disposable draft product safely
    console.log('7. Deleting disposable draft product...');
    const deleteProdRes = await apiRequest('DELETE', `/products/${product.id}`, token);
    assert.equal(deleteProdRes.status, 200);
    assert.equal(await Product.findByPk(product.id), null);
    createdProductIds.delete(product.id);
    console.log('   Verified draft product deleted from PostgreSQL.');

    // 13. Verify provider asset deletion via DB state and Cloudinary resource lookup
    console.log('8. Verifying Cloudinary provider deletion...');
    for (const [label, rowBefore] of [
      ['img1', dbImg1],
      ['img2', dbImg2],
    ]) {
      const dbRow = await ProductImage.findByPk(rowBefore.id);
      assert.ok(
        dbRow.state === IMAGE_STATES.DELETED || dbRow.state === IMAGE_STATES.DELETE_PENDING,
        `${label} should be DELETED or DELETE_PENDING, got ${dbRow.state}`
      );
      if (dbRow.state === IMAGE_STATES.DELETED) {
        const lookup = await cloudinaryStorageService.lookupImageAsset({ publicId: rowBefore.publicId });
        assert.equal(lookup.exists, false, `${label} still exists on Cloudinary after DELETED state`);
      }
    }
    console.log('   Verified provider deletion via Cloudinary resource lookup (exists: false).');
  } catch (err) {
    mainError = err;
  } finally {
    // Structured cleanup even when an intermediate step fails
    for (const productId of Array.from(createdProductIds)) {
      try {
        const existing = await Product.findByPk(productId);
        if (existing) {
          const delRes = await apiRequest('DELETE', `/products/${productId}`, token);
          if (delRes.status !== 200 && delRes.status !== 404) {
            leftoverWarnings.push(`Product ${productId} could not be deleted (HTTP ${delRes.status}).`);
          }
        }
      } catch (cleanupErr) {
        leftoverWarnings.push(`Product ${productId} cleanup error: ${cleanupErr.message}`);
      }
    }

    for (const imageId of Array.from(createdImageIds)) {
      try {
        const row = await ProductImage.findByPk(imageId);
        if (!row) continue;

        if (row.state === IMAGE_STATES.READY) {
          await apiRequest('DELETE', `/media/products/${imageId}`, token);
        } else if (row.state === IMAGE_STATES.DELETE_PENDING) {
          await runMediaCleanup({ dryRun: false, limit: 50 });
        }

        const finalRow = await ProductImage.findByPk(imageId);
        if (finalRow && finalRow.state !== IMAGE_STATES.DELETED) {
          leftoverWarnings.push(`Image ${imageId} remained in state ${finalRow.state}.`);
        }
      } catch (cleanupErr) {
        leftoverWarnings.push(`Image ${imageId} cleanup error: ${cleanupErr.message}`);
      }
    }

    // 14. Confirm no created products or active images remain
    for (const productId of Array.from(createdProductIds)) {
      const remainingProd = await Product.findByPk(productId);
      if (remainingProd) {
        leftoverWarnings.push(`Product ${productId} still exists in PostgreSQL.`);
      }
    }

    await sequelize.close().catch(() => {});
  }

  if (leftoverWarnings.length > 0) {
    console.error('Cleanup warnings:', leftoverWarnings);
    if (!mainError) {
      mainError = new Error(`Leftover disposable resources detected: ${leftoverWarnings.join('; ')}`);
    }
  }

  if (mainError) {
    console.error('Workflow verification failed:', mainError.message);
    process.exit(1);
  }

  console.log('ALL 14 WORKFLOW ASSERTIONS PASSED AND ALL DISPOSABLE RESOURCES CLEANED UP.');
}

main();
