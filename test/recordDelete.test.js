const assert = require('node:assert/strict');
const test = require('node:test');

// Record deletion: transaction, archive-state recalculation and post-commit image cleanup.
// The DB is a stateful SQL-contract fake with BEGIN/COMMIT/ROLLBACK snapshots; S3 and the
// logger are replaced. No real MySQL, S3 or log file is used.
const controllerPath = require.resolve('../controllers/recordController');
const dbPath = require.resolve('../config/db');
const s3Path = require.resolve('../services/s3Service');
const loggerPath = require.resolve('../utils/logger');

const S3_KEY = 'scene-images/123e4567-e89b-12d3-a456-426614174000.jpg';
const OTHER_KEY = 'scene-images/223e4567-e89b-12d3-a456-426614174000.png';
const TABLES = { overall_review: 'overall_review_id', scene_record: 'scene_record_id', episode_record: 'episode_record_id' };

const row = (table, id, extra = {}) => ({ table, id, userId: '1', contentId: 25, imageUrl: null, deleted: false, ...extra });

// statuses: user_content_status rows [{ userId, contentId, completedAt }] (archive completion).
const setup = (t, { rows = [], statuses = [], failOn = null, deleteImage = async () => {} } = {}) => {
  const state = { rows: rows.map((r) => ({ ...r })), statuses: statuses.map((r) => ({ ...r })) };
  const events = [];
  let snapshot = null;

  const tableOf = (sql) => Object.keys(TABLES).find((name) => new RegExp(`(?:FROM|UPDATE) ${name}\\b`).test(sql));
  const active = (r, uid, cid) => !r.deleted && r.userId === uid && (cid === undefined || r.contentId === cid);
  const run = async (sql, params = []) => {
    events.push(sql.trim().split(/\s+/).slice(0, 3).join(' '));
    if (failOn && failOn.test(sql)) throw Object.assign(new Error('synthetic DB failure'), { code: 'ER_LOCK_DEADLOCK' });

    if (/AS overallReviewCount/.test(sql)) {
      const [uid, cid] = params;
      const count = (name) => state.rows.filter((r) => r.table === name && active(r, uid, cid)).length;
      const completedAt = state.statuses.find((r) => r.userId === uid && r.contentId === cid)?.completedAt ?? null;
      return [[{ overallReviewCount: count('overall_review'), sceneRecordCount: count('scene_record'), episodeRecordCount: count('episode_record'), completedAt }]];
    }
    // clearReviewCompletion: no active overall review left and completed_at within 5 s after the
    // creation of one of the caller's overall reviews of that content (deleted ones included).
    if (/UPDATE user_content_status ucs/.test(sql)) {
      assert.match(sql, /SET ucs\.completed_at = NULL, ucs\.last_recorded_at = ucs\.last_recorded_at/);
      assert.match(sql, /BETWEEN r\.created_at AND r\.created_at \+ INTERVAL 5 SECOND/);
      assert.doesNotMatch(sql, /watch_status|is_favorite/, 'watch status and favorite are kept');
      const [uid, cid] = params;
      const reviews = state.rows.filter((r) => r.table === 'overall_review' && r.userId === uid && r.contentId === cid);
      const hit = state.statuses.filter((st) => st.userId === uid && st.contentId === cid && st.completedAt
        && !reviews.some((r) => !r.deleted)
        && reviews.some((r) => r.createdAt && Date.parse(st.completedAt) >= Date.parse(r.createdAt) && Date.parse(st.completedAt) <= Date.parse(r.createdAt) + 5000));
      for (const st of hit) st.completedAt = null;
      return [{ affectedRows: hit.length }];
    }
    if (/UPDATE user_content_status\s+SET completed_at = NULL/.test(sql)) {
      const [uid, cid] = params;
      const hit = state.statuses.filter((r) => r.userId === uid && r.contentId === cid && r.completedAt);
      for (const r of hit) r.completedAt = null;
      return [{ affectedRows: hit.length }];
    }
    if (/WHERE image_url = \?/.test(sql)) {
      return [state.rows.filter((r) => r.table === 'scene_record' && !r.deleted && r.imageUrl === params[0]).map((r) => ({ scene_record_id: r.id }))];
    }
    const table = tableOf(sql);
    assert.ok(table, `unexpected SQL: ${sql}`);
    assert.match(sql, /user_id = \?/, 'every statement is scoped to the caller');
    const byContent = /WHERE user_id = \?\s+AND content_id = \?/.test(sql);
    const matches = (r) => r.table === table && (byContent
      ? active(r, params[0], params[1])
      : r.id === params[0] && active(r, params[1]));

    if (/FOR UPDATE/.test(sql)) {
      return [state.rows.filter(matches).map((r) => ({ id: r.id, contentId: r.contentId, imageUrl: r.imageUrl }))];
    }
    if (/^\s*UPDATE/.test(sql)) {
      assert.match(sql, /SET deleted_at = CURRENT_TIMESTAMP/, 'soft delete only');
      const hit = state.rows.filter(matches);
      for (const r of hit) r.deleted = true;
      return [{ affectedRows: hit.length }];
    }
    throw new Error(`unexpected SQL: ${sql}`);
  };

  const connection = {
    execute: run,
    query: run,
    beginTransaction: async () => { events.push('BEGIN'); snapshot = { rows: state.rows.map((r) => ({ ...r })), statuses: state.statuses.map((r) => ({ ...r })) }; },
    commit: async () => { events.push('COMMIT'); snapshot = null; },
    rollback: async () => { events.push('ROLLBACK'); if (snapshot) Object.assign(state, snapshot); snapshot = null; },
    release: () => events.push('RELEASE'),
  };
  const warnings = [];
  const deletedKeys = [];

  for (const path of [controllerPath, dbPath, s3Path, loggerPath]) delete require.cache[path];
  require.cache[dbPath] = { exports: { execute: run, query: run, getConnection: async () => connection } };
  require.cache[s3Path] = {
    exports: {
      isSceneImageKey: (key) => typeof key === 'string' && /^scene-images\/[0-9a-f-]{36}\.(jpg|png|webp)$/.test(key),
      deleteImage: async (key) => { events.push(`S3_DELETE ${key}`); deletedKeys.push(key); return deleteImage(key); },
    },
  };
  require.cache[loggerPath] = {
    exports: { logWarning: (event, details) => warnings.push({ event, ...details }), logException: () => true, requestLogger: (req, res, next) => next() },
  };
  t.after(() => { for (const path of [controllerPath, dbPath, s3Path, loggerPath]) delete require.cache[path]; });

  const controller = require('../controllers/recordController');
  const call = async (handler, params, userId = '1') => {
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
    await controller[handler]({ params, body: {}, query: {}, user: userId === null ? undefined : { id: userId } }, res);
    return res;
  };
  return { state, events, warnings, deletedKeys, call };
};

const isDeleted = (state, table, id) => state.rows.find((r) => r.table === table && r.id === id).deleted;

test('normal delete: soft-deletes in a transaction and returns the recomputed archive state', async (t) => {
  const { state, events, call } = setup(t, { rows: [row('episode_record', 5), row('episode_record', 6)] });
  const res = await call('deleteEpisodeRecord', { episodeRecordId: '5' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    success: true, episodeRecordId: 5, contentId: 25,
    archive: { inArchive: true, archiveStatus: 'IN_PROGRESS', completedAt: null, overallReviewCount: 0, sceneRecordCount: 0, episodeRecordCount: 1 },
  });
  assert.equal(isDeleted(state, 'episode_record', 5), true);
  assert.equal(isDeleted(state, 'episode_record', 6), false);
  assert.deepEqual(events.filter((e) => /^(BEGIN|COMMIT|ROLLBACK)$/.test(e)), ['BEGIN', 'COMMIT']);
});

test('another user\'s record and a missing record are the same 404, nothing changes', async (t) => {
  const { state, call } = setup(t, { rows: [row('scene_record', 7, { userId: '2', imageUrl: S3_KEY })] });
  const foreign = await call('deleteSceneRecord', { sceneRecordId: '7' });
  const missing = await call('deleteSceneRecord', { sceneRecordId: '999' });
  assert.equal(foreign.statusCode, 404);
  assert.deepEqual(foreign.body, { success: false, code: 'NOT_FOUND', message: 'Scene record was not found.' });
  assert.deepEqual(missing.body, foreign.body);
  assert.equal(isDeleted(state, 'scene_record', 7), false);
});

test('invalid id is 400 and an unauthenticated call is 401', async (t) => {
  const { call } = setup(t);
  assert.equal((await call('deleteOverallReview', { overallReviewId: 'abc' })).statusCode, 400);
  assert.equal((await call('deleteContentRecords', { contentId: '0' })).statusCode, 400);
  assert.equal((await call('deleteOverallReview', { overallReviewId: '1' }, null)).statusCode, 401);
});

test('deleting the only overall review moves COMPLETED to IN_PROGRESS; one of two keeps COMPLETED', async (t) => {
  const { call } = setup(t, { rows: [row('overall_review', 1), row('overall_review', 2), row('scene_record', 3)] });
  const first = await call('deleteOverallReview', { overallReviewId: '1' });
  assert.equal(first.body.archive.archiveStatus, 'COMPLETED');
  const second = await call('deleteOverallReview', { overallReviewId: '2' });
  assert.deepEqual(second.body.archive, { inArchive: true, archiveStatus: 'IN_PROGRESS', completedAt: null, overallReviewCount: 0, sceneRecordCount: 1, episodeRecordCount: 0 });
});

test('deleting the last record removes the content from the archive list', async (t) => {
  const { call } = setup(t, { rows: [row('scene_record', 3), row('episode_record', 4, { contentId: 99 })] });
  const res = await call('deleteSceneRecord', { sceneRecordId: '3' });
  assert.deepEqual(res.body.archive, { inArchive: false, archiveStatus: null, completedAt: null, overallReviewCount: 0, sceneRecordCount: 0, episodeRecordCount: 0 });
});

test('content-wide delete removes every record kind of the caller in one transaction', async (t) => {
  const { state, events, deletedKeys, call } = setup(t, {
    rows: [
      row('overall_review', 1), row('scene_record', 2, { imageUrl: S3_KEY }), row('scene_record', 3, { imageUrl: 'content://media/external/images/1' }),
      row('episode_record', 4), row('episode_record', 5),
      row('scene_record', 6, { userId: '2' }), row('episode_record', 7, { contentId: 99 }),
    ],
  });
  const res = await call('deleteContentRecords', { contentId: '25' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    success: true, contentId: 25,
    deletedCounts: { overallReviewCount: 1, sceneRecordCount: 2, episodeRecordCount: 2 },
    archive: { inArchive: false, archiveStatus: null, completedAt: null, overallReviewCount: 0, sceneRecordCount: 0, episodeRecordCount: 0 },
  });
  for (const [table, id] of [['overall_review', 1], ['scene_record', 2], ['scene_record', 3], ['episode_record', 4], ['episode_record', 5]]) {
    assert.equal(isDeleted(state, table, id), true, `${table} ${id}`);
  }
  assert.equal(isDeleted(state, 'scene_record', 6), false, 'other user kept');
  assert.equal(isDeleted(state, 'episode_record', 7), false, 'other content kept');
  assert.deepEqual(events.filter((e) => /^(BEGIN|COMMIT|ROLLBACK)$/.test(e)), ['BEGIN', 'COMMIT']);
  assert.deepEqual(deletedKeys, [S3_KEY], 'device URI is not an S3 object');
  assert.ok(events.indexOf(`S3_DELETE ${S3_KEY}`) > events.indexOf('COMMIT'), 'file is deleted after the commit');

  const again = await call('deleteContentRecords', { contentId: '25' });
  assert.equal(again.statusCode, 404);
  assert.equal(again.body.code, 'NOT_FOUND');
});

test('a failure in the middle rolls back every record and deletes no file', async (t) => {
  const { state, events, deletedKeys, call } = setup(t, {
    rows: [row('overall_review', 1), row('scene_record', 2, { imageUrl: S3_KEY }), row('episode_record', 3)],
    failOn: /UPDATE episode_record/,
  });
  const res = await call('deleteContentRecords', { contentId: '25' });
  assert.equal(res.statusCode, 500);
  assert.equal(res.body.code, 'DATABASE_ERROR');
  assert.ok(events.includes('ROLLBACK'));
  assert.ok(!events.includes('COMMIT'));
  assert.ok(state.rows.every((r) => !r.deleted), 'overall_review and scene_record updates were rolled back');
  assert.deepEqual(deletedKeys, []);
});

test('single delete DB failure rolls back and deletes no file', async (t) => {
  const { state, deletedKeys, call } = setup(t, { rows: [row('scene_record', 2, { imageUrl: S3_KEY })], failOn: /AS overallReviewCount/ });
  const res = await call('deleteSceneRecord', { sceneRecordId: '2' });
  assert.equal(res.statusCode, 500);
  assert.equal(isDeleted(state, 'scene_record', 2), false);
  assert.deepEqual(deletedKeys, []);
});

test('scene image: S3 key is deleted after commit; a failure still returns 200 with a warning log', async (t) => {
  const { state, events, warnings, call } = setup(t, {
    rows: [row('scene_record', 2, { imageUrl: S3_KEY })],
    deleteImage: async () => { throw Object.assign(new Error('AccessDenied'), { name: 'AccessDenied' }); },
  });
  const res = await call('deleteSceneRecord', { sceneRecordId: '2' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.equal(isDeleted(state, 'scene_record', 2), true);
  assert.ok(events.indexOf(`S3_DELETE ${S3_KEY}`) > events.indexOf('COMMIT'));
  assert.deepEqual(warnings, [{ event: 'scene_image_delete_failed', imageKey: S3_KEY, code: 'UNCLASSIFIED_ERROR', reason: 'AccessDenied' }]);
});

test('scene image still used by another active record, or not an S3 key, is not deleted', async (t) => {
  const { deletedKeys, warnings, call } = setup(t, {
    rows: [
      row('scene_record', 2, { imageUrl: OTHER_KEY }), row('scene_record', 3, { imageUrl: OTHER_KEY, contentId: 30 }),
      row('scene_record', 4, { imageUrl: 'https://example.com/a.jpg' }), row('scene_record', 5),
    ],
  });
  for (const id of ['2', '4', '5']) assert.equal((await call('deleteSceneRecord', { sceneRecordId: id })).statusCode, 200);
  assert.deepEqual(deletedKeys, []);
  assert.deepEqual(warnings, []);
});

test('completion without an overall review survives deleting every overall review; leaving the archive clears it', async (t) => {
  const { call, state } = setup(t, {
    // Swiped to completed on 10-20, overall review written on 10-25.
    rows: [row('overall_review', 1, { createdAt: '2026-10-25T00:00:00.000Z' }), row('scene_record', 3)],
    statuses: [{ userId: '1', contentId: 25, completedAt: '2026-10-20T00:00:00.000Z' }],
  });
  const review = await call('deleteOverallReview', { overallReviewId: '1' });
  assert.deepEqual(review.body.archive, { inArchive: true, archiveStatus: 'COMPLETED', completedAt: '2026-10-20T00:00:00.000Z', overallReviewCount: 0, sceneRecordCount: 1, episodeRecordCount: 0 });
  assert.equal(state.statuses[0].completedAt, '2026-10-20T00:00:00.000Z');

  const last = await call('deleteSceneRecord', { sceneRecordId: '3' });
  assert.equal(last.body.archive.inArchive, false);
  assert.equal(state.statuses[0].completedAt, null, 'no record left: recording again starts IN_PROGRESS');
});

test('content-wide delete clears the completion of that content only', async (t) => {
  const { call, state } = setup(t, {
    rows: [row('scene_record', 3), row('scene_record', 4, { contentId: 99 })],
    statuses: [{ userId: '1', contentId: 25, completedAt: '2026-10-20T00:00:00.000Z' }, { userId: '1', contentId: 99, completedAt: '2026-10-21T00:00:00.000Z' }],
  });
  assert.equal((await call('deleteContentRecords', { contentId: '25' })).statusCode, 200);
  assert.deepEqual(state.statuses.map((r) => r.completedAt), [null, '2026-10-21T00:00:00.000Z']);
});

// 2026-11-21: a completion that came from an overall review goes with the last overall review.
const REVIEWED_AT = '2026-11-20T10:00:00.000Z';
const reviewCompleted = (completedAt = '2026-11-20T10:00:01.000Z') => [{ userId: '1', contentId: 25, watchStatus: 'WATCHING', completedAt }];

test('drama: episode records + overall review, delete the review -> IN_PROGRESS and completedAt cleared', async (t) => {
  const { call, state } = setup(t, {
    rows: [row('overall_review', 1, { createdAt: REVIEWED_AT }), row('episode_record', 2), row('episode_record', 3)],
    statuses: reviewCompleted(),
  });
  const res = await call('deleteOverallReview', { overallReviewId: '1' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.archive, { inArchive: true, archiveStatus: 'IN_PROGRESS', completedAt: null, overallReviewCount: 0, sceneRecordCount: 0, episodeRecordCount: 2 });
  assert.equal(state.statuses[0].completedAt, null);
  assert.equal(state.statuses[0].watchStatus, 'WATCHING', 'watch status untouched');
});

test('movie: scene record + overall review, delete the review -> IN_PROGRESS (same rule)', async (t) => {
  const { call } = setup(t, {
    rows: [row('overall_review', 1, { createdAt: REVIEWED_AT }), row('scene_record', 2)],
    statuses: reviewCompleted('2026-11-20T10:00:00.000Z'),
  });
  const res = await call('deleteOverallReview', { overallReviewId: '1' });
  assert.equal(res.body.archive.archiveStatus, 'IN_PROGRESS');
  assert.equal(res.body.archive.completedAt, null);
});

test('one of two overall reviews deleted keeps COMPLETED and completedAt; the last one clears it', async (t) => {
  const { call, state } = setup(t, {
    rows: [row('overall_review', 1, { createdAt: REVIEWED_AT }), row('overall_review', 4, { createdAt: '2026-11-21T09:00:00.000Z' }), row('episode_record', 2)],
    statuses: reviewCompleted(),
  });
  // The first review (the one that set completed_at) goes first; the later one keeps it completed.
  const first = await call('deleteOverallReview', { overallReviewId: '1' });
  assert.equal(first.body.archive.archiveStatus, 'COMPLETED');
  assert.equal(state.statuses[0].completedAt, '2026-11-20T10:00:01.000Z');
  // The last one goes: the earlier, already deleted review still explains the completion.
  const last = await call('deleteOverallReview', { overallReviewId: '4' });
  assert.equal(last.body.archive.archiveStatus, 'IN_PROGRESS');
  assert.equal(state.statuses[0].completedAt, null);
});

test('swiped to completed before the review (older than every review) stays COMPLETED; more than 5 s also stays', async (t) => {
  for (const completedAt of ['2026-11-19T00:00:00.000Z', '2026-11-20T09:59:59.000Z', '2026-11-20T10:00:06.000Z']) {
    const { call, state } = setup(t, {
      rows: [row('overall_review', 1, { createdAt: REVIEWED_AT }), row('episode_record', 2)],
      statuses: reviewCompleted(completedAt),
    });
    const res = await call('deleteOverallReview', { overallReviewId: '1' });
    assert.equal(res.body.archive.archiveStatus, 'COMPLETED', completedAt);
    assert.equal(state.statuses[0].completedAt, completedAt);
  }
});

test('review-caused completion and no other record: leaves the archive as before', async (t) => {
  const { call, state } = setup(t, { rows: [row('overall_review', 1, { createdAt: REVIEWED_AT })], statuses: reviewCompleted() });
  const res = await call('deleteOverallReview', { overallReviewId: '1' });
  assert.deepEqual(res.body.archive, { inArchive: false, archiveStatus: null, completedAt: null, overallReviewCount: 0, sceneRecordCount: 0, episodeRecordCount: 0 });
  assert.equal(state.statuses[0].completedAt, null);
});

test('deleting a scene or episode record never runs the review-completion rule', async (t) => {
  const { call, state, events } = setup(t, {
    rows: [row('overall_review', 1, { createdAt: REVIEWED_AT, deleted: true }), row('episode_record', 2), row('scene_record', 3)],
    statuses: reviewCompleted(),
  });
  await call('deleteEpisodeRecord', { episodeRecordId: '2' });
  await call('deleteSceneRecord', { sceneRecordId: '3' });
  assert.ok(!events.some((e) => e === 'UPDATE user_content_status ucs'));
  assert.equal(state.statuses[0].completedAt, null, 'cleared only because no record is left');
});
