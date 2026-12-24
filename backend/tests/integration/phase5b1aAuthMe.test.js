const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');

const {
  sequelize,
  ensureTestSchema,
  resetTestData,
  startTestHttpServer,
  createTestUser,
  jsonRequest,
} = require('../helpers/testDb');
const { User } = require('../../src/models');

describe('Phase 5B.1A Integration: GET /auth/me Authenticated Customer Identity', () => {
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

  it('returns allowlisted customer profile with private cache-control headers and zero extra DB queries', async () => {
    const { user, token } = await createTestUser({
      email: 'meera.sharma@test.local',
      firstName: 'Meera',
      lastName: 'Sharma',
      role: 'CUSTOMER',
      emailStatus: 'VERIFIED',
      isApprovedSeller: false,
    });

    const originalFindByPk = User.findByPk.bind(User);
    let findByPkCalls = 0;
    User.findByPk = async (...args) => {
      findByPkCalls += 1;
      return originalFindByPk(...args);
    };

    try {
      const res = await jsonRequest(srv.baseUrl, 'GET', '/auth/me', { token });

      assert.equal(res.status, 200);
      assert.equal(findByPkCalls, 1, 'protect should query User once without redundant controller query');

      assert.deepEqual(Object.keys(res.data), ['user']);
      assert.deepEqual(
        Object.keys(res.data.user).sort(),
        [
          'canChangePassword',
          'email',
          'emailStatus',
          'firstName',
          'id',
          'isApprovedSeller',
          'lastName',
          'role',
        ]
      );

      assert.deepEqual(res.data.user, {
        id: user.id,
        firstName: 'Meera',
        lastName: 'Sharma',
        email: 'meera.sharma@test.local',
        role: 'CUSTOMER',
        emailStatus: 'VERIFIED',
        isApprovedSeller: false,
        canChangePassword: true,
      });

      const forbiddenKeys = [
        'passwordHash',
        'sessionVersion',
        'verificationToken',
        'verificationTokenExpires',
        'resetPasswordToken',
        'resetPasswordExpires',
        'oauthId',
        'authProvider',
        'isSuspended',
        'sellerApprovedAt',
        'sellerApprovedBy',
        'createdAt',
        'updatedAt',
      ];
      for (const key of forbiddenKeys) {
        assert.equal(Object.prototype.hasOwnProperty.call(res.data.user, key), false);
      }

      const cacheControl = res.headers.get('cache-control') || '';
      assert.match(cacheControl, /no-store/i);
      assert.match(cacheControl, /private/i);
      assert.match(res.headers.get('vary') || '', /Authorization/i);
    } finally {
      User.findByPk = originalFindByPk;
    }
  });

  it('rejects missing, malformed, invalid, expired, deleted, and suspended credentials appropriately', async () => {
    const activeUser = await createTestUser({
      email: 'active.user@test.local',
      firstName: 'Active',
      lastName: 'User',
    });
    const suspendedUser = await createTestUser({
      email: 'suspended.user@test.local',
      firstName: 'Suspended',
      lastName: 'User',
      isSuspended: true,
    });
    const deletedUser = await createTestUser({
      email: 'deleted.user@test.local',
      firstName: 'Deleted',
      lastName: 'User',
    });
    await deletedUser.user.destroy();

    const expiredToken = jwt.sign(
      {
        id: activeUser.user.id,
        role: 'CUSTOMER',
        emailStatus: 'VERIFIED',
        isApprovedSeller: false,
      },
      process.env.JWT_SECRET,
      { expiresIn: -30 }
    );

    const missingRes = await jsonRequest(srv.baseUrl, 'GET', '/auth/me');
    assert.equal(missingRes.status, 401);

    const emptyBearerRes = await jsonRequest(srv.baseUrl, 'GET', '/auth/me', {
      headers: { Authorization: 'Bearer ' },
    });
    assert.equal(emptyBearerRes.status, 401);

    const invalidRes = await jsonRequest(srv.baseUrl, 'GET', '/auth/me', {
      token: 'not.a.valid.jwt',
    });
    assert.equal(invalidRes.status, 401);

    const expiredRes = await jsonRequest(srv.baseUrl, 'GET', '/auth/me', {
      token: expiredToken,
    });
    assert.equal(expiredRes.status, 401);

    const deletedRes = await jsonRequest(srv.baseUrl, 'GET', '/auth/me', {
      token: deletedUser.token,
    });
    assert.equal(deletedRes.status, 401);

    const suspendedRes = await jsonRequest(srv.baseUrl, 'GET', '/auth/me', {
      token: suspendedUser.token,
    });
    assert.equal(suspendedRes.status, 403);
  });

  it('ignores client-supplied user IDs and prevents cross-user profile access', async () => {
    const customerA = await createTestUser({
      email: 'customer.a@test.local',
      firstName: 'Customer',
      lastName: 'Alpha',
    });
    const customerB = await createTestUser({
      email: 'customer.b@test.local',
      firstName: 'Customer',
      lastName: 'Beta',
    });

    const res = await jsonRequest(
      srv.baseUrl,
      'GET',
      `/auth/me?userId=${encodeURIComponent(customerB.user.id)}&id=${encodeURIComponent(customerB.user.id)}`,
      {
        token: customerA.token,
        headers: {
          'x-user-id': customerB.user.id,
        },
      }
    );

    assert.equal(res.status, 200);
    assert.equal(res.data.user.id, customerA.user.id);
    assert.equal(res.data.user.email, 'customer.a@test.local');
    assert.notEqual(res.data.user.id, customerB.user.id);
  });

  it('handles nullable or partially populated names and reflects live DB updates without a new JWT', async () => {
    const { user, token } = await createTestUser({
      email: 'nullable.names@test.local',
      firstName: null,
      lastName: '   ',
      role: 'SELLER',
      emailStatus: 'UNVERIFIED',
      isApprovedSeller: false,
    });

    const initialRes = await jsonRequest(srv.baseUrl, 'GET', '/auth/me', { token });
    assert.equal(initialRes.status, 200);
    assert.deepEqual(initialRes.data.user, {
      id: user.id,
      firstName: null,
      lastName: null,
      email: 'nullable.names@test.local',
      role: 'SELLER',
      emailStatus: 'UNVERIFIED',
      isApprovedSeller: false,
      canChangePassword: true,
    });

    // Update DB record directly without re-issuing JWT
    await user.update({
      firstName: 'Rohan',
      lastName: 'Kulkarni',
      email: 'rohan.updated@test.local',
      emailStatus: 'VERIFIED',
      isApprovedSeller: true,
    });

    const updatedRes = await jsonRequest(srv.baseUrl, 'GET', '/auth/me', { token });
    assert.equal(updatedRes.status, 200);
    assert.deepEqual(updatedRes.data.user, {
      id: user.id,
      firstName: 'Rohan',
      lastName: 'Kulkarni',
      email: 'rohan.updated@test.local',
      role: 'SELLER',
      emailStatus: 'VERIFIED',
      isApprovedSeller: true,
      canChangePassword: true,
    });
  });
});
