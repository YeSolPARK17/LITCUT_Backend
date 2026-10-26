const assert = require('node:assert/strict');
const test = require('node:test');

// PUT /api/contents/{contentId}/archive-status: completion without an overall review
// (user_content_status.completed_at). Stateful SQL-contract fake; no real MySQL.
const controllerPath = require.resolve('../controllers/recordController');
const dbPath = require.resolve('../config/db');
const s3Path = require.resolve('../services/s3Service');

// records: [{ kind: 'OVERALL' | 'SCENE' | 'EPISODE', userId, contentId }]
// statuses: [{ userId, contentId, watchStatus, isFavorite, completedAt }]
const setup = (t, { records = [], statuses = [], contents = [25] } = {}) => {
  const state = { records: records.map((r) => ({ ...r })), statuses: statuses.map((r) => ({ ...r })) };
  const sql = [];
  let clock = 0;
  const now = () => `2026-10-26T09:00:0${clock++}.000Z`;
  const run = async (text, params = []) => {
    sql.push(text);
    if (/SELECT content_id FROM content WHERE content_id = \? AND deleted_at IS NULL FOR UPDATE/.test(text)) {
      return [contents.includes(params[0]) ? [{ content_id: params[0] }] : []];
    }
    if (/AS overallReviewCount/.test(text)) {
      const [uid, cid] = params;
      const count = (kind) => state.records.filter((r) => r.kind === kind && r.userId === uid && r.contentId === cid).length;
      const completedAt = state.statuses.find((r) => r.userId === uid && r.contentId === cid)?.completedAt ?? null;
      return [[{ overallReviewCount: count('OVERALL'), sceneRecordCount: count('SCENE'), episodeRecordCount: count('EPISODE'), completedAt }]];
    }
    if (/INSERT INTO user_content_status/.test(text)) {
      assert.match(text, /VALUES \(\?, \?, 'WATCHED', CURRENT_TIMESTAMP\)/);
      assert.match(text, /ON DUPLICATE KEY UPDATE\s+completed_at = COALESCE\(completed_at, CURRENT_TIMESTAMP\),\s+last_recorded_at = last_recorded_at/);
      assert.doesNotMatch(text.split('ON DUPLICATE KEY UPDATE')[1], /watch_status|is_favorite/, 'an existing row keeps its watch status and favorite');
      const [uid, cid] = params;
      const row = state.statuses.find((r) => r.userId === uid && r.contentId === cid);
      if (row) row.completedAt ??= now();
      else state.statuses.push({ userId: uid, contentId: cid, watchStatus: 'WATCHED', isFavorite: false, completedAt: now() });
      return [{ affectedRows: 1 }];
    }
    if (/UPDATE user_content_status\s+SET completed_at = NULL/.test(text)) {
      const [uid, cid] = params;
      const hit = state.statuses.filter((r) => r.userId === uid && r.contentId === cid && r.completedAt);
      for (const r of hit) r.completedAt = null;
      return [{ affectedRows: hit.length }];
    }
    throw new Error(`unexpected SQL: ${text}`);
  };
  const events = [];
  const connection = {
    execute: run, query: run,
    beginTransaction: async () => events.push('BEGIN'),
    commit: async () => events.push('COMMIT'),
    rollback: async () => events.push('ROLLBACK'),
    release: () => events.push('RELEASE'),
  };
  for (const path of [controllerPath, dbPath, s3Path]) delete require.cache[path];
  require.cache[dbPath] = { exports: { execute: run, query: run, getConnection: async () => connection } };
  require.cache[s3Path] = { exports: { isSceneImageKey: () => false, deleteImage: async () => {} } };
  t.after(() => { for (const path of [controllerPath, dbPath, s3Path]) delete require.cache[path]; });
  const controller = require('../controllers/recordController');
  const put = async (body, contentId = '25', userId = '1') => {
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(b) { this.body = b; return this; } };
    await controller.updateArchiveStatus({ params: { contentId }, body, query: {}, user: { id: userId } }, res);
    return res;
  };
  return { state, sql, events, put };
};

const writes = (sql) => sql.filter((s) => /INSERT INTO user_content_status|UPDATE user_content_status/.test(s));

test('completed must be a boolean; contentId must be valid', async (t) => {
  const { put, sql } = setup(t);
  for (const body of [{}, { completed: 'true' }, { completed: 1 }, { completed: null }, undefined]) {
    const res = await put(body);
    assert.equal(res.statusCode, 400, JSON.stringify(body));
    assert.equal(res.body.code, 'INVALID_REQUEST');
  }
  assert.equal((await put({ completed: true }, 'abc')).statusCode, 400);
  assert.deepEqual(sql, []);
});

test('missing content is 404', async (t) => {
  const { put } = setup(t, { contents: [] });
  const res = await put({ completed: true });
  assert.equal(res.statusCode, 404);
  assert.equal(res.body.code, 'NOT_FOUND');
});

test('completing a content without any record is 409 ARCHIVE_RECORD_REQUIRED and writes nothing', async (t) => {
  const { put, sql, events, state } = setup(t, { statuses: [{ userId: '1', contentId: 25, watchStatus: 'WATCHED', completedAt: null }] });
  const res = await put({ completed: true });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, 'ARCHIVE_RECORD_REQUIRED');
  assert.deepEqual(writes(sql), []);
  assert.ok(events.includes('ROLLBACK'));
  assert.equal(state.statuses[0].completedAt, null);
});

test('completed=true without an overall review: COMPLETED with completedAt; a new status row says WATCHED', async (t) => {
  const { put, state } = setup(t, { records: [{ kind: 'SCENE', userId: '1', contentId: 25 }] });
  const res = await put({ completed: true });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    success: true,
    contentId: 25,
    archive: { inArchive: true, archiveStatus: 'COMPLETED', completedAt: '2026-10-26T09:00:00.000Z', overallReviewCount: 0, sceneRecordCount: 1, episodeRecordCount: 0 },
  });
  assert.deepEqual(state.statuses, [{ userId: '1', contentId: 25, watchStatus: 'WATCHED', isFavorite: false, completedAt: '2026-10-26T09:00:00.000Z' }]);

  const again = await put({ completed: true });
  assert.equal(again.statusCode, 200, 'idempotent');
  assert.equal(again.body.archive.completedAt, '2026-10-26T09:00:00.000Z', 'the first completion time is kept');
});

test('completed=true keeps an existing watch status and favorite (watch-status is independent)', async (t) => {
  const { put, state } = setup(t, {
    records: [{ kind: 'EPISODE', userId: '1', contentId: 25 }],
    statuses: [{ userId: '1', contentId: 25, watchStatus: 'WATCHING', isFavorite: true, completedAt: null }],
  });
  assert.equal((await put({ completed: true })).body.archive.archiveStatus, 'COMPLETED');
  assert.deepEqual([state.statuses[0].watchStatus, state.statuses[0].isFavorite], ['WATCHING', true]);
});

test('completed=false while an overall review exists is 409 OVERALL_REVIEW_EXISTS and keeps completedAt', async (t) => {
  const { put, sql, state } = setup(t, {
    records: [{ kind: 'OVERALL', userId: '1', contentId: 25 }],
    statuses: [{ userId: '1', contentId: 25, watchStatus: 'WATCHED', completedAt: '2026-10-20T00:00:00.000Z' }],
  });
  const res = await put({ completed: false });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, 'OVERALL_REVIEW_EXISTS');
  assert.deepEqual(writes(sql), []);
  assert.equal(state.statuses[0].completedAt, '2026-10-20T00:00:00.000Z');
});

test('completed=false without an overall review clears completedAt: back to IN_PROGRESS', async (t) => {
  const { put, state } = setup(t, {
    records: [{ kind: 'SCENE', userId: '1', contentId: 25 }],
    statuses: [{ userId: '1', contentId: 25, watchStatus: 'WATCHED', completedAt: '2026-10-20T00:00:00.000Z' }],
  });
  const res = await put({ completed: false });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.archive, { inArchive: true, archiveStatus: 'IN_PROGRESS', completedAt: null, overallReviewCount: 0, sceneRecordCount: 1, episodeRecordCount: 0 });
  assert.equal(state.statuses[0].completedAt, null);
  assert.equal(state.statuses[0].watchStatus, 'WATCHED', 'watch status untouched');
});

test('another user\'s completion is neither read nor changed', async (t) => {
  const { put, state } = setup(t, {
    records: [{ kind: 'SCENE', userId: '2', contentId: 25 }],
    statuses: [{ userId: '2', contentId: 25, watchStatus: 'WATCHED', completedAt: '2026-10-20T00:00:00.000Z' }],
  });
  assert.equal((await put({ completed: true }, '25', '1')).statusCode, 409, 'user 1 has no record of this content');
  assert.equal((await put({ completed: false }, '25', '1')).statusCode, 200);
  assert.equal(state.statuses[0].completedAt, '2026-10-20T00:00:00.000Z');
});

test('the first overall review fills completedAt in the same transaction; the route is personal', () => {
  const fs = require('node:fs');
  const record = fs.readFileSync(controllerPath, 'utf8');
  assert.match(record, /await insertOverallReviewEmotions\(connection, result\.insertId, emotionIds\);\s+\/\/[^\n]*\n\s+await markArchiveCompleted\(connection, userId, contentId\);\s+await connection\.commit\(\);/);
  const routes = fs.readFileSync(require.resolve('../routes/contentRoutes'), 'utf8');
  assert.match(routes, /router\.put\('\/contents\/:contentId\/archive-status', \.\.\.personal, recordController\.updateArchiveStatus\);/);
});
