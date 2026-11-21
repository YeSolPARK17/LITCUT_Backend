const test = require('node:test');
const assert = require('node:assert/strict');
const { createSimilarByGroup, createSimilarityProvider, MAX_LIMIT } = require('../services/similarByGroup');

// Adapter between the explore tab and the similarity provider (stub or Codex's TF-IDF provider).

// Behaves like services/tasteScores.js on feat/tfidf-pipeline: rejects limit outside 1..50 before
// any DB/model access, returns string IDs.
const realisticProvider = (rows = []) => {
  const calls = [];
  return {
    calls,
    async getSimilarByGroup(args) {
      calls.push(args);
      if (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 100) throw new TypeError('INVALID_GROUP_REQUEST');
      return rows;
    },
  };
};
const request = (overrides = {}) => ({ userId: '7', contentType: 'DRAMA', group: 'STORY', limit: 30, ...overrides });
const row = (contentId, score, anchorContentId = '1') => ({ contentId, score, anchorContentId, anchorTitle: '무빙', reasonDetail: null });

test('limit is cut to 1..100 before the provider sees it (boundaries 100, 101, 150, 0; 50 before 2026-11-21)', async () => {
  assert.equal(MAX_LIMIT, 100);
  const provider = realisticProvider(Array.from({ length: 120 }, (_, i) => row(String(100 + i), 1 - i / 1000)));
  const call = createSimilarByGroup(provider, { warn: () => {} });
  for (const [asked, sent] of [[50, 50], [100, 100], [101, 100], [150, 100], [1, 1], [0, 1]]) {
    const rows = await call(request({ limit: asked }));
    assert.equal(provider.calls.at(-1).limit, sent, `limit ${asked}`);
    assert.equal(rows.length, sent);
  }
});

test('IDs: safe integer strings become numbers; unsafe, non-numeric or zero-padded IDs are dropped with a count only', async () => {
  const warnings = [];
  const provider = realisticProvider([
    row('12', 0.9),
    row('9007199254740993', 0.8),      // beyond Number.MAX_SAFE_INTEGER
    row('abc', 0.7),
    row('0013', 0.6),
    row(13, 0.5),
    row('14', 0.4, '9007199254740993'), // unsafe anchor
    row('15', 0.3, 'x'),
  ]);
  const rows = await createSimilarByGroup(provider, { warn: (event, details) => warnings.push([event, details]) })(request());
  assert.deepEqual(rows.map((r) => [r.contentId, r.anchorContentId]), [[12, 1], [13, 1]]);
  assert.ok(rows.every((r) => typeof r.contentId === 'number' && typeof r.anchorContentId === 'number'));
  assert.deepEqual(warnings, [['similar_by_group_rows_dropped', { group: 'STORY', contentType: 'DRAMA', invalidIds: 5, invalidRows: 0 }]]);
  assert.doesNotMatch(JSON.stringify(warnings), /9007199254740993|abc/, 'no values in the log');
});

test('exclusion and de-duplication compare numbers, whatever type each side uses', async () => {
  const provider = realisticProvider([row('12', 0.9), row(12, 0.85), row('13', 0.8), row(14, 0.7, '8'), row('15', 0.6)]);
  const rows = await createSimilarByGroup(provider, { warn: () => {} })(request({ excludeContentIds: [13, '15'], excludeAnchorContentIds: ['8'] }));
  assert.deepEqual(rows.map((r) => r.contentId), [12], '12 once; 13 and 15 excluded; 14 has an excluded anchor');
});

test('a provider error is logged with its code only and rethrown (the section becomes ERROR)', async () => {
  for (const error of [
    new Error('TFIDF_MODEL_CHECKSUM_MISMATCH'),
    Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:3306 user secret'), { code: 'ECONNREFUSED' }),
    new SyntaxError('Unexpected token } in JSON at position 42'),
  ]) {
    const warnings = [];
    const call = createSimilarByGroup({ async getSimilarByGroup() { throw error; } }, { warn: (event, details) => warnings.push([event, details]) });
    await assert.rejects(call(request()), (thrown) => thrown === error);
    assert.equal(warnings[0][0], 'similar_by_group_failed');
    assert.doesNotMatch(JSON.stringify(warnings), /secret|position 42|127\.0\.0\.1/);
  }
  const codes = [];
  await assert.rejects(createSimilarByGroup({ async getSimilarByGroup() { throw new Error('TFIDF_MODEL_CHECKSUM_MISMATCH'); } }, { warn: (e, d) => codes.push(d.code) })(request()));
  assert.deepEqual(codes, ['TFIDF_MODEL_CHECKSUM_MISMATCH']);
});

// A fake TF-IDF module: initializeProvider/closeProvider counted, getSimilarByGroup returns one row.
const fakeTfidf = ({ initialize = async () => {}, close = async () => {}, status } = {}) => {
  const calls = { load: 0, init: 0, close: 0, get: 0 };
  const module = {
    initializeProvider: async () => { calls.init += 1; return initialize(); },
    closeProvider: async () => { calls.close += 1; return close(); },
    getSimilarByGroup: async (args) => { calls.get += 1; return realisticProvider([row('5', 0.9)]).getSimilarByGroup(args); },
    // Default: ready (the current provider); status: false leaves the function out (an older one).
    ...(status !== false && { getProviderStatus: () => { calls.status = (calls.status || 0) + 1; return status || { ready: true, code: 'READY' }; } }),
  };
  return { calls, providers: { stub: () => ({ getSimilarByGroup: async () => [] }), tfidf: () => { calls.load += 1; return module; } } };
};
const lifecycle = (env, fake, extra = {}) => {
  const warnings = [];
  const logs = [];
  const provider = createSimilarityProvider({ env, providers: fake.providers, warn: (event, details) => warnings.push([event, details]), log: (line) => logs.push(line), ...extra });
  return { provider, warnings, logs, call: createSimilarByGroup(null, { resolveProvider: provider.current, warn: () => {} }) };
};

test('stub (default, unknown names): the TF-IDF module is never loaded nor initialized', async () => {
  for (const env of [{}, { SIMILARITY_PROVIDER: 'stub' }, { SIMILARITY_PROVIDER: 'tf-idf' }]) {
    const fake = fakeTfidf();
    const { provider, warnings, logs, call } = lifecycle(env, fake);
    assert.deepEqual(await provider.initialize(), { provider: 'stub', state: 'stub', code: null });
    assert.deepEqual(await call(request()), []);
    await provider.close();
    assert.deepEqual(fake.calls, { load: 0, init: 0, close: 0, get: 0 });
    assert.deepEqual(logs, ['Similarity provider: stub']);
    assert.deepEqual(warnings.map(([event]) => event), env.SIMILARITY_PROVIDER === 'tf-idf' ? ['similarity_provider_unknown'] : []);
  }
});

test('tfidf: initialized once before use; requests before ready get the stub (EMPTY); close calls closeProvider', async () => {
  let release;
  const fake = fakeTfidf({ initialize: () => new Promise((resolve) => { release = resolve; }) });
  const { provider, logs, call } = lifecycle({ SIMILARITY_PROVIDER: ' TFIDF ' }, fake);
  assert.deepEqual(await call(request()), [], 'before initialize(): stub');
  const pending = provider.initialize();
  assert.equal(provider.initialize(), pending, 'concurrent initialize() share one run');
  assert.equal(provider.status().state, 'pending');
  assert.deepEqual(await call(request()), [], 'while initializing: stub');
  release();
  assert.deepEqual(await pending, { provider: 'tfidf', state: 'ready', code: null });
  assert.equal((await call(request())).length > 0, true);
  assert.deepEqual(logs, ['Similarity provider: tfidf ready']);
  await provider.close();
  assert.deepEqual(fake.calls, { load: 1, init: 1, close: 1, get: 1, status: 1 });
});

test('tfidf init failure: logged with the code only, stays on the stub, no retry', async () => {
  const fake = fakeTfidf({ initialize: async () => { throw new Error('TFIDF_MODEL_POINTER_MISSING'); } });
  const { provider, warnings, logs, call } = lifecycle({ SIMILARITY_PROVIDER: 'tfidf' }, fake);
  assert.deepEqual(await provider.initialize(), { provider: 'tfidf', state: 'failed', code: 'TFIDF_MODEL_POINTER_MISSING' });
  await provider.initialize();
  assert.deepEqual(await call(request()), []);
  assert.equal(fake.calls.init, 1, 'no retry');
  assert.equal(fake.calls.get, 0);
  assert.deepEqual(logs, ['Similarity provider: tfidf failed(TFIDF_MODEL_POINTER_MISSING)']);
  assert.deepEqual(warnings, [['similarity_provider_init_failed', { provider: 'tfidf', code: 'TFIDF_MODEL_POINTER_MISSING', reason: 'Error' }]]);

  const secret = fakeTfidf({ initialize: async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:3306 password=x'); } });
  const freeText = lifecycle({ SIMILARITY_PROVIDER: 'tfidf' }, secret);
  await freeText.provider.initialize();
  assert.doesNotMatch(JSON.stringify([freeText.logs, freeText.warnings]), /ECONNREFUSED|password|127\.0\.0\.1/);

  const hanging = lifecycle({ SIMILARITY_PROVIDER: 'tfidf' }, fakeTfidf({ initialize: () => new Promise(() => {}) }), { initializeTimeoutMs: 20 });
  assert.deepEqual(await hanging.provider.initialize(), { provider: 'tfidf', state: 'failed', code: 'SIMILARITY_PROVIDER_INIT_TIMEOUT' });
  const throwingLoad = lifecycle({ SIMILARITY_PROVIDER: 'tfidf' }, { providers: { stub: () => ({ getSimilarByGroup: async () => [] }), tfidf: () => { throw Object.assign(new Error('x'), { code: 'MODULE_NOT_FOUND' }); } } });
  assert.equal((await throwingLoad.provider.initialize()).code, 'MODULE_NOT_FOUND');
});

test('a failing closeProvider is logged, not thrown', async () => {
  const fake = fakeTfidf({ close: async () => { throw new Error('POOL_CLOSE_FAILED'); } });
  const { provider, warnings } = lifecycle({ SIMILARITY_PROVIDER: 'tfidf' }, fake);
  await provider.initialize();
  await provider.close();
  assert.deepEqual(warnings.at(-1)[0], 'similarity_provider_close_failed');
});

test('the provider is resolved on the first call, not when the adapter is created', async () => {
  let resolved = 0;
  const call = createSimilarByGroup(null, { resolveProvider: () => { resolved += 1; return realisticProvider(); }, warn: () => {} });
  assert.equal(resolved, 0);
  await call(request());
  assert.equal(resolved, 1);
});

test('getProviderStatus decides readiness once after initializeProvider: only ready=true serves tfidf', async () => {
  const cases = [
    [{ ready: true, code: 'READY' }, 'ready', 'Similarity provider: tfidf ready', 'available'],
    [{ ready: false, code: 'MODEL_NOT_FOUND', modelVersion: null }, 'not_ready', 'Similarity provider: tfidf not ready (MODEL_NOT_FOUND)', 'unavailable'],
    [{ ready: false, code: 'MODEL_INVALID' }, 'not_ready', 'Similarity provider: tfidf not ready (MODEL_INVALID)', 'unavailable'],
    [{ ready: false, code: 'DB_UNAVAILABLE' }, 'not_ready', 'Similarity provider: tfidf not ready (DB_UNAVAILABLE)', 'unavailable'],
    [{ ready: false, code: 'NOT_INITIALIZED' }, 'not_ready', 'Similarity provider: tfidf not ready (NOT_INITIALIZED)', 'unavailable'],
    [{ ready: 'yes', code: 'READY' }, 'not_ready', 'Similarity provider: tfidf not ready (READY)', 'unavailable'],
    [{ ready: false, code: 'path C:/x password=y' }, 'not_ready', 'Similarity provider: tfidf not ready (UNKNOWN)', 'unavailable'],
  ];
  for (const [providerStatus, state, line, health] of cases) {
    const fake = fakeTfidf({ status: providerStatus });
    const { provider, logs, warnings, call } = lifecycle({ SIMILARITY_PROVIDER: 'tfidf' }, fake);
    assert.equal(provider.health(), 'unavailable', 'before initialize()');
    assert.equal((await provider.initialize()).state, state);
    await provider.initialize();
    assert.deepEqual(logs, [line]);
    assert.equal(provider.health(), health);
    const rows = await call(request());
    if (state === 'ready') {
      assert.equal(rows.length, 1);
    } else {
      assert.deepEqual(rows, [], 'not ready: like the stub (record sections EMPTY)');
      assert.equal(fake.calls.get, 0);
      assert.deepEqual(warnings.map(([event]) => event), ['similarity_provider_not_ready']);
    }
    assert.equal(fake.calls.status, 1, 'checked once');
    assert.equal(fake.calls.init, 1);
  }
});

test('an older provider without getProviderStatus: initializeProvider success means ready, with a warning', async () => {
  const fake = fakeTfidf({ status: false });
  const { provider, logs, warnings } = lifecycle({ SIMILARITY_PROVIDER: 'tfidf' }, fake);
  assert.equal((await provider.initialize()).state, 'ready');
  assert.deepEqual(logs, ['Similarity provider: tfidf ready']);
  assert.deepEqual(warnings, [['similarity_provider_status_unavailable', { provider: 'tfidf' }]]);
  assert.equal(provider.health(), 'available');
});

test('health (public): disabled / available / unavailable only, no provider name or code', async () => {
  const stub = lifecycle({}, fakeTfidf());
  await stub.provider.initialize();
  assert.equal(stub.provider.health(), 'disabled');
  const failed = lifecycle({ SIMILARITY_PROVIDER: 'tfidf' }, fakeTfidf({ initialize: async () => { throw new Error('TFIDF_DB_UNAVAILABLE'); } }));
  await failed.provider.initialize();
  assert.equal(failed.provider.health(), 'unavailable');
});
