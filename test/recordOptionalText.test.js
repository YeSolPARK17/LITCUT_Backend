// App PR #36: emotion required, text optional for overall reviews and episode records.
const assert = require('node:assert/strict');
const test = require('node:test');

const controllerPath = require.resolve('../controllers/recordController');
const dbPath = require.resolve('../config/db');

function load({ owned = { review_text: '기존', emotion_count: 1 } } = {}) {
  const calls = [];
  const connection = {
    beginTransaction: async () => {},
    execute: async (sql, params = []) => {
      calls.push({ sql, params });
      if (sql.includes('FOR UPDATE')) return [[owned]];
      if (sql.includes('FROM emotion')) return [params.map((id) => ({ emotion_id: id }))];
      if (sql.includes('archive') || sql.includes('user_content_status')) return [{ affectedRows: 1 }];
      return [{ insertId: 10, affectedRows: 1 }];
    },
    query: async (sql, params = []) => { calls.push({ sql: String(sql?.sql ?? sql), params }); return [{ affectedRows: 1 }]; },
    commit: async () => {}, rollback: async () => {}, release: () => {},
  };
  delete require.cache[controllerPath];
  delete require.cache[dbPath];
  require.cache[dbPath] = { exports: { getConnection: async () => connection, execute: connection.execute, query: async () => [[]] } };
  return { controller: require('../controllers/recordController'), calls };
}
const res = () => ({ statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
const call = async (fn, req, options) => {
  const { controller, calls } = load(options);
  const r = res();
  await controller[fn]({ user: { id: '7' }, params: {}, ...req }, r);
  return { r, calls };
};
const insertParams = (calls, table) => calls.find((c) => c.sql.includes(`INSERT INTO ${table}`) && !c.sql.includes('emotion')).params;

test('overall review: emotion-only create stores empty text, not NULL', async () => {
  for (const body of [{ reviewText: '', emotionIds: [1] }, { emotionIds: [1] }, { reviewText: null, emotionIds: [1] }]) {
    const { r, calls } = await call('createOverallReview', { params: { contentId: '1' }, body });
    assert.equal(r.statusCode, 201, JSON.stringify(body));
    assert.deepEqual(insertParams(calls, 'overall_review').slice(1), [1, '']);
  }
});

test('create needs text or an emotion; non-string text is rejected', async () => {
  for (const fn of ['createOverallReview', 'createEpisodeRecord']) {
    const base = fn === 'createEpisodeRecord' ? { episodeNumber: 1 } : {};
    let { r } = await call(fn, { params: { contentId: '1' }, body: { ...base, reviewText: '  ', emotionIds: [] } });
    assert.equal(r.statusCode, 400);
    assert.match(JSON.stringify(r.body), /reviewText or emotionIds is required/);
    ({ r } = await call(fn, { params: { contentId: '1' }, body: { ...base, reviewText: 3, emotionIds: [1] } }));
    assert.equal(r.statusCode, 400); assert.match(JSON.stringify(r.body), /reviewText must be a string/);
    ({ r } = await call(fn, { params: { contentId: '1' }, body: { ...base, reviewText: '좋았어요' } }));
    assert.equal(r.statusCode, 201, `${fn} text-only still works`);
  }
});

test('episode record: emotion-only create, invalid emotionIds rejected', async () => {
  let { r, calls } = await call('createEpisodeRecord', { params: { contentId: '1' }, body: { episodeNumber: 2, reviewText: '', emotionIds: [5] } });
  assert.equal(r.statusCode, 201);
  assert.equal(insertParams(calls, 'episode_record').at(-1), '');
  assert.ok(calls.some((c) => c.sql.includes('INSERT INTO episode_record_emotion')));
  ({ r } = await call('createEpisodeRecord', { params: { contentId: '1' }, body: { episodeNumber: 2, emotionIds: ['x'] } }));
  assert.equal(r.statusCode, 400);
});

test('overall review update: empty text allowed while an emotion remains; omitted text is kept', async () => {
  let { r, calls } = await call('updateOverallReview', { params: { overallReviewId: '3' }, body: { reviewText: '', emotionIds: [2] } });
  assert.equal(r.statusCode, 200);
  assert.deepEqual(calls.find((c) => c.sql.includes('UPDATE overall_review')).params, ['', 3, '7']);
  ({ r, calls } = await call('updateOverallReview', { params: { overallReviewId: '3' }, body: { emotionIds: [2] } }));
  assert.equal(r.statusCode, 200);
  const update = calls.find((c) => c.sql.includes('UPDATE overall_review'));
  assert.doesNotMatch(update.sql, /review_text = \?/); assert.deepEqual(update.params, [3, '7']);
  ({ r } = await call('updateOverallReview', { params: { overallReviewId: '3' }, body: {} }));
  assert.equal(r.statusCode, 400);
});

test('update that would leave no text and no emotion is rejected', async () => {
  let { r } = await call('updateOverallReview', { params: { overallReviewId: '3' }, body: { reviewText: '', emotionIds: [] } });
  assert.equal(r.statusCode, 400);
  ({ r } = await call('updateOverallReview', { params: { overallReviewId: '3' }, body: { reviewText: '' } }, { owned: { review_text: '기존', emotion_count: 0 } }));
  assert.equal(r.statusCode, 400);
  ({ r } = await call('updateEpisodeRecord', { params: { episodeRecordId: '8' }, body: { reviewText: '' } }, { owned: { review_text: 'x', emotion_count: 0 } }));
  assert.equal(r.statusCode, 400);
  ({ r } = await call('updateEpisodeRecord', { params: { episodeRecordId: '8' }, body: { reviewText: '' } }, { owned: { review_text: 'x', emotion_count: 1 } }));
  assert.equal(r.statusCode, 200);
});
