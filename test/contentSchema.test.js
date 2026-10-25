const test = require('node:test');
const assert = require('node:assert/strict');
const { createContentSchema } = require('../repositories/contentSchema');

// Schema detection for GET /api/contents. MySQL 8 returns information_schema keys in upper case
// unless aliased; production read them as undefined and every optional column became NULL.

const CONTENT_COLUMNS = ['content_id', 'tmdb_id', 'title', 'content_type', 'release_year', 'release_date', 'overview',
  'poster_url', 'popularity', 'vote_average', 'vote_count', 'created_at', 'updated_at', 'deleted_at'];
const rowsOf = (keyCase) => [
  ...CONTENT_COLUMNS.map((column) => ['content', column]),
  ['genre', 'genre_id'], ['genre', 'genre_name'], ['content_genre', 'content_id'], ['content_genre', 'genre_id'],
].map(([table, column]) => (keyCase === 'upper' ? { TABLE_NAME: table, COLUMN_NAME: column } : { table_name: table, column_name: column }));

const makeDb = (responses) => {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      const next = responses.length > 1 ? responses.shift() : responses[0];
      if (next instanceof Error) throw next;
      return [next];
    },
  };
};

test('MySQL 8 upper-case information_schema keys are read (the production bug)', async () => {
  const db = makeDb([rowsOf('upper')]);
  const schema = await createContentSchema({ db, warn: () => assert.fail('no warning expected') }).get();
  for (const column of ['popularity', 'vote_average', 'vote_count', 'release_date']) assert.equal(schema.hasColumn('content', column), true, column);
  assert.equal(schema.hasTable('content_genre'), true);
  assert.equal(schema.hasColumn('genre', 'genre_name'), true);
  assert.equal(schema.hasColumn('content', 'genres'), false);
  assert.match(db.calls[0].sql, /table_name AS table_name, column_name AS column_name/);
  assert.match(db.calls[0].sql, /table_schema = DATABASE\(\)/);
  assert.ok(db.calls[0].params.includes('content'));
});

test('lower-case keys (aliased query) are read the same way; a good detection is cached', async () => {
  const db = makeDb([rowsOf('lower')]);
  const loader = createContentSchema({ db, warn: () => assert.fail('no warning expected') });
  assert.equal((await loader.get()).hasColumn('content', 'vote_average'), true);
  await loader.get();
  assert.equal(db.calls.length, 1);
  assert.equal(await loader.summary(), 'content=14, genre=2, content_genre=2');
});

test('empty detection: warning, empty schema, not cached, detected again after a minute', async () => {
  let clock = 0;
  const warnings = [];
  const db = makeDb([[], rowsOf('upper')]);
  const loader = createContentSchema({ db, now: () => clock, warn: (event, details) => warnings.push([event, details]) });

  const first = await loader.get();
  assert.equal(first.hasColumn('content', 'vote_average'), false);
  assert.deepEqual(warnings, [['content_schema_detection_empty', { tables: 0 }]]);
  await loader.get();
  assert.equal(db.calls.length, 1, 'no query storm inside the retry window');

  clock += 60 * 1000;
  assert.equal((await loader.get()).hasColumn('content', 'vote_average'), true, 'recovers without a restart');
  assert.equal(db.calls.length, 2);
});

test('rows without a content table count as empty (e.g. wrong database)', async () => {
  const warnings = [];
  const db = makeDb([[{ TABLE_NAME: 'genre', COLUMN_NAME: 'genre_id' }]]);
  const schema = await createContentSchema({ db, warn: (event) => warnings.push(event) }).get();
  assert.equal(schema.hasTable('content'), false);
  assert.deepEqual(warnings, ['content_schema_detection_empty']);
});

test('query failure: warning with the error code only, empty schema, no throw', async () => {
  const warnings = [];
  const db = makeDb([Object.assign(new Error('denied for user secret@host'), { code: 'ER_TABLEACCESS_DENIED_ERROR' })]);
  const loader = createContentSchema({ db, warn: (event, details) => warnings.push([event, details]) });
  const schema = await loader.get();
  assert.equal(schema.hasTable('content'), false);
  assert.deepEqual(warnings, [['content_schema_detection_failed', { code: 'ER_TABLEACCESS_DENIED_ERROR', reason: 'Error' }]]);
  assert.equal(await loader.summary(), 'none');
});
