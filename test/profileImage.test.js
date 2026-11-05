const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { spawnSync } = require('node:child_process');
const express = require('express');
const sharp = require('sharp');
const { DeleteObjectCommand, PutObjectCommand } = require('@aws-sdk/client-s3');
const { createAuthService } = require('../services/authService');
const { createAuthRepository } = require('../repositories/authRepository');
const { getAuthConfig } = require('../config/auth');
const { createMemoryRepository } = require('./helpers/authMemoryRepository');
const { createAuthRouter } = require('../routes/authRoutes');
const { createProfileImageStorage, KEY_PATTERN } = require('../services/profileImageStorage');
const { processProfileImage } = require('../services/profileImageProcessor');
const { safeProfileImageUrl } = require('../services/social/profileImageUrl');
const { createProfileImageUpload, MAX_FILE_SIZE } = require('../middleware/profileImageUpload');

const rejects = (fn, code) => assert.rejects(fn, error => error.code === code);
const pngImage = (width = 64, height = 64) => sharp({ create: { width, height, channels: 3, background: '#336699' } }).png().toBuffer();
const OLD_KEY = 'profile-images/00000000-0000-4000-8000-000000000001.webp';
const OLD_URL = `https://bucket.example.test/${OLD_KEY}`;
const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWMwTpsJAAICATMDms/iAAAAAElFTkSuQmCC', 'base64');

const fakeStorage = (overrides = {}) => {
  const stored = [];
  const removed = [];
  let count = 0;
  return {
    stored, removed,
    configured: () => true,
    async store(image) {
      stored.push(image);
      count += 1;
      const key = `profile-images/00000000-0000-4000-8000-${String(count + 1).padStart(12, '0')}.webp`;
      return { key, url: `https://bucket.example.test/${key}` };
    },
    async remove(key) { removed.push(key); },
    ...overrides,
  };
};
const fixture = (profileImages = fakeStorage()) => {
  const repo = createMemoryRepository();
  const config = getAuthConfig({ JWT_SECRET: crypto.randomBytes(32).toString('hex'), AUTH_OTP_SECRET: crypto.randomBytes(32).toString('hex') });
  const service = createAuthService({ repository: repo, config, sms: () => null, profileImages,
    verifier: { verify: async (provider, body) => ({ providerUserId: body.id, profileImageUrl: body.image ?? null }) } });
  const signup = async (id = 'one', image = null) => {
    const pending = await service.social('KAKAO', { id, image });
    return service.socialSignup({ socialSignupToken: pending.socialSignupToken, nickname: `user-${id}` });
  };
  return { repo, service, signup, storage: profileImages, user: () => repo.state.users[0], current: issued => service.authenticate(issued.accessToken) };
};
const withImage = async f => {
  const issued = await f.signup();
  await f.repo.setProfileImage('1', OLD_URL, OLD_KEY);
  return { issued, me: await f.current(issued) };
};

// ── Image processing
test('images become a 512x512 WebP without metadata, whatever the input format', async () => {
  const jpeg = await sharp({ create: { width: 800, height: 400, channels: 3, background: '#ff0000' } })
    .withExif({ IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '37/1 33/1 0/1' }, IFD0: { Copyright: 'private-marker' } }).jpeg().toBuffer();
  assert((await sharp(jpeg).metadata()).exif, 'the input really has EXIF');
  const inputs = [jpeg, await pngImage(), await sharp({ create: { width: 30, height: 90, channels: 4, background: '#00ff0080' } }).webp().toBuffer()];
  for (const input of inputs) {
    const output = await processProfileImage(input);
    const info = await sharp(output).metadata();
    assert.equal(info.format, 'webp'); assert.equal(info.width, 512); assert.equal(info.height, 512);
    assert.equal(info.exif, undefined); assert.equal(info.icc, undefined); assert.equal(info.xmp, undefined);
    assert(!output.includes('private-marker'));
  }
});

test('EXIF orientation is applied before the metadata is dropped', async () => {
  // Red top half, blue bottom half; orientation 6 means "rotate 90 degrees clockwise to display".
  const half = (y, background) => sharp({ create: { width: 200, height: 100, channels: 3, background } }).png().toBuffer().then(input => ({ input, left: 0, top: y }));
  const base = await sharp({ create: { width: 200, height: 200, channels: 3, background: '#000000' } })
    .composite([await half(0, '#ff0000'), await half(100, '#0000ff')]).png().toBuffer();
  const rotated = await sharp(base).withMetadata({ orientation: 6 }).jpeg({ quality: 100 }).toBuffer();
  const { data } = await sharp(await processProfileImage(rotated)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const at = (x, y) => data.subarray((y * 512 + x) * 3, (y * 512 + x) * 3 + 3);
  assert(at(50, 256)[2] > 200, 'left side shows the former bottom half (blue)');
  assert(at(460, 256)[0] > 200, 'right side shows the former top half (red)');
});

test('the file content decides the type: HEIC, GIF, SVG, text and fake extensions are 415', async () => {
  const heic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.alloc(64)]);
  const gif = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#000' } }).gif().toBuffer();
  for (const input of [heic, gif, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), Buffer.from('plain text pretending to be a jpg')]) {
    await rejects(() => processProfileImage(input), 'UNSUPPORTED_IMAGE_TYPE');
  }
});

test('a damaged image is 400 and an oversized canvas is 413', async () => {
  const jpeg = await sharp({ create: { width: 400, height: 400, channels: 3, background: '#123456' } }).jpeg().toBuffer();
  await rejects(() => processProfileImage(jpeg.subarray(0, 200)), 'INVALID_IMAGE');
  const huge = await sharp({ create: { width: 7000, height: 7000, channels: 3, background: '#000' } }).png({ compressionLevel: 9 }).toBuffer();
  await rejects(() => processProfileImage(huge), 'IMAGE_TOO_LARGE');
});

test('a sharp that cannot load fails only this API, and the server never loads it at startup', async () => {
  await rejects(() => processProfileImage(TINY_PNG, { loadSharp() { throw Object.assign(new Error('native binary missing'), { code: 'ERR_DLOPEN_FAILED' }); } }), 'IMAGE_STORAGE_UNAVAILABLE');
  const script = "require('./services/authRuntime');require('./routes/authRoutes');process.stdout.write(String(Object.keys(require.cache).some(f=>/[\\\\/]node_modules[\\\\/]sharp[\\\\/]/.test(f))))";
  const result = spawnSync(process.execPath, ['-e', script], { cwd: path.join(__dirname, '..'), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr); assert.equal(result.stdout, 'false');
});

// ── Upload
test('upload stores the processed image, saves url/key/source and never exposes the key', async () => {
  const f = fixture(); const issued = await f.signup('one', 'https://kakao.example.test/p.jpg');
  const result = await f.service.uploadProfileImage({ buffer: await pngImage() }, await f.current(issued));
  assert.equal(f.storage.stored.length, 1);
  assert.equal((await sharp(f.storage.stored[0]).metadata()).format, 'webp');
  assert.match(result.user.profileImageUrl, /^https:\/\/bucket\.example\.test\/profile-images\/.+\.webp$/);
  assert.equal(f.user().profile_image_url, result.user.profileImageUrl);
  assert.equal(f.user().profile_image_source, 'USER');
  assert.match(f.user().profile_image_key, KEY_PATTERN);
  assert.deepEqual(Object.keys(result.user).sort(), ['birthDate', 'email', 'gender', 'id', 'name', 'nickname', 'profileImageUrl']);
  assert(!JSON.stringify(await f.service.me(await f.current(issued))).includes('profile_image_key'));
  assert.deepEqual(f.storage.removed, [], 'a provider image has no key, so nothing is deleted');
});

test('replacing removes only the previous key, after the commit', async () => {
  const events = [];
  const f = fixture(fakeStorage({ async remove(key) { events.push(['remove', key, f.user().profile_image_key]); } }));
  const { me } = await withImage(f);
  await f.service.uploadProfileImage({ buffer: await pngImage() }, me);
  assert.equal(events.length, 1); assert.equal(events[0][1], OLD_KEY);
  assert.notEqual(events[0][2], OLD_KEY, 'the row already points to the new key');
});

test('a database failure removes the new object and keeps the old image', async () => {
  const f = fixture(); const { me } = await withImage(f);
  f.repo.setProfileImage = async () => { throw new Error('synthetic failure'); };
  await assert.rejects(() => f.service.uploadProfileImage({ buffer: TINY_PNG }, me), /synthetic failure/);
  assert.equal(f.user().profile_image_url, OLD_URL); assert.equal(f.user().profile_image_key, OLD_KEY);
  assert.equal(f.storage.removed.length, 1); assert.notEqual(f.storage.removed[0], OLD_KEY);
});

test('a storage failure changes nothing, and a failed removal does not fail the upload', async () => {
  const failing = fixture(fakeStorage({ store: async () => { throw Object.assign(new Error('x'), { code: 'IMAGE_STORAGE_UNAVAILABLE', status: 503 }); } }));
  const { me } = await withImage(failing);
  await rejects(() => failing.service.uploadProfileImage({ buffer: TINY_PNG }, me), 'IMAGE_STORAGE_UNAVAILABLE');
  assert.equal(failing.user().profile_image_key, OLD_KEY); assert.deepEqual(failing.storage.removed, []);

  const leftover = fixture(fakeStorage({ remove: async () => { throw new Error('s3 down'); } }));
  const second = await withImage(leftover);
  const result = await leftover.service.uploadProfileImage({ buffer: TINY_PNG }, second.me);
  assert.notEqual(result.user.profileImageUrl, OLD_URL);
});

test('an account removed during the upload gets 401 and its object is removed', async () => {
  const f = fixture(); const issued = await f.signup(); const me = await f.current(issued);
  f.user().status = 'DELETED';
  await rejects(() => f.service.uploadProfileImage({ buffer: TINY_PNG }, me), 'INVALID_ACCESS_TOKEN');
  assert.equal(f.storage.removed.length, 1);
});

test('an older external image has no key: replacing it deletes nothing', async () => {
  const f = fixture(); const issued = await f.signup();
  Object.assign(f.user(), { profile_image_url: 'https://legacy.example.test/a.jpg', profile_image_source: 'USER', profile_image_key: null });
  await f.service.uploadProfileImage({ buffer: TINY_PNG }, await f.current(issued));
  assert.deepEqual(f.storage.removed, []);
});

test('another user\'s URL can never lead to deleting their object', async () => {
  const f = fixture(); await withImage(f);
  const attacker = await f.signup('two');
  const me = await f.current(attacker);
  await rejects(() => f.service.updateMe({ profileImageUrl: OLD_URL }, me), 'INVALID_PROFILE_IMAGE_URL');
  await f.service.uploadProfileImage({ buffer: TINY_PNG }, me);
  await f.service.deleteProfileImage(me);
  assert(!f.storage.removed.includes(OLD_KEY));
  assert.equal(f.user().profile_image_key, OLD_KEY);
});

// ── Delete
test('DELETE and PATCH null do the same: object removed, key cleared, source stays USER', async () => {
  for (const clear of [(f, me) => f.service.deleteProfileImage(me), (f, me) => f.service.updateMe({ profileImageUrl: null }, me)]) {
    const f = fixture(); const { me } = await withImage(f);
    const result = await clear(f, me);
    assert.equal(result.user.profileImageUrl, null);
    assert.deepEqual(f.storage.removed, [OLD_KEY]);
    assert.equal(f.user().profile_image_url, null); assert.equal(f.user().profile_image_key, null); assert.equal(f.user().profile_image_source, 'USER');
    const again = await f.service.social('KAKAO', { id: 'one', image: 'https://kakao.example.test/refill.jpg' });
    assert.equal(again.user.profileImageUrl, null, 'a social login does not refill a deleted image');
  }
});

test('deleting a provider image or no image needs no storage', async () => {
  const f = fixture(); const issued = await f.signup('one', 'https://kakao.example.test/p.jpg'); const me = await f.current(issued);
  assert.equal((await f.service.deleteProfileImage(me)).user.profileImageUrl, null);
  assert.equal((await f.service.deleteProfileImage(me)).user.profileImageUrl, null);
  assert.deepEqual(f.storage.removed, []);
});

test('a failed S3 delete still succeeds; a nickname conflict in the same PATCH deletes nothing', async () => {
  const f = fixture(fakeStorage({ remove: async () => { throw new Error('s3 down'); } })); const { me } = await withImage(f);
  assert.equal((await f.service.deleteProfileImage(me)).user.profileImageUrl, null);

  const conflict = fixture(); const first = await withImage(conflict); await conflict.signup('two');
  await rejects(() => conflict.service.updateMe({ nickname: 'user-two', profileImageUrl: null }, first.me), 'NICKNAME_UNAVAILABLE');
  assert.deepEqual(conflict.storage.removed, []); assert.equal(conflict.user().profile_image_key, OLD_KEY);
});

// ── Withdrawal
test('withdrawal removes the object after the commit; a failed removal does not fail it', async () => {
  const f = fixture(); const { me } = await withImage(f);
  assert.deepEqual(await f.service.withdraw(me), { success: true });
  assert.deepEqual(f.storage.removed, [OLD_KEY]); assert.equal(f.user().profile_image_key, null);

  const failing = fixture(fakeStorage({ remove: async () => { throw new Error('s3 down'); } })); const second = await withImage(failing);
  assert.deepEqual(await failing.service.withdraw(second.me), { success: true });
  assert.equal(failing.user().status, 'DELETED');

  const rolledBack = fixture(); const third = await withImage(rolledBack);
  rolledBack.repo.withdrawUser = async () => ({ affectedRows: 0 });
  await rejects(() => rolledBack.service.withdraw(third.me), 'ACCOUNT_CONFLICT');
  assert.deepEqual(rolledBack.storage.removed, []);
});

// ── Without settings
test('without settings: upload is 503, a stored image is not cleared, everything else works', async () => {
  const f = fixture(createProfileImageStorage({ env: {}, clientFactory: () => { throw new Error('must not create a client'); } }));
  const issued = await f.signup('one', 'https://kakao.example.test/p.jpg'); const me = await f.current(issued);
  await rejects(() => f.service.prepareProfileImageUpload(me), 'IMAGE_STORAGE_UNAVAILABLE');
  assert.equal((await f.service.updateMe({ name: '이름' }, me)).user.name, '이름');
  assert.equal((await f.service.deleteProfileImage(me)).user.profileImageUrl, null, 'no stored object, so no storage needed');

  await f.repo.setProfileImage('1', OLD_URL, OLD_KEY);
  await rejects(() => f.service.deleteProfileImage(me), 'IMAGE_STORAGE_UNAVAILABLE');
  assert.equal(f.user().profile_image_key, OLD_KEY); assert.equal(f.user().profile_image_url, OLD_URL);
  assert.deepEqual(await f.service.withdraw(me), { success: true }, 'withdrawal never depends on storage');
  assert.equal(f.user().status, 'DELETED');
});

test('a service built without storage behaves like a server without settings', async () => {
  const repo = createMemoryRepository();
  const config = getAuthConfig({ JWT_SECRET: crypto.randomBytes(32).toString('hex'), AUTH_OTP_SECRET: crypto.randomBytes(32).toString('hex') });
  const service = createAuthService({ repository: repo, config, sms: () => null, verifier: {} });
  await rejects(() => service.prepareProfileImageUpload({ id: '1' }), 'IMAGE_STORAGE_UNAVAILABLE');
});

// ── Storage adapter
const validEnv = { AWS_REGION: 'ap-northeast-2', PROFILE_IMAGE_BUCKET: 'litcut-test', PROFILE_IMAGE_PUBLIC_BASE_URL: 'https://litcut-test.s3.ap-northeast-2.amazonaws.com/' };

test('settings: every variable is required and the public address must be plain HTTPS', () => {
  assert.equal(createProfileImageStorage({ env: validEnv }).configured(), true);
  for (const name of Object.keys(validEnv)) {
    for (const value of [undefined, '', '   ']) assert.equal(createProfileImageStorage({ env: { ...validEnv, [name]: value } }).configured(), false, name);
  }
  for (const url of ['http://litcut.example.test', 'https://3.36.183.31', 'https://litcut.example.test:8443', 'https://litcut.example.test/?v=1', 'litcut.example.test']) {
    assert.equal(createProfileImageStorage({ env: { ...validEnv, PROFILE_IMAGE_PUBLIC_BASE_URL: url } }).configured(), false, url);
  }
});

test('the new server settings are accepted and produce an address the auth responses keep', async () => {
  const env = { AWS_REGION: 'ap-northeast-2', PROFILE_IMAGE_BUCKET: 'litcut-profile-images-0117', PROFILE_IMAGE_PUBLIC_BASE_URL: 'https://litcut-profile-images-0117.s3.ap-northeast-2.amazonaws.com' };
  const commands = [];
  const storage = createProfileImageStorage({ env, clientFactory: () => ({ async send(command) { commands.push(command); } }) });
  assert.equal(storage.configured(), true);
  const { key, url } = await storage.store(Buffer.from('image'));
  assert.equal(url, `https://litcut-profile-images-0117.s3.ap-northeast-2.amazonaws.com/${key}`);
  assert.equal(safeProfileImageUrl(url), url);
  assert.equal(commands[0].input.Bucket, 'litcut-profile-images-0117');
  assert.match(commands[0].input.Key, /^profile-images\//);
});

test('store and remove send the right S3 commands; the client uses the role, not keys', async () => {
  const commands = []; let region; let created = 0;
  const storage = createProfileImageStorage({ env: validEnv, clientFactory: r => { region = r; created += 1; return { async send(command, options) { commands.push({ command, options }); } }; } });
  const image = Buffer.from('image');
  const stored = await storage.store(image);
  assert.match(stored.key, KEY_PATTERN);
  assert.equal(stored.url, `https://litcut-test.s3.ap-northeast-2.amazonaws.com/${stored.key}`);
  assert.equal(region, 'ap-northeast-2');
  const put = commands[0].command;
  assert(put instanceof PutObjectCommand);
  assert.deepEqual(put.input, { Bucket: 'litcut-test', Key: stored.key, Body: image, ContentType: 'image/webp', CacheControl: 'public, max-age=31536000, immutable' });
  assert(commands[0].options.abortSignal instanceof AbortSignal);
  await storage.remove(stored.key);
  assert(commands[1].command instanceof DeleteObjectCommand);
  assert.deepEqual(commands[1].command.input, { Bucket: 'litcut-test', Key: stored.key });
  assert.equal(created, 1);
  const keys = new Set(); for (let i = 0; i < 5; i += 1) keys.add((await storage.store(image)).key);
  assert.equal(keys.size, 5, 'a new key per upload');
});

test('remove refuses anything outside the profile-images key pattern', async () => {
  const sent = [];
  const storage = createProfileImageStorage({ env: validEnv, clientFactory: () => ({ async send(command) { sent.push(command); } }) });
  for (const key of ['scene-images/00000000-0000-4000-8000-000000000001.jpg', '../secret', 'profile-images/../../x', 'profile-images/a.webp', null]) {
    await rejects(() => storage.remove(key), 'IMAGE_STORAGE_UNAVAILABLE');
  }
  assert.equal(sent.length, 0);
});

test('S3 failures become 503 and log only the error class and status', async () => {
  const logs = [];
  const storage = createProfileImageStorage({ env: validEnv, logFailure: (event, details) => logs.push({ event, details }),
    clientFactory: () => ({ async send() { throw Object.assign(new Error('secret message with arn'), { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } }); } }) });
  await rejects(() => storage.store(Buffer.from('x')), 'IMAGE_STORAGE_UNAVAILABLE');
  assert.deepEqual(logs, [{ event: 'profile_image_storage_failed', details: { operation: 'PUT', reason: 'AccessDenied', httpStatus: 403 } }]);
});

// ── HTTP
const startServer = async f => {
  const app = express(); app.use(express.json());
  app.use('/api/auth', createAuthRouter(() => f.service));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const url = `http://127.0.0.1:${server.address().port}/api/auth/me/profile-image`;
  const form = (buffer, field = 'image', name = 'a.jpg', type = 'image/jpeg') => { const body = new FormData(); body.append(field, new Blob([buffer], { type }), name); return body; };
  const call = async (token, body, method = 'POST') => {
    const res = await fetch(url, { method, headers: token ? { Authorization: `Bearer ${token}` } : {}, ...(body ? { body } : {}) });
    return { status: res.status, cache: res.headers.get('cache-control'), body: await res.json() };
  };
  return { call, form, close: () => new Promise(resolve => server.close(resolve)) };
};

test('HTTP: full upload and delete, and every refusal has its code', async () => {
  const f = fixture(); const issued = await f.signup(); const http = await startServer(f); const token = issued.accessToken;
  try {
    assert.equal((await http.call(null, http.form(TINY_PNG))).body.code, 'AUTHENTICATION_REQUIRED');
    assert.equal((await http.call('not-a-jwt', http.form(TINY_PNG))).status, 401);
    assert.equal((await http.call(null, null, 'DELETE')).status, 401);
    assert.equal(f.storage.stored.length, 0);

    const ok = await http.call(token, http.form(await pngImage()));
    assert.equal(ok.status, 200); assert.equal(ok.cache, 'no-store');
    assert.match(ok.body.user.profileImageUrl, /^https:.+\.webp$/);

    const missing = await http.call(token, new FormData());
    assert.equal(missing.status, 400); assert.deepEqual(missing.body, { success: false, code: 'IMAGE_REQUIRED', message: 'IMAGE_REQUIRED' });
    assert.equal((await http.call(token, http.form(TINY_PNG, 'photo'))).body.code, 'IMAGE_REQUIRED');
    assert.equal((await http.call(token, JSON.stringify({ image: 'x' }))).body.code, 'IMAGE_REQUIRED');
    const text = await http.call(token, http.form(Buffer.from('not an image at all')));
    assert.equal(text.status, 415); assert.equal(text.body.code, 'UNSUPPORTED_IMAGE_TYPE');
    const damaged = await http.call(token, http.form((await sharp({ create: { width: 400, height: 400, channels: 3, background: '#123456' } }).jpeg().toBuffer()).subarray(0, 200)));
    assert.equal(damaged.status, 400); assert.equal(damaged.body.code, 'INVALID_IMAGE');
    const large = await http.call(token, http.form(Buffer.alloc(MAX_FILE_SIZE + 1)));
    assert.equal(large.status, 413); assert.equal(large.body.code, 'IMAGE_TOO_LARGE');

    const deleted = await http.call(token, null, 'DELETE');
    assert.equal(deleted.status, 200); assert.equal(deleted.body.user.profileImageUrl, null); assert.equal(deleted.cache, 'no-store');
    assert.equal(f.storage.removed.length, 1);
  } finally { await http.close(); }
});

test('HTTP: 11th upload in an hour is 429 and without settings the file is not read', async () => {
  const f = fixture(); const issued = await f.signup(); const http = await startServer(f);
  try {
    for (let i = 0; i < 10; i += 1) assert.equal((await http.call(issued.accessToken, http.form(TINY_PNG))).status, 200);
    const limited = await http.call(issued.accessToken, http.form(TINY_PNG));
    assert.equal(limited.status, 429); assert.equal(limited.body.code, 'RATE_LIMITED');
  } finally { await http.close(); }

  const none = fixture(createProfileImageStorage({ env: {} })); const second = await none.signup(); const noSettings = await startServer(none);
  try {
    const refused = await noSettings.call(second.accessToken, noSettings.form(Buffer.alloc(MAX_FILE_SIZE + 1)));
    assert.equal(refused.status, 503); assert.deepEqual(refused.body, { success: false, code: 'IMAGE_STORAGE_UNAVAILABLE', message: 'IMAGE_STORAGE_UNAVAILABLE' });
  } finally { await noSettings.close(); }
});

test('uploads in progress are limited and the slot is released when the response ends', async () => {
  const [admit] = createProfileImageUpload(() => ({ prepareProfileImageUpload: async () => {} }), { maxConcurrent: 2 });
  const run = async () => { const res = new EventEmitter(); let error; await admit({ user: { id: '1' } }, res, value => { error = value; }); return { res, error }; };
  const first = await run(); const second = await run(); const third = await run();
  assert.equal(first.error, undefined); assert.equal(second.error, undefined); assert.equal(third.error.code, 'RATE_LIMITED');
  first.res.emit('close');
  assert.equal((await run()).error, undefined);
});

test('a refused request releases its slot', async () => {
  let refuse = true;
  const [admit] = createProfileImageUpload(() => ({ prepareProfileImageUpload: async () => { if (refuse) throw new Error('refused'); } }), { maxConcurrent: 1 });
  const res = new EventEmitter(); let error;
  await admit({ user: { id: '1' } }, res, value => { error = value; }); assert.equal(error.message, 'refused');
  res.emit('close'); refuse = false;
  let next; await admit({ user: { id: '1' } }, new EventEmitter(), value => { next = value; }); assert.equal(next, undefined);
});

// ── SQL, migration, docs
test('SQL: upload and withdrawal write the key with bound values', async () => {
  const calls = []; const repo = createAuthRepository({ async execute(options, args) { calls.push({ sql: options.sql, args }); return [{ affectedRows: 1 }]; } });
  await repo.setProfileImage('5', "https://x.example.test/'; DROP TABLE user; --", OLD_KEY);
  assert.equal(calls[0].sql, "UPDATE `user` SET profile_image_url=?,profile_image_key=?,profile_image_source='USER' WHERE user_id=? AND status='ACTIVE' AND deleted_at IS NULL");
  assert.deepEqual(calls[0].args, ["https://x.example.test/'; DROP TABLE user; --", OLD_KEY, '5']);
  await repo.withdrawUser('5');
  assert.match(calls.at(-1).sql, /profile_image_source=NULL,profile_image_key=NULL WHERE/);
});

test('migration re-runs safely, verifies with SELECT and touches no rows', () => {
  const sql = fs.readFileSync(path.join(__dirname, '../scripts/migrations/20261105-user-profile-image-key.sql'), 'utf8');
  const statements = sql.split('\n').filter(line => !line.trimStart().startsWith('--')).join('\n');
  assert.equal((statements.match(/ALTER TABLE/g) || []).length, 1);
  assert.match(statements, /information_schema\.columns[\s\S]*column_name = 'profile_image_key'\) = 0,\s*'ALTER TABLE `user` ADD COLUMN `profile_image_key` VARCHAR\(255\) NULL DEFAULT NULL/);
  assert.match(statements, /already exists, skipped/);
  assert.match(statements, /ADD COLUMN[\s\S]*SELECT table_name, column_name, column_type/, 'a verifying SELECT after the ALTER');
  assert.doesNotMatch(statements, /\b(UPDATE|DELETE FROM|DROP|INSERT|TRUNCATE)\b/);
});

test('Swagger and docs describe the API with its real codes', () => {
  const spec = require('../swagger/index');
  const { post, delete: remove } = spec.paths['/api/auth/me/profile-image'];
  for (const op of [post, remove]) assert.deepEqual(op.security, [{ bearerAuth: [] }]);
  assert.equal(spec.components.schemas.ProfileImageUpload.properties.image.format, 'binary');
  assert(post.requestBody.content['multipart/form-data']);
  for (const [status, codes] of [[400, ['IMAGE_REQUIRED', 'INVALID_IMAGE']], [413, ['IMAGE_TOO_LARGE']], [415, ['UNSUPPORTED_IMAGE_TYPE']], [429, ['RATE_LIMITED']], [503, ['IMAGE_STORAGE_UNAVAILABLE']]]) {
    for (const code of codes) assert(post.responses[status].content['application/json'].examples[code], `${status} ${code}`);
  }
  assert(remove.responses[503].content['application/json'].examples.IMAGE_STORAGE_UNAVAILABLE);
  assert(spec.paths['/api/auth/me'].patch.responses[503].content['application/json'].examples.IMAGE_STORAGE_UNAVAILABLE);
  assert.match(spec.components.schemas.ProfileUpdate.properties.profileImageUrl.description, /null/);
  const doc = fs.readFileSync(path.join(__dirname, '../docs/FRONT_PROFILE_IMAGE_UPLOAD.md'), 'utf8');
  for (const code of ['IMAGE_REQUIRED', 'INVALID_IMAGE', 'IMAGE_TOO_LARGE', 'UNSUPPORTED_IMAGE_TYPE', 'RATE_LIMITED', 'IMAGE_STORAGE_UNAVAILABLE', 'INVALID_PROFILE_IMAGE_URL']) assert(doc.includes(code), code);
  const example = fs.readFileSync(path.join(__dirname, '../.env.example'), 'utf8');
  for (const name of ['AWS_REGION', 'PROFILE_IMAGE_BUCKET', 'PROFILE_IMAGE_PUBLIC_BASE_URL']) assert.match(example, new RegExp(`^${name}=$`, 'm'));
  assert.doesNotMatch(example, /AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY/);
});
