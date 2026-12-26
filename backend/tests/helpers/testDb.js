const crypto = require('crypto');

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL || 'postgres://sidchauhan@127.0.0.1:5432/colored_corners_test';

// Configure isolated test environment BEFORE loading Sequelize / models / server
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = TEST_DATABASE_URL;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-only-jwt-secret-key-do-not-use-in-prod';
process.env.RAZORPAY_KEY_ID = process.env.RAZORPAY_KEY_ID || 'rzp_test_dummy_key';
process.env.RAZORPAY_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET || 'rzp_test_dummy_secret';
process.env.RAZORPAY_WEBHOOK_SECRET =
  process.env.RAZORPAY_WEBHOOK_SECRET || 'rzp_test_webhook_secret_dummy';
process.env.FRONTEND_URL = 'http://localhost:5173';
process.env.PRODUCT_REVIEWS_ENABLED = 'false';
process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
process.env.CLOUDINARY_API_KEY = 'test-cloudinary-key-123';
process.env.CLOUDINARY_API_SECRET = 'test-cloudinary-secret-xyz-never-expose';
process.env.CLOUDINARY_FOLDER_ROOT = 'coloured-corners';
process.env.CLOUDINARY_ENV_NAMESPACE = 'test';

// Stub external Razorpay gateway, email, and Cloudinary storage services before loading controllers/server
const gatewayPath = require.resolve('../../src/services/razorpayGateway');
const realGateway = require('../../src/services/razorpayGateway');
const sendEmailPath = require.resolve('../../src/utils/sendEmail');
const storageServicePath = require.resolve('../../src/services/cloudinaryStorageService');
const realStorageService = require('../../src/services/cloudinaryStorageService');

const emailLog = [];
let customSendEmailHandler = null;

const razorpayMockState = {
  orders: new Map(),
  payments: new Map(),
  orderPayments: new Map(),
  paymentRefunds: new Map(),
  createOrderCalls: [],
  fetchPaymentsCalls: [],
  fetchPaymentRefundsCalls: [],
  overrides: {},
  orderCounter: 1,
  paymentCounter: 1,
  refundCounter: 1,
};

function setRazorpayOverrides(overrides = {}) {
  razorpayMockState.overrides = { ...overrides };
}

function resetRazorpayMock() {
  razorpayMockState.orders.clear();
  razorpayMockState.payments.clear();
  razorpayMockState.orderPayments.clear();
  razorpayMockState.paymentRefunds.clear();
  razorpayMockState.createOrderCalls = [];
  razorpayMockState.fetchPaymentsCalls = [];
  razorpayMockState.fetchPaymentRefundsCalls = [];
  razorpayMockState.overrides = {};
  razorpayMockState.orderCounter = 1;
  razorpayMockState.paymentCounter = 1;
  razorpayMockState.refundCounter = 1;
}

function seedMockRzpRefund({
  rzpPaymentId,
  rzpRefundId,
  amountPaise,
  currency = 'INR',
  status = 'processed',
}) {
  const id = rzpRefundId || `rfnd_test_${razorpayMockState.refundCounter++}`;
  const refundObj = {
    id,
    entity: 'refund',
    amount: amountPaise,
    currency,
    payment_id: rzpPaymentId,
    status,
    created_at: Math.floor(Date.now() / 1000),
  };
  const existing = razorpayMockState.paymentRefunds.get(rzpPaymentId) || [];
  const next = [...existing.filter((r) => r.id !== id), refundObj];
  razorpayMockState.paymentRefunds.set(rzpPaymentId, next);
  return refundObj;
}

function seedMockRzpPayment({
  rzpOrderId,
  rzpPaymentId,
  amountPaise,
  currency = 'INR',
  status = 'captured',
  captured = status === 'captured',
  errorCode = null,
  errorDescription = null,
  method = 'upi',
}) {
  const existingOrder = razorpayMockState.orders.get(rzpOrderId);
  const resolvedAmount =
    Number.isInteger(amountPaise) ? amountPaise : existingOrder?.amount || 0;
  const id = rzpPaymentId || `pay_test_${razorpayMockState.paymentCounter++}`;

  const paymentObj = {
    id,
    entity: 'payment',
    amount: resolvedAmount,
    currency,
    status,
    order_id: rzpOrderId,
    method,
    captured,
    error_code: errorCode,
    error_description: errorDescription,
    created_at: Math.floor(Date.now() / 1000),
  };

  razorpayMockState.payments.set(id, paymentObj);
  const existingIds = razorpayMockState.orderPayments.get(rzpOrderId) || [];
  if (!existingIds.includes(id)) {
    razorpayMockState.orderPayments.set(rzpOrderId, [...existingIds, id]);
  }

  if (existingOrder && (status === 'captured' || captured === true)) {
    existingOrder.status = 'paid';
    existingOrder.amount_paid = (existingOrder.amount_paid || 0) + resolvedAmount;
    existingOrder.amount_due = Math.max(0, existingOrder.amount - existingOrder.amount_paid);
  }

  return paymentObj;
}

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

require.cache[gatewayPath] = {
  id: gatewayPath,
  filename: gatewayPath,
  loaded: true,
  exports: {
    ProviderGatewayError: realGateway.ProviderGatewayError,
    normalizeRazorpaySdkError: realGateway.normalizeRazorpaySdkError,
    ordersCreate: async (options, creds) => {
      try {
        razorpayMockState.createOrderCalls.push({ options, creds });
        if (razorpayMockState.overrides.ordersCreate) {
          return await razorpayMockState.overrides.ordersCreate(
            options,
            creds,
            razorpayMockState
          );
        }
        const id = `order_test_${razorpayMockState.orderCounter++}`;
        const orderObj = {
          id,
          entity: 'order',
          amount: options.amount,
          amount_paid: 0,
          amount_due: options.amount,
          currency: options.currency || 'INR',
          receipt: options.receipt,
          status: 'created',
          notes: options.notes || {},
          created_at: Math.floor(Date.now() / 1000),
        };
        razorpayMockState.orders.set(id, orderObj);
        return orderObj;
      } catch (err) {
        throw realGateway.normalizeRazorpaySdkError(err);
      }
    },
    ordersAllByReceipt: async (receipt, creds) => {
      try {
        if (razorpayMockState.overrides.ordersAllByReceipt) {
          return await razorpayMockState.overrides.ordersAllByReceipt(
            receipt,
            creds,
            razorpayMockState
          );
        }
        const items = Array.from(razorpayMockState.orders.values()).filter(
          (o) => o.receipt === receipt
        );
        return { entity: 'collection', count: items.length, items };
      } catch (err) {
        throw realGateway.normalizeRazorpaySdkError(err);
      }
    },
    ordersFetch: async (rzpOrderId, creds) => {
      try {
        if (razorpayMockState.overrides.ordersFetch) {
          return await razorpayMockState.overrides.ordersFetch(
            rzpOrderId,
            creds,
            razorpayMockState
          );
        }
        const found = razorpayMockState.orders.get(rzpOrderId);
        if (!found) {
          throw new realGateway.ProviderGatewayError('The id provided does not exist', {
            statusCode: 400,
            code: 'BAD_REQUEST_ERROR',
            isUncertain: false,
            isDefinitiveClientError: true,
          });
        }
        return found;
      } catch (err) {
        throw realGateway.normalizeRazorpaySdkError(err);
      }
    },
    ordersFetchPayments: async (rzpOrderId, creds) => {
      try {
        if (razorpayMockState.overrides.ordersFetchPayments) {
          return await razorpayMockState.overrides.ordersFetchPayments(
            rzpOrderId,
            creds,
            razorpayMockState
          );
        }
        const ids = razorpayMockState.orderPayments.get(rzpOrderId) || [];
        const items = ids.map((id) => razorpayMockState.payments.get(id)).filter(Boolean);
        return { entity: 'collection', count: items.length, items };
      } catch (err) {
        throw realGateway.normalizeRazorpaySdkError(err);
      }
    },
    paymentsFetch: async (rzpPaymentId, creds) => {
      try {
        razorpayMockState.fetchPaymentsCalls.push({ rzpPaymentId, creds });
        if (razorpayMockState.overrides.paymentsFetch) {
          return await razorpayMockState.overrides.paymentsFetch(
            rzpPaymentId,
            creds,
            razorpayMockState
          );
        }
        const found = razorpayMockState.payments.get(rzpPaymentId);
        if (!found) {
          throw new realGateway.ProviderGatewayError('The id provided does not exist', {
            statusCode: 400,
            code: 'BAD_REQUEST_ERROR',
            isUncertain: false,
            isDefinitiveClientError: true,
          });
        }
        return found;
      } catch (err) {
        throw realGateway.normalizeRazorpaySdkError(err);
      }
    },
    paymentsFetchMultipleRefund: async (rzpPaymentId, params = {}, creds) => {
      try {
        const count = Number.isInteger(params.count) ? params.count : 100;
        const skip = Number.isInteger(params.skip) ? params.skip : 0;
        razorpayMockState.fetchPaymentRefundsCalls.push({ rzpPaymentId, count, skip, creds });
        if (razorpayMockState.overrides.paymentsFetchMultipleRefund) {
          return await razorpayMockState.overrides.paymentsFetchMultipleRefund(
            rzpPaymentId,
            { count, skip },
            creds,
            razorpayMockState
          );
        }
        const all = razorpayMockState.paymentRefunds.get(rzpPaymentId) || [];
        const items = all.slice(skip, skip + count);
        return { entity: 'collection', count: items.length, items };
      } catch (err) {
        throw realGateway.normalizeRazorpaySdkError(err);
      }
    },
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
const { flushPendingOrderNotifications } = require('../../src/services/orderNotificationService');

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
  await flushPendingOrderNotifications();
  emailLog.length = 0;
  customSendEmailHandler = null;
  resetStorageMock();
  resetRazorpayMock();
  await sequelize.query(`
    TRUNCATE TABLE
      "payment_resolutions",
      "webhook_events",
      "payment_attempts",
      "inventory_reservations",
      "reviews",
      "cart_items",
      "carts",
      "order_items",
      "orders",
      "product_images",
      "product_variants",
      "products",
      "saved_addresses",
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
  razorpayMockState,
  seedMockRzpPayment,
  seedMockRzpRefund,
  setRazorpayOverrides,
  resetRazorpayMock,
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
