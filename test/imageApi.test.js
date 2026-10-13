const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');


test('image API: mocked S3/DB, auth, multipart, demo exclusion and Swagger', async () => {
  const originalLoad = Module._load;
  const oldKey = process.env.IMAGE_UPLOAD_API_KEY;
  const sent = [], queries = [], signed = [];
  let rows = [{ image_url: 'scene-images/31e3749a-63da-4264-9394-8062604e6d52.png' }];
  class Command { constructor(input) { this.input = input; } }
  Module._load = function (id, parent, main) {
    if (id === '@aws-sdk/client-s3') return { S3Client: class { async send(c) { sent.push(c.input); } }, PutObjectCommand: Command, GetObjectCommand: Command };
    if (id === '@aws-sdk/s3-request-presigner') return { getSignedUrl: async (s, c, o) => { signed.push({ input: c.input, options: o }); return 'https://example.invalid/mock-image'; } };
    if (id.endsWith('/config/db')) return { execute: async (sql, args) => { queries.push({ sql, args }); return [rows]; } };
    return originalLoad.call(this, id, parent, main);
  };
  const changed = ['../services/s3Service', '../controllers/imageController', '../routes/contentRoutes', '../app'];
  const saved = changed.map(id => [require.resolve(id), require.cache[require.resolve(id)]]);
  saved.forEach(([id]) => delete require.cache[id]);
  let server;
  try {
    process.env.IMAGE_UPLOAD_API_KEY = 'synthetic-local-test-key';
    const router = require('../routes/contentRoutes');
    assert.equal(router.createContentRouter, undefined);
    const app = require('../app');
    server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const call = (path, method = 'POST', body, key = process.env.IMAGE_UPLOAD_API_KEY) => fetch(`http://127.0.0.1:${server.address().port}${path}`, { method, headers: { ...(key ? { 'x-image-upload-key': key } : {}), ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: body instanceof FormData ? body : JSON.stringify(body) } : {}) });
    const routes = [['/images/scene', 'POST'], ['/images/scene/url', 'POST'], ['/scene-records/18/image', 'GET']];
    for (const [path, method] of routes) {
      assert.equal((await call('/api/demo' + path, method)).status, 404);
      assert.equal((await call('/api' + path, method, undefined, null)).status, 401);
      assert.equal((await call('/api' + path, method, undefined, 'wrong')).status, 403);
    }
    delete process.env.IMAGE_UPLOAD_API_KEY;
    assert.equal((await call('/api/images/scene')).status, 503);
    process.env.IMAGE_UPLOAD_API_KEY = 'synthetic-local-test-key';
    assert.equal((await call('/api/images/scene')).status, 400);
    assert.equal((await call('/api/images/scene/url', 'POST', { imageKey: '../bad' })).status, 400);
    assert.equal((await call('/api/scene-records/0/image', 'GET')).status, 400);
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aOioAAAAASUVORK5CYII=', 'base64');
    const form = new FormData(); form.append('image', new Blob([png], { type: 'image/png' }), 'test.png');
    const uploaded = await call('/api/images/scene', 'POST', form);
    assert.equal(uploaded.status, 201);
    const { imageKey } = await uploaded.json(); assert.match(imageKey, /^scene-images\/.*\.png$/);
    assert.equal(sent.length, 1); assert.equal(sent[0].ContentType, 'image/png');
    assert.equal((await call('/api/images/scene/url', 'POST', { imageKey })).status, 200);
    assert.equal((await call('/api/scene-records/18/image', 'GET')).status, 200);
    assert.deepEqual(queries[0].args, [18]); assert.match(queries[0].sql, /deleted_at IS NULL/);
    rows = []; assert.equal((await call('/api/scene-records/18/image', 'GET')).status, 404);
    rows = [{ image_url: 'https://example.invalid/legacy.png' }]; assert.equal((await call('/api/scene-records/18/image', 'GET')).status, 400);
    const bad = new FormData(); bad.append('image', new Blob(['invalid'], { type: 'image/png' }), 'bad.png');
    assert.equal((await call('/api/images/scene', 'POST', bad)).status, 400);
    const huge = new FormData(); huge.append('image', new Blob([Buffer.alloc(5 * 1024 * 1024 + 1)], { type: 'image/png' }), 'huge.png');
    assert.equal((await call('/api/images/scene', 'POST', huge)).status, 413);
    assert.equal(sent.length, 1); assert(signed.every(c => c.options.expiresIn === 300));
    const spec = require('../swagger');
    for (const path of ['/api/images/scene', '/api/images/scene/url', '/api/scene-records/{sceneRecordId}/image']) {
      const op = Object.values(spec.paths[path])[0]; assert.deepEqual(op.security, [{ ImageUploadApiKey: [] }]);
    }
    assert.equal(spec.components.securitySchemes.ImageUploadApiKey.name, 'x-image-upload-key');
    assert.equal(spec.paths['/api/favorites'], undefined);
    assert.equal(spec.components.securitySchemes.bearerAuth, undefined);
    assert.equal((await call('/api/images/scene/url', 'POST')).status, 400);
    assert.equal((await call('/api-docs.json', 'GET')).status, 200);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    Module._load = originalLoad;
    saved.forEach(([id, value]) => { if (value) require.cache[id] = value; else delete require.cache[id]; });
    if (oldKey === undefined) delete process.env.IMAGE_UPLOAD_API_KEY; else process.env.IMAGE_UPLOAD_API_KEY = oldKey;
  }
});

test('image API CORS preflight allows the development key header', async () => {
  const express = require('express');
  const app = express();
  app.use(require('../config/security').corsMiddleware);
  const server = await new Promise(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/images/scene`, {
      method: 'OPTIONS',
      headers: { Origin: 'http://localhost:5173', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'x-image-upload-key' },
    });
    assert.equal(response.status, 204);
    assert.match(response.headers.get('access-control-allow-headers'), /x-image-upload-key/i);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('runtime and static image Swagger documents agree and declare development authentication', () => {
  const spec = require('../swagger');
  const doc = require('../openapi.json');
  const { imageSwaggerPaths, imageSwaggerComponents } = require('../swagger/imageSwagger');
  assert.equal(Object.keys(imageSwaggerPaths).length, 3);
  for (const [path, item] of Object.entries(imageSwaggerPaths)) {
    assert.deepEqual(spec.paths[path], item);
    assert.deepEqual(doc.paths[path], item);
    const operation = Object.values(item)[0];
    assert.equal(operation['x-access-policy'], 'DEV_API_KEY');
    assert.deepEqual(operation.security, [{ ImageUploadApiKey: [] }]);
    assert.equal(Object.hasOwn(spec.paths, path.replace('/api/', '/api/demo/')), false);
  }
  assert.deepEqual(spec.components.securitySchemes.ImageUploadApiKey, imageSwaggerComponents.securitySchemes.ImageUploadApiKey);
  assert.equal(spec.components.securitySchemes.ImageUploadApiKey.in, 'header');
  assert.equal(spec.components.securitySchemes.ImageUploadApiKey.name, 'x-image-upload-key');
  for (const item of Object.values(imageSwaggerPaths)) {
    const operation = Object.values(item)[0];
    const schema = operation.responses[200]?.content?.['application/json']?.schema || operation.responses[201]?.content?.['application/json']?.schema;
    assert(schema);
    assert(operation.responses[401] && operation.responses[403] && operation.responses[503]);
  }
});

test('S3 input validation rejects missing, oversized and invalid data before AWS access', async () => {
  const service = require('../services/s3Service');
  await assert.rejects(service.uploadImage(null), { status: 400 });
  await assert.rejects(service.uploadImage({ buffer: Buffer.alloc(20), size: 5 * 1024 * 1024 + 1 }), { status: 413 });
  await assert.rejects(service.uploadImage({ buffer: Buffer.from('not-an-image'), size: 12 }), { status: 400 });
  for (const key of ['', '../secret', 'scene-images/test.gif', null]) {
    await assert.rejects(service.getImageUrl(key));
  }
});
