const test = require('node:test');
const assert = require('node:assert/strict');
const { upsertTmdbContents, resetVoteCountProbe } = require('../repositories/contentUpsert');

// Shared TMDB upsert: vote_count written when the column exists, kept when a list has no count,
// and skipped (then probed again later) before the migration.

const content = (overrides = {}) => ({
  contentId: 10, title: '기생충', contentType: 'MOVIE', releaseYear: 2019, releaseDate: '2019-05-30',
  overview: null, posterUrl: null, popularity: 12.5, voteAverage: 8.5, voteCount: 19000, ...overrides,
});

test('writes vote_count without erasing a known count', async () => {
  resetVoteCountProbe();
  const calls = [];
  await upsertTmdbContents({ async query(sql, params) { calls.push({ sql, params }); return [{}]; } }, [content(), content({ contentId: 11, voteCount: null })]);
  assert.match(calls[0].sql, /vote_average,\s+vote_count\s+\)/);
  assert.match(calls[0].sql, /vote_count = COALESCE\(VALUES\(vote_count\), vote_count\)/);
  assert.deepEqual(calls[0].params[0].map((row) => row.slice(0, 3).concat(row.at(-1))), [[10, '기생충', 'MOVIE', 19000], [11, '기생충', 'MOVIE', null]]);
});

test('before the migration: retried without vote_count, then not tried again for 10 minutes', async () => {
  resetVoteCountProbe();
  let clock = 1000;
  const calls = [];
  const db = {
    async query(sql, params) {
      calls.push(sql);
      if (sql.includes('vote_count')) throw Object.assign(new Error("Unknown column 'vote_count'"), { code: 'ER_BAD_FIELD_ERROR' });
      return [{}];
    },
  };
  await upsertTmdbContents(db, [content()], { now: () => clock });
  assert.equal(calls.length, 2);
  assert.ok(!calls[1].includes('vote_count'));

  clock += 60 * 1000;
  await upsertTmdbContents(db, [content()], { now: () => clock });
  assert.equal(calls.length, 3, 'one statement, no probe');

  clock += 10 * 60 * 1000;
  await upsertTmdbContents(db, [content()], { now: () => clock });
  assert.equal(calls.length, 5, 'probed again after the window');
  resetVoteCountProbe();
});

test('other database errors are not swallowed', async () => {
  resetVoteCountProbe();
  const db = { async query() { throw Object.assign(new Error('deadlock'), { code: 'ER_LOCK_DEADLOCK' }); } };
  await assert.rejects(upsertTmdbContents(db, [content()]), /deadlock/);
  await upsertTmdbContents(db, []);
});
