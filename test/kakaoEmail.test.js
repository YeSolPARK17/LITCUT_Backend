const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

// Kakao account email -> user.email -> GET /me. In-memory auth repository; Kakao responses are
// synthetic. The logger is replaced so the warning (and that it carries no address) can be checked.
const loggerPath = require.resolve('../utils/logger');
const servicePath = require.resolve('../services/authService');
const warnings = [];
const realLogger = require('../utils/logger');
delete require.cache[servicePath];
require.cache[loggerPath] = { exports: { ...realLogger, logWarning: (event, details) => warnings.push({ event, ...details }) } };
const { createAuthService } = require('../services/authService');
delete require.cache[loggerPath];
const { createProviderVerifier } = require('../services/social/providerVerifier');
const { createMemoryRepository } = require('./helpers/authMemoryRepository');
const { getAuthConfig } = require('../config/auth');

const fixture = () => {
  const repo = createMemoryRepository();
  const config = getAuthConfig({ JWT_SECRET: crypto.randomBytes(32).toString('hex'), AUTH_OTP_SECRET: crypto.randomBytes(32).toString('hex') });
  // The client sends only a Kakao access token; the verifier result carries the email.
  const service = createAuthService({ repository: repo, config, sms: () => ({ async sendVerification() {} }),
    verifier: { async verify(provider, body) { return { providerUserId: body.identity, email: body.email ?? null }; } } });
  const login = (identity, email) => service.social('KAKAO', { identity, email });
  const signup = async (identity, email, nickname = `n-${identity}`) => {
    const pending = await login(identity, email);
    return service.socialSignup({ socialSignupToken: pending.socialSignupToken, nickname });
  };
  const me = async (issued) => service.me(await service.authenticate(issued.accessToken));
  return { repo, service, login, signup, me };
};

const kakaoVerifier = (account) => createProviderVerifier({
  env: { KAKAO_APP_ID: '42' },
  http: async (url) => ({ ok: true, json: async () => (url.includes('access_token_info')
    ? { app_id: 42, id: 7, expires_in: 30 }
    : { id: 7, ...(account === undefined ? {} : { kakao_account: account }) }) }),
});

test('verifier returns kakao_account.email only when valid and verified', async () => {
  const verified = { has_email: true, email_needs_agreement: false, is_email_valid: true, is_email_verified: true, email: ' user@kakao.test ' };
  assert.deepEqual(await kakaoVerifier(verified).verify('KAKAO', { accessToken: 't' }), { providerUserId: '7', email: 'user@kakao.test', profileImageUrl: null });
  for (const account of [
    undefined, // no kakao_account at all
    { has_email: false },
    { has_email: true, email_needs_agreement: true }, // consent not given: Kakao omits the email
    { ...verified, is_email_verified: false },
    { ...verified, is_email_valid: false },
    { ...verified, email: 'not-an-email' },
    { ...verified, email: `${'a'.repeat(250)}@x.test` },
    { ...verified, email: 12 },
  ]) {
    assert.equal((await kakaoVerifier(account).verify('KAKAO', { accessToken: 't' })).email, null, JSON.stringify(account));
  }
});

test('signup stores the verified email and GET /me returns it; no email stays null', async () => {
  const f = fixture();
  assert.equal((await f.me(await f.signup('k1', 'one@kakao.test'))).user.email, 'one@kakao.test');
  assert.equal((await f.me(await f.signup('k2', null))).user.email, null);
});

test('existing member without email gets it on the next login; an existing email is never overwritten', async () => {
  const f = fixture();
  await f.signup('k1', null);
  const filled = await f.login('k1', 'later@kakao.test');
  assert.equal((await f.me(filled)).user.email, 'later@kakao.test');

  const again = await f.login('k1', 'changed@kakao.test');
  assert.equal((await f.me(again)).user.email, 'later@kakao.test');
  const withoutEmail = await f.login('k1', null);
  assert.equal((await f.me(withoutEmail)).user.email, 'later@kakao.test');
});

test('an email already used by another active member is skipped (null), signup and login still succeed', async () => {
  const f = fixture();
  await f.signup('k1', 'same@kakao.test');
  warnings.length = 0;
  const second = await f.signup('k2', 'same@kakao.test');
  assert.equal((await f.me(second)).user.email, null);

  await f.signup('k3', null);
  const login = await f.login('k3', 'same@kakao.test');
  assert.ok(login.accessToken);
  assert.equal((await f.me(login)).user.email, null);

  assert.deepEqual(warnings, [{ event: 'social_email_skipped', reason: 'EMAIL_IN_USE' }, { event: 'social_email_skipped', reason: 'EMAIL_IN_USE' }]);
  assert.ok(!JSON.stringify(warnings).includes('same@kakao.test'), 'the address is never logged');
});

test('withdrawal clears the email, so the address can be used again', async () => {
  const f = fixture();
  const first = await f.signup('k1', 'reuse@kakao.test');
  await f.service.withdraw(await f.service.authenticate(first.accessToken));
  assert.equal(f.repo.state.users[0].email, null);
  assert.equal((await f.me(await f.signup('k2', 'reuse@kakao.test'))).user.email, 'reuse@kakao.test');
});
