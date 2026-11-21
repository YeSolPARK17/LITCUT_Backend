const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const { OAuth2Client } = require('google-auth-library');
const { createProviderVerifier, googleAudiences } = require('../services/social/providerVerifier');
const { createAuthService } = require('../services/authService');
const { createAuthRouter } = require('../routes/authRoutes');
const { createMemoryRepository } = require('./helpers/authMemoryRepository');
const { getAuthConfig } = require('../config/auth');

// Google sign-in: the real google-auth-library verification (signature, exp, aud) with Google's key
// download replaced by a locally generated RSA key, so no network and no real Google token.
const WEB = 'web-client.apps.googleusercontent.com';
const EXTRA = 'extra-client.apps.googleusercontent.com';
const keyPair = () => crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const google = keyPair();
const attacker = keyPair();
const KID = 'test-kid';
const pem = (key) => key.export({ type: 'spki', format: 'pem' });

const googleClient = () => {
  const client = new OAuth2Client();
  client.getFederatedSignonCertsAsync = async () => ({ certs: { [KID]: pem(google.publicKey) }, format: 'PEM' });
  return client;
};
const nowSeconds = () => Math.floor(Date.now() / 1000);
const idToken = (claims = {}, { key = google.privateKey, kid = KID } = {}) => jwt.sign({
  iss: 'https://accounts.google.com', aud: WEB, sub: '109876543210', email: 'user@gmail.test', email_verified: true,
  iat: nowSeconds() - 10, exp: nowSeconds() + 3600, ...claims,
}, key, { algorithm: 'RS256', keyid: kid });
const verifier = (env = { GOOGLE_WEB_CLIENT_ID: WEB }) => createProviderVerifier({ env, google: googleClient(), http: async () => { throw new Error('no network'); } });
const rejectsWith = (promise, code) => assert.rejects(promise, (e) => e.code === code);

test('a valid Google ID token gives the subject and the verified email', async () => {
  assert.deepEqual(await verifier().verify('GOOGLE', { idToken: idToken() }), { providerUserId: '109876543210', email: 'user@gmail.test' });
  assert.equal((await verifier().verify('GOOGLE', { idToken: idToken({ iss: 'accounts.google.com' }) })).providerUserId, '109876543210');
});

test('forged signature, unknown key, wrong aud, expired, wrong iss and bad subject are rejected', async () => {
  const v = verifier();
  for (const [label, token] of [
    ['signed with another key', idToken({}, { key: attacker.privateKey })],
    ['unknown kid', idToken({}, { kid: 'other-kid' })],
    ['payload altered after signing', (() => { const [h, , s] = idToken().split('.'); return `${h}.${Buffer.from(JSON.stringify({ iss: 'https://accounts.google.com', aud: WEB, sub: 'attacker', exp: nowSeconds() + 3600, iat: nowSeconds() })).toString('base64url')}.${s}`; })()],
    ['aud of another app', idToken({ aud: 'someone-else.apps.googleusercontent.com' })],
    ['expired', idToken({ iat: nowSeconds() - 7200, exp: nowSeconds() - 3600 })],
    ['wrong issuer', idToken({ iss: 'https://evil.example.com' })],
    ['empty subject', idToken({ sub: '' })],
    ['HS256 with the public key as secret', jwt.sign({ iss: 'https://accounts.google.com', aud: WEB, sub: 'x', exp: nowSeconds() + 3600 }, pem(google.publicKey), { algorithm: 'HS256', keyid: KID })],
  ]) {
    await rejectsWith(v.verify('GOOGLE', { idToken: token }), 'INVALID_SOCIAL_CREDENTIAL').catch((error) => { throw new Error(`${label}: ${error.message}`); });
  }
  for (const body of [{}, { idToken: '' }, { idToken: 'a b' }, { accessToken: idToken() }, { idToken: 'x'.repeat(8193) }]) {
    await rejectsWith(v.verify('GOOGLE', body), 'INVALID_SOCIAL_CREDENTIAL');
  }
});

test('each Google rejection logs one fixed reason category, never the token, claims or email', async () => {
  const logged = [];
  const make = (env = { GOOGLE_WEB_CLIENT_ID: WEB }, extra = {}) => createProviderVerifier({ env, google: googleClient(), warn: (event, details) => logged.push({ event, ...details }), ...extra });
  const cases = [
    ['AUDIENCE_MISMATCH', make(), { idToken: idToken({ aud: 'someone-else.apps.googleusercontent.com' }) }],
    ['EXPIRED', make(), { idToken: idToken({ iat: nowSeconds() - 7200, exp: nowSeconds() - 3600 }) }],
    ['SIGNATURE', make(), { idToken: idToken({}, { key: attacker.privateKey }) }],
    ['SIGNATURE', make(), { idToken: idToken({}, { kid: 'other-kid' }) }],
    ['ISSUER', make(), { idToken: idToken({ iss: 'https://evil.example.com' }) }],
    ['MALFORMED', make(), { idToken: 'only.two' }],
    ['MISSING_OR_MALFORMED', make(), {}],
    ['NO_SUBJECT', make(), { idToken: idToken({ sub: '' }) }],
    ['EXPIRED', make(undefined, { now: () => (nowSeconds() + 7200) * 1000 }), { idToken: idToken() }],
  ];
  for (const [reason, v, body] of cases) {
    logged.length = 0;
    await rejectsWith(v.verify('GOOGLE', body), 'INVALID_SOCIAL_CREDENTIAL');
    assert.deepEqual(logged, [{ event: 'google_id_token_rejected', reason, code: 'INVALID_SOCIAL_CREDENTIAL' }], reason);
    const line = JSON.stringify(logged);
    assert.ok(!line.includes('gmail') && !line.includes('109876543210') && !line.includes('eyJ'), `${reason}: no email, subject or token`);
  }

  logged.length = 0;
  await rejectsWith(make({}).verify('GOOGLE', { idToken: idToken() }), 'SOCIAL_NOT_CONFIGURED');
  const down = googleClient();
  down.getFederatedSignonCertsAsync = async () => { throw new Error('network down'); };
  await rejectsWith(make(undefined, { google: down }).verify('GOOGLE', { idToken: idToken() }), 'SOCIAL_PROVIDER_UNAVAILABLE');
  assert.deepEqual(logged.map((l) => [l.reason, l.code]), [['NOT_CONFIGURED', 'SOCIAL_NOT_CONFIGURED'], ['CERTS_UNAVAILABLE', 'SOCIAL_PROVIDER_UNAVAILABLE']]);

  logged.length = 0;
  await make().verify('GOOGLE', { idToken: idToken() });
  await rejectsWith(make({ KAKAO_APP_ID: '1' }).verify('KAKAO', {}), 'INVALID_SOCIAL_CREDENTIAL');
  assert.deepEqual(logged, [], 'a success and other providers log nothing');
});

test('the exp re-check uses the injected clock even if the library accepted the token', async () => {
  const lateClock = createProviderVerifier({ env: { GOOGLE_WEB_CLIENT_ID: WEB }, google: googleClient(), now: () => (nowSeconds() + 7200) * 1000 });
  await rejectsWith(lateClock.verify('GOOGLE', { idToken: idToken() }), 'INVALID_SOCIAL_CREDENTIAL');
});

test('Google public keys unreachable -> 503 SOCIAL_PROVIDER_UNAVAILABLE (not a bad-token 401)', async () => {
  const client = googleClient();
  client.getFederatedSignonCertsAsync = async () => { throw new Error('network down'); };
  const v = createProviderVerifier({ env: { GOOGLE_WEB_CLIENT_ID: WEB }, google: client });
  await rejectsWith(v.verify('GOOGLE', { idToken: idToken() }), 'SOCIAL_PROVIDER_UNAVAILABLE');
});

test('email only when email_verified is exactly true', async () => {
  for (const claims of [{ email_verified: false }, { email_verified: 'true' }, { email_verified: undefined }, { email: undefined }, { email: 'not-an-email' }]) {
    const identity = await verifier().verify('GOOGLE', { idToken: idToken(claims) });
    assert.equal(identity.providerUserId, '109876543210');
    assert.equal(identity.email, null, JSON.stringify(claims));
  }
});

test('audiences: GOOGLE_WEB_CLIENT_ID plus GOOGLE_ALLOWED_AUDIENCES; none configured is 503', async () => {
  assert.deepEqual(googleAudiences({ GOOGLE_WEB_CLIENT_ID: ` ${WEB} `, GOOGLE_ALLOWED_AUDIENCES: `${EXTRA}, ,${WEB}` }), [WEB, EXTRA]);
  const both = verifier({ GOOGLE_WEB_CLIENT_ID: WEB, GOOGLE_ALLOWED_AUDIENCES: EXTRA });
  assert.equal((await both.verify('GOOGLE', { idToken: idToken({ aud: EXTRA }) })).providerUserId, '109876543210');
  await rejectsWith(verifier().verify('GOOGLE', { idToken: idToken({ aud: EXTRA }) }), 'INVALID_SOCIAL_CREDENTIAL');
  assert.equal((await verifier({ GOOGLE_ALLOWED_AUDIENCES: WEB }).verify('GOOGLE', { idToken: idToken() })).providerUserId, '109876543210');
  await rejectsWith(verifier({}).verify('GOOGLE', { idToken: idToken() }), 'SOCIAL_NOT_CONFIGURED');
});

// Service level: the same account flow as Kakao, plus the email conflict rule for Google.
const fixture = () => {
  const repo = createMemoryRepository();
  const config = getAuthConfig({ JWT_SECRET: crypto.randomBytes(32).toString('hex'), AUTH_OTP_SECRET: crypto.randomBytes(32).toString('hex') });
  const service = createAuthService({ repository: repo, config, sms: () => ({ async sendVerification() {} }),
    verifier: { async verify(provider, body) { return { providerUserId: body.identity, email: body.email ?? null }; } } });
  const signup = async (provider, identity, email, nickname = `n-${provider}-${identity}`) => {
    const pending = await service.social(provider, { identity, email });
    return service.socialSignup({ socialSignupToken: pending.socialSignupToken, nickname });
  };
  return { repo, service, signup };
};

test('Google: new identity -> socialSignupToken -> signup stores the verified email; next login gets tokens', async () => {
  const f = fixture();
  const pending = await f.service.social('GOOGLE', { identity: 'g1', email: 'new@gmail.test' });
  assert.equal(pending.requiresSignup, true);
  assert.deepEqual(pending.requiredFields, ['nickname']);
  const issued = await f.service.socialSignup({ socialSignupToken: pending.socialSignupToken, nickname: 'google-user' });
  assert.ok(issued.accessToken);
  assert.equal(f.repo.state.users[0].email, 'new@gmail.test');
  assert.deepEqual(f.repo.state.social.map((s) => [s.provider, s.provider_user_id]), [['GOOGLE', 'g1']]);
  assert.ok((await f.service.social('GOOGLE', { identity: 'g1', email: 'new@gmail.test' })).accessToken);
});

test('Google: an email used by another member -> 409 EMAIL_ALREADY_REGISTERED with its login methods, no grant, no link', async () => {
  const f = fixture();
  await f.signup('KAKAO', 'k1', 'same@mail.test');
  const grantsBefore = Object.keys(f.repo.state.grants).length;
  await assert.rejects(f.service.social('GOOGLE', { identity: 'g1', email: 'same@mail.test' }), (e) => {
    assert.equal(e.status, 409);
    assert.equal(e.code, 'EMAIL_ALREADY_REGISTERED');
    assert.deepEqual(e.details, { existingLoginMethods: ['KAKAO'] });
    return true;
  });
  assert.equal(Object.keys(f.repo.state.grants).length, grantsBefore, 'no signup token issued');
  assert.deepEqual(f.repo.state.social.map((s) => s.provider), ['KAKAO'], 'not linked automatically');
  assert.equal(f.repo.state.users.length, 1);

  // A phone member too.
  f.repo.state.users[0].phone = '01000000000';
  await assert.rejects(f.service.social('GOOGLE', { identity: 'g1', email: 'same@mail.test' }), (e) => JSON.stringify(e.details) === JSON.stringify({ existingLoginMethods: ['KAKAO', 'PHONE'] }));
});

test('Google: unverified email (null from the verifier) signs up without an email; a withdrawn owner does not block', async () => {
  const f = fixture();
  await f.signup('KAKAO', 'k1', 'same@mail.test');
  await f.signup('GOOGLE', 'g1', null);
  assert.equal(f.repo.state.users[1].email, null);
  f.repo.state.users[0].status = 'DELETED';
  f.repo.state.users[0].deleted_at = new Date();
  await f.signup('GOOGLE', 'g2', 'same@mail.test');
  assert.equal(f.repo.state.users[2].email, 'same@mail.test');
});

test('Google: email taken between login and signup -> 409 at signup, the token stays usable', async () => {
  const f = fixture();
  const pending = await f.service.social('GOOGLE', { identity: 'g1', email: 'race@mail.test' });
  await f.signup('KAKAO', 'k1', 'race@mail.test');
  await assert.rejects(f.service.socialSignup({ socialSignupToken: pending.socialSignupToken, nickname: 'late' }), (e) => e.code === 'EMAIL_ALREADY_REGISTERED');
});

test('Kakao keeps its behaviour: same email signs up with the email left out (no 409)', async () => {
  const f = fixture();
  await f.signup('GOOGLE', 'g1', 'same@mail.test');
  const pending = await f.service.social('KAKAO', { identity: 'k1', email: 'same@mail.test' });
  assert.equal(pending.requiresSignup, true);
  await f.service.socialSignup({ socialSignupToken: pending.socialSignupToken, nickname: 'kakao-user' });
  assert.equal(f.repo.state.users[1].email, null);
});

test('HTTP: 409 body carries code and existingLoginMethods; other errors keep the usual body', async (t) => {
  const f = fixture();
  await f.signup('KAKAO', 'k1', 'same@mail.test');
  const service = { ...f.service, rate: async () => {} };
  const app = express();
  app.set('trust proxy', false);
  app.use(express.json());
  app.use('/api/auth', createAuthRouter(() => service));
  const server = app.listen(0);
  t.after(() => server.close());
  const post = (path, body) => fetch(`http://127.0.0.1:${server.address().port}/api/auth${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const conflict = await post('/social/google', { identity: 'g1', email: 'same@mail.test' });
  assert.equal(conflict.status, 409);
  assert.deepEqual(await conflict.json(), { success: false, code: 'EMAIL_ALREADY_REGISTERED', message: 'EMAIL_ALREADY_REGISTERED', existingLoginMethods: ['KAKAO'] });
  const bad = await post('/social/signup', { socialSignupToken: 'x', nickname: 'n' });
  assert.deepEqual(await bad.json(), { success: false, code: 'INVALID_TOKEN', message: 'INVALID_TOKEN' });
});
