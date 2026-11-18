'use strict';
// Production TF-IDF path: scripts/build-tfidf-model.js -> recommendation/output model files ->
// recommendation/integration/groupRecommendationStore.js -> services/tasteScores.js -> similarByGroup.
// Fake rows and a fake DB only; no network, no real database.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildModel, tokenize, terms, fitBlock } = require('../recommendation/tfidf/model');
const { main, collectFeatures, toFeatureRow } = require('../scripts/build-tfidf-model');
const { createGroupRecommendationStore, modelRoot } = require('../recommendation/integration/groupRecommendationStore');
const { createTasteScores } = require('../services/tasteScores');
const { createSimilarityProvider } = require('../services/similarByGroup');

const actor = (n) => ({ id: String(n), name: `배우 ${n}` });
const genre = (id, name) => ({ id: String(id), name });
const row = (contentId, type, extra = {}) => ({
  content_id: String(contentId), tmdb_id: String(5000 + contentId), content_type: type, title: `작품 ${contentId}`,
  overview: '', genres: [], keywords: [], actors: [], tv_type: type === 'DRAMA' ? 'Scripted' : null, ...extra,
});
// 11, 12, 13: a romance drama trio (shared actor 1 / keywords / genres); 14 unrelated; 21-23 movies.
const ROWS = [
  row(11, 'DRAMA', { overview: '첫사랑 고등학교 친구 이야기', genres: [genre(18, 'Drama'), genre(10749, 'Romance')], keywords: [{ id: '157303', name: 'first love' }], actors: [actor(1), actor(2)] }),
  row(12, 'DRAMA', { overview: '고등학교 첫사랑 다시 만난 친구', genres: [genre(18, 'Drama')], keywords: [{ id: '157303', name: 'first love' }], actors: [actor(1), actor(3)] }),
  row(13, 'DRAMA', { overview: '형사 수사 살인 사건', genres: [genre(80, 'Crime'), genre(18, 'Drama')], keywords: [{ id: '5340', name: 'investigation' }], actors: [actor(4)] }),
  row(14, 'DRAMA', { overview: '요리 경연', genres: [genre(10764, 'Reality')], keywords: [], actors: [actor(9)] }),
  row(21, 'MOVIE', { overview: '복수 액션 형사', genres: [genre(28, 'Action')], keywords: [{ id: '9748', name: 'revenge' }], actors: [actor(5)] }),
  row(22, 'MOVIE', { overview: '형사 복수 추격', genres: [genre(28, 'Action'), genre(53, 'Thriller')], keywords: [{ id: '9748', name: 'revenge' }], actors: [actor(5), actor(6)] }),
  row(23, 'MOVIE', { overview: '가족 코미디', genres: [genre(35, 'Comedy')], keywords: [], actors: [actor(7)] }),
];

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tfidf-prod-'));
const writeFeatures = (dir, rows = ROWS) => {
  const file = path.join(dir, 'features-in.json');
  fs.writeFileSync(file, JSON.stringify({ rows }));
  return file;
};
const quiet = { log: () => {} };

// Fake mysql2 pool: user 1 is active, watched 11 (DRAMA) and recorded 21 (MOVIE).
const fakeDb = ({ contents = ROWS, failPing = false, statuses = [{ content_id: 11, watch_status: 'WATCHED' }], records = [{ content_id: 21 }] } = {}) => ({
  async query(sql) {
    if (failPing) throw Object.assign(new Error('down'), { code: 'ECONNREFUSED' });
    assert.equal(sql, 'SELECT 1');
    return [[{ 1: 1 }]];
  },
  async execute(sql, params) {
    assert.match(sql, /^SELECT /, 'read only');
    if (/FROM `user`/.test(sql)) return [String(params[0]) === '1' ? [{ user_id: 1 }] : []];
    if (/FROM content/.test(sql)) return [contents.map((r) => ({ content_id: Number(r.content_id), title: r.title, content_type: r.content_type, tmdb_id: Number(r.tmdb_id) }))];
    if (/FROM user_content_status/.test(sql)) return [statuses];
    if (/overall_review/.test(sql)) return [records];
    throw new Error(`unexpected SQL ${sql}`);
  },
});

const providerFrom = (store) => ({
  initializeProvider: store.initializeProvider,
  getProviderStatus: store.getProviderStatus,
  closeProvider: store.closeProvider,
  getSimilarByGroup: createTasteScores({ loadModel: store.loadCachedModel, loadUserContext: store.loadUserContext }).getSimilarByGroup,
});
const lifecycle = (store) => createSimilarityProvider({
  env: { SIMILARITY_PROVIDER: 'tfidf' },
  providers: { stub: () => ({ getSimilarByGroup: async () => [] }), tfidf: () => providerFrom(store) },
  warn: () => {}, log: () => {},
});
const ask = (provider, extra = {}) => provider.current().getSimilarByGroup({
  userId: '1', contentType: 'DRAMA', group: 'PEOPLE', limit: 10, excludeContentIds: [], excludeAnchorContentIds: [], ...extra,
});

test('tokenizer and n-grams follow scikit-learn: \\w\\w+ runs, lower case, Korean kept, bigrams for overview', () => {
  assert.deepEqual(tokenize('A first-love 첫사랑, x 1988!'), ['first', 'love', '첫사랑', '1988']);
  assert.deepEqual(terms('Keywordid_9 love', 1), ['keywordid_9', 'love']);
  assert.deepEqual(terms('a bb cc dd', 2), ['bb', 'cc', 'dd', 'bb cc', 'cc dd']);
});

test('TF-IDF block: smooth idf, sublinear tf, l2 norm, max_df .98 with the scikit-learn retry', () => {
  // Two docs: "aa bb" and "aa aa cc". aa is in every doc (df 2 > .98*2) -> dropped.
  const [first, second] = fitBlock(['aa bb', 'aa aa cc'], { ngramMax: 1, maxFeatures: 10 });
  assert.equal(first.size, 1);
  assert.equal(second.size, 1);
  assert.equal([...first.values()][0], 1);
  // Only shared terms -> nothing left after max_df -> retried with max_df 1.0.
  const same = fitBlock(['aa', 'aa'], { ngramMax: 1, maxFeatures: 10 });
  assert.equal([...same[0].values()][0], 1);
  // No tokens at all -> empty vectors, no throw.
  assert.deepEqual(fitBlock(['', 'x'], { ngramMax: 1, maxFeatures: 10 }).map((v) => v.size), [0, 0]);
});

test('model: per-type neighbors with reasons, deterministic version, scores in (0, 1]', () => {
  const model = buildModel(ROWS, { createdAt: '2026-11-18T00:00:00.000Z' });
  const again = buildModel([...ROWS].reverse(), { createdAt: 'later' });
  assert.equal(model.version, again.version);
  assert.deepEqual(model.neighbors, again.neighbors);
  assert.equal(model.source, 'TMDB_ACTIVE');
  for (const n of model.neighbors) {
    assert.ok(n.score > 0 && n.score <= 1 && n.storyScore >= 0 && n.storyScore <= 1);
    const anchor = model.rows.find((r) => r.content_id === n.anchorContentId);
    const candidate = model.rows.find((r) => r.content_id === n.contentId);
    assert.equal(anchor.content_type, candidate.content_type, 'never across types');
    if (n.group === 'PEOPLE') assert.ok(anchor.actors.some((a) => candidate.actors.some((b) => a.id === b.id)));
    if (n.group === 'GENRE') assert.ok(anchor.genres.some((a) => candidate.genres.some((b) => a.id === b.id)));
  }
  const people = model.neighbors.filter((n) => n.group === 'PEOPLE' && n.anchorContentId === '11').map((n) => n.contentId);
  assert.deepEqual(people, ['12']);
  const story = model.neighbors.filter((n) => n.group === 'STORY' && n.anchorContentId === '11');
  assert.equal(story[0].contentId, '12');
  // Display genre names are Korean; the TMDB name stays as sourceName.
  assert.deepEqual(model.rows.find((r) => r.content_id === '13').genres[0], { id: '80', name: '범죄', sourceName: 'Crime' });
  assert.throws(() => buildModel([...ROWS, ROWS[0]]), /TFIDF_INPUT_INVALID/);
});

test('TMDB detail -> feature row: top-15 cast by order, keywords per type, missing credits dropped', () => {
  const cast = Array.from({ length: 20 }, (_, i) => ({ id: 100 + i, name: ` P${i} `, order: 19 - i }));
  const movie = toFeatureRow({ contentId: '1', tmdbId: '7', contentType: 'MOVIE', title: 'T' },
    { id: 7, overview: ' 줄거리 ', genres: [{ id: 18, name: '드라마' }], keywords: { keywords: [{ id: 5, name: 'k' }] }, credits: { cast } });
  assert.equal(movie.actors.length, 15);
  assert.deepEqual(movie.actors[0], { id: '119', name: 'P19' });
  assert.equal(movie.overview, '줄거리');
  assert.deepEqual(movie.keywords, [{ id: '5', name: 'k' }]);
  const drama = toFeatureRow({ contentId: '2', tmdbId: '8', contentType: 'DRAMA', title: 'D' },
    { id: 8, type: 'Scripted', genres: [], keywords: { results: [] }, aggregate_credits: { cast: [] } });
  assert.equal(drama.tv_type, 'Scripted');
  assert.equal(toFeatureRow({ contentId: '3', tmdbId: '9', contentType: 'MOVIE', title: 'X' }, { id: 9, keywords: { keywords: [] } }), null);
});

test('TMDB collection: 404 skipped, transient errors retried, too many failures or a bad key stop', async () => {
  const contents = [1, 2, 3, 4].map((n) => ({ contentId: String(n), tmdbId: String(n), contentType: 'MOVIE', title: `t${n}` }));
  const detail = (n) => ({ id: n, genres: [], keywords: { keywords: [] }, credits: { cast: [] } });
  let flaky = 0;
  const result = await collectFeatures(contents, async ({ tmdbId }) => {
    if (tmdbId === '2') throw Object.assign(new Error('x'), { status: 404 });
    if (tmdbId === '3' && flaky++ < 2) throw Object.assign(new Error('x'), { status: 503 });
    return detail(Number(tmdbId));
  }, { sleep: async () => {} });
  assert.deepEqual(result.rows.map((r) => r.content_id), ['1', '3', '4']);
  assert.equal(result.missing, 1);
  await assert.rejects(collectFeatures(contents, async () => { throw Object.assign(new Error('x'), { status: 500 }); }, { sleep: async () => {} }),
    (error) => error.buildCode === 'TOO_MANY_FAILURES');
  await assert.rejects(collectFeatures(contents, async () => { throw Object.assign(new Error('x'), { status: 401 }); }, { sleep: async () => {} }),
    (error) => error.buildCode === 'TMDB_HTTP_401');
  await assert.rejects(collectFeatures(contents, async () => detail(999), { sleep: async () => {} }),
    (error) => error.buildCode === 'TMDB_ID_MISMATCH');
});

test('build script: DB + TMDB (fakes) -> features, version and CURRENT.json; nothing written on --check', async () => {
  const dir = tempDir();
  const env = { DB_HOST: 'h', DB_PORT: '3306', DB_USER: 'u', DB_PASSWORD: 'p', DB_NAME: 'n', TMDB_API_KEY: 'k' };
  const statements = [];
  const connection = {
    async query(sql) {
      const text = typeof sql === 'string' ? sql : sql.sql;
      statements.push(text.trim().split(/\s+/).slice(0, 4).join(' '));
      if (/^SET SESSION/.test(text)) return [[]];
      return [ROWS.map((r) => ({ contentId: r.content_id, tmdbId: r.tmdb_id, contentType: r.content_type, title: r.title }))];
    },
    release() {},
  };
  const db = { getConnection: async () => connection, end: async () => {} };
  const byTmdb = new Map(ROWS.map((r) => [r.tmdb_id, r]));
  const fetchImpl = async (url) => {
    assert.equal(url.searchParams.get('language'), 'ko-KR');
    const r = byTmdb.get(url.pathname.split('/').pop());
    const movie = r.content_type === 'MOVIE';
    const cast = r.actors.map((a, i) => ({ ...a, id: Number(a.id), order: i }));
    return { ok: true, json: async () => ({ id: Number(r.tmdb_id), overview: r.overview, genres: r.genres, type: r.tv_type,
      keywords: movie ? { keywords: r.keywords } : { results: r.keywords }, [movie ? 'credits' : 'aggregate_credits']: { cast } }) };
  };
  assert.equal(await main(['--check', `--out=${dir}`], { env, getDb: () => db, fetchImpl, ...quiet }), null);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.deepEqual(statements, ['SET SESSION TRANSACTION READ', 'SELECT CAST(content_id AS CHAR)']);

  const result = await main(['--confirm-tmdb', `--out=${dir}`], { env, getDb: () => db, fetchImpl, ...quiet });
  const pointer = JSON.parse(fs.readFileSync(path.join(dir, 'CURRENT.json'), 'utf8'));
  assert.equal(pointer.version, result.version);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'features.json'), 'utf8')).rows.length, ROWS.length);
  assert.equal(pointer.version, buildModel(ROWS).version, 'same model as from the rows directly');
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')), []);
  await assert.rejects(main(['--confirm-tmdb', `--out=${dir}`], { env: { ...env, TMDB_API_KEY: '' }, getDb: () => db, fetchImpl, ...quiet }),
    (error) => error.buildCode === 'TMDB_KEY_MISSING');
  await assert.rejects(main([`--out=${dir}`], { env, ...quiet }), (error) => error.buildCode === 'CONFIRM_FLAG_MISSING');
});

test('generate -> load -> recommend: a built model serves PEOPLE/STORY/GENRE through similarByGroup', async () => {
  const dir = tempDir();
  await main([`--from-features=${writeFeatures(dir)}`, `--out=${dir}`], quiet);
  const store = createGroupRecommendationStore({ root: dir, getDb: () => fakeDb() });
  const provider = lifecycle(store);
  assert.deepEqual(await provider.initialize(), { provider: 'tfidf', state: 'ready', code: null });
  assert.equal(provider.health(), 'available');

  const people = await ask(provider);
  assert.deepEqual(people.map((r) => [r.contentId, r.anchorContentId, r.anchorTitle]), [['12', '11', '작품 11']]);
  assert.deepEqual(people[0].reasonDetail, { personId: '1', personName: '배우 1' });
  const story = await ask(provider, { group: 'STORY' });
  assert.equal(story[0].contentId, '12');
  const genres = await ask(provider, { group: 'GENRE' });
  assert.ok(genres.length >= 2);
  assert.ok(genres.every((r) => r.reasonDetail.genreNames.includes('드라마')));
  // A recorded content without a watch status is an anchor too (MOVIE 21 -> 22).
  const movies = await ask(provider, { contentType: 'MOVIE' });
  assert.deepEqual(movies.map((r) => r.contentId), ['22']);
  // The seed rules' exclusions (excludeAnchorContentIds) and candidate exclusions still apply.
  assert.deepEqual(await ask(provider, { excludeAnchorContentIds: ['11'] }), []);
  assert.deepEqual(await ask(provider, { excludeContentIds: ['12'] }), []);
  // Unknown user -> nothing.
  assert.deepEqual(await ask(provider, { userId: '2' }), []);
});

test('model built from another DB: rows whose content type or TMDB ID differ in this DB are never used', async () => {
  const dir = tempDir();
  await main([`--from-features=${writeFeatures(dir)}`, `--out=${dir}`], quiet);
  const moved = ROWS.map((r) => (r.content_id === '12' ? { ...r, tmdb_id: '999999' } : r));
  const provider = lifecycle(createGroupRecommendationStore({ root: dir, getDb: () => fakeDb({ contents: moved }) }));
  await provider.initialize();
  assert.deepEqual(await ask(provider), []);
});

test('no model: provider not ready (MODEL_NOT_FOUND), /health unavailable, sections get []', async () => {
  const dir = tempDir();
  const provider = lifecycle(createGroupRecommendationStore({ root: path.join(dir, 'missing'), getDb: () => fakeDb() }));
  assert.deepEqual(await provider.initialize(), { provider: 'tfidf', state: 'not_ready', code: 'MODEL_NOT_FOUND' });
  assert.equal(provider.health(), 'unavailable');
  assert.deepEqual(await ask(provider), []);
});

test('broken model (checksum, JSON, pointer, schema): initialization fails, /health unavailable, []', async () => {
  const breakages = {
    checksum: (dir, version) => fs.appendFileSync(path.join(dir, 'versions', version, 'neighbors.json'), ' '),
    json: (dir) => fs.writeFileSync(path.join(dir, 'CURRENT.json'), '{not json'),
    pointer: (dir) => fs.writeFileSync(path.join(dir, 'CURRENT.json'), JSON.stringify({ version: 'x', artifactSha256: 'y' })),
    versionMissing: (dir, version) => fs.rmSync(path.join(dir, 'versions', version), { recursive: true }),
  };
  for (const [name, breakModel] of Object.entries(breakages)) {
    const dir = tempDir();
    const { version } = await main([`--from-features=${writeFeatures(dir)}`, `--out=${dir}`], quiet);
    breakModel(dir, version);
    const provider = lifecycle(createGroupRecommendationStore({ root: dir, getDb: () => fakeDb() }));
    const status = await provider.initialize();
    assert.notEqual(status.state, 'ready', name);
    assert.equal(provider.health(), 'unavailable', name);
    assert.deepEqual(await ask(provider), [], name);
  }
});

test('DB down at startup: DB_UNAVAILABLE, /health unavailable, []', async () => {
  const dir = tempDir();
  await main([`--from-features=${writeFeatures(dir)}`, `--out=${dir}`], quiet);
  const provider = lifecycle(createGroupRecommendationStore({ root: dir, getDb: () => fakeDb({ failPing: true }) }));
  const status = await provider.initialize();
  assert.equal(status.state, 'failed');
  assert.equal(status.code, 'TFIDF_DB_UNAVAILABLE');
  assert.equal(provider.health(), 'unavailable');
  assert.deepEqual(await ask(provider), []);
});

test('rebuild: same input keeps the version; a new version moves CURRENT.json and old versions are pruned to 3', async () => {
  const dir = tempDir();
  const first = await main([`--from-features=${writeFeatures(dir)}`, `--out=${dir}`], quiet);
  const same = await main([`--from-features=${writeFeatures(dir)}`, `--out=${dir}`], quiet);
  assert.equal(same.version, first.version);
  let last = first;
  for (let i = 0; i < 4; i += 1) {
    last = await main([`--from-features=${writeFeatures(dir, ROWS.map((r) => ({ ...r, overview: `${r.overview} v${i}` })))}`, `--out=${dir}`], quiet);
  }
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'CURRENT.json'), 'utf8')).version, last.version);
  const versions = fs.readdirSync(path.join(dir, 'versions'));
  assert.equal(versions.length, 3);
  assert.ok(versions.includes(last.version));
});

test('model directory: TFIDF_MODEL_DIR overrides recommendation/output/tfidf (git-ignored)', () => {
  assert.equal(modelRoot({}), path.resolve(__dirname, '../recommendation/output/tfidf'));
  assert.equal(modelRoot({ TFIDF_MODEL_DIR: ' /srv/model ' }), path.resolve('/srv/model'));
});
