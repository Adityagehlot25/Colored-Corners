const crypto = require('crypto');

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL || 'postgres://sidchauhan@127.0.0.1:5432/colored_corners_test';

// Configure isolated test environment BEFORE loading Sequelize / models / server
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = TEST_DATABASE_URL;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-only-jwt-secret-key-do-not-use-in-prod';
process.env.RAZORPAY_KEY_ID = process.env.RAZORPAY_KEY_ID || 'rzp_test_dummy_key';
process.env.RAZORPAY_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET || 'rzp_test_dummy_secret';
process.env.FRONTEND_URL = 'http://localhost:5173';
process.env.PRODUCT_REVIEWS_ENABLED = 'false';
process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
process.env.CLOUDINARY_API_KEY = 'test-cloudinary-key-123';
process.env.CLOUDINARY_API_SECRET = 'test-cloudinary-secret-xyz-never-expose';
process.env.CLOUDINARY_FOLDER_ROOT = 'coloured-corners';
process.env.CLOUDINARY_ENV_NAMESPACE = 'test';

// Stub external Razorpay, email, and Cloudinary storage services before loading controllers/server
const paymentServicePath = require.resolve('../../src/services/paymentService');
const sendEmailPath = require.resolve('../../src/utils/sendEmail');
const storageServicePath = require.resolve('../../src/services/cloudinaryStorageService');
const realStorageService = require('../../src/services/cloudinaryStorageService');

const emailLog = [];
let customSendEmailHandler = null;
let rzpCounter = 1;

const storageMockState = {
  uploadCalls: [],
  destroyCalls: [],
  assets: new Map(),
  assetCounter: 1,
  overrides: {},
};

function setSendEmailHandler(handler) {
  customSendEmailHandler = handler;
}

function setStorageServiceOverrides(overrides = {}) {
  storageMockState.overrides = { ...overrides };
}

function resetStorageMock() {
  storageMockState.uploadCalls = [];
  storageMockState.destroyCalls = [];
  storageMockState.assets.clear();
  storageMockState.assetCounter = 1;
  storageMockState.overrides = {};
}

require.cache[paymentServicePath] = {
  id: paymentServicePath,
  filename: paymentServicePath,
  loaded: true,
  exports: {
    createRzpOrder: async (amount, receiptId) => ({
      id: `order_test_${rzpCounter++}`,
      amount: Math.round(amount * 100),
      currency: 'INR',
      receipt: receiptId,
    }),
  },
};

require.cache[sendEmailPath] = {
  id: sendEmailPath,
  filename: sendEmailPath,
  loaded: true,
  exports: async (options) => {
    if (customSendEmailHandler) {
      return await customSendEmailHandler(options, emailLog);
    }
    emailLog.push(options);
    return { mocked: true };
  },
};

require.cache[storageServicePath] = {
  id: storageServicePath,
  filename: storageServicePath,
  loaded: true,
  exports: {
    ProviderStorageError: realStorageService.ProviderStorageError,
    isConfigured: () => {
      if (storageMockState.overrides.isConfigured) {
        return storageMockState.overrides.isConfigured();
      }
      return realStorageService.isConfigured();
    },
    assertConfigured: () => {
      if (storageMockState.overrides.assertConfigured) {
        return storageMockState.overrides.assertConfigured();
      }
      return realStorageService.assertConfigured();
    },
    uploadImageBuffer: async (params) => {
      storageMockState.uploadCalls.push({
        publicId: params.publicId,
        format: params.format,
        bytes: params.buffer?.length || 0,
      });
      if (storageMockState.overrides.uploadImageBuffer) {
        return await storageMockState.overrides.uploadImageBuffer(params, storageMockState);
      }
      const seqNum = storageMockState.assetCounter++;
      const ext = params.format === 'jpeg' ? 'jpg' : params.format;
      const cloudName = process.env.CLOUDINARY_CLOUD_NAME || 'test-cloud';
      const asset = {
        assetId: `mock_asset_${seqNum}_${crypto.randomBytes(4).toString('hex')}`,
        publicId: params.publicId,
        secureUrl: `https://res.cloudinary.com/${cloudName}/image/upload/v170000000${seqNum}/${params.publicId}.${ext}`,
        version: `170000000${seqNum}`,
        format: ext,
        width: 800,
        height: 600,
        bytes: params.buffer.length,
      };
      storageMockState.assets.set(params.publicId, asset);
      return asset;
    },
    lookupImageAsset: async (params) => {
      if (storageMockState.overrides.lookupImageAsset) {
        return await storageMockState.overrides.lookupImageAsset(params, storageMockState);
      }
      const asset = storageMockState.assets.get(params.publicId);
      return asset ? { exists: true, asset } : { exists: false };
    },
    destroyImageAsset: async (params) => {
      storageMockState.destroyCalls.push({ publicId: params.publicId });
      if (storageMockState.overrides.destroyImageAsset) {
        return await storageMockState.overrides.destroyImageAsset(params, storageMockState);
      }
      const existed = storageMockState.assets.delete(params.publicId);
      return {
        deleted: existed,
        notFound: !existed,
        result: existed ? 'ok' : 'not found',
      };
    },
  },
};

const { sequelize, User, Product } = require('../../src/models');
const { runMigrations } = require('../../src/migrations/migrator');
const { generateToken } = require('../../src/utils/jwt');
const { app } = require('../../server');

const FORBIDDEN_NON_TEST_DATABASES = new Set([
  'colored_corners_dev_v2',
  'colored_corners',
  'postgres',
  'template0',
  'template1',
]);

function assertIsolatedTestDatabase(targetSequelize = sequelize) {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error(
      `SAFETY ABORT: Refusing destructive test DB operation when NODE_ENV="${process.env.NODE_ENV}".`
    );
  }

  const dbName = targetSequelize.config?.database || '';
  const host = targetSequelize.config?.host || '';

  if (
    !dbName ||
    FORBIDDEN_NON_TEST_DATABASES.has(dbName) ||
    !/^colored_corners[a-z0-9_]*_test$/i.test(dbName)
  ) {
    throw new Error(
      `SAFETY ABORT: Refusing to run tests against non-isolated database "${dbName}".`
    );
  }

  if (host && host !== '127.0.0.1' && host !== 'localhost') {
    throw new Error(
      `SAFETY ABORT: Refusing to run destructive test operations against non-local host "${host}".`
    );
  }

  return dbName;
}

async function verifyLiveIsolatedDatabaseConnection(targetSequelize = sequelize) {
  const expectedDb = assertIsolatedTestDatabase(targetSequelize);
  const [rows] = await targetSequelize.query('SELECT current_database() AS db;');
  const actualDb = rows?.[0]?.db || '';
  if (
    actualDb !== expectedDb ||
    FORBIDDEN_NON_TEST_DATABASES.has(actualDb) ||
    !/^colored_corners[a-z0-9_]*_test$/i.test(actualDb)
  ) {
    throw new Error(
      `SAFETY ABORT: Live connection target "${actualDb}" does not match isolated test database "${expectedDb}".`
    );
  }
}

async function ensureTestSchema() {
  assertIsolatedTestDatabase();
  await sequelize.authenticate();
  await verifyLiveIsolatedDatabaseConnection();
  await runMigrations(sequelize);
}

async function resetTestData() {
  assertIsolatedTestDatabase();
  await verifyLiveIsolatedDatabaseConnection();
  emailLog.length = 0;
  customSendEmailHandler = null;
  resetStorageMock();
  await sequelize.query(`
    TRUNCATE TABLE
      "inventory_reservations",
      "reviews",
      "cart_items",
      "carts",
      "order_items",
      "orders",
      "product_images",
      "product_variants",
      "products",
      "users"
    RESTART IDENTITY CASCADE;
  `);
}

async function startTestHttpServer() {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((res) => server.close(res)),
      });
    });
  });
}

async function createTestUser({
  email,
  password = 'Password123!',
  firstName = 'Test',
  lastName = 'User',
  role = 'CUSTOMER',
  emailStatus = 'VERIFIED',
  isSuspended = false,
  isApprovedSeller = false,
  sellerApprovedBy = null,
} = {}) {
  const uniqueSuffix = crypto.randomBytes(4).toString('hex');
  const user = await User.create({
    email: email || `user_${uniqueSuffix}@test.local`,
    passwordHash: password,
    firstName,
    lastName,
    role,
    authProvider: 'local',
    emailStatus,
    isSuspended,
    isApprovedSeller,
    sellerApprovedAt: isApprovedSeller ? new Date() : null,
    sellerApprovedBy,
  });
  return {
    user,
    token: generateToken(user),
    password,
  };
}

async function createLegacyProduct({
  sellerId,
  sku,
  name = 'Legacy Handcrafted Item',
  desc = 'Legacy description',
  price = '499.00',
  pStock = 10,
  status = 'ACTIVE',
  category = 'Apparel',
  isPre = false,
  imgs = ['https://example.com/legacy.jpg'],
  facets = { material: 'Cotton' },
}) {
  const uniqueSuffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return Product.create({
    sellerId,
    sku: sku || `LEG-${uniqueSuffix}`,
    name,
    desc,
    price,
    pStock,
    status,
    category,
    isPre,
    inventoryMode: 'LEGACY',
    imgs,
    facets,
  });
}

async function jsonRequest(baseUrl, method, path, { body, token, headers = {} } = {}) {
  const reqHeaders = { ...headers };
  if (token) {
    reqHeaders.Authorization = `Bearer ${token}`;
  }
  if (body !== undefined) {
    reqHeaders['Content-Type'] = 'application/json';
  }

  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: reqHeaders,
    body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });

  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }

  return { status: res.status, data, headers: res.headers };
}

module.exports = {
  TEST_DATABASE_URL,
  sequelize,
  emailLog,
  setSendEmailHandler,
  storageMockState,
  setStorageServiceOverrides,
  resetStorageMock,
  assertIsolatedTestDatabase,
  verifyLiveIsolatedDatabaseConnection,
  ensureTestSchema,
  resetTestData,
  startTestHttpServer,
  createTestUser,
  createLegacyProduct,
  jsonRequest,
};
