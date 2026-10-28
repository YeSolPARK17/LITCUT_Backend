const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createProviderVerifier } = require('../services/social/providerVerifier');
const { createAuthService } = require('../services/authService');
const { createMemoryRepository } = require('./helpers/authMemoryRepository');
const { getAuthConfig } = require('../config/auth');
const { createAuthRepository } = require('../repositories/authRepository');

const image = 'https://images.example.test/avatar.jpg';
const reply = body => ({ ok: true, json: async () => body });
const kakao = account => createProviderVerifier({ env: { KAKAO_APP_ID: '42' }, http: async url =>
  reply(url.includes('access_token_info') ? { app_id: 42, id: 7, expires_in: 30 } : { id: 7, kakao_account: account }) });
const naver = profile => createProviderVerifier({ env: { NAVER_CLIENT_ID: 'test' }, http: async () =>
  reply({ resultcode: '00', response: { id: 'naver-id', ...profile } }) });

test('provider images use consented account fields; defaults, missing and unsafe URLs become null', async () => {
  assert.equal((await kakao({ profile: { profile_image_url: image } }).verify('KAKAO', { accessToken: 't' })).profileImageUrl, image);
  assert.equal((await kakao({ profile: { thumbnail_image_url: image } }).verify('KAKAO', { accessToken: 't' })).profileImageUrl, image);
  for (const account of [undefined, { profile_image_needs_agreement: true, profile: { profile_image_url: image } },
    { profile: { is_default_image: true, profile_image_url: image } }, { profile: {} },
    { profile: { profile_image_url: 'https://cdn.example.test/img?access_token=secret' } }]) {
    assert.equal((await kakao(account).verify('KAKAO', { accessToken: 't' })).profileImageUrl, null);
  }
  assert.equal((await naver({ profile_image: image }).verify('NAVER', { accessToken: 't' })).profileImageUrl, image);
  for (const value of [undefined, '', 'http://example.test/a', 'https://user:pass@example.test/a',
    'https://example.test/a?token=secret', 'https://127.0.0.1/a', 'https://localhost/a', 'https://example.test/a#key',
    'https://example.test/' + 'a'.repeat(500)]) {
    assert.equal((await naver({ profile_image: value }).verify('NAVER', { accessToken: 't' })).profileImageUrl, null);
  }
});

const fixture = () => {
  const repo = createMemoryRepository();
  const config = getAuthConfig({ JWT_SECRET: crypto.randomBytes(32).toString('hex'), AUTH_OTP_SECRET: crypto.randomBytes(32).toString('hex') });
  const service = createAuthService({ repository: repo, config, sms: () => null,
    verifier: { verify: async (provider, body) => ({ providerUserId: body.id, email: body.email ?? null, profileImageUrl: body.image ?? null }) } });
  const login = (provider, id, imageUrl, email) => service.social(provider, { id, image: imageUrl, email });
  const signup = async (provider, id, imageUrl, email) => {
    const pending = await login(provider, id, imageUrl, email);
    return service.socialSignup({ socialSignupToken: pending.socialSignupToken, nickname: `${provider}-${id}` });
  };
  const me = async issued => (await service.me(await service.authenticate(issued.accessToken))).user;
  return { repo, service, login, signup, me };
};

test('signup grant stores provider image; login, me, logout and relogin return the same user image', async () => {
  for (const provider of ['KAKAO', 'NAVER']) {
    const f = fixture();
    const issued = await f.signup(provider, 'id-1', image);
    assert.equal(issued.user.profileImageUrl, image);
    assert.equal((await f.me(issued)).profileImageUrl, image);
    assert.equal(f.repo.state.users[0].profile_image_source, provider);
    await f.service.logout(await f.service.authenticate(issued.accessToken));
    const next = await f.login(provider, 'id-1', null);
    assert.equal(next.user.profileImageUrl, image);
    assert.equal((await f.me(next)).profileImageUrl, image);
  }
});

test('same-provider refresh is allowed; no consent, manual image and unknown legacy image are preserved', async () => {
  const f = fixture();
  const first = await f.signup('KAKAO', 'one', image);
  const updated = 'https://images.example.test/new.jpg';
  assert.equal((await f.login('KAKAO', 'one', updated)).user.profileImageUrl, updated);
  assert.equal((await f.login('KAKAO', 'one', null)).user.profileImageUrl, updated);
  const current = await f.service.authenticate(first.accessToken);
  const manual = 'https://app.example.test/manual.jpg';
  assert.equal((await f.service.updateMe({ profileImageUrl: manual }, current)).user.profileImageUrl, manual);
  assert.equal((await f.login('KAKAO', 'one', image)).user.profileImageUrl, manual);
  assert.equal(f.repo.state.users[0].profile_image_source, 'USER');
  f.repo.state.users[0].profile_image_url = 'https://legacy.example.test/unknown.jpg';
  f.repo.state.users[0].profile_image_source = null;
  assert.equal((await f.login('KAKAO', 'one', image)).user.profileImageUrl, 'https://legacy.example.test/unknown.jpg');
});

test('same email does not merge identities; profiles remain isolated by provider id', async () => {
  const f = fixture();
  const one = await f.signup('KAKAO', 'one', image, 'same@example.test');
  const two = await f.signup('KAKAO', 'two', 'https://images.example.test/two.jpg', 'same@example.test');
  assert.notEqual(one.user.id, two.user.id);
  assert.equal((await f.me(one)).profileImageUrl, image);
  assert.equal((await f.me(two)).profileImageUrl, 'https://images.example.test/two.jpg');
  await assert.rejects(f.login('NAVER', 'naver', image, 'same@example.test'), error => error.code === 'EMAIL_ALREADY_REGISTERED');
});

test('missing or malformed image yields null without failing authentication', async () => {
  const f = fixture();
  const issued = await f.signup('NAVER', 'one', 'https://cdn.example.test/a?api_key=secret');
  assert.equal(issued.user.profileImageUrl, null);
  assert.equal((await f.me(issued)).profileImageUrl, null);
  assert.equal((await f.login('NAVER', 'one', image)).user.profileImageUrl, image);
});

test('manual image rejects credential-bearing URLs; repository guards updates by user and source', async () => {
  const f = fixture();
  const issued = await f.signup('KAKAO', 'one', image);
  const current = await f.service.authenticate(issued.accessToken);
  await assert.rejects(f.service.updateMe({ profileImageUrl: 'https://cdn.example.test/a?token=secret' }, current),
    error => error.code === 'INVALID_PROFILE_IMAGE_URL');
  assert.equal((await f.me(issued)).profileImageUrl, image);
  const calls = [];
  const repo = createAuthRepository({ async execute(options, args) { calls.push({ sql: options.sql, args }); return [{ affectedRows: 1 }]; } });
  await repo.updateSocialProfileImage('123', 'KAKAO', image);
  assert.match(calls[0].sql, /WHERE user_id=\? AND status='ACTIVE' AND deleted_at IS NULL/);
  assert.match(calls[0].sql, /profile_image_source=\?/);
  assert.deepEqual(calls[0].args, [image, 'KAKAO', '123', 'KAKAO']);
});

test('a member who cleared the image keeps it empty through later social logins', async () => {
  for (const provider of ['KAKAO', 'NAVER']) {
    const f = fixture();
    const issued = await f.signup(provider, 'one', image);
    const current = await f.service.authenticate(issued.accessToken);
    assert.equal((await f.service.updateMe({ profileImageUrl: null }, current)).user.profileImageUrl, null);
    assert.equal(f.repo.state.users[0].profile_image_source, 'USER', 'clearing is recorded as the member choice');
    assert.equal((await f.login(provider, 'one', 'https://images.example.test/again.jpg')).user.profileImageUrl, null);
    assert.equal((await f.me(issued)).profileImageUrl, null);
    // Setting an image again is still possible, and a social login does not replace it.
    const manual = 'https://app.example.test/manual.jpg';
    assert.equal((await f.service.updateMe({ profileImageUrl: manual }, current)).user.profileImageUrl, manual);
    assert.equal((await f.login(provider, 'one', image)).user.profileImageUrl, manual);
  }
  // Empty image of unknown origin (before the migration, or after withdrawal data reset): filled.
  const f = fixture();
  await f.signup('KAKAO', 'one', null);
  assert.equal(f.repo.state.users[0].profile_image_source, null);
  assert.equal((await f.login('KAKAO', 'one', image)).user.profileImageUrl, image);
});

test('repository SQL: clearing writes USER; social refresh only for empty unknown or same provider', async () => {
  const calls = [];
  const repo = createAuthRepository({ async execute(options, args) { calls.push({ sql: options.sql, args }); return [{ affectedRows: 1 }]; } });
  await repo.updateProfile('123', { profileImageUrl: null });
  assert.match(calls[0].sql, /profile_image_url=\?,profile_image_source=\?/);
  assert.deepEqual(calls[0].args, [null, 'USER', '123']);
  await repo.updateSocialProfileImage('123', 'NAVER', image);
  assert.match(calls[1].sql, /\(\(profile_image_source IS NULL AND \(profile_image_url IS NULL OR profile_image_url=''\)\) OR profile_image_source=\?\)/);
});

test('Kakao user info is requested with secure_resource=true (https image URLs)', async () => {
  const urls = [];
  const verifier = createProviderVerifier({ env: { KAKAO_APP_ID: '42' }, http: async (url) => {
    urls.push(String(url));
    return reply(String(url).includes('access_token_info') ? { app_id: 42, id: 7, expires_in: 30 }
      : { id: 7, kakao_account: { profile: { profile_image_url: image } } });
  } });
  assert.equal((await verifier.verify('KAKAO', { accessToken: 't' })).profileImageUrl, image);
  assert.ok(urls.includes('https://kapi.kakao.com/v2/user/me?secure_resource=true'), urls.join(', '));
});
