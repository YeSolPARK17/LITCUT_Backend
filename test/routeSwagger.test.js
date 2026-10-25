const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

// Every route the app serves must be documented in Swagger (swagger/index.js, the spec served at
// /api-docs and written to openapi.json), except the paths listed below on purpose.
// Mount paths are recorded by wrapping app.use while app.js loads (Express 5 does not keep them).

const UNDOCUMENTED = [
  ['get', '/', 'root page with links to the docs'],
  ['get', '/swagger-ui.html', 'redirect to /api-docs'],
  ['get', '/swagger-ui/index.html', 'redirect to /api-docs'],
  ['get', '/health', 'load balancer health check'],
  ['get', '/api-docs.json', 'the spec itself'],
  ['get', '/record-api-docs', 'redirect to /api-docs'],
];

const appPath = require.resolve('../app');
const toSwaggerPath = (path) => path.replace(/:([A-Za-z0-9_]+)/g, '{$1}');

const loadAppRoutes = () => {
  const mounts = [];
  const originalUse = express.application.use;
  delete require.cache[appPath];
  express.application.use = function use(...args) {
    if (typeof args[0] !== 'function') {
      for (const handler of args.slice(1)) {
        if (handler && Array.isArray(handler.stack)) mounts.push({ prefixes: [].concat(args[0]), router: handler });
      }
    }
    return originalUse.apply(this, args);
  };
  let app;
  try {
    app = require('../app');
  } finally {
    express.application.use = originalUse;
    delete require.cache[appPath];
  }

  const routes = [];
  const add = (route, prefix = '') => {
    for (const path of [].concat(route.path)) {
      assert.equal(typeof path, 'string', `route path must be a string: ${prefix}${String(path)}`);
      assert.doesNotMatch(path, /[*{}()]/, `unsupported route syntax, extend this test: ${prefix}${path}`);
      for (const method of Object.keys(route.methods)) routes.push([method, toSwaggerPath(prefix + (path === '/' && prefix ? '' : path))]);
    }
  };
  for (const layer of app.router.stack) if (layer.route) add(layer.route);
  for (const { prefixes, router } of mounts) {
    for (const prefix of prefixes) {
      for (const layer of router.stack) {
        assert.ok(layer.route || !Array.isArray(layer.handle?.stack), `nested router under ${prefix}: extend this test`);
        if (layer.route) add(layer.route, prefix);
      }
    }
  }
  return routes;
};

test('every app route is in Swagger, except the listed undocumented paths', () => {
  const spec = require('../swagger/index');
  const routes = loadAppRoutes();
  assert.ok(routes.length > 50, `routes were found (${routes.length})`);
  const isException = ([method, path]) => UNDOCUMENTED.some(([m, p]) => m === method && p === path);

  const missing = routes.filter((route) => !spec.paths[route[1]]?.[route[0]] && !isException(route));
  assert.deepEqual(missing.map(([m, p]) => `${m.toUpperCase()} ${p}`), [], 'add these routes to Swagger (or to UNDOCUMENTED with a reason)');

  // Keep the exception list honest: no stale or already documented entries.
  for (const [method, path] of UNDOCUMENTED) {
    assert.ok(routes.some(([m, p]) => m === method && p === path), `UNDOCUMENTED lists a route that no longer exists: ${method} ${path}`);
    assert.ok(!spec.paths[path]?.[method], `UNDOCUMENTED lists a documented route: ${method} ${path}`);
  }
});

test('home rows and explore are documented with the personal-endpoint format', () => {
  const spec = require('../swagger/index');
  const home = spec.paths['/api/home'].get;
  assert.ok(home.parameters.some((p) => p.name === 'layout' && p.in === 'query'));
  assert.ok(home.responses['200'].content['application/json'].schema.properties.data.properties.rows);
  const explore = spec.paths['/api/recommendations/explore'].get;
  assert.deepEqual(explore.security, [{ bearerAuth: [] }]);
  assert.equal(explore['x-access-policy'], 'AUTH_REQUIRED');
  for (const status of ['200', '401', '403', '500']) assert.ok(explore.responses[status], status);
  assert.ok(Object.keys(explore.responses['200'].content['application/json'].examples).length >= 2);
});
