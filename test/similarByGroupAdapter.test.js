const test = require('node:test');
const assert = require('node:assert/strict');
const { createSimilarByGroup, createProviderResolver, MAX_LIMIT } = require('../services/similarByGroup');

// Adapter between the explore tab and the similarity provider (stub or Codex's TF-IDF provider).

// Behaves like services/tasteScores.js on feat/tfidf-pipeline: rejects limit outside 1..50 before
// any DB/model access, returns string IDs.
const realisticProvider = (rows = []) => {
  const calls = [];
  return {
    calls,
    async getSimilarByGroup(args) {
      calls.push(args);
      if (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 50) throw new TypeError('INVALID_GROUP_REQUEST');
      return rows;
    },
  };
};
const request = (overrides = {}) => ({ userId: '7', contentType: 'DRAMA', group: 'STORY', limit: 30, ...overrides });
const row = (contentId, score, anchorContentId = '1') => ({ contentId, score, anchorContentId, anchorTitle: '무빙', reasonDetail: null });

test('limit is cut to 1..50 before the provider sees it (boundaries 50, 51, 100, 0)', async () => {
  assert.equal(MAX_LIMIT, 50);
  const provider = realisticProvider(Array.from({ length: 60 }, (_, i) => row(String(100 + i), 1 - i / 100)));
  const call = createSimilarByGroup(provider, { warn: () => {} });
  for (const [asked, sent] of [[50, 50], [51, 50], [100, 50], [1, 1], [0, 1]]) {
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

test('SIMILARITY_PROVIDER: stub by default and on unknown names; tfidf is loaded only when chosen, once', () => {
  let tfidfLoads = 0;
  const providers = { stub: () => 'STUB', tfidf: () => { tfidfLoads += 1; return 'TFIDF'; } };
  const warnings = [];
  const resolve = (env) => createProviderResolver({ env, providers, warn: (event) => warnings.push(event) });

  assert.equal(resolve({})(), 'STUB');
  assert.equal(resolve({ SIMILARITY_PROVIDER: 'stub' })(), 'STUB');
  assert.equal(tfidfLoads, 0, 'stub never loads the TF-IDF module');

  const tfidf = resolve({ SIMILARITY_PROVIDER: ' TFIDF ' });
  assert.equal(tfidf(), 'TFIDF');
  assert.equal(tfidf(), 'TFIDF');
  assert.equal(tfidfLoads, 1, 'loaded on first use only');

  assert.equal(resolve({ SIMILARITY_PROVIDER: 'tf-idf' })(), 'STUB');
  assert.deepEqual(warnings, ['similarity_provider_unknown']);
});

test('the provider is resolved on the first call, not when the adapter is created', async () => {
  let resolved = 0;
  const call = createSimilarByGroup(null, { resolveProvider: () => { resolved += 1; return realisticProvider(); }, warn: () => {} });
  assert.equal(resolved, 0);
  await call(request());
  assert.equal(resolved, 1);
});
