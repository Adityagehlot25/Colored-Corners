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

// Stub external Razorpay & email services before loading controllers/server
const paymentServicePath = require.resolve('../../src/services/paymentService');
const sendEmailPath = require.resolve('../../src/utils/sendEmail');

const emailLog = [];
let customSendEmailHandler = null;
let rzpCounter = 1;

function setSendEmailHandler(handler) {
  customSendEmailHandler = handler;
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

const { sequelize, User, Product } = require('../../src/models');
const { runMigrations } = require('../../src/migrations/migrator');
const { generateToken } = require('../../src/utils/jwt');
const { app } = require('../../server');

function assertIsolatedTestDatabase() {
  const dbName = sequelize.config?.database || '';
  if (!dbName.endsWith('_test')) {
    throw new Error(
      `SAFETY ABORT: Refusing to run tests against non-test database "${dbName}".`
    );
  }
}

async function ensureTestSchema() {
  assertIsolatedTestDatabase();
  await sequelize.authenticate();
  await runMigrations(sequelize);
}

async function resetTestData() {
  assertIsolatedTestDatabase();
  emailLog.length = 0;
  customSendEmailHandler = null;
  await sequelize.query(`
    TRUNCATE TABLE
      "reviews",
      "cart_items",
      "carts",
      "order_items",
      "orders",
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
  assertIsolatedTestDatabase,
  ensureTestSchema,
  resetTestData,
  startTestHttpServer,
  createTestUser,
  createLegacyProduct,
  jsonRequest,
};
