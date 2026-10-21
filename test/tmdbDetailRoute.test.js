const assert = require('node:assert/strict');
const test = require('node:test');

// GET /api/contents/tmdb/:contentType/:tmdbId/detail vs the legacy detail route when a TMDB ID
// equals another title's internal content_id. Stateful content-table fake; TMDB is replaced.
const controllerPath = require.resolve('../controllers/contentController');
const dbPath = require.resolve('../config/db');
const tmdbPath = require.resolve('../services/tmdbClient');
const realTmdb = require('../services/tmdbClient');

const setup = (t, { rows }) => {
  const contents = rows.map((row) => ({ deleted: false, ...row }));
  let nextId = 900;
  const tmdbCalls = [];
  const query = async (sql, params = []) => {
    if (sql.includes('(content_id = ? OR tmdb_id = ?)')) {
      const [type, id] = params;
      const found = contents.filter((c) => !c.deleted && c.content_type === type && (c.content_id === id || c.tmdb_id === id))
        .sort((a, b) => Number(b.content_id === id) - Number(a.content_id === id));
      return [found.slice(0, 1).map((c) => ({ content_id: c.content_id, tmdb_id: c.tmdb_id }))];
    }
    if (/SELECT content_id\s+FROM content\s+WHERE deleted_at IS NULL\s+AND content_type = \?\s+AND tmdb_id = \?/.test(sql)) {
      const [type, tmdbId] = params;
      return [contents.filter((c) => !c.deleted && c.content_type === type && c.tmdb_id === tmdbId).map((c) => ({ content_id: c.content_id }))];
    }
    if (sql.includes('INSERT INTO content')) {
      for (const [tmdbId, title, type] of params[0]) {
        if (!contents.some((c) => c.tmdb_id === tmdbId && c.content_type === type)) {
          contents.push({ content_id: nextId++, tmdb_id: tmdbId, title, content_type: type, deleted: false });
        }
      }
      return [{ affectedRows: 1 }];
    }
    throw new Error(`unexpected SQL: ${sql}`);
  };

  for (const path of [controllerPath, dbPath, tmdbPath]) delete require.cache[path];
  require.cache[dbPath] = { exports: { query, execute: query } };
  require.cache[tmdbPath] = {
    exports: {
      ...realTmdb,
      getContentPageDetailFromTmdb: async ({ contentId, contentType }) => {
        tmdbCalls.push(contentId);
        return {
          content: { contentId, title: `TMDB ${contentType} ${contentId}`, contentType, overview: null },
          watchProviders: [], ottProviders: [], ottProvidersStatus: 'EMPTY', casts: [], videos: [],
          similarContents: [
            { contentId: 278, title: '쇼생크 탈출', contentType },
            { contentId: 59366, title: '다른 작품', contentType },
          ],
          source: 'TMDB',
        };
      },
    },
  };
  t.after(() => { for (const path of [controllerPath, dbPath, tmdbPath]) delete require.cache[path]; });

  const controller = require('../controllers/contentController');
  const call = async (handler, params) => {
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
    await controller[handler]({ params, query: {}, headers: {} }, res);
    return res;
  };
  return { contents, tmdbCalls, call };
};

// Internal content_id 278 is title A (TMDB 5000); TMDB 278 is a different title B.
const collidingRows = () => [{ content_id: 278, tmdb_id: 5000, title: '작품 A', content_type: 'MOVIE' }];

test('legacy route: 278 is read as the internal ID first, so a TMDB ID 278 opens title A', async (t) => {
  const { tmdbCalls, call } = setup(t, { rows: collidingRows() });
  const res = await call('getContentPageDetail', { contentType: 'MOVIE', contentId: '278' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(tmdbCalls, [5000], 'this is the bug the TMDB-ID route avoids');
  assert.equal(res.body.content.contentId, 278);
});

test('TMDB-ID route: 278 is always TMDB 278 (title B), saved and returned with its own internal ID', async (t) => {
  const { contents, tmdbCalls, call } = setup(t, { rows: collidingRows() });
  const res = await call('getTmdbContentPageDetail', { contentType: 'MOVIE', tmdbId: '278' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(tmdbCalls, [278]);
  const saved = contents.find((c) => c.tmdb_id === 278 && c.content_type === 'MOVIE');
  assert.ok(saved, 'title B is upserted');
  assert.notEqual(saved.content_id, 278);
  assert.equal(res.body.content.contentId, saved.content_id, 'internal ID of B, never A');
  assert.equal(res.body.content.tmdbId, 278);
});

test('TMDB-ID route reuses the existing row when the title is already in the DB', async (t) => {
  const { contents, call } = setup(t, { rows: [...collidingRows(), { content_id: 12, tmdb_id: 278, title: '작품 B', content_type: 'MOVIE' }] });
  const res = await call('getTmdbContentPageDetail', { contentType: 'MOVIE', tmdbId: '278' });
  assert.equal(res.body.content.contentId, 12);
  assert.equal(contents.length, 2, 'no duplicate row');
});

test('movie and drama with the same TMDB ID are different titles', async (t) => {
  const { call } = setup(t, { rows: [{ content_id: 12, tmdb_id: 278, title: '영화', content_type: 'MOVIE' }] });
  const res = await call('getTmdbContentPageDetail', { contentType: 'DRAMA', tmdbId: '278' });
  assert.notEqual(res.body.content.contentId, 12);
  assert.equal(res.body.content.contentType, 'DRAMA');
});

test('similarContents keep contentId (TMDB ID) and add tmdbId + detailPath on the TMDB-ID route', async (t) => {
  const { call } = setup(t, { rows: collidingRows() });
  for (const [handler, params] of [
    ['getContentPageDetail', { contentType: 'MOVIE', contentId: '278' }],
    ['getTmdbContentPageDetail', { contentType: 'MOVIE', tmdbId: '603' }],
  ]) {
    const res = await call(handler, params);
    assert.deepEqual(res.body.similarContents.map((s) => [s.contentId, s.tmdbId, s.detailPath]), [
      [278, 278, '/api/contents/tmdb/MOVIE/278/detail'],
      [59366, 59366, '/api/contents/tmdb/MOVIE/59366/detail'],
    ]);
    assert.equal(res.body.similarContents[0].title, '쇼생크 탈출');
  }
});

test('TMDB-ID route validates its parameters', async (t) => {
  const { tmdbCalls, call } = setup(t, { rows: [] });
  for (const [params, code] of [
    [{ contentType: 'ANIME', tmdbId: '1' }, 'INVALID_FILTER'],
    [{ contentType: 'MOVIE', tmdbId: '0' }, 'INVALID_REQUEST'],
    [{ contentType: 'MOVIE', tmdbId: '1.5' }, 'INVALID_REQUEST'],
    [{ contentType: 'MOVIE', tmdbId: '01' }, 'INVALID_REQUEST'],
    [{ contentType: 'MOVIE', tmdbId: 'abc' }, 'INVALID_REQUEST'],
  ]) {
    const res = await call('getTmdbContentPageDetail', params);
    assert.equal(res.statusCode, 400, JSON.stringify(params));
    assert.equal(res.body.code, code);
  }
  assert.equal(tmdbCalls.length, 0);
});
