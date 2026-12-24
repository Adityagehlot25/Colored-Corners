const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const {
  sequelize,
  emailLog,
  setSendEmailHandler,
  ensureTestSchema,
  resetTestData,
  startTestHttpServer,
  createTestUser,
  jsonRequest,
} = require('../helpers/testDb');
const { User } = require('../../src/models');
const { generateToken } = require('../../src/utils/jwt');

const STRONG_PASS_A = 'CopperKettleCeramic!2026';
const STRONG_PASS_B = 'TerracottaLinenQuilt!2026';
const STRONG_PASS_C = 'SaffronHandloomTable!2026';

describe('Phase 5B.1B Integration: Google-Only, Dual Sign-In, Delayed Cleanup, Concurrency & Rollback', () => {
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

  it('keeps Google-only accounts Google-only, preserves dual sign-in, and guards delayed email-failure cleanup', async () => {
    const googleOnly = await User.create({
      email: 'google.only@test.local',
      passwordHash: null,
      firstName: 'Gita',
      lastName: 'Das',
      role: 'CUSTOMER',
      authProvider: 'google',
      oauthId: 'google_sub_only_1',
      emailStatus: 'VERIFIED',
      isApprovedSeller: false,
    });
    const googleOnlyToken = generateToken(googleOnly);

    const gMe = await jsonRequest(srv.baseUrl, 'GET', '/auth/me', { token: googleOnlyToken });
    assert.equal(gMe.status, 200);
    assert.equal(gMe.data.user.canChangePassword, false);

    // Change password blocked with 403 form error (not suspended!)
    const gChange = await jsonRequest(srv.baseUrl, 'POST', '/auth/change-password', {
      token: googleOnlyToken,
      body: { currentPassword: 'any', newPassword: STRONG_PASS_A },
    });
    assert.equal(gChange.status, 403);
    assert.equal(gChange.data.code, 'PASSWORD_CHANGE_NOT_AVAILABLE');

    // Generic forgot-password responses identical across unknown and Google-only; zero emails sent
    const forgotUnknown = await jsonRequest(srv.baseUrl, 'POST', '/auth/forgot-password', {
      body: { email: 'does.not.exist@test.local' },
    });
    const forgotGoogle = await jsonRequest(srv.baseUrl, 'POST', '/auth/forgot-password', {
      body: { email: 'google.only@test.local' },
    });
    assert.equal(forgotUnknown.status, 200);
    assert.equal(forgotGoogle.status, 200);
    assert.equal(forgotUnknown.data.message, forgotGoogle.data.message);
    assert.equal(emailLog.length, 0);
    assert.equal((await User.findByPk(googleOnly.id)).resetPasswordToken, null);

    // Even with a pre-seeded reset link, Google-only CANNOT create a password
    const seededRaw = crypto.randomBytes(32).toString('hex');
    const seededHash = crypto.createHash('sha256').update(seededRaw).digest('hex');
    await googleOnly.update({
      resetPasswordToken: seededHash,
      resetPasswordExpires: new Date(Date.now() + 60 * 60 * 1000),
    });
    const gReset = await jsonRequest(srv.baseUrl, 'POST', `/auth/reset-password/${seededRaw}`, {
      body: { newPassword: STRONG_PASS_A },
    });
    assert.equal(gReset.status, 400);
    assert.equal((await User.findByPk(googleOnly.id)).passwordHash, null);
    assert.equal((await User.findByPk(googleOnly.id)).sessionVersion, 0);

    // Dual sign-in account (authProvider: 'google' with linked local passwordHash)
    const dual = await createTestUser({
      email: 'dual.user@test.local',
      password: STRONG_PASS_A,
      firstName: 'Arjun',
      lastName: 'Nair',
    });
    await dual.user.update({ authProvider: 'google', oauthId: 'google_sub_dual_1' });

    const dualMe = await jsonRequest(srv.baseUrl, 'GET', '/auth/me', { token: dual.token });
    assert.equal(dualMe.status, 200);
    assert.equal(dualMe.data.user.canChangePassword, true);

    // Delayed email-failure cleanup MUST NOT wipe a newer concurrent reset token
    let firstEmailStartedResolve;
    const firstEmailStarted = new Promise((res) => { firstEmailStartedResolve = res; });
    let releaseFirstFailure;
    const firstFailureGate = new Promise((res) => { releaseFirstFailure = res; });
    let emailAttempt = 0;

    setSendEmailHandler(async (opts, log) => {
      emailAttempt += 1;
      if (emailAttempt === 1) {
        firstEmailStartedResolve();
        await firstFailureGate;
        const err = new Error('Simulated slow SMTP failure');
        err.code = 'ECONNRESET';
        throw err;
      }
      log.push(opts);
    });

    const slowReqPromise = jsonRequest(srv.baseUrl, 'POST', '/auth/forgot-password', {
      body: { email: 'dual.user@test.local' },
    });
    await firstEmailStarted;

    const fastReqRes = await jsonRequest(srv.baseUrl, 'POST', '/auth/forgot-password', {
      body: { email: 'dual.user@test.local' },
    });
    assert.equal(fastReqRes.status, 200);
    assert.equal(fastReqRes.data.message, forgotUnknown.data.message);
    const newerRawToken = emailLog[emailLog.length - 1].message.match(/\/reset-password\/([a-f0-9]+)/)[1];

    releaseFirstFailure();
    const slowReqRes = await slowReqPromise;
    assert.equal(slowReqRes.status, 200);
    assert.equal(slowReqRes.data.message, forgotUnknown.data.message); // generic even on mail failure!

    // Newer reset token remains intact and usable; Google oauthId remains linked
    const dualResetOk = await jsonRequest(srv.baseUrl, 'POST', `/auth/reset-password/${newerRawToken}`, {
      body: { newPassword: STRONG_PASS_B },
    });
    assert.equal(dualResetOk.status, 200);
    const dualReloaded = await User.findByPk(dual.user.id);
    assert.equal(dualReloaded.oauthId, 'google_sub_dual_1');
    assert.equal(dualReloaded.sessionVersion, 1);
  });

  it('guards concurrent change/reset requests and rolls back all changes on database failure', async () => {
    const user = await createTestUser({
      email: 'concurrency.auth@test.local',
      password: STRONG_PASS_B,
      firstName: 'Kabir',
      lastName: 'Das',
    });

    // 1. Concurrent change-password -> exactly one succeeds, sessionVersion increments once
    const [cp1, cp2] = await Promise.all([
      jsonRequest(srv.baseUrl, 'POST', '/auth/change-password', {
        token: user.token,
        body: { currentPassword: STRONG_PASS_B, newPassword: STRONG_PASS_C },
      }),
      jsonRequest(srv.baseUrl, 'POST', '/auth/change-password', {
        token: user.token,
        body: { currentPassword: STRONG_PASS_B, newPassword: STRONG_PASS_A },
      }),
    ]);
    assert.deepEqual([cp1.status, cp2.status].sort((a, b) => a - b), [200, 401]);
    assert.equal((await User.findByPk(user.user.id)).sessionVersion, 1);

    // 2. Concurrent reset-password -> exactly one succeeds, sessionVersion increments once
    const rawConcReset = crypto.randomBytes(32).toString('hex');
    const hashedConcReset = crypto.createHash('sha256').update(rawConcReset).digest('hex');
    await User.update(
      { resetPasswordToken: hashedConcReset, resetPasswordExpires: new Date(Date.now() + 60 * 60 * 1000) },
      { where: { id: user.user.id } }
    );
    const [rp1, rp2] = await Promise.all([
      jsonRequest(srv.baseUrl, 'POST', `/auth/reset-password/${rawConcReset}`, {
        body: { newPassword: STRONG_PASS_A },
      }),
      jsonRequest(srv.baseUrl, 'POST', `/auth/reset-password/${rawConcReset}`, {
        body: { newPassword: STRONG_PASS_B },
      }),
    ]);
    assert.deepEqual([rp1.status, rp2.status].sort((a, b) => a - b), [200, 400]);

    const afterConc = await User.findByPk(user.user.id);
    assert.equal(afterConc.sessionVersion, 2);

    // 3. Transaction rollback preserves previous password, reset token, and sessionVersion
    const winningResetPass = rp1.status === 200 ? STRONG_PASS_A : STRONG_PASS_B;
    const activeToken = generateToken(afterConc);
    const preRollbackHash = afterConc.passwordHash;
    const rollbackRawReset = crypto.randomBytes(32).toString('hex');
    const rollbackHashedReset = crypto.createHash('sha256').update(rollbackRawReset).digest('hex');
    await User.update(
      { resetPasswordToken: rollbackHashedReset, resetPasswordExpires: new Date(Date.now() + 60 * 60 * 1000) },
      { where: { id: user.user.id } }
    );

    const originalSave = User.prototype.save;
    try {
      User.prototype.save = async function failSave() {
        throw new Error('Simulated transaction save failure');
      };
      const failedChange = await jsonRequest(srv.baseUrl, 'POST', '/auth/change-password', {
        token: activeToken,
        body: { currentPassword: winningResetPass, newPassword: STRONG_PASS_C },
      });
      assert.equal(failedChange.status, 500);

      const failedReset = await jsonRequest(srv.baseUrl, 'POST', `/auth/reset-password/${rollbackRawReset}`, {
        body: { newPassword: STRONG_PASS_C },
      });
      assert.equal(failedReset.status, 500);
    } finally {
      User.prototype.save = originalSave;
    }

    const postRollback = await User.findByPk(user.user.id);
    assert.equal(postRollback.passwordHash, preRollbackHash);
    assert.equal(postRollback.sessionVersion, 2);
    assert.equal(postRollback.resetPasswordToken, rollbackHashedReset);
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/auth/me', { token: activeToken })).status, 200);
  });
});
