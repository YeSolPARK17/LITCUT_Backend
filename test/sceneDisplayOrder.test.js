const assert = require('node:assert/strict');
const test = require('node:test');

// Scene record manual order (scene_record.display_order, drag-to-reorder). Stateful scene_record fake.
const controllerPath = require.resolve('../controllers/recordController');
const dbPath = require.resolve('../config/db');
const s3Path = require.resolve('../services/s3Service');

const setup = (t, rows = []) => {
  const scenes = rows.map((row) => ({ deleted: false, userId: '1', order: null, touched: false, ...row }));
  const sql = [];
  const execute = async (text, params = []) => {
    sql.push(text);
    if (/INSERT INTO scene_record/.test(text)) {
      // Mirrors LEAST(MAX(display_order) + 1, INT max) over the user's active rows of the content.
      const [userId, contentId, , title] = params;
      const [maxUserId, maxContentId] = params.slice(-2);
      const orders = scenes
        .filter((s) => s.userId === maxUserId && s.contentId === maxContentId && !s.deleted && s.order !== null)
        .map((s) => s.order);
      const order = orders.length ? Math.min(Math.max(...orders) + 1, 2147483647) : null;
      const id = 100 + scenes.length;
      scenes.push({ id, userId, contentId, title, order, deleted: false });
      return [{ insertId: id }];
    }
    if (/UPDATE scene_record\s+SET/.test(text)) {
      const columns = [...text.match(/SET([\s\S]*?)WHERE/)[1].matchAll(/(\w+) = \?/g)].map((m) => m[1]);
      const [id, userId] = params.slice(-2);
      const row = scenes.find((s) => s.id === id && s.userId === userId && !s.deleted);
      if (row) {
        columns.forEach((column, i) => {
          const key = { display_order: 'order', scene_title: 'title' }[column];
          if (key) row[key] = params[i];
        });
        row.touched = /updated_at = CURRENT_TIMESTAMP/.test(text);
      }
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

const patch = (call, body, id = '7') => call('updateSceneRecord', { sceneRecordId: id }, body);
const updateSql = (sql) => sql.filter((s) => /UPDATE scene_record/.test(s));

test('PATCH with only displayOrder saves the position and keeps updated_at', async (t) => {
  const { scenes, sql, call } = setup(t, [{ id: 7, title: '명장면' }]);
  const res = await patch(call, { displayOrder: 0 });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { success: true, sceneRecordId: 7 });
  assert.equal(scenes[0].order, 0);
  assert.equal(scenes[0].touched, false);
  // updated_at is ON UPDATE CURRENT_TIMESTAMP: it must be assigned to itself, not just left out.
  assert.match(updateSql(sql)[0], /updated_at = updated_at/);
});

test('PATCH with displayOrder and a content field bumps updated_at as before', async (t) => {
  const { scenes, sql, call } = setup(t, [{ id: 7, title: '명장면' }]);
  assert.equal((await patch(call, { sceneTitle: '새 제목', displayOrder: 3 })).statusCode, 200);
  assert.deepEqual([scenes[0].title, scenes[0].order, scenes[0].touched], ['새 제목', 3, true]);
  assert.match(updateSql(sql)[0], /updated_at = CURRENT_TIMESTAMP/);
});

test('displayOrder null or empty string clears it; numeric strings are accepted', async (t) => {
  const { scenes, call } = setup(t, [{ id: 7, order: 2 }]);
  assert.equal((await patch(call, { displayOrder: null })).statusCode, 200);
  assert.equal(scenes[0].order, null);
  assert.equal((await patch(call, { displayOrder: '5' })).statusCode, 200);
  assert.equal(scenes[0].order, 5);
  assert.equal((await patch(call, { displayOrder: '' })).statusCode, 200);
  assert.equal(scenes[0].order, null);
});

test('displayOrder must be an integer >= 0 within INT; rejected requests write nothing', async (t) => {
  const { scenes, sql, call } = setup(t, [{ id: 7, order: 1 }]);
  for (const displayOrder of [-1, 1.5, 'abc', true, 2147483648, [1]]) {
    const res = await patch(call, { displayOrder });
    assert.equal(res.statusCode, 400, JSON.stringify(displayOrder));
    assert.deepEqual(res.body, {
      success: false, code: 'INVALID_REQUEST', message: 'displayOrder must be an integer greater than or equal to 0, or null.',
    });
  }
  assert.equal(scenes[0].order, 1);
  assert.equal(updateSql(sql).length, 0);
  assert.equal((await patch(call, { displayOrder: 2147483647 })).statusCode, 200, 'INT max is allowed');
});

test('PATCH displayOrder on a missing or foreign record is 404', async (t) => {
  const { scenes, call } = setup(t, [{ id: 7, userId: '2', order: null }]);
  assert.equal((await patch(call, { displayOrder: 0 })).statusCode, 404);
  assert.equal((await patch(call, { displayOrder: 0 }, '999')).statusCode, 404);
  assert.equal(scenes[0].order, null);
});

const create = (call, contentId = 25) => call('createSceneRecord', { contentId: String(contentId) }, { sceneTitle: '새 명장면', sceneTime: 60 });

test('new scene: displayOrder stays null until the user has ordered that content', async (t) => {
  const { scenes, call } = setup(t, [
    { id: 7, contentId: 25, order: null },
    { id: 8, contentId: 30, order: 4 },
    { id: 9, contentId: 25, order: 9, userId: '2' },
  ]);
  const res = await create(call);
  assert.equal(res.statusCode, 201);
  assert.equal(scenes.find((s) => s.id === res.body.sceneRecordId).order, null, 'other contents and other users do not count');
});

test('new scene goes last (MAX + 1) once the content has an order; deleted rows do not count', async (t) => {
  const { scenes, sql, call } = setup(t, [
    { id: 7, contentId: 25, order: 0 },
    { id: 8, contentId: 25, order: 2 },
    { id: 9, contentId: 25, order: null },
    { id: 10, contentId: 25, order: 8, deleted: true },
  ]);
  const first = await create(call);
  assert.equal(scenes.find((s) => s.id === first.body.sceneRecordId).order, 3);
  const second = await create(call);
  assert.equal(scenes.find((s) => s.id === second.body.sceneRecordId).order, 4, 'the next one follows the previous new one');

  const insert = sql.find((s) => /INSERT INTO scene_record/.test(s));
  assert.match(insert, /LEAST\(current_order\.max_order \+ 1, 2147483647\)/);
  assert.match(insert, /SELECT MAX\(display_order\) AS max_order\s+FROM scene_record\s+WHERE user_id = \?\s+AND content_id = \?\s+AND deleted_at IS NULL/);
});

test('new scene after an order at INT max stays at INT max instead of overflowing', async (t) => {
  const { scenes, call } = setup(t, [{ id: 7, contentId: 25, order: 2147483647 }]);
  const res = await create(call);
  assert.equal(scenes.find((s) => s.id === res.body.sceneRecordId).order, 2147483647);
});

test('scene list and content records sort by displayOrder (nulls last, then newest); list, records and detail return it', () => {
  const fs = require('node:fs');
  const record = fs.readFileSync(require.resolve('../controllers/recordController'), 'utf8');
  assert.match(record, /const SCENE_RECORD_ORDER = 'ORDER BY display_order IS NULL, display_order ASC, created_at DESC, scene_record_id DESC'/);
  assert.equal((record.match(/\$\{SCENE_RECORD_ORDER\}/g) || []).length, 2, 'scene list and content records');
  assert.equal((record.match(/display_order AS displayOrder/g) || []).length, 3, 'scene list, content records, single record');
});
