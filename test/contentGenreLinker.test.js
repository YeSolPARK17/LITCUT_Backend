const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createContentGenreLinker } = require('../services/contentGenreLinker');
const { linkGenresIfNone, planGenreLinks } = require('../services/contentGenreLinks');

// Background genre links for newly saved contents. Synthetic DB and TMDB; no network.
const genreRules = [
  { content_type: 'MOVIE', tmdb_genre_id: 28, genre_id: 1, skip_if_tmdb_genre_ids: null },
  { content_type: 'MOVIE', tmdb_genre_id: 12, genre_id: 1, skip_if_tmdb_genre_ids: '10751,16' },
  { content_type: 'MOVIE', tmdb_genre_id: 14, genre_id: 8, skip_if_tmdb_genre_ids: null },
  { content_type: 'MOVIE', tmdb_genre_id: 35, genre_id: 4, skip_if_tmdb_genre_ids: null },
  { content_type: 'MOVIE', tmdb_genre_id: 10751, genre_id: 11, skip_if_tmdb_genre_ids: null },
  { content_type: 'DRAMA', tmdb_genre_id: 18, genre_id: 10, skip_if_tmdb_genre_ids: null },
  { content_type: 'DRAMA', tmdb_genre_id: 10768, genre_id: 12, skip_if_tmdb_genre_ids: null },
];
const keywordRules = [{ content_type: 'DRAMA', tmdb_keyword_id: 9840, genre_id: 2 }];

// contents: [{ content_id, tmdb_id, content_type, links: [genreId] }]
const fakeDb = ({ contents, keywords = true, failLookup = false }) => {
  const inserts = [];
  const rollbacks = [];
  const execute = async (sql, params = []) => {
    if (sql.includes('information_schema.columns')) {
      return [[
        { TABLE_NAME: 'content_genre', COLUMN_NAME: 'sort_order' },
        { TABLE_NAME: 'tmdb_genre_mapping', COLUMN_NAME: 'skip_if_tmdb_genre_ids' },
        ...(keywords ? [{ TABLE_NAME: 'tmdb_keyword_genre_mapping', COLUMN_NAME: 'genre_id' }] : []),
      ]];
    }
    if (sql.includes('FROM tmdb_genre_mapping')) return [genreRules];
    if (sql.includes('FROM tmdb_keyword_genre_mapping')) return [keywordRules];
    if (/SELECT c\.content_id, c\.tmdb_id FROM content c/.test(sql)) {
      if (failLookup) throw Object.assign(new Error('db down'), { code: 'ECONNREFUSED' });
      const [contentType, ...tmdbIds] = params;
      return [contents.filter((c) => c.content_type === contentType && tmdbIds.includes(Number(c.tmdb_id)) && !c.links.length)
        .map((c) => ({ content_id: c.content_id, tmdb_id: c.tmdb_id }))];
    }
    throw new Error(`unexpected SQL: ${sql}`);
  };
  const getConnection = async () => ({
    async beginTransaction() {},
    async commit() {},
    async rollback() { rollbacks.push(true); },
    release() {},
    async execute(sql, params) {
      const content = contents.find((c) => String(c.content_id) === String(params[0]));
      if (sql.includes('FOR UPDATE')) return [content ? [{ content_id: content.content_id }] : []];
      if (sql.includes('COUNT(*) AS links')) return [[{ links: content ? content.links.length : 0 }]];
      if (sql.startsWith('INSERT')) {
        inserts.push([sql.split(' (')[0], ...params]);
        content.links.push(params[1]);
        return [{ affectedRows: 1 }];
      }
      throw new Error(`unexpected SQL: ${sql}`);
    },
  });
  return { db: { execute, getConnection }, inserts, rollbacks };
};

const linkerFor = (db, { fetchIds = async () => { throw new Error('no TMDB in this test'); }, warnings = [] } = {}) => {
  const linker = createContentGenreLinker({
    fetchIds,
    warn: (event, details) => warnings.push([event, details]),
    schedule: () => {},
    tmdbGapMs: 0,
  });
  linker.start({ db });
  return linker;
};

test('off until started: enqueue does nothing', async () => {
  const linker = createContentGenreLinker({ schedule: () => assert.fail('must not schedule') });
  linker.enqueue([{ tmdbId: 1, contentType: 'MOVIE', tmdbGenreIds: [28] }]);
  assert.equal(linker.pending(), 0);
});

test('movie with list genre_ids: linked in TMDB order with sort_order, Adventure rule applied, no TMDB call', async () => {
  const { db, inserts } = fakeDb({ contents: [{ content_id: 7, tmdb_id: 100, content_type: 'MOVIE', links: [] }] });
  const linker = linkerFor(db);
  linker.enqueue([{ tmdbId: 100, contentType: 'MOVIE', tmdbGenreIds: [10751, 14, 35, 12] }]);
  await linker.drain();
  assert.deepEqual(inserts, [
    ['INSERT INTO content_genre', 7, '11', 0],
    ['INSERT INTO content_genre', 7, '8', 1],
    ['INSERT INTO content_genre', 7, '4', 2],
  ]);
});

test('detail genres ([{ id, name }]) are accepted as given genre IDs', async () => {
  const { db, inserts } = fakeDb({ contents: [{ content_id: 8, tmdb_id: 200, content_type: 'MOVIE', links: [] }] });
  const linker = linkerFor(db);
  linker.enqueue([{ tmdbId: 200, contentType: 'MOVIE', tmdbGenreIds: [{ id: 28, name: '액션' }, { id: 12, name: '모험' }] }]);
  await linker.drain();
  assert.deepEqual(inserts.map((row) => row[2]), ['1']);
});

test('drama with keyword rules: one TMDB call for keywords, keyword link after the genres (same as the backfill)', async () => {
  const { db, inserts } = fakeDb({ contents: [{ content_id: 9, tmdb_id: 300, content_type: 'DRAMA', links: [] }] });
  const calls = [];
  const linker = linkerFor(db, {
    fetchIds: async (args) => { calls.push(args); return { genreIds: [18, 10768], keywordIds: [9840] }; },
  });
  linker.enqueue([{ tmdbId: 300, contentType: 'DRAMA', tmdbGenreIds: [18] }]);
  await linker.drain();
  assert.deepEqual(calls, [{ contentType: 'DRAMA', tmdbId: 300 }]);
  assert.deepEqual(inserts.map((row) => [row[2], row[3]]), [['10', 0], ['12', 1], ['2', 100]]);
  const backfillPlan = planGenreLinks({ contentType: 'DRAMA', tmdbGenreIds: [18, 10768], tmdbKeywordIds: [9840], genreRules, keywordRules });
  assert.deepEqual(inserts.map((row) => [row[2], row[3]]), backfillPlan.links.map((l) => [l.genreId, l.sortOrder]));
});

test('TMDB failure: the given genre IDs are still linked; without them nothing is written; only warnings', async () => {
  const contents = [
    { content_id: 10, tmdb_id: 400, content_type: 'DRAMA', links: [] },
    { content_id: 11, tmdb_id: 401, content_type: 'DRAMA', links: [] },
  ];
  const { db, inserts } = fakeDb({ contents });
  const warnings = [];
  const linker = linkerFor(db, { fetchIds: async () => { throw Object.assign(new Error('TMDB 503'), { status: 503 }); }, warnings });
  linker.enqueue([{ tmdbId: 400, contentType: 'DRAMA', tmdbGenreIds: [18] }, { tmdbId: 401, contentType: 'DRAMA' }]);
  await linker.drain();
  assert.deepEqual(inserts, [['INSERT INTO content_genre', 10, '10', 0]]);
  assert.deepEqual(warnings.map(([event]) => event), ['content_genre_link_tmdb_failed', 'content_genre_link_tmdb_failed']);
});

test('a content that already has links is not touched; handled contents are not looked at again soon', async () => {
  const contents = [{ content_id: 12, tmdb_id: 500, content_type: 'MOVIE', links: ['4'] }];
  const { db, inserts } = fakeDb({ contents });
  const linker = linkerFor(db);
  linker.enqueue([{ tmdbId: 500, contentType: 'MOVIE', tmdbGenreIds: [28] }]);
  await linker.drain();
  assert.deepEqual(inserts, []);
  assert.deepEqual(contents[0].links, ['4']);
  linker.enqueue([{ tmdbId: 500, contentType: 'MOVIE', tmdbGenreIds: [28] }]);
  assert.equal(linker.pending(), 0, 'recently handled');
});

test('lookup failure is logged and does not throw', async () => {
  const { db } = fakeDb({ contents: [], failLookup: true });
  const warnings = [];
  const linker = linkerFor(db, { warnings });
  linker.enqueue([{ tmdbId: 600, contentType: 'MOVIE', tmdbGenreIds: [28] }]);
  await linker.drain();
  assert.deepEqual(warnings.map(([event]) => event), ['content_genre_link_lookup_failed']);
});

test('linkGenresIfNone: links that appeared meanwhile (another save path) win; nothing is inserted', async () => {
  const contents = [{ content_id: 13, tmdb_id: 700, content_type: 'MOVIE', links: ['8'] }];
  const { db, inserts, rollbacks } = fakeDb({ contents });
  const written = await linkGenresIfNone(db, { contentId: 13, links: [{ genreId: '1', sortOrder: 0 }], sortOrderColumn: true });
  assert.equal(written, 0);
  assert.deepEqual(inserts, []);
  assert.equal(rollbacks.length, 1);
});

test('invalid items are ignored; a full queue drops the rest with one warning', () => {
  const { db } = fakeDb({ contents: [] });
  const warnings = [];
  const linker = createContentGenreLinker({ schedule: () => {}, maxQueue: 2, warn: (event, details) => warnings.push([event, details]) });
  linker.start({ db });
  linker.enqueue([{ tmdbId: 'x', contentType: 'MOVIE' }, { tmdbId: 1, contentType: 'ANIME' }, null]);
  assert.equal(linker.pending(), 0);
  linker.enqueue([1, 2, 3, 4].map((tmdbId) => ({ tmdbId, contentType: 'MOVIE' })));
  assert.equal(linker.pending(), 2);
  assert.deepEqual(warnings, [['content_genre_link_queue_full', { dropped: 2 }]]);
});

test('every save path hands the saved contents to the linker', async () => {
  const linker = require('../services/contentGenreLinker');
  const { upsertTmdbContents } = require('../repositories/contentUpsert');
  const original = linker.enqueue;
  const seen = [];
  linker.enqueue = (items) => seen.push(...items);
  try {
    await upsertTmdbContents({ query: async () => [{}] }, [
      { contentId: 100, contentType: 'MOVIE', title: 'A', genreIds: [28] },
      { contentId: 200, contentType: 'DRAMA', title: 'B', genres: [{ id: 18, name: '드라마' }] },
    ]);
  } finally {
    linker.enqueue = original;
  }
  assert.deepEqual(seen, [
    { tmdbId: 100, contentType: 'MOVIE', tmdbGenreIds: [28] },
    { tmdbId: 200, contentType: 'DRAMA', tmdbGenreIds: [{ id: 18, name: '드라마' }] },
  ]);

  const root = path.join(__dirname, '..');
  const content = fs.readFileSync(path.join(root, 'controllers', 'contentController.js'), 'utf8');
  assert.match(content, /await connection\.commit\(\);\s+contentGenreLinker\.enqueue\(\[\{ tmdbId, contentType \}\]\);/);
  const favorite = fs.readFileSync(path.join(root, 'controllers', 'favoriteController.js'), 'utf8');
  assert.match(favorite, /if\(!existing\)contentGenreLinker\.enqueue\(\[\{tmdbId:id,contentType:type,tmdbGenreIds:detail\.genres\}\]\);/);
  const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  assert.match(app, /contentGenreLinker\.start\(\{ db: pool \}\);/);
});
