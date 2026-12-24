const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const {
  sequelize,
  ensureTestSchema,
  resetTestData,
  startTestHttpServer,
  createTestUser,
  jsonRequest,
} = require('../helpers/testDb');
const { protect } = require('../../src/middlewares/authMiddleware');
const { createChangePasswordLimiters } = require('../../src/middlewares/rateLimiter');
const authController = require('../../src/controllers/authController');

describe('Phase 5B.1B Integration: Password Change Throttling (Account & IP)', () => {
  let srv;

  before(async () => {
    await ensureTestSchema();
    srv = await startTestHttpServer();
  });

  beforeEach(async () => {
    await resetTestData();
  });

  after(async () => {
    await srv.close();
    await sequelize.close();
  });

  it('throttles repeated POST /auth/change-password attempts by account (429) without breaking other accounts or valid sessions', async () => {
    const userA = await createTestUser({
      email: 'throttle.a@test.local',
      password: 'ThrottleStartPassword!26',
    });
    const userB = await createTestUser({
      email: 'throttle.b@test.local',
      password: 'ThrottleOtherPassword!26',
    });

    // Default mounted account limiter allows 10 attempts per 15 min window per account
    for (let i = 0; i < 10; i += 1) {
      const attempt = await jsonRequest(srv.baseUrl, 'POST', '/auth/change-password', {
        token: userA.token,
        body: { currentPassword: 'wrong-password!', newPassword: 'ThrottleNextPassword!2026' },
      });
      assert.equal(attempt.status, 400);
    }

    const blockedA = await jsonRequest(srv.baseUrl, 'POST', '/auth/change-password', {
      token: userA.token,
      body: { currentPassword: 'wrong-password!', newPassword: 'ThrottleNextPassword!2026' },
    });
    assert.equal(blockedA.status, 429);

    // A's session stays valid on /auth/me!
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/auth/me', { token: userA.token })).status, 200);

    // B on same IP is still allowed until the IP limiter ceiling (20) is reached
    const attemptB = await jsonRequest(srv.baseUrl, 'POST', '/auth/change-password', {
      token: userB.token,
      body: { currentPassword: 'wrong-password!', newPassword: 'ThrottleNextPassword!2026' },
    });
    assert.equal(attemptB.status, 400);
  });

  it('enforces the IP-level limiter across distinct accounts using createChangePasswordLimiters', async () => {
    const user1 = await createTestUser({ email: 'ip.limit.1@test.local', password: 'FirstIpLimitPassword!26' });
    const user2 = await createTestUser({ email: 'ip.limit.2@test.local', password: 'SecondIpLimitPassword!26' });

    const testApp = express();
    testApp.use(express.json());
    const { accountLimiter, ipLimiter } = createChangePasswordLimiters({
      windowMs: 60_000,
      accountMax: 5,
      ipMax: 2,
    });
    testApp.post('/change-password', protect, accountLimiter, ipLimiter, authController.changePassword);

    const localSrv = await new Promise((resolve) => {
      const server = testApp.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        resolve({
          baseUrl: `http://127.0.0.1:${addr.port}`,
          close: () => new Promise((res) => server.close(res)),
        });
      });
    });

    try {
      const r1 = await jsonRequest(localSrv.baseUrl, 'POST', '/change-password', {
        token: user1.token,
        body: { currentPassword: 'wrong', newPassword: 'ValidNewPasswordValue!26' },
      });
      const r2 = await jsonRequest(localSrv.baseUrl, 'POST', '/change-password', {
        token: user2.token,
        body: { currentPassword: 'wrong', newPassword: 'ValidNewPasswordValue!26' },
      });
      const r3 = await jsonRequest(localSrv.baseUrl, 'POST', '/change-password', {
        token: user2.token,
        body: { currentPassword: 'wrong', newPassword: 'ValidNewPasswordValue!26' },
      });
      assert.equal(r1.status, 400);
      assert.equal(r2.status, 400);
      assert.equal(r3.status, 429);
    } finally {
      await localSrv.close();
    }
  });
});
