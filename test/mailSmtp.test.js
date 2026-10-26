const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { readSmtpConfig, createSmtpMailProvider, failureCategory } = require('../services/mail/smtpMailProvider');
const { buildVerificationMail, durationText } = require('../services/mail/mailTemplates');
const { getMailProvider, initializeMailProvider, resetMailProviders } = require('../services/mail/mailProvider');
const { createMemoryRepository } = require('./helpers/authMemoryRepository');
const { getAuthConfig } = require('../config/auth');

// SMTP mail (Gmail) with a fake nodemailer transport: no connection, no real mail.
const SECRET_PASS = 'abcd efgh ijkl mnop';
const SMTP_ENV = {
  AUTH_MAIL_PROVIDER: 'smtp', SMTP_HOST: 'smtp.gmail.com', SMTP_PORT: '465', SMTP_SECURE: 'true',
  SMTP_USER: 'litcut.sender@gmail.com', SMTP_PASS: SECRET_PASS, MAIL_FROM_NAME: 'LITCUT',
};

const fakeTransport = ({ sendMail = async () => ({ messageId: 'x' }), verify = async () => true } = {}) => {
  const calls = { options: null, sent: [], closed: 0 };
  const createTransport = (options) => {
    calls.options = options;
    return {
      async sendMail(message) { calls.sent.push(message); return sendMail(message); },
      verify,
      close() { calls.closed += 1; },
    };
  };
  return { calls, createTransport };
};

test('readSmtpConfig: required host/port/user/pass; secure from the port when empty; app password spaces removed', () => {
  assert.deepEqual(readSmtpConfig(SMTP_ENV), {
    host: 'smtp.gmail.com', port: 465, secure: true, user: 'litcut.sender@gmail.com', pass: 'abcdefghijklmnop', fromName: 'LITCUT',
  });
  for (const key of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS']) {
    assert.equal(readSmtpConfig({ ...SMTP_ENV, [key]: '' }), null, key);
    assert.equal(readSmtpConfig({ ...SMTP_ENV, [key]: '   ' }), null, `${key} blank`);
  }
  assert.equal(readSmtpConfig({ ...SMTP_ENV, SMTP_PORT: 'abc' }), null);
  assert.equal(readSmtpConfig({ ...SMTP_ENV, SMTP_PORT: '70000' }), null);
  assert.equal(readSmtpConfig({ ...SMTP_ENV, SMTP_SECURE: 'yes' }), null, 'only true/false');
  assert.equal(readSmtpConfig({ ...SMTP_ENV, SMTP_SECURE: '' }).secure, true, '465 -> TLS');
  assert.equal(readSmtpConfig({ ...SMTP_ENV, SMTP_PORT: '587', SMTP_SECURE: '' }).secure, false, '587 -> STARTTLS');
  assert.equal(readSmtpConfig({ ...SMTP_ENV, MAIL_FROM_NAME: '' }).fromName, 'LITCUT');
});

test('getMailProvider: smtp only when complete, otherwise 503 MAIL_NOT_CONFIGURED; log only in development', () => {
  resetMailProviders();
  const notConfigured = (env) => assert.throws(() => getMailProvider(env), (e) => e.status === 503 && e.code === 'MAIL_NOT_CONFIGURED');
  notConfigured({});
  notConfigured({ AUTH_MAIL_PROVIDER: 'ses' });
  notConfigured({ AUTH_MAIL_PROVIDER: 'log', NODE_ENV: 'production' });
  notConfigured({ ...SMTP_ENV, SMTP_PASS: '' });
  notConfigured({ ...SMTP_ENV, SMTP_USER: '' });

  const { calls, createTransport } = fakeTransport();
  const createProvider = ({ config }) => createSmtpMailProvider({ config, createTransport });
  const provider = getMailProvider(SMTP_ENV, { createProvider });
  assert.equal(provider.name, 'smtp');
  assert.equal(getMailProvider(SMTP_ENV, { createProvider }), provider, 'one transport per settings');
  assert.deepEqual(calls.options, {
    host: 'smtp.gmail.com', port: 465, secure: true,
    auth: { user: 'litcut.sender@gmail.com', pass: 'abcdefghijklmnop' },
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 10000,
    logger: false, debug: false,
  });
  assert.equal(getMailProvider({ NODE_ENV: 'development', AUTH_MAIL_PROVIDER: 'log' }).name, undefined, 'the log provider');
  resetMailProviders();
});

test('send: one mail from "LITCUT <account>" to the address, Korean subject, code and validity in text and HTML', async () => {
  const { calls, createTransport } = fakeTransport();
  const provider = createSmtpMailProvider({ config: readSmtpConfig(SMTP_ENV), createTransport });
  await provider.sendVerificationCode({ email: 'user@mail.test', code: '042917', purpose: 'SIGNUP', expiresInSeconds: 600 });
  assert.equal(calls.sent.length, 1);
  const [mail] = calls.sent;
  assert.deepEqual(mail.from, { name: 'LITCUT', address: 'litcut.sender@gmail.com' });
  assert.equal(mail.to, 'user@mail.test');
  assert.equal(mail.subject, '[LITCUT] 이메일 인증 코드 안내');
  for (const body of [mail.text, mail.html]) {
    assert.match(body, /042917/);
    assert.match(body, /10분/);
    assert.match(body, /본인이 요청하지 않았다면 이 메일을 무시해 주세요/);
    assert.match(body, /LITCUT/);
  }
  assert.match(mail.html, /font-size:36px[^>]*>042917</, 'the code is large');
});

test('templates: SIGNUP and RESET, no external image or link, HTML escaped, durations', () => {
  const signup = buildVerificationMail({ purpose: 'SIGNUP', code: '123456', expiresInSeconds: 600 });
  const reset = buildVerificationMail({ purpose: 'RESET', code: '123456', expiresInSeconds: 90 });
  assert.equal(signup.subject, '[LITCUT] 이메일 인증 코드 안내');
  assert.equal(reset.subject, '[LITCUT] 비밀번호 재설정 인증 코드 안내');
  assert.match(reset.text, /비밀번호 재설정/);
  assert.match(reset.text, /1분 30초/);
  for (const mail of [signup, reset]) {
    assert.doesNotMatch(mail.html, /<img|<a\s|https?:\/\/|src=|url\(/i);
    assert.doesNotMatch(mail.text, /https?:\/\//);
  }
  assert.match(buildVerificationMail({ purpose: 'SIGNUP', code: '123456', expiresInSeconds: 60, serviceName: '<b>X</b>' }).html, /&lt;b&gt;X&lt;\/b&gt;/);
  assert.throws(() => buildVerificationMail({ purpose: 'PHONE', code: '123456', expiresInSeconds: 60 }), /Unknown mail purpose/);
  assert.throws(() => buildVerificationMail({ purpose: 'SIGNUP', code: '12a456', expiresInSeconds: 60 }), /6 digits/);
  assert.deepEqual([durationText(600), durationText(45), durationText(1800)], ['10분', '45초', '30분']);
});

test('failures become MAIL_DELIVERY_FAILED with a category only (no message, account, password or code)', async () => {
  const cases = [
    [Object.assign(new Error(`Invalid login: 535 Username and Password not accepted ${SECRET_PASS}`), { code: 'EAUTH', responseCode: 535 }), 'AUTH'],
    [Object.assign(new Error('Connection timeout'), { code: 'ETIMEDOUT' }), 'TIMEOUT'],
    [Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'EDNS' }), 'CONNECTION'],
    [Object.assign(new Error('Recipient rejected user@mail.test'), { code: 'EENVELOPE', responseCode: 550 }), 'REJECTED'],
    [new Error('something else'), 'SEND'],
  ];
  for (const [cause, category] of cases) {
    const { createTransport } = fakeTransport({ sendMail: async () => { throw cause; } });
    const provider = createSmtpMailProvider({ config: readSmtpConfig(SMTP_ENV), createTransport });
    await assert.rejects(provider.sendVerificationCode({ email: 'user@mail.test', code: '042917', purpose: 'RESET', expiresInSeconds: 600 }), (error) => {
      assert.equal(error.code, 'MAIL_DELIVERY_FAILED');
      assert.equal(error.category, category);
      const shown = JSON.stringify({ message: error.message, ...error });
      for (const secret of [SECRET_PASS, 'abcdefghijklmnop', 'litcut.sender', 'user@mail.test', '042917']) assert.ok(!shown.includes(secret), `${category}: ${secret}`);
      return true;
    });
  }
  assert.equal(failureCategory({ code: 'SMTP_TIMEOUT' }), 'TIMEOUT');
});

test('a hanging SMTP server times out (TIMEOUT) instead of holding the request', async () => {
  const { createTransport } = fakeTransport({ sendMail: () => new Promise(() => {}) });
  const provider = createSmtpMailProvider({ config: readSmtpConfig(SMTP_ENV), createTransport, timeoutMs: 20 });
  await assert.rejects(provider.sendVerificationCode({ email: 'user@mail.test', code: '042917', purpose: 'SIGNUP', expiresInSeconds: 600 }),
    (error) => error.code === 'MAIL_DELIVERY_FAILED' && error.category === 'TIMEOUT');
});

test('startup line: disabled / incomplete / ready / verify failed; never throws, never prints credentials', async () => {
  const lines = [];
  const warnings = [];
  const run = async (env, verify) => {
    resetMailProviders();
    const { createTransport } = fakeTransport({ verify });
    return initializeMailProvider({
      env,
      log: (line) => lines.push(line),
      warn: (event, details) => warnings.push([event, details]),
      createProvider: ({ config }) => createSmtpMailProvider({ config, createTransport }),
    });
  };
  assert.equal(await run({}), 'disabled');
  assert.equal(await run({ ...SMTP_ENV, SMTP_PASS: '' }), 'disabled');
  assert.equal(await run({ NODE_ENV: 'development', AUTH_MAIL_PROVIDER: 'log' }), 'log');
  assert.equal(await run(SMTP_ENV, async () => true), 'ready');
  assert.equal(await run(SMTP_ENV, async () => { throw Object.assign(new Error(`535 bad login ${SECRET_PASS}`), { code: 'EAUTH', responseCode: 535 }); }), 'verify_failed');
  resetMailProviders();
  assert.deepEqual(lines, [
    'Mail provider: disabled',
    'Mail provider: disabled (smtp settings incomplete)',
    'Mail provider: log (development)',
    'Mail provider: smtp (ready)',
    'Mail provider: smtp (verify failed: AUTH)',
  ]);
  assert.deepEqual(warnings, [['mail_provider_verify_failed', { category: 'AUTH', smtpCode: 'EAUTH', responseCode: 535 }]]);
  const printed = JSON.stringify([lines, warnings]);
  for (const secret of [SECRET_PASS, 'abcdefghijklmnop', 'litcut.sender@gmail.com']) assert.ok(!printed.includes(secret));
});

// ── Sending limits in authService.emailSendCode (in-memory repository, fake mail) ──
const limitFixture = ({ mailDailyLimit, mail, logger } = {}) => {
  const loggerPath = require.resolve('../utils/logger');
  const servicePath = require.resolve('../services/authService');
  let createAuthService;
  if (logger) {
    const saved = require.cache[loggerPath];
    delete require.cache[servicePath];
    require.cache[loggerPath] = { exports: { ...require('../utils/logger'), ...logger } };
    ({ createAuthService } = require('../services/authService'));
    delete require.cache[servicePath];
    if (saved) require.cache[loggerPath] = saved; else delete require.cache[loggerPath];
  } else {
    ({ createAuthService } = require('../services/authService'));
  }
  const repo = createMemoryRepository();
  let now = new Date('2026-10-26T00:00:00Z');
  const sent = [];
  const config = {
    ...getAuthConfig({ JWT_SECRET: crypto.randomBytes(32).toString('hex'), AUTH_OTP_SECRET: crypto.randomBytes(32).toString('hex') }),
    bcryptCost: 4,
    ...(mailDailyLimit && { mailDailyLimit }),
  };
  const service = createAuthService({
    repository: repo, config, clock: () => now, sms: () => ({ async sendVerification() {} }),
    mail: mail || (() => ({ async sendVerificationCode(delivery) { sent.push(delivery); } })),
    verifier: { async verify() { return {}; } },
  });
  return { service, sent, advance: (seconds) => { now = new Date(+now + seconds * 1000); } };
};

test('limits: defaults are 60 s resend interval, 10 mails per address per day, 400 per server per day', () => {
  const config = getAuthConfig({ JWT_SECRET: 'a'.repeat(32), AUTH_OTP_SECRET: 'b'.repeat(32) });
  assert.deepEqual([config.resendSeconds, config.emailDailySendLimit, config.mailDailyLimit], [60, 10, 400]);
  assert.throws(() => getAuthConfig({ JWT_SECRET: 'a'.repeat(32), AUTH_OTP_SECRET: 'b'.repeat(32), AUTH_EMAIL_DAILY_SEND_LIMIT: '0' }), (e) => e.code === 'AUTH_CONFIG_INVALID');
});

test('limits: the 11th code mail of one address in a day is 429 RATE_LIMITED (all purposes together); the next day works', async () => {
  const f = limitFixture();
  const send = (purpose = 'SIGNUP') => f.service.emailSendCode({ email: 'a@mail.test' }, purpose);
  // 5 per hour per purpose and 60 s between mails also apply; space them out.
  for (let i = 0; i < 5; i += 1) { await send(); f.advance(61); }
  f.advance(3600);
  for (let i = 0; i < 5; i += 1) { await send(); f.advance(61); }
  assert.equal(f.sent.length, 10);
  await assert.rejects(send('RESET'), (e) => e.status === 429 && e.code === 'RATE_LIMITED', 'daily cap, not the hourly one (RESET is fresh)');
  await assert.rejects(f.service.emailSendCode({ email: 'b@mail.test' }, 'SIGNUP').then(() => { throw new Error('ok'); }), /ok/, 'other addresses are not affected');
  f.advance(86400);
  await send();
  assert.equal(f.sent.filter((d) => d.email === 'a@mail.test').length, 11);
});

test('limits: past the server-wide daily cap the send is 503 MAIL_DAILY_LIMIT_REACHED and no code is stored', async () => {
  const f = limitFixture({ mailDailyLimit: 2 });
  await f.service.emailSendCode({ email: 'a@mail.test' }, 'SIGNUP');
  await f.service.emailSendCode({ email: 'b@mail.test' }, 'SIGNUP');
  await assert.rejects(f.service.emailSendCode({ email: 'c@mail.test' }, 'SIGNUP'), (e) => e.status === 503 && e.code === 'MAIL_DAILY_LIMIT_REACHED');
  assert.deepEqual(f.sent.map((d) => d.email), ['a@mail.test', 'b@mail.test']);
  await assert.rejects(f.service.emailVerifyCode({ email: 'c@mail.test', code: '000000' }, 'SIGNUP'), (e) => e.code === 'INVALID_OR_EXPIRED_CODE', 'no challenge was stored');
  f.advance(86401);
  await f.service.emailSendCode({ email: 'c@mail.test' }, 'SIGNUP');
});

test('the mail gets the code lifetime; a failed send is 503 MAIL_DELIVERY_FAILED and logs no code or address', async () => {
  const f = limitFixture();
  await f.service.emailSendCode({ email: 'a@mail.test' }, 'SIGNUP');
  assert.equal(f.sent[0].expiresInSeconds, 600);

  const warnings = [];
  let code;
  const failing = limitFixture({
    logger: { logWarning: (event, details) => warnings.push([event, details]) },
    mail: () => ({ async sendVerificationCode(delivery) { code = delivery.code; throw Object.assign(new Error('EAUTH secret'), { category: 'AUTH', smtpCode: 'EAUTH', responseCode: 535 }); } }),
  });
  await assert.rejects(failing.service.emailSendCode({ email: 'z@mail.test' }, 'SIGNUP'), (e) => e.status === 503 && e.code === 'MAIL_DELIVERY_FAILED');
  await assert.rejects(failing.service.emailVerifyCode({ email: 'z@mail.test', code }, 'SIGNUP'), (e) => e.code === 'INVALID_OR_EXPIRED_CODE', 'the unsent code was not stored');
  assert.deepEqual(warnings, [['mail_delivery_failed', { purpose: 'SIGNUP', category: 'AUTH', smtpCode: 'EAUTH', responseCode: 535 }]]);
  const logged = JSON.stringify(warnings);
  assert.ok(code && !logged.includes(code) && !logged.includes('z@mail.test') && !logged.includes('secret'));
});

test('scripts/send_test_mail.cjs: one mail through the .env SMTP settings; prints neither account, password nor code', async () => {
  const { main } = require('../scripts/send_test_mail.cjs');
  const out = [];
  const { calls, createTransport } = fakeTransport();
  await main({
    argv: ['Me@Mail.Test'], env: SMTP_ENV, out: (line) => out.push(line),
    createProvider: ({ config }) => createSmtpMailProvider({ config, createTransport }),
  });
  assert.equal(calls.sent.length, 1);
  assert.equal(calls.sent[0].to, 'me@mail.test');
  assert.equal(calls.closed, 1);
  const code = calls.sent[0].text.match(/인증 코드: (\d{6})/)[1];
  const printed = out.join('\n');
  assert.match(printed, /Sent: SIGNUP mail to m\*\*\*@mail\.test/);
  for (const secret of [SECRET_PASS, 'abcdefghijklmnop', 'litcut.sender', code]) assert.ok(!printed.includes(secret), secret);

  await assert.rejects(main({ argv: [], env: SMTP_ENV, out: () => {} }), /Usage/);
  await assert.rejects(main({ argv: ['not-an-email'], env: SMTP_ENV, out: () => {} }), /not a valid email/);
  await assert.rejects(main({ argv: ['me@mail.test'], env: { ...SMTP_ENV, SMTP_PASS: '' }, out: () => {} }), /SMTP settings incomplete/);
  const failing = fakeTransport({ verify: async () => { throw Object.assign(new Error(`535 ${SECRET_PASS}`), { code: 'EAUTH', responseCode: 535 }); } });
  await assert.rejects(main({
    argv: ['me@mail.test'], env: SMTP_ENV, out: () => {},
    createProvider: ({ config }) => createSmtpMailProvider({ config, createTransport: failing.createTransport }),
  }), (error) => /Mail failed \(AUTH 535\): login refused/.test(error.message) && !error.message.includes('abcd'));
  assert.equal(failing.calls.sent.length, 0, 'nothing sent when the login fails');
});
