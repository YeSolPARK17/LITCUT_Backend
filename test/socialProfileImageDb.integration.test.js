const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const mysql = require('mysql2/promise');
const { createAuthRepository } = require('../repositories/authRepository');
const { createAuthService } = require('../services/authService');
const { getAuthConfig } = require('../config/auth');

// Opt-in only. The harness connects through an isolated MySQL named pipe with networking off.
// It never uses the application's DB_HOST/DB_NAME credentials or an existing service database.
const pipe = process.env.SOCIAL_IMAGE_TEST_PIPE;
const database = process.env.SOCIAL_IMAGE_TEST_DATABASE;
const enabled = Boolean(pipe && database);

test('isolated MySQL: social profile image storage and auth readback', { skip: !enabled }, async () => {
  assert.match(pipe, /^litcut_social_profile_[a-f0-9]{8}$/);
  assert.match(database, /^litcut_social_profile_verify_[a-f0-9]{8}$/);
  const pool = mysql.createPool({ socketPath: `\\\\.\\pipe\\${pipe}`, user: 'root', database,
    waitForConnections: true, connectionLimit: 2, timezone: 'Z', supportBigNumbers: true, bigNumberStrings: true });
  try {
    const [[identity]] = await pool.execute('SELECT DATABASE() AS db, CURRENT_USER() AS account, @@skip_networking AS no_network, @@named_pipe AS named_pipe');
    assert.equal(identity.db, database);
    assert.equal(identity.account, 'root@localhost');
    assert.equal(Number(identity.no_network), 1);
    assert.equal(Number(identity.named_pipe), 1);
    for (const table of ['user', 'auth_social_grant', 'user_social_account', 'auth_session']) {
      const [[row]] = await pool.execute(`SELECT COUNT(*) AS n FROM \`${table}\``);
      assert.equal(Number(row.n), 0, `${table} must be empty in the dedicated test database`);
    }
    const repo = createAuthRepository(pool);
    const config = getAuthConfig({ JWT_SECRET: crypto.randomBytes(32).toString('hex'), AUTH_OTP_SECRET: crypto.randomBytes(32).toString('hex') });
    const service = createAuthService({ repository: repo, config, sms: () => null,
      verifier: { verify: async (_provider, body) => ({ providerUserId: body.id, email: null, profileImageUrl: body.image ?? null }) } });
    const login = (provider, id, image) => service.social(provider, { id, image });
    const signup = async (provider, id, image) => {
      const pending = await login(provider, id, image);
      assert.equal(pending.requiresSignup, true);
      return service.socialSignup({ socialSignupToken: pending.socialSignupToken, nickname: `${provider}_${id}` });
    };
    const me = async issued => (await service.me(await service.authenticate(issued.accessToken))).user;
    const kakaoImage = 'https://images.example.test/kakao.jpg';
    const naverImage = 'https://images.example.test/naver.jpg';
    const kakao = await signup('KAKAO', 'k1', kakaoImage);
    const naver = await signup('NAVER', 'n1', naverImage);
    assert.equal(kakao.user.profileImageUrl, kakaoImage);
    assert.equal(naver.user.profileImageUrl, naverImage);
    assert.equal((await me(kakao)).profileImageUrl, kakaoImage);
    assert.equal((await me(naver)).profileImageUrl, naverImage);
    const [[kakaoRow]] = await pool.execute('SELECT profile_image_url AS image, profile_image_source AS source FROM `user` WHERE user_id=?', [kakao.user.id]);
    assert.deepEqual(kakaoRow, { image: kakaoImage, source: 'KAKAO' });
    const [[naverRow]] = await pool.execute('SELECT profile_image_url AS image, profile_image_source AS source FROM `user` WHERE user_id=?', [naver.user.id]);
    assert.deepEqual(naverRow, { image: naverImage, source: 'NAVER' });

    const updated = 'https://images.example.test/kakao-updated.jpg';
    assert.equal((await login('KAKAO', 'k1', updated)).user.profileImageUrl, updated);
    assert.equal((await login('KAKAO', 'k1', null)).user.profileImageUrl, updated);
    const manual = 'https://images.example.test/manual.jpg';
    const current = await service.authenticate(kakao.accessToken);
    await pool.execute("UPDATE `user` SET profile_image_url=?, profile_image_source='USER' WHERE user_id=?", [manual, current.id]);
    assert.equal((await login('KAKAO', 'k1', kakaoImage)).user.profileImageUrl, manual);
    await pool.execute('UPDATE `user` SET profile_image_url=?, profile_image_source=NULL WHERE user_id=?',
      ['https://images.example.test/legacy.jpg', kakao.user.id]);
    assert.equal((await login('KAKAO', 'k1', kakaoImage)).user.profileImageUrl, 'https://images.example.test/legacy.jpg');

    const absent = await signup('NAVER', 'n2', null);
    assert.equal(absent.user.profileImageUrl, null);
    assert.equal((await me(absent)).profileImageUrl, null);
    assert.equal((await login('NAVER', 'n2', naverImage)).user.profileImageUrl, naverImage);
    await service.logout(await service.authenticate(naver.accessToken));
    const again = await login('NAVER', 'n1', null);
    assert.equal(again.user.profileImageUrl, naverImage);
    assert.equal((await me(again)).profileImageUrl, naverImage);
    assert.equal((await me(absent)).profileImageUrl, naverImage);
    assert.equal((await me(kakao)).profileImageUrl, 'https://images.example.test/legacy.jpg');
  } finally {
    await pool.end();
  }
});
