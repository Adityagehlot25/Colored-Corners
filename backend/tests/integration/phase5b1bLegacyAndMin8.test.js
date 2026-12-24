const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const {
  sequelize,
  emailLog,
  ensureTestSchema,
  resetTestData,
  startTestHttpServer,
  createTestUser,
  jsonRequest,
} = require('../helpers/testDb');

describe('Phase 5B.1B Integration (Batch 01A): 8-Char Minimum & Legacy >72-Byte Recovery', () => {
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

  it('enforces 8-char min and 72-byte max across register, change, and reset, and recovers a synthetic >72-byte legacy account', async () => {
    // Keep total authLimiter calls in this file <= 10 without weakening the 15m limiter:
    // 1: reg7, 2: reg8Unicode, 3: b73, 4: b72, 5: overLimitLogin, 6: forgotRes, 7: reset7, 8: resetOk, 9: recoveredLogin
    const reg7 = await jsonRequest(srv.baseUrl, 'POST', '/auth/register', {
      body: { email: 'min8.a@test.local', password: 'oak mug', firstName: 'Asha' },
    });
    assert.equal(reg7.status, 400);
    assert.equal(reg7.data.code, 'PASSWORD_TOO_SHORT');

    const reg8Unicode = await jsonRequest(srv.baseUrl, 'POST', '/auth/register', {
      body: { email: 'min8.unicode@test.local', password: 'कप चाय☕1', firstName: 'Tara' },
    });
    assert.equal(reg8Unicode.status, 201);

    // Exact 72 UTF-8 bytes accepted on register, 73 rejected
    const exact72 = 'zK9!'.repeat(18);
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'POST', '/auth/register', { body: { email: 'b73@test.local', password: `${exact72}x` } })).status,
      400
    );
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'POST', '/auth/register', { body: { email: 'b72@test.local', password: exact72 } })).status,
      201
    );

    // Synthetic legacy account with password > 72 UTF-8 bytes (simulates pre-Batch 01 registration)
    const legacyLongPass = `${exact72}legacy78`; // 80 bytes
    const legacyUser = await createTestUser({
      email: 'legacy.long@test.local',
      password: legacyLongPass,
      firstName: 'Mira',
      lastName: 'Das',
    });

    // Login and current-password verification MUST reject >72-byte input without truncating or revoking valid session
    const overLimitLogin = await jsonRequest(srv.baseUrl, 'POST', '/auth/login', {
      body: { email: 'legacy.long@test.local', password: legacyLongPass },
    });
    assert.equal(overLimitLogin.status, 401);
    assert.equal(overLimitLogin.data.message, 'Invalid email or password.');

    const overLimitChange = await jsonRequest(srv.baseUrl, 'POST', '/auth/change-password', {
      token: legacyUser.token,
      body: { currentPassword: legacyLongPass, newPassword: 'linen tray1' },
    });
    assert.equal(overLimitChange.status, 400);
    assert.equal(overLimitChange.data.code, 'INVALID_CURRENT_PASSWORD');
    // Session remains valid!
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/auth/me', { token: legacyUser.token })).status, 200);

    // Recover via existing forgot-password -> reset-password flow with an 8-char password
    const forgotRes = await jsonRequest(srv.baseUrl, 'POST', '/auth/forgot-password', {
      body: { email: 'legacy.long@test.local' },
    });
    assert.equal(forgotRes.status, 200);
    const resetToken = emailLog[emailLog.length - 1].message.match(/\/reset-password\/([a-f0-9]+)/)[1];

    // 7-char fails on reset; non-common 8-char succeeds and does NOT leak account ID
    assert.equal(
      (await jsonRequest(srv.baseUrl, 'POST', `/auth/reset-password/${resetToken}`, { body: { newPassword: '1234567' } })).status,
      400
    );
    const resetOk = await jsonRequest(srv.baseUrl, 'POST', `/auth/reset-password/${resetToken}`, {
      body: { newPassword: 'silk bag' },
    });
    assert.equal(resetOk.status, 200);
    assert.equal(resetOk.data.userId, undefined);
    assert.equal(resetOk.data.id, undefined);
    assert.equal(resetOk.data.token, undefined);

    // Old session revoked, login with new 8-char password succeeds
    assert.equal((await jsonRequest(srv.baseUrl, 'GET', '/auth/me', { token: legacyUser.token })).status, 401);
    const recoveredLogin = await jsonRequest(srv.baseUrl, 'POST', '/auth/login', {
      body: { email: 'legacy.long@test.local', password: 'silk bag' },
    });
    assert.equal(recoveredLogin.status, 200);
  });
});
