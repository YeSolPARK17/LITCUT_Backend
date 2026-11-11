const assert = require('node:assert/strict');
const test = require('node:test');

// In-memory connection only. This fixture never loads a real DB pool.
function fixture() {
  const dbPath = require.resolve('../config/db');
  const controllerPath = require.resolve('../controllers/recordController');
  const previousDb = require.cache[dbPath];
  const previousController = require.cache[controllerPath];
  const validEmotions = new Set([1, 2, 3, 4, 5, 6, 7, 8]);
  const calls = [];
  const state = { reviews: new Map(), emotions: new Map(), nextId: 10 };
  let snapshot;

  const run = async (sql, params = []) => {
    calls.push({ sql, params });
    if (/SELECT emotion_id FROM emotion/.test(sql)) {
      return [params.filter((id) => validEmotions.has(id)).map((emotion_id) => ({ emotion_id }))];
    }
    if (/INSERT INTO overall_review \(/.test(sql)) {
      const id = state.nextId++;
      state.reviews.set(id, { overallReviewId: id, userId: params[0], contentId: params[1], reviewText: params[2] });
      state.emotions.set(id, []);
      return [{ insertId: id, affectedRows: 1 }];
    }
    if (/SELECT overall_review_id, review_text,[\s\S]*FOR UPDATE/.test(sql)) {
      const [id, userId] = params;
      const row = state.reviews.get(id);
      return [row && row.userId === userId
        ? [{ overall_review_id: id, review_text: row.reviewText, emotion_count: state.emotions.get(id).length }] : []];
    }
    if (/UPDATE overall_review SET/.test(sql)) {
      // reviewText is optional on update (omitted = keep).
      const hasText = /review_text = \?/.test(sql);
      const [reviewText, id, userId] = hasText ? params : [undefined, ...params];
      const row = state.reviews.get(id);
      if (!row || row.userId !== userId) return [{ affectedRows: 0 }];
      if (hasText) row.reviewText = reviewText;
      return [{ affectedRows: 1 }];
    }
    if (/DELETE FROM overall_review_emotion/.test(sql)) {
      state.emotions.set(params[0], []);
      return [{ affectedRows: 1 }];
    }
    if (/INSERT INTO overall_review_emotion/.test(sql)) {
      for (const [id, emotionId] of params[0]) state.emotions.get(id).push(emotionId);
      return [{ affectedRows: params[0].length }];
    }
    if (/SELECT r\.overall_review_id AS overallReviewId/.test(sql)) {
      const [id, userId] = params;
      const row = state.reviews.get(id);
      if (!row || row.userId !== userId) return [[]];
      return [[{ ...row, emotionIds: (state.emotions.get(id) || []).join(',') || null }]];
    }
    if (/SELECT\s+overall_review_id AS overallReviewId/.test(sql)) {
      const [contentId, userId] = params;
      const rows = [...state.reviews.values()]
        .filter((row) => row.contentId === contentId && row.userId === userId)
        .map((row) => ({ ...row, emotionIds: (state.emotions.get(row.overallReviewId) || []).join(',') || null }));
      return [rows];
    }
    if (/COUNT\(\*\) AS totalElements/.test(sql)) return [[{ totalElements: state.reviews.size }]];
    // The first overall review sets the archive completion time (archive completion, 2026-10-26).
    if (/INSERT INTO user_content_status/.test(sql)) {
      state.completed = [...(state.completed || []), params];
      return [{ affectedRows: 1 }];
    }
    throw new Error(`Unexpected mock SQL: ${sql}`);
  };

  const connection = {
    beginTransaction: async () => { snapshot = structuredClone(state); calls.push({ sql: 'BEGIN' }); },
    execute: run,
    query: run,
    commit: async () => { snapshot = null; calls.push({ sql: 'COMMIT' }); },
    rollback: async () => {
      if (snapshot) {
        state.reviews = snapshot.reviews;
        state.emotions = snapshot.emotions;
        state.nextId = snapshot.nextId;
      }
      calls.push({ sql: 'ROLLBACK' });
    },
    release: () => calls.push({ sql: 'RELEASE' }),
  };
  const pool = { getConnection: async () => connection, query: run, execute: run };
  require.cache[dbPath] = { exports: pool };
  delete require.cache[controllerPath];
  const controller = require(controllerPath);
  if (previousDb) require.cache[dbPath] = previousDb; else delete require.cache[dbPath];
  if (previousController) require.cache[controllerPath] = previousController; else delete require.cache[controllerPath];

  const response = () => ({ statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });
  async function invoke(method, { body = {}, userId = '7', reviewId = '10' } = {}) {
    const res = response();
    const req = { user: { id: userId }, params: { contentId: '1', overallReviewId: reviewId }, query: { page: '0', size: '20' }, body };
    await controller[method](req, res);
    return res;
  }
  return { calls, state, invoke };
}

async function create(f, body = { reviewText: 'Great movie' }) {
  const response = await f.invoke('createOverallReview', { body });
  assert.equal(response.statusCode, 201);
  return String(response.body.overallReviewId);
}

test('overall review creation stores emotionIds and detail returns them', async () => {
  const f = fixture();
  const id = await create(f, { reviewText: 'Great movie', emotionIds: [1, 3] });
  const response = await f.invoke('getOverallReview', { reviewId: id });
  assert.deepEqual(response.body.record.emotionIds, [1, 3]);
  assert.deepEqual(f.state.emotions.get(Number(id)), [1, 3]);
  assert(f.calls.some(({ sql }) => /INSERT INTO overall_review_emotion/.test(sql)));
  assert(f.calls.some(({ sql }) => sql === 'COMMIT'));
});

test('overall review list returns emotionIds and legacy records as empty arrays', async () => {
  const f = fixture();
  const withEmotionId = await create(f, { reviewText: 'Tagged', emotionIds: [2] });
  const withoutEmotionId = await create(f);
  const response = await f.invoke('getOverallReviews');
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body.overallReviews.find((row) => row.overallReviewId === Number(withEmotionId)).emotionIds, [2]);
  assert.deepEqual(response.body.overallReviews.find((row) => row.overallReviewId === Number(withoutEmotionId)).emotionIds, []);
});

test('creation without emotionIds stores no emotions', async () => {
  const f = fixture();
  const id = await create(f);
  const response = await f.invoke('getOverallReview', { reviewId: id });
  assert.deepEqual(response.body.record.emotionIds, []);

  const empty = fixture();
  const emptyId = await create(empty, { reviewText: 'No emotions', emotionIds: [] });
  assert.deepEqual((await empty.invoke('getOverallReview', { reviewId: emptyId })).body.record.emotionIds, []);
});

test('overall review update replaces emotionIds; omission preserves and [] clears', async () => {
  const f = fixture();
  const id = await create(f, { reviewText: 'Before', emotionIds: [1, 3] });
  assert.equal((await f.invoke('updateOverallReview', { reviewId: id, body: { reviewText: 'Kept' } })).statusCode, 200);
  assert.deepEqual((await f.invoke('getOverallReview', { reviewId: id })).body.record.emotionIds, [1, 3]);
  assert.equal((await f.invoke('updateOverallReview', { reviewId: id, body: { reviewText: 'Replaced', emotionIds: [2] } })).statusCode, 200);
  assert.deepEqual((await f.invoke('getOverallReview', { reviewId: id })).body.record.emotionIds, [2]);
  assert.equal((await f.invoke('updateOverallReview', { reviewId: id, body: { reviewText: 'Cleared', emotionIds: [] } })).statusCode, 200);
  assert.deepEqual((await f.invoke('getOverallReview', { reviewId: id })).body.record.emotionIds, []);
});

test('malformed or unknown emotion IDs return 400 and do not create or alter records', async () => {
  for (const emotionIds of [[0], [-1], [1.5], ['1'], [1, 1], '1', [99]]) {
    const f = fixture();
    const response = await f.invoke('createOverallReview', { body: { reviewText: 'Invalid', emotionIds } });
    assert.equal(response.statusCode, 400, JSON.stringify(emotionIds));
    assert.equal(f.state.reviews.size, 0);
    if (emotionIds.length === 1 && emotionIds[0] === 99) {
      assert(f.calls.some(({ sql }) => sql === 'ROLLBACK'));
    }
  }
  const f = fixture();
  const id = await create(f, { reviewText: 'Before', emotionIds: [1] });
  const invalidUpdate = await f.invoke('updateOverallReview', { reviewId: id, body: { reviewText: 'After', emotionIds: [99] } });
  assert.equal(invalidUpdate.statusCode, 400);
  assert.equal((await f.invoke('getOverallReview', { reviewId: id })).body.record.reviewText, 'Before');
  assert.deepEqual((await f.invoke('getOverallReview', { reviewId: id })).body.record.emotionIds, [1]);
});

test('another user cannot read or update an overall review or its emotions', async () => {
  const f = fixture();
  const id = await create(f, { reviewText: 'Private', emotionIds: [1] });
  assert.equal((await f.invoke('getOverallReview', { reviewId: id, userId: '8' })).statusCode, 404);
  assert.equal((await f.invoke('updateOverallReview', { reviewId: id, userId: '8', body: { reviewText: 'Attack', emotionIds: [] } })).statusCode, 404);
  assert.deepEqual(f.state.emotions.get(Number(id)), [1]);
  assert(f.calls.some(({ sql, params }) => /overall_review_id = \? AND user_id = \?/.test(sql) && params[1] === '8'));
});

test('existing text-only create/update contract remains valid', async () => {
  const f = fixture();
  const id = await create(f);
  assert.equal((await f.invoke('updateOverallReview', { reviewId: id, body: { reviewText: 'Updated' } })).statusCode, 200);
  const response = await f.invoke('getOverallReview', { reviewId: id });
  assert.equal(response.body.record.reviewText, 'Updated');
  assert.deepEqual(response.body.record.emotionIds, []);
});
