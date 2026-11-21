const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createProviderVerifier } = require('../services/social/providerVerifier');
const { createAuthService } = require('../services/authService');
const { createMemoryRepository } = require('./helpers/authMemoryRepository');
const { getAuthConfig } = require('../config/auth');

// Naver sign-in: access token -> /v1/nid/me (synthetic responses; no real Naver call).
const ENV = { NAVER_CLIENT_ID: 'naver-client' };
const response = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => (typeof body === 'function' ? body() : body) });
const verifier = (reply, { env = ENV, calls = [] } = {}) => createProviderVerifier({
  env,
  http: async (url, options) => { calls.push({ url, options }); return reply(url, options); },
  google: { async verifyIdToken() { throw new Error('not used'); } },
});
const ok = (profile) => () => response(200, { resultcode: '00', message: 'success', response: profile });
const rejectsWith = (promise, code) => assert.rejects(promise, (e) => e.code === code);

test('a valid token gives response.id and the profile email', async () => {
  const calls = [];
  const identity = await verifier(ok({ id: 'naver-app-scoped-id', email: 'user@naver.test', nickname: 'n' }), { calls }).verify('NAVER', { accessToken: 'AAAA.token' });
  assert.deepEqual(identity, { providerUserId: 'naver-app-scoped-id', email: 'user@naver.test', profileImageUrl: null });
  for (const email of [undefined, '', 'not-an-email', 12, `${'a'.repeat(250)}@x.test`]) {
    assert.equal((await verifier(ok({ id: 'x', email })).verify('NAVER', { accessToken: 't' })).email, null, String(email));
  }
  assert.equal((await verifier(ok({ id: 'x', email: ' padded@naver.test ' })).verify('NAVER', { accessToken: 't' })).email, 'padded@naver.test');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://openapi.naver.com/v1/nid/me');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer AAAA.token');
  assert.deepEqual(Object.keys(calls[0].options.headers), ['Authorization'], 'only the token is sent (no client secret)');
  assert.equal(calls[0].options.redirect, 'error');
  assert.ok(calls[0].options.signal, 'request has a timeout');
});

test('invalid or expired token (401 resultcode 024), non-00 result and missing id are 401', async () => {
  for (const reply of [
    () => response(401, { resultcode: '024', message: 'Authentication failed' }),
    () => response(403, { resultcode: '403', message: 'Forbidden' }),
    () => response(200, { resultcode: '024', message: 'Authentication failed' }),
    ok({}),
    ok({ id: '' }),
    ok({ id: 12345 }),
    () => response(200, { resultcode: '00' }),
    () => response(200, null),
  ]) {
    await rejectsWith(verifier(reply).verify('NAVER', { accessToken: 'token' }), 'INVALID_SOCIAL_CREDENTIAL');
  }
});

test('Naver down, network error, timeout or broken JSON is 503 SOCIAL_PROVIDER_UNAVAILABLE', async () => {
  for (const reply of [
    () => response(500, {}),
    () => response(503, {}),
    () => { throw new TypeError('fetch failed'); },
    () => { throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }); },
    () => response(200, () => { throw new SyntaxError('Unexpected token'); }),
  ]) {
    await rejectsWith(verifier(reply).verify('NAVER', { accessToken: 'token' }), 'SOCIAL_PROVIDER_UNAVAILABLE');
  }
});

test('NAVER_CLIENT_ID alone is enough; without it 503 before any request; malformed tokens never reach Naver', async () => {
  assert.equal((await verifier(ok({ id: 'a' }), { env: { NAVER_CLIENT_ID: 'I6KZ-test' } }).verify('NAVER', { accessToken: 'token' })).providerUserId, 'a');
  const calls = [];
  for (const env of [{}, { NAVER_CLIENT_SECRET: 'y' }, { NAVER_CLIENT_ID: '' }]) {
    await rejectsWith(verifier(ok({ id: 'a' }), { env, calls }).verify('NAVER', { accessToken: 'token' }), 'SOCIAL_NOT_CONFIGURED');
  }
  for (const body of [{}, { accessToken: '' }, { accessToken: 'a b' }, { idToken: 'token' }, { accessToken: 'x'.repeat(8193) }, { accessToken: 7 }]) {
    await rejectsWith(verifier(ok({ id: 'a' }), { calls }).verify('NAVER', body), 'INVALID_SOCIAL_CREDENTIAL');
  }
  assert.equal(calls.length, 0);
});

// Service level: the same account flow as Kakao and Google.
const fixture = () => {
  const repo = createMemoryRepository();
  const config = getAuthConfig({ JWT_SECRET: crypto.randomBytes(32).toString('hex'), AUTH_OTP_SECRET: crypto.randomBytes(32).toString('hex') });
  const service = createAuthService({ repository: repo, config, sms: () => ({ async sendVerification() {} }),
    verifier: { async verify(provider, body) { return { providerUserId: body.identity, email: body.email ?? null }; } } });
  const signup = async (provider, identity, email = null) => {
    const pending = await service.social(provider, { identity, email });
    return service.socialSignup({ socialSignupToken: pending.socialSignupToken, nickname: `${provider[0]}-${identity}`.slice(0, 12) });
  };
  return { repo, service, signup };
};

test('Naver: new id -> socialSignupToken -> signup stores the email; next login gets tokens', async () => {
  const f = fixture();
  const pending = await f.service.social('NAVER', { identity: 'nv1', email: 'nv@naver.test' });
  assert.equal(pending.requiresSignup, true);
  assert.deepEqual(pending.requiredFields, ['nickname']);
  assert.ok((await f.service.socialSignup({ socialSignupToken: pending.socialSignupToken, nickname: 'naver-user' })).accessToken);
  assert.equal(f.repo.state.users[0].email, 'nv@naver.test');
  assert.deepEqual(f.repo.state.social.map((s) => [s.provider, s.provider_user_id]), [['NAVER', 'nv1']]);
  assert.ok((await f.service.social('NAVER', { identity: 'nv1' })).accessToken);
});

test('Naver: an email used by another member -> 409 EMAIL_ALREADY_REGISTERED, no grant; ids stay separate from Kakao', async () => {
  const f = fixture();
  await f.signup('KAKAO', 'same-number', 'same@mail.test');
  const grants = Object.keys(f.repo.state.grants).length;
  await assert.rejects(f.service.social('NAVER', { identity: 'nv1', email: 'same@mail.test' }), (e) => e.status === 409
    && e.code === 'EMAIL_ALREADY_REGISTERED' && JSON.stringify(e.details) === JSON.stringify({ existingLoginMethods: ['KAKAO'] }));
  assert.equal(Object.keys(f.repo.state.grants).length, grants);
  // A Naver id equal to a Kakao id is a different identity; without an email clash it signs up.
  await f.signup('NAVER', 'same-number', null);
  assert.deepEqual(f.repo.state.social.map((s) => s.provider), ['KAKAO', 'NAVER']);
  // Kakao still signs up on a Naver member's email (email left out).
  f.repo.state.users[1].email = 'naver@mail.test';
  await f.signup('KAKAO', 'k2', 'naver@mail.test');
  assert.equal(f.repo.state.users[2].email, null);
});

test('the existing-member listing includes NAVER for the Google 409', async () => {
  const f = fixture();
  await f.signup('NAVER', 'nv1');
  f.repo.state.users[0].email = 'same@mail.test';
  await assert.rejects(f.service.social('GOOGLE', { identity: 'g1', email: 'same@mail.test' }), (e) => JSON.stringify(e.details) === JSON.stringify({ existingLoginMethods: ['NAVER'] }));
});
