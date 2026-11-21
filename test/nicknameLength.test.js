// Nickname length policy (2026-11-21): AUTH_NICKNAME_MAX_LENGTH, default 12, counted in code points.
// Checked only when a nickname is set (signup, check-nickname, a changed nickname on PATCH /me).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createAuthService } = require('../services/authService');
const { getAuthConfig } = require('../config/auth');
const { createMemoryRepository } = require('./helpers/authMemoryRepository');

const secrets = () => ({ JWT_SECRET: crypto.randomBytes(32).toString('hex'), AUTH_OTP_SECRET: crypto.randomBytes(32).toString('hex') });
const fixture = (env = {}) => {
  const repo = createMemoryRepository();
  const config = getAuthConfig({ ...secrets(), ...env });
  const service = createAuthService({ repository: repo, config, clock: () => new Date('2026-11-21T03:00:00Z'), sms: () => ({ async sendVerification() {} }),
    verifier: { async verify(provider, body) { return { providerUserId: body.identity }; } } });
  const kakao = async (identity, nickname) => {
    const pending = await service.social('KAKAO', { identity });
    return service.socialSignup({ socialSignupToken: pending.socialSignupToken, nickname });
  };
  return { repo, service, kakao, config };
};
const tooLong = (fn, maxLength = 12) => assert.rejects(fn, (e) => e.status === 400 && e.code === 'INVALID_NICKNAME' && e.details?.maxLength === maxLength);

test('config: default 12, AUTH_NICKNAME_MAX_LENGTH within 1..100 (varchar(100)), otherwise AUTH_CONFIG_INVALID', () => {
  assert.equal(getAuthConfig(secrets()).nicknameMaxLength, 12);
  assert.equal(getAuthConfig({ ...secrets(), AUTH_NICKNAME_MAX_LENGTH: '20' }).nicknameMaxLength, 20);
  for (const value of ['0', '101', '1.5', 'abc']) {
    assert.throws(() => getAuthConfig({ ...secrets(), AUTH_NICKNAME_MAX_LENGTH: value }), (e) => e.code === 'AUTH_CONFIG_INVALID');
  }
});

test('signup: 12 code points pass (emoji and Hangul count as one), 13 is 400 INVALID_NICKNAME with maxLength', async () => {
  const f = fixture();
  assert.ok((await f.kakao('k1', '가나다라마바사아자차카타')).accessToken, '12 Hangul syllables');
  assert.ok((await f.kakao('k2', '😀😀😀😀😀😀😀😀😀😀😀😀')).accessToken, '12 emoji (24 UTF-16 units)');
  assert.ok((await f.kakao('k3', '  abcdefghijkl  ')).accessToken, 'surrounding spaces are trimmed first');
  await tooLong(() => f.kakao('k4', '가나다라마바사아자차카타파'));
  await tooLong(() => f.service.checkNickname({ nickname: 'abcdefghijklm' }));
  assert.deepEqual(await f.service.checkNickname({ nickname: 'abcdefghijkl' }), { available: false }, 'taken by k3, but the length is fine');
});

test('PATCH /me: only a changed nickname is checked; an existing longer one may be kept', async () => {
  const f = fixture();
  const me = await f.service.authenticate((await f.kakao('k1', 'short')).accessToken);
  f.repo.state.users[0].nickname = '예전에만든아주긴닉네임입니다';
  // The app may send the unchanged nickname along with other fields.
  const kept = await f.service.updateMe({ nickname: '예전에만든아주긴닉네임입니다', gender: 'FEMALE' }, me);
  assert.equal(kept.user.nickname, '예전에만든아주긴닉네임입니다');
  assert.equal((await f.service.updateMe({ name: '이름' }, me)).user.name, '이름');
  await tooLong(() => f.service.updateMe({ nickname: '새로바꾸는아주긴닉네임입니다' }, me));
  assert.equal((await f.service.updateMe({ nickname: '새닉네임' }, me)).user.nickname, '새닉네임');
});

test('the limit follows the setting', async () => {
  const f = fixture({ AUTH_NICKNAME_MAX_LENGTH: '4' });
  assert.ok((await f.kakao('k1', '넷글자임')).accessToken);
  await tooLong(() => f.kakao('k2', '다섯글자임'), 4);
});
