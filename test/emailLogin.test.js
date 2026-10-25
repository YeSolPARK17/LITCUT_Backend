const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const { createAuthService } = require('../services/authService');
const { createAuthRouter } = require('../routes/authRoutes');
const { createMemoryRepository } = require('./helpers/authMemoryRepository');
const { getAuthConfig } = require('../config/auth');
const { getMailProvider } = require('../services/mail/mailProvider');
const { createLogMailProvider, maskEmail } = require('../services/mail/logMailProvider');
const v = require('../services/authValidation');

// Email sign-in: code -> signup, login with failure lock, password reset. In-memory repository,
// mail captured by a spy (no real mail).
const PW = 'password1';
const fixture = ({ mail } = {}) => {
  const repo = createMemoryRepository();
  let now = new Date('2026-10-26T00:00:00Z');
  const sent = [];
  const config = { ...getAuthConfig({ JWT_SECRET: crypto.randomBytes(32).toString('hex'), AUTH_OTP_SECRET: crypto.randomBytes(32).toString('hex') }), bcryptCost: 4 };
  const service = createAuthService({
    repository: repo, config, clock: () => now, sms: () => ({ async sendVerification() {} }),
    mail: mail || (() => ({ async sendVerificationCode(delivery) { sent.push(delivery); } })),
    verifier: { async verify(provider, body) { return { providerUserId: body.identity, email: body.email ?? null }; } },
  });
  const lastCode = (email, purpose = 'SIGNUP') => [...sent].reverse().find((d) => d.email === email && d.purpose === purpose)?.code;
  const verifiedToken = async (email, purpose = 'SIGNUP') => {
    await service.emailSendCode({ email }, purpose);
    return (await service.emailVerifyCode({ email, code: lastCode(email.trim().toLowerCase(), purpose) }, purpose)).verificationToken;
  };
  const signup = async (email = 'user@mail.test', nickname = 'email-user', password = PW) => service.emailSignup({ verificationToken: await verifiedToken(email), password, passwordConfirm: password, nickname });
  const advance = (seconds) => { now = new Date(+now + seconds * 1000); };
  return { repo, config, service, sent, lastCode, verifiedToken, signup, advance };
};
const rejectsWith = (promise, code, check) => assert.rejects(promise, (e) => e.code === code && (!check || check(e)));

test('validation: email trimmed and lower-cased; password 8+ with a letter and a digit', () => {
  assert.equal(v.email('  User@Mail.Test '), 'user@mail.test');
  for (const bad of ['', 'no-at', 'a@b', 'a b@c.d', `${'a'.repeat(250)}@x.test`, 7, 'a@b.', '@b.c']) assert.throws(() => v.email(bad), (e) => e.code === 'INVALID_EMAIL', String(bad));
  assert.equal(v.emailPassword('abcdefg1', 'abcdefg1'), 'abcdefg1');
  for (const bad of ['abcdef1', 'abcdefgh', '12345678', 'ㄱ'.repeat(30) + 'a1']) assert.throws(() => v.emailPassword(bad, bad), (e) => e.code === 'INVALID_PASSWORD', bad);
  assert.throws(() => v.emailPassword('abcdefg1', 'abcdefg2'), (e) => e.code === 'PASSWORD_MISMATCH');
});

test('signup: code by mail -> verificationToken -> 201 tokens; email verified, bcrypt hash; login works', async () => {
  const f = fixture();
  const delivery = await f.service.emailSendCode({ email: ' User@Mail.Test ' }, 'SIGNUP');
  assert.deepEqual(delivery, { accepted: true, expiresIn: 600, resendAfter: 60 });
  assert.equal(f.sent[0].email, 'user@mail.test');
  assert.match(f.sent[0].code, /^\d{6}$/);
  const { verificationToken } = await f.service.emailVerifyCode({ email: 'user@mail.test', code: f.sent[0].code }, 'SIGNUP');
  const issued = await f.service.emailSignup({ verificationToken, password: PW, passwordConfirm: PW, nickname: 'email-user' });
  assert.ok(issued.accessToken && issued.refreshToken);
  const user = f.repo.state.users[0];
  assert.equal(user.email, 'user@mail.test');
  assert.ok(user.email_verified_at);
  assert.ok(await bcrypt.compare(PW, user.password));
  assert.notEqual(user.password, PW);
  assert.ok((await f.service.emailLogin({ email: 'USER@mail.test', password: PW })).accessToken);
  assert.deepEqual(await f.repo.loginMethods(user.user_id), ['EMAIL']);
  await rejectsWith(f.service.emailSignup({ verificationToken, password: PW, passwordConfirm: PW, nickname: 'again' }), 'EMAIL_VERIFICATION_REQUIRED');
});

test('an email already used (social signup) -> 409 with login methods at verify-code; send-code looks the same', async () => {
  const f = fixture();
  const pending = await f.service.social('KAKAO', { identity: 'k1', email: 'taken@mail.test' });
  await f.service.socialSignup({ socialSignupToken: pending.socialSignupToken, nickname: 'kakao-user' });
  const same = await f.service.emailSendCode({ email: 'taken@mail.test' }, 'SIGNUP');
  assert.deepEqual(same, { accepted: true, expiresIn: 600, resendAfter: 60 }, 'no hint before the code proves ownership');
  const code = f.lastCode('taken@mail.test');
  await rejectsWith(f.service.emailVerifyCode({ email: 'taken@mail.test', code }, 'SIGNUP'), 'EMAIL_ALREADY_REGISTERED', (e) => e.status === 409 && JSON.stringify(e.details) === '{"existingLoginMethods":["KAKAO"]}');
  await rejectsWith(f.service.emailVerifyCode({ email: 'taken@mail.test', code }, 'SIGNUP'), 'INVALID_OR_EXPIRED_CODE', null);
  assert.equal(f.repo.state.users.length, 1);
});

test('codes: wrong code counted, attempts limit, expiry, resend interval, formats', async () => {
  const f = fixture();
  await f.service.emailSendCode({ email: 'a@mail.test' }, 'SIGNUP');
  const right = f.lastCode('a@mail.test');
  const wrong = right === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i += 1) await rejectsWith(f.service.emailVerifyCode({ email: 'a@mail.test', code: wrong }, 'SIGNUP'), 'INVALID_OR_EXPIRED_CODE');
  await rejectsWith(f.service.emailVerifyCode({ email: 'a@mail.test', code: right }, 'SIGNUP'), 'INVALID_OR_EXPIRED_CODE', null);
  await rejectsWith(f.service.emailSendCode({ email: 'a@mail.test' }, 'SIGNUP'), 'OTP_RESEND_LIMITED');
  f.advance(61);
  await f.service.emailSendCode({ email: 'a@mail.test' }, 'SIGNUP');
  f.advance(601);
  await rejectsWith(f.service.emailVerifyCode({ email: 'a@mail.test', code: f.lastCode('a@mail.test') }, 'SIGNUP'), 'INVALID_OR_EXPIRED_CODE');
  await rejectsWith(f.service.emailVerifyCode({ email: 'a@mail.test', code: '12345' }, 'SIGNUP'), 'INVALID_CODE');
  await rejectsWith(f.service.emailSendCode({ email: 'bad' }, 'SIGNUP'), 'INVALID_EMAIL');
  // A reset token cannot sign up.
  await f.signup('b@mail.test', 'b-user');
  f.advance(61);
  const resetToken = await f.verifiedToken('b@mail.test', 'RESET');
  await rejectsWith(f.service.emailSignup({ verificationToken: resetToken, password: PW, passwordConfirm: PW, nickname: 'x' }), 'EMAIL_VERIFICATION_REQUIRED');
});

test('signup checks: password rules, nickname taken', async () => {
  const f = fixture();
  await f.signup('one@mail.test', 'same-nick');
  const token = await f.verifiedToken('two@mail.test');
  await rejectsWith(f.service.emailSignup({ verificationToken: token, password: 'short1', passwordConfirm: 'short1', nickname: 'n' }), 'INVALID_PASSWORD');
  await rejectsWith(f.service.emailSignup({ verificationToken: token, password: PW, passwordConfirm: 'password2', nickname: 'n' }), 'PASSWORD_MISMATCH');
  await rejectsWith(f.service.emailSignup({ verificationToken: token, password: PW, passwordConfirm: PW, nickname: 'same-nick' }), 'NICKNAME_UNAVAILABLE');
  assert.ok((await f.service.emailSignup({ verificationToken: token, password: PW, passwordConfirm: PW, nickname: 'other' })).accessToken, 'the token survives a rejected attempt');
});

test('login lock: 5 failures in the window -> 429 LOGIN_LOCKED (even with the right password), then unlocks; success resets', async () => {
  const f = fixture();
  await f.signup();
  for (let i = 0; i < 4; i += 1) await rejectsWith(f.service.emailLogin({ email: 'user@mail.test', password: 'wrong123' }), 'INVALID_LOGIN');
  assert.ok((await f.service.emailLogin({ email: 'user@mail.test', password: PW })).accessToken, 'success clears the count');
  for (let i = 0; i < 5; i += 1) await rejectsWith(f.service.emailLogin({ email: 'user@mail.test', password: 'wrong123' }), 'INVALID_LOGIN');
  await rejectsWith(f.service.emailLogin({ email: 'user@mail.test', password: PW }), 'LOGIN_LOCKED', (e) => e.status === 429 && e.details.retryAfterSeconds > 0 && e.details.retryAfterSeconds <= 900);
  f.advance(901);
  assert.ok((await f.service.emailLogin({ email: 'user@mail.test', password: PW })).accessToken);
  // Unknown addresses fail and lock the same way.
  for (let i = 0; i < 5; i += 1) await rejectsWith(f.service.emailLogin({ email: 'ghost@mail.test', password: 'whatever1' }), 'INVALID_LOGIN');
  await rejectsWith(f.service.emailLogin({ email: 'ghost@mail.test', password: 'whatever1' }), 'LOGIN_LOCKED');
  for (const body of [{ email: 'user@mail.test' }, { email: 'user@mail.test', password: '' }, { email: 'user@mail.test', password: 'x'.repeat(73) }]) {
    await rejectsWith(f.service.emailLogin(body), 'INVALID_LOGIN');
  }
});

test('social-only and phone-era accounts cannot log in by email and get no reset mail', async () => {
  const f = fixture();
  const pending = await f.service.social('GOOGLE', { identity: 'g1', email: 'social@mail.test' });
  await f.service.socialSignup({ socialSignupToken: pending.socialSignupToken, nickname: 'google-user' });
  await rejectsWith(f.service.emailLogin({ email: 'social@mail.test', password: PW }), 'INVALID_LOGIN');
  const before = f.sent.length;
  assert.deepEqual(await f.service.emailSendCode({ email: 'social@mail.test' }, 'RESET'), { accepted: true, expiresIn: 600, resendAfter: 60 });
  assert.equal(f.sent.length, before, 'no mail to a social-only account');
  assert.deepEqual(await f.service.emailSendCode({ email: 'nobody@mail.test' }, 'RESET'), { accepted: true, expiresIn: 600, resendAfter: 60 });
  assert.equal(f.sent.length, before);
});

test('password reset: code -> token -> new password, sessions revoked, lock cleared, old password fails', async () => {
  const f = fixture();
  const issued = await f.signup();
  for (let i = 0; i < 5; i += 1) await rejectsWith(f.service.emailLogin({ email: 'user@mail.test', password: 'wrong123' }), 'INVALID_LOGIN');
  const token = await f.verifiedToken('user@mail.test', 'RESET');
  await rejectsWith(f.service.emailResetPassword({ verificationToken: token, password: 'newpass12', passwordConfirm: 'nope' }), 'PASSWORD_MISMATCH');
  assert.deepEqual(await f.service.emailResetPassword({ verificationToken: token, password: 'newpass12', passwordConfirm: 'newpass12' }), { success: true });
  await rejectsWith(f.service.authenticate(issued.accessToken), 'INVALID_ACCESS_TOKEN');
  await rejectsWith(f.service.emailLogin({ email: 'user@mail.test', password: PW }), 'INVALID_LOGIN');
  assert.ok((await f.service.emailLogin({ email: 'user@mail.test', password: 'newpass12' })).accessToken, 'lock cleared by the reset');
  await rejectsWith(f.service.emailResetPassword({ verificationToken: token, password: 'other123', passwordConfirm: 'other123' }), 'EMAIL_VERIFICATION_REQUIRED');
});

test('mail provider: none -> 503 MAIL_NOT_CONFIGURED and nothing stored; delivery failure rolls back; dev log masks the address', async () => {
  const none = fixture({ mail: getMailProvider.bind(null, {}) });
  await rejectsWith(none.service.emailSendCode({ email: 'a@mail.test' }, 'SIGNUP'), 'MAIL_NOT_CONFIGURED');
  assert.deepEqual(none.repo.state.emailChallenges, {});
  assert.throws(() => getMailProvider({ NODE_ENV: 'production', AUTH_MAIL_PROVIDER: 'log' }), (e) => e.code === 'MAIL_NOT_CONFIGURED');
  assert.throws(() => getMailProvider({ NODE_ENV: 'development' }), (e) => e.code === 'MAIL_NOT_CONFIGURED');
  assert.equal(typeof getMailProvider({ NODE_ENV: 'development', AUTH_MAIL_PROVIDER: 'log' }).sendVerificationCode, 'function');

  const broken = fixture({ mail: () => ({ async sendVerificationCode() { throw new Error('smtp down'); } }) });
  await rejectsWith(broken.service.emailSendCode({ email: 'a@mail.test' }, 'SIGNUP'), 'MAIL_DELIVERY_FAILED');
  assert.equal(broken.repo.state.emailChallenges['a@mail.test:SIGNUP']?.code_hash ?? '', '', 'no usable code stored');

  const lines = [];
  await createLogMailProvider({ write: (line) => lines.push(line) }).sendVerificationCode({ email: 'someone@mail.test', code: '123456', purpose: 'SIGNUP' });
  assert.deepEqual(lines, ['[mail:dev] SIGNUP code for s***@mail.test: 123456']);
  assert.equal(maskEmail('x@y.z'), 'x***@y.z');
});

test('Google/Naver 409 lists EMAIL for an email account', async () => {
  const f = fixture();
  await f.signup('mine@mail.test', 'email-user');
  await rejectsWith(f.service.social('GOOGLE', { identity: 'g1', email: 'mine@mail.test' }), 'EMAIL_ALREADY_REGISTERED', (e) => JSON.stringify(e.details) === '{"existingLoginMethods":["EMAIL"]}');
  await rejectsWith(f.service.social('NAVER', { identity: 'n1', email: 'mine@mail.test' }), 'EMAIL_ALREADY_REGISTERED');
  // Kakao keeps its behaviour.
  const pending = await f.service.social('KAKAO', { identity: 'k1', email: 'mine@mail.test' });
  assert.equal(pending.requiresSignup, true);
});

test('HTTP: email routes, 201 signup, 409 and 429 bodies carry their extra fields', async (t) => {
  const f = fixture();
  const service = { ...f.service, rate: async () => {} };
  const app = express();
  app.use(express.json());
  app.use('/api/auth', createAuthRouter(() => service));
  const server = app.listen(0);
  t.after(() => server.close());
  const post = async (path, body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/auth${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json(), cache: res.headers.get('cache-control') };
  };
  assert.equal((await post('/email/signup/send-code', { email: 'h@mail.test' })).status, 200);
  const verified = await post('/email/signup/verify-code', { email: 'h@mail.test', code: f.lastCode('h@mail.test') });
  assert.equal(verified.status, 200);
  const created = await post('/email/signup', { verificationToken: verified.body.verificationToken, password: PW, passwordConfirm: PW, nickname: 'http-user' });
  assert.equal(created.status, 201);
  assert.equal(created.cache, 'no-store');
  assert.equal((await post('/email/login', { email: 'h@mail.test', password: PW })).status, 200);
  for (let i = 0; i < 5; i += 1) await post('/email/login', { email: 'h@mail.test', password: 'wrong123' });
  const locked = await post('/email/login', { email: 'h@mail.test', password: PW });
  assert.equal(locked.status, 429);
  assert.equal(locked.body.code, 'LOGIN_LOCKED');
  assert.ok(locked.body.retryAfterSeconds > 0);
  f.advance(61);
  await post('/email/signup/send-code', { email: 'h@mail.test' });
  const conflict = await post('/email/signup/verify-code', { email: 'h@mail.test', code: f.lastCode('h@mail.test') });
  assert.deepEqual(conflict, { status: 409, body: { success: false, code: 'EMAIL_ALREADY_REGISTERED', message: 'EMAIL_ALREADY_REGISTERED', existingLoginMethods: ['EMAIL'] }, cache: 'no-store' });
  assert.equal((await post('/email/password/send-code', { email: 'h@mail.test' })).status, 200);
  const reset = await post('/email/password/verify-code', { email: 'h@mail.test', code: f.lastCode('h@mail.test', 'RESET') });
  assert.deepEqual((await post('/email/password/reset', { verificationToken: reset.body.verificationToken, password: 'newpass12', passwordConfirm: 'newpass12' })).body, { success: true });
});
