const test = require('node:test');
const assert = require('node:assert/strict');
const { parseArgs, validateEnvironment, assertIdentity, main, planGenreLinks, EXPECTED_SERVER } = require('../scripts/backfill_tmdb_content_relations.cjs');

// Synthetic values only. No DB connection or TMDB request is made in these tests.
const localEnv = { TMDB_API_KEY: 'test-key', DB_HOST: '127.0.0.1', DB_PORT: '3306', DB_NAME: 'login_db', DB_USER: 'u', DB_PASSWORD: 'p' };
const deployEnv = { ...localEnv, DB_HOST: 'litcut-db.example.ap-northeast-2.rds.amazonaws.com' };
const deployArgs = ['--target', 'deployment', '--confirm-host', deployEnv.DB_HOST, '--confirm-server', 'ip-10-0-0-1', '--confirm-db', 'login_db'];
const rejects = (fn, pattern) => assert.throws(fn, pattern);

test('default mode is dry-run on the local target; --apply must be explicit', () => {
  assert.deepEqual(parseArgs([]), { apply: false, onlyMissingGenres: false, target: 'local', confirmDbName: null, confirmHost: null, confirmServer: null, confirmDatabase: null, report: null });
  assert.equal(parseArgs(['--only-missing-genres']).onlyMissingGenres, true);
  assert.equal(parseArgs(deployArgs).apply, false);
  assert.equal(parseArgs([...deployArgs, '--apply']).apply, true);
  assert.equal(parseArgs(['--target=deployment', '--confirm-db=login_db']).target, 'deployment');
});

test('local target behaves as before', () => {
  assert.equal(validateEnvironment(localEnv, parseArgs([])), EXPECTED_SERVER);
  rejects(() => validateEnvironment({ ...localEnv, DB_HOST: 'localhost' }, parseArgs([])), /restricted to 127\.0\.0\.1/);
  rejects(() => validateEnvironment(deployEnv, parseArgs([])), /restricted to 127\.0\.0\.1/);
  rejects(() => validateEnvironment({ ...localEnv, DB_NAME: 'other' }, parseArgs([])), /restricted/);
  rejects(() => validateEnvironment(localEnv, parseArgs(['--apply'])), /--confirm-db-name/);
  assert.equal(validateEnvironment(localEnv, parseArgs(['--apply', '--confirm-db-name', 'login_db'])), EXPECTED_SERVER);
  rejects(() => validateEnvironment({ ...localEnv, TMDB_API_KEY: '' }, parseArgs([])), /TMDB_API_KEY/);
});

test('deployment target accepts only matching confirmations', () => {
  assert.equal(validateEnvironment(deployEnv, parseArgs(deployArgs)), 'ip-10-0-0-1');
  assert.equal(validateEnvironment(deployEnv, parseArgs([...deployArgs, '--apply'])), 'ip-10-0-0-1');
  const without = (flag) => { const a = [...deployArgs]; a.splice(a.indexOf(flag), 2); return a; };
  const swap = (flag, value) => deployArgs.map((v, i) => (deployArgs[i - 1] === flag ? value : v));
  for (const args of [
    swap('--confirm-host', 'other-db.example.com'), swap('--confirm-db', 'login_db2'),
    without('--confirm-host'), without('--confirm-server'), without('--confirm-db'),
  ]) rejects(() => validateEnvironment(deployEnv, parseArgs(args)), /Deployment target requires/);
  for (const host of ['127.0.0.1', 'localhost', '::1']) {
    rejects(() => validateEnvironment({ ...deployEnv, DB_HOST: host }, parseArgs(swap('--confirm-host', host))), /Deployment target requires/);
  }
  rejects(() => validateEnvironment({ ...deployEnv, DB_NAME: 'other' }, parseArgs(deployArgs)), /Deployment target requires/);
  rejects(() => validateEnvironment({ ...deployEnv, DB_PORT: '3307' }, parseArgs(deployArgs)), /Deployment target requires/);
  rejects(() => validateEnvironment({ ...deployEnv, DB_PASSWORD: '' }, parseArgs(deployArgs)), /DB_USER and DB_PASSWORD/);
  rejects(() => validateEnvironment(deployEnv, parseArgs(['--target', 'prod'])), /Unknown --target/);
});

test('connected server identity must match the confirmed server', () => {
  assert.doesNotThrow(() => assertIdentity({ database_name: 'login_db', hostname: 'ip-10-0-0-1', port: 3306 }, 'ip-10-0-0-1'));
  for (const identity of [
    { database_name: 'login_db', hostname: 'ip-10-0-0-2', port: 3306 },
    { database_name: 'other', hostname: 'ip-10-0-0-1', port: 3306 },
    { database_name: 'login_db', hostname: 'ip-10-0-0-1', port: 3307 },
    undefined,
  ]) rejects(() => assertIdentity(identity, 'ip-10-0-0-1'), /identity mismatch/);
});

const fakePool = (identity) => {
  const sql = [];
  return {
    sql,
    pool: {
      async execute(statement) { sql.push(statement); return [[identity]]; },
      async getConnection() { throw new Error('no writes expected'); },
      async end() {},
    },
  };
};

test('server mismatch stops before reading content or writing relations', async () => {
  const f = fakePool({ database_name: 'login_db', hostname: 'some-other-server', port: 3306 });
  await assert.rejects(main({ argv: [...deployArgs, '--apply'], env: deployEnv, createPool: () => f.pool }), /identity mismatch/);
  assert.equal(f.sql.length, 1);
  assert.match(f.sql[0], /@@hostname/);
});

test('confirmation mismatch rejects before any connection is created', async () => {
  let created = 0;
  const swapped = deployArgs.map((v, i) => (deployArgs[i - 1] === '--confirm-host' ? 'other-db.example.com' : v));
  await assert.rejects(main({ argv: swapped, env: deployEnv, createPool: () => { created += 1; } }), /Deployment target requires/);
  assert.equal(created, 0);
});


// Genre rules: Adventure -> 액션 only without Family/Animation; keywords; TMDB order.
const genreRules = [
  { content_type: 'MOVIE', tmdb_genre_id: 28, genre_id: 1 },
  { content_type: 'MOVIE', tmdb_genre_id: 12, genre_id: 1, skip_if_tmdb_genre_ids: '10751,16' },
  { content_type: 'MOVIE', tmdb_genre_id: 14, genre_id: 8 },
  { content_type: 'MOVIE', tmdb_genre_id: 35, genre_id: 4 },
  { content_type: 'MOVIE', tmdb_genre_id: 10751, genre_id: 11 },
  { content_type: 'DRAMA', tmdb_genre_id: 18, genre_id: 10 },
  { content_type: 'DRAMA', tmdb_genre_id: 10768, genre_id: 12 },
];
const keywordRules = [
  { content_type: 'DRAMA', tmdb_keyword_id: 9840, genre_id: 2 },
  { content_type: 'DRAMA', tmdb_keyword_id: 276158, genre_id: 12 },
];

test('planGenreLinks: TMDB order, Adventure skipped on family films, keyword links after genres', () => {
  // 모아나(2026): Family, Fantasy, Comedy, Adventure
  const moana = planGenreLinks({ contentType: 'MOVIE', tmdbGenreIds: [10751, 14, 35, 12], genreRules });
  assert.deepEqual(moana.links, [{ genreId: '11', sortOrder: 0 }, { genreId: '8', sortOrder: 1 }, { genreId: '4', sortOrder: 2 }]);
  assert.deepEqual([...moana.conditionalGenreIds], ['1']);

  const adventure = planGenreLinks({ contentType: 'MOVIE', tmdbGenreIds: [12, 14], genreRules });
  assert.deepEqual(adventure.links.map((l) => l.genreId), ['1', '8'], 'Adventure without Family/Animation stays 액션');
  const actionFamily = planGenreLinks({ contentType: 'MOVIE', tmdbGenreIds: [28, 12, 10751], genreRules });
  assert.deepEqual(actionFamily.links, [{ genreId: '1', sortOrder: 0 }, { genreId: '11', sortOrder: 2 }], 'Action still gives 액션');

  const sageuk = planGenreLinks({ contentType: 'DRAMA', tmdbGenreIds: [18, 10768, 9648], tmdbKeywordIds: [276158, 9840], genreRules, keywordRules });
  assert.deepEqual(sageuk.links, [{ genreId: '10', sortOrder: 0 }, { genreId: '12', sortOrder: 1 }, { genreId: '2', sortOrder: 101 }], '역사·시대극 keeps its genre position, 로맨스 from a keyword');
  assert.deepEqual(sageuk.unmappedGenreIds, [9648]);
  assert.equal(planGenreLinks({ contentType: 'MOVIE', tmdbGenreIds: [], tmdbKeywordIds: [9840], genreRules, keywordRules }).links.length, 0, 'keyword rules are per content type');
});

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

// Full run on synthetic data. schema: which optional columns/tables exist.
const runBackfill = async ({ apply, schema = ['vote_count', 'sort_order', 'skip_if', 'keywords'], linked = {}, extraArgs = [] }) => {
  const writes = [];
  const identity = { database_name: 'login_db', hostname: 'ip-10-0-0-1', port: 3306 };
  const schemaRows = [
    schema.includes('vote_count') && { TABLE_NAME: 'content', COLUMN_NAME: 'vote_count' },
    schema.includes('sort_order') && { TABLE_NAME: 'content_genre', COLUMN_NAME: 'sort_order' },
    schema.includes('skip_if') && { TABLE_NAME: 'tmdb_genre_mapping', COLUMN_NAME: 'skip_if_tmdb_genre_ids' },
    schema.includes('keywords') && { TABLE_NAME: 'tmdb_keyword_genre_mapping', COLUMN_NAME: 'genre_id' },
  ].filter(Boolean);
  const queries = [];
  const pool = {
    async execute(statement, params = []) {
      queries.push(statement);
      if (statement.includes('@@hostname')) return [[identity]];
      if (/FROM content\s+WHERE deleted_at/.test(statement)) {
        return [[{ content_id: '1', tmdb_id: '100', content_type: 'MOVIE' }, { content_id: '2', tmdb_id: '200', content_type: 'MOVIE' }, { content_id: '3', tmdb_id: '300', content_type: 'DRAMA' }]];
      }
      if (statement.includes('information_schema.columns')) return [schemaRows];
      if (statement.includes('FROM tmdb_genre_mapping')) {
        return [statement.includes('skip_if_tmdb_genre_ids') ? genreRules : genreRules.map(({ skip_if_tmdb_genre_ids, ...rule }) => rule)];
      }
      if (statement.includes('FROM tmdb_keyword_genre_mapping')) return [keywordRules];
      if (statement.includes('FROM tmdb_ott_provider_mapping')) return [[{ region_code: 'KR', tmdb_provider_id: 8, ott_id: 1 }]];
      if (statement.includes('FROM content_genre WHERE content_id')) return [(linked[params[0]] || []).map((genre_id) => ({ genre_id }))];
      throw new Error(`unexpected SQL: ${statement}`);
    },
    async getConnection() {
      return {
        async beginTransaction() {}, async commit() {}, async rollback() {}, release() {},
        async execute(statement, params) { writes.push([statement.split(' ').slice(0, 3).join(' '), params]); return [{ affectedRows: 1 }]; },
      };
    },
    async end() {},
  };
  const urls = [];
  const oldFetch = global.fetch;
  global.fetch = async (url) => {
    const parsed = new URL(url);
    urls.push(parsed);
    const id = parsed.pathname.split('/').pop();
    const body = {
      '100': { genres: [{ id: 10751 }, { id: 14 }, { id: 35 }, { id: 12 }], vote_count: 1200, keywords: { keywords: [] } },
      '200': { genres: [{ id: 28 }, { id: 12 }], vote_count: 7, keywords: { keywords: [] } },
      '300': { genres: [{ id: 18 }, { id: 10768 }], vote_count: 90, keywords: { results: [{ id: 9840 }] } },
    }[id];
    return { ok: true, json: async () => ({ ...body, 'watch/providers': { results: { KR: { flatrate: [{ provider_id: 8 }], link: null } } } }) };
  };
  const reportPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'backfill-')), 'report.json');
  try {
    await main({ argv: [...deployArgs, '--report', reportPath, ...(apply ? ['--apply'] : []), ...extraArgs], env: deployEnv, createPool: () => pool });
  } finally {
    global.fetch = oldFetch;
  }
  return { report: JSON.parse(fs.readFileSync(reportPath, 'utf8')), writes, urls, queries };
};

test('dry-run: one TMDB request per content, new links and stale Adventure links counted, nothing written', async () => {
  // Content 1 (모아나형) already has 액션 from the old unconditional Adventure mapping.
  const { report, writes, urls } = await runBackfill({ apply: false, linked: { 1: [1, 8] } });
  assert.equal(report.mode, 'DRY_RUN');
  assert.equal(report.requests, 3);
  assert.ok(urls.every((u) => u.searchParams.get('append_to_response') === 'keywords,watch/providers'));
  assert.equal(report.newGenreLinks, 6, 'content 1: 가족·코미디 (판타지 exists), content 2: 액션, content 3: 휴먼·드라마·역사·시대극·로맨스');
  assert.equal(report.removedGenreLinks, 1);
  assert.deepEqual(report.removedGenreLinksByGenreId, { 1: 1 });
  assert.equal(report.contentsWithRemovedGenres, 1);
  assert.equal(report.sortOrderColumn, true);
  assert.equal(report.keywordMappings, 2);
  assert.deepEqual(writes, []);
});

test('apply: sort_order upserts, stale 액션 removed, OTT and vote_count as before', async () => {
  const { report, writes } = await runBackfill({ apply: true, linked: { 1: [1, 8] } });
  assert.ok(writes.some(([s, p]) => s === 'DELETE FROM content_genre' && p[0] === '1' && p[1] === '1'), 'stale 액션 on content 1 deleted');
  const upserts = writes.filter(([s]) => s === 'INSERT INTO content_genre');
  assert.deepEqual(upserts.filter(([, p]) => p[0] === '1').map(([, p]) => [p[1], p[2]]), [['11', 0], ['8', 1], ['4', 2]]);
  assert.deepEqual(upserts.filter(([, p]) => p[0] === '3').map(([, p]) => [p[1], p[2]]), [['10', 0], ['12', 1], ['2', 100]]);
  assert.equal(report.deletedGenreLinks, 1);
  assert.ok(writes.some(([s, p]) => s === 'UPDATE content SET' && p[0] === 1200));
});

test('before the schema migration: INSERT IGNORE, unconditional mappings, no keywords, no cleanup', async () => {
  const { report, writes, queries } = await runBackfill({ apply: true, schema: [], linked: { 1: [1] } });
  assert.equal(report.sortOrderColumn, false);
  assert.equal(report.conditionalMappings, false);
  assert.equal(report.removedGenreLinks, 0);
  assert.ok(!queries.some((q) => q.includes('skip_if_tmdb_genre_ids FROM')));
  assert.ok(!queries.some((q) => q.includes('FROM tmdb_keyword_genre_mapping')));
  assert.ok(writes.filter(([s]) => s.startsWith('INSERT') && !s.includes('content_ott')).every(([s]) => s === 'INSERT IGNORE INTO'));
  assert.ok(!writes.some(([s]) => s.startsWith('UPDATE')), 'no vote_count column, no update');
});

test('--only-missing-genres reads only contents without any genre link and says so in the report', async () => {
  const { report, queries } = await runBackfill({ apply: false, extraArgs: ['--only-missing-genres'] });
  assert.equal(report.onlyMissingGenres, true);
  const contentQuery = queries.find((q) => /FROM content\s+WHERE deleted_at/.test(q));
  assert.match(contentQuery, /AND NOT EXISTS \(SELECT 1 FROM content_genre cg WHERE cg\.content_id = content\.content_id\)/);

  const all = await runBackfill({ apply: false });
  assert.equal(all.report.onlyMissingGenres, false);
  assert.doesNotMatch(all.queries.find((q) => /FROM content\s+WHERE deleted_at/.test(q)), /NOT EXISTS/);
});
