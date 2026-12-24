const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const {
  sequelize,
  emailLog,
  setSendEmailHandler,
  ensureTestSchema,
  resetTestData,
  startTestHttpServer,
  jsonRequest,
} = require('../helpers/testDb');
const { User } = require('../../src/models');
const authController = require('../../src/controllers/authController');

describe('Registration Responsiveness, SMTP Failure & Verification Recovery Tests', () => {
  let srv;

  before(async () => {
    await ensureTestSchema();
    srv = await startTestHttpServer();
  });

  beforeEach(async () => {
    await resetTestData();
    delete process.env.EMAIL_SEND_TIMEOUT_MS;
  });

  after(async () => {
    delete process.env.EMAIL_SEND_TIMEOUT_MS;
    await srv.close();
    await sequelize.close();
  });

  it('registers with verificationEmailSent=true when SMTP accepts email', async () => {
    const res = await jsonRequest(srv.baseUrl, 'POST', '/auth/register', {
      body: {
        firstName: 'Kavita',
        lastName: 'Nair',
        email: 'smtp_ok@test.local',
        password: 'CopperLanternStudio!2026',
      },
    });

    assert.equal(res.status, 201);
    assert.equal(res.data.verificationEmailSent, true);
    assert.match(res.data.message, /check your email/i);
    assert.ok(res.data.token);
    assert.equal(emailLog.length, 1);

    const user = await User.findOne({ where: { email: 'smtp_ok@test.local' } });
    assert.equal(user.role, 'CUSTOMER');
    assert.equal(user.emailStatus, 'UNVERIFIED');
    assert.equal(user.isApprovedSeller, false);
  });

  it('persists UNVERIFIED account with verificationEmailSent=false on SMTP auth failure, blocks login, and recovers via resend + verify', async () => {
    setSendEmailHandler(async () => {
      const err = new Error('Invalid login: 535-5.7.8 Username and Password not accepted');
      err.code = 'EAUTH';
      err.responseCode = 535;
      throw err;
    });

    const regRes = await jsonRequest(srv.baseUrl, 'POST', '/auth/register', {
      body: {
        firstName: 'Aarav',
        lastName: 'Verma',
        email: 'smtp_fail@test.local',
        password: 'CopperLanternStudio!2026',
      },
    });

    assert.equal(regRes.status, 201);
    assert.equal(regRes.data.verificationEmailSent, false);
    assert.doesNotMatch(JSON.stringify(regRes.data), /535|EAUTH|Invalid login/i);
    assert.doesNotMatch(JSON.stringify(regRes.data), /verificationToken/i);

    const user = await User.findOne({ where: { email: 'smtp_fail@test.local' } });
    assert.ok(user);
    assert.equal(user.role, 'CUSTOMER');
    assert.equal(user.emailStatus, 'UNVERIFIED');
    assert.equal(user.isApprovedSeller, false);

    // Unverified user must not be allowed to log in or access seller management
    const loginBlocked = await jsonRequest(srv.baseUrl, 'POST', '/auth/login', {
      body: { email: 'smtp_fail@test.local', password: 'CopperLanternStudio!2026' },
    });
    assert.equal(loginBlocked.status, 403);

    const sellerBlocked = await jsonRequest(srv.baseUrl, 'GET', '/products/seller', {
      token: regRes.data.token,
    });
    assert.equal(sellerBlocked.status, 403);

    // Resend verification while SMTP still failing -> returns 500 without leaking credentials
    const resendFail = await jsonRequest(srv.baseUrl, 'POST', '/auth/resend-verification', {
      body: { email: 'smtp_fail@test.local' },
    });
    assert.equal(resendFail.status, 500);
    assert.equal(resendFail.data.verificationEmailSent, false);
    assert.doesNotMatch(JSON.stringify(resendFail.data), /535|EAUTH|Invalid login/i);

    // Restore working SMTP -> resend succeeds and fresh token verifies account
    setSendEmailHandler(null);
    const resendOk = await jsonRequest(srv.baseUrl, 'POST', '/auth/resend-verification', {
      body: { email: 'smtp_fail@test.local' },
    });
    assert.equal(resendOk.status, 200);
    assert.equal(resendOk.data.verificationEmailSent, true);
    assert.equal(emailLog.length, 1);

    const tokenMatch = emailLog[0].message.match(/\/verify\/([a-f0-9]+)/);
    assert.ok(tokenMatch);

    const verifyRes = await jsonRequest(srv.baseUrl, 'GET', `/auth/verify-email/${tokenMatch[1]}`);
    assert.equal(verifyRes.status, 200);

    const loginOk = await jsonRequest(srv.baseUrl, 'POST', '/auth/login', {
      body: { email: 'smtp_fail@test.local', password: 'CopperLanternStudio!2026' },
    });
    assert.equal(loginOk.status, 200);
    assert.ok(loginOk.data.token);
  });

  it('bounds email delivery timeout so delayed SMTP does not leave registration hanging', async () => {
    process.env.EMAIL_SEND_TIMEOUT_MS = '50';
    setSendEmailHandler(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });

    const startMs = Date.now();
    const res = await jsonRequest(srv.baseUrl, 'POST', '/auth/register', {
      body: {
        firstName: 'Meera',
        lastName: 'Iyer',
        email: 'smtp_timeout@test.local',
        password: 'CopperLanternStudio!2026',
      },
    });
    const elapsedMs = Date.now() - startMs;

    assert.equal(res.status, 201);
    assert.equal(res.data.verificationEmailSent, false);
    assert.equal(elapsedMs < 350, true, `Expected bounded timeout, took ${elapsedMs}ms`);

    const user = await User.findOne({ where: { email: 'smtp_timeout@test.local' } });
    assert.equal(user.emailStatus, 'UNVERIFIED');
  });

  it('enforces single account creation on concurrent duplicate registrations without overwriting password', async () => {
    const [r1, r2] = await Promise.all([
      jsonRequest(srv.baseUrl, 'POST', '/auth/register', {
        body: {
          firstName: 'First',
          lastName: 'Attempt',
          email: 'concurrent_reg@test.local',
          password: 'FirstOriginalPassphrase!26',
        },
      }),
      jsonRequest(srv.baseUrl, 'POST', '/auth/register', {
        body: {
          firstName: 'Second',
          lastName: 'Attempt',
          email: 'concurrent_reg@test.local',
          password: 'SecondOverwritePassphrase!26',
        },
      }),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [201, 409]);

    const users = await User.findAll({ where: { email: 'concurrent_reg@test.local' } });
    assert.equal(users.length, 1);

    const winnerBody = r1.status === 201 ? 'FirstOriginalPassphrase!26' : 'SecondOverwritePassphrase!26';
    const loserBody = r1.status === 201 ? 'SecondOverwritePassphrase!26' : 'FirstOriginalPassphrase!26';
    assert.equal(await users[0].isValidPassword(winnerBody), true);
    assert.equal(await users[0].isValidPassword(loserBody), false);
  });

  it('does not return account-creation success when database persistence fails', async () => {
    const originalCreate = User.create;
    User.create = async () => {
      throw new Error('Simulated DB write failure');
    };

    try {
      let statusCode = null;
      let jsonBody = null;
      const mockReq = {
        body: {
          firstName: 'Fail',
          lastName: 'Db',
          email: 'dbfail@test.local',
          password: 'CopperLanternStudio!2026',
        },
      };
      const mockRes = {
        status(code) {
          statusCode = code;
          return this;
        },
        json(payload) {
          jsonBody = payload;
          return this;
        },
      };

      await authController.register(mockReq, mockRes);
      assert.equal(statusCode, 500);
      assert.equal(jsonBody.token, undefined);
      assert.equal(await User.findOne({ where: { email: 'dbfail@test.local' } }), null);
    } finally {
      User.create = originalCreate;
    }
  });
});
