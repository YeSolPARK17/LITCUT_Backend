const assert = require('node:assert/strict');
const test = require('node:test');

// Scene record start/end time (scene_time, scene_end_time). Stateful scene_record fake.
const controllerPath = require.resolve('../controllers/recordController');
const dbPath = require.resolve('../config/db');
const s3Path = require.resolve('../services/s3Service');

const setup = (t, rows = []) => {
  const scenes = rows.map((row) => ({ deleted: false, userId: '1', ...row }));
  const sql = [];
  const execute = async (text, params = []) => {
    sql.push(text);
    if (/INSERT INTO scene_record/.test(text)) {
      const [userId, contentId, episodeNumber, title, start, end] = params;
      const id = 100 + scenes.length;
      scenes.push({ id, userId, contentId, episodeNumber, title, start, end, deleted: false });
      return [{ insertId: id }];
    }
    if (/^SELECT scene_time, scene_end_time FROM scene_record/.test(text)) {
      const [id, userId] = params;
      const row = scenes.find((s) => s.id === id && s.userId === userId && !s.deleted);
      return [row ? [{ scene_time: row.start, scene_end_time: row.end }] : []];
    }
    if (/UPDATE scene_record\s+SET/.test(text)) {
      const columns = [...text.match(/SET([\s\S]*?)WHERE/)[1].matchAll(/(\w+) = \?/g)].map((m) => m[1]);
      const [id, userId] = params.slice(-2);
      const row = scenes.find((s) => s.id === id && s.userId === userId && !s.deleted);
      if (row) columns.forEach((column, i) => {
        const key = { scene_time: 'start', scene_end_time: 'end', scene_title: 'title' }[column];
        if (key) row[key] = params[i];
      });
      return [{ affectedRows: row ? 1 : 0 }];
    }
    throw new Error(`unexpected SQL: ${text}`);
  };
  for (const path of [controllerPath, dbPath, s3Path]) delete require.cache[path];
  require.cache[dbPath] = { exports: { execute, query: execute } };
  require.cache[s3Path] = { exports: { isSceneImageKey: () => false, deleteImage: async () => {} } };
  t.after(() => { for (const path of [controllerPath, dbPath, s3Path]) delete require.cache[path]; });
  const controller = require('../controllers/recordController');
  const call = async (handler, params, body) => {
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(b) { this.body = b; return this; } };
    await controller[handler]({ params, body, query: {}, user: { id: '1' } }, res);
    return res;
  };
  return { scenes, sql, call };
};

const create = (call, body) => call('createSceneRecord', { contentId: '25' }, { sceneTitle: '명장면', sceneTime: 60, ...body });
const patch = (call, body, id = '7') => call('updateSceneRecord', { sceneRecordId: id }, body);

test('create stores the end time when given; omitted, null or empty is null', async (t) => {
  const { scenes, call } = setup(t);
  assert.equal((await create(call, { sceneEndTime: 95 })).statusCode, 201);
  assert.equal((await create(call, {})).statusCode, 201);
  assert.equal((await create(call, { sceneEndTime: null })).statusCode, 201);
  assert.equal((await create(call, { sceneEndTime: '' })).statusCode, 201);
  assert.equal((await create(call, { sceneEndTime: 60 })).statusCode, 201, 'end may equal start');
  assert.deepEqual(scenes.map((s) => [s.start, s.end]), [[60, 95], [60, null], [60, null], [60, null], [60, 60]]);
});

test('create rejects an end time before the start or not a number', async (t) => {
  const { scenes, call } = setup(t);
  for (const sceneEndTime of [59, 'abc']) {
    const res = await create(call, { sceneEndTime });
    assert.equal(res.statusCode, 400, String(sceneEndTime));
    assert.deepEqual(res.body, { success: false, code: 'INVALID_REQUEST', message: 'sceneEndTime must be a number greater than or equal to sceneTime.' });
  }
  assert.equal(scenes.length, 0);
});

test('PATCH without time fields keeps both times (never overwritten with null)', async (t) => {
  const { scenes, sql, call } = setup(t, [{ id: 7, start: 30, end: 90 }]);
  assert.equal((await patch(call, { sceneTitle: '제목만 수정' })).statusCode, 200);
  assert.deepEqual([scenes[0].title, scenes[0].start, scenes[0].end], ['제목만 수정', 30, 90]);
  assert.ok(!sql.some((s) => /scene_time = \?|scene_end_time = \?/.test(s)));
});

test('PATCH only the end time is checked against the stored start', async (t) => {
  const { scenes, call } = setup(t, [{ id: 7, start: 30, end: null }]);
  assert.equal((await patch(call, { sceneEndTime: 45 })).statusCode, 200);
  assert.equal(scenes[0].end, 45);
  assert.equal((await patch(call, { sceneEndTime: 10 })).statusCode, 400);
  assert.equal(scenes[0].end, 45, 'rejected update writes nothing');
  assert.equal((await patch(call, { sceneEndTime: null })).statusCode, 200);
  assert.equal(scenes[0].end, null, 'null clears the end time');
});

test('PATCH only the start time is checked against the stored end; both together are checked directly', async (t) => {
  const { scenes, call } = setup(t, [{ id: 7, start: 30, end: 90 }]);
  assert.equal((await patch(call, { sceneTime: 120 })).statusCode, 400);
  assert.deepEqual([scenes[0].start, scenes[0].end], [30, 90]);
  assert.equal((await patch(call, { sceneTime: 120, sceneEndTime: 150 })).statusCode, 200);
  assert.deepEqual([scenes[0].start, scenes[0].end], [120, 150]);
  assert.equal((await patch(call, { sceneTime: 100, sceneEndTime: 99 })).statusCode, 400);
  assert.equal((await patch(call, { sceneEndTime: 'x' })).statusCode, 400);
});

test('PATCH on a missing or foreign record is 404 even when only a time is sent', async (t) => {
  const { call } = setup(t, [{ id: 7, start: 30, end: 90, userId: '2' }]);
  assert.equal((await patch(call, { sceneEndTime: 100 })).statusCode, 404);
  assert.equal((await patch(call, { sceneEndTime: 100 }, '999')).statusCode, 404);
});

test('list, content records, detail and the personal detail preview return sceneEndTime', () => {
  const fs = require('node:fs');
  const record = fs.readFileSync(require.resolve('../controllers/recordController'), 'utf8');
  assert.equal((record.match(/scene_end_time AS sceneEndTime/g) || []).length, 3, 'scene list, content records, single record');
  const content = fs.readFileSync(require.resolve('../controllers/contentController'), 'utf8');
  assert.match(content, /sceneEndTime: sceneRecord\.scene_end_time \?\? null/);
});
