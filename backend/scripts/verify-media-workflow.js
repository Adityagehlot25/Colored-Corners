/**
 * Development-only manual verification script for Phase 2 Cloudinary image workflows.
 * Uses existing seller authentication (via SELLER_JWT env or SELLER_EMAIL + SELLER_PASSWORD),
 * never hardcodes credentials, and refuses to run in NODE_ENV=production.
 */
require('dotenv').config();
const sharp = require('sharp');
const { execFile } = require('child_process');
const { promisify } = require('util');
const path = require('path');

const execFileAsync = promisify(execFile);

if (process.env.NODE_ENV === 'production') {
  console.error('Refusing to run dev workflow verification script in production.');
  process.exit(1);
}

const BASE_URL = process.env.API_BASE_URL || `http://localhost:${process.env.PORT || 8080}`;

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
      'Provide SELLER_JWT or both SELLER_EMAIL and SELLER_PASSWORD environment variables.'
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
    throw new Error(`Upload failed (${res.status}): ${data.message}`);
  }
  return data;
}

async function jsonApi(method, pathSuffix, token, body) {
  const res = await fetch(`${BASE_URL}${pathSuffix}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(`${method} ${pathSuffix} failed (${res.status}): ${data.message}`);
  }
  return data;
}

async function main() {
  const token = await resolveSellerToken();

  console.log('1. Uploading first disposable image...');
  const img1 = await uploadDisposableImage(token, await makeDisposablePng(190, 120, 90), 'sample-1.png');
  console.log('   Uploaded image 1:', img1.id, img1.secureUrl);

  console.log('2. Creating draft product referencing uploaded image...');
  const product = await jsonApi('POST', '/products', token, {
    name: 'Phase 2 Workflow Sample Mug',
    category: 'Tableware',
    price: '499.00',
    stock: 5,
    imageAssetIds: [img1.id],
  });
  console.log('   Created draft product:', product.id, 'imgs:', product.imgs);

  console.log('3. Retrieving product and gallery...');
  const fetched = await jsonApi('GET', `/products/seller/${product.id}`, token);
  console.log('   Fetched gallery count:', fetched.images.length);

  console.log('4. Uploading additional disposable image...');
  const img2 = await uploadDisposableImage(token, await makeDisposablePng(90, 140, 110), 'sample-2.png');
  console.log('   Uploaded image 2:', img2.id, img2.secureUrl);

  console.log('5. Reordering images & changing cover image (img2 first)...');
  const reordered = await jsonApi('PUT', `/products/${product.id}`, token, {
    imageAssetIds: [img2.id, img1.id],
  });
  console.log('   Reordered cover image:', reordered.imgs[0]);

  console.log('6. Removing img1 from gallery...');
  const removedImg1 = await jsonApi('PUT', `/products/${product.id}`, token, {
    imageAssetIds: [img2.id],
  });
  console.log('   Remaining gallery count:', removedImg1.images.length);

  console.log('7. Deleting disposable draft product...');
  await jsonApi('DELETE', `/products/${product.id}`, token);
  console.log('   Draft product deleted safely.');

  console.log('8. Running media:cleanup --dry-run...');
  const cleanupScript = path.join(__dirname, 'cleanup-media.js');
  const { stdout } = await execFileAsync(process.execPath, [cleanupScript, '--dry-run']);
  console.log(stdout);
}

main().catch((err) => {
  console.error('Workflow verification failed:', err.message);
  process.exit(1);
});
