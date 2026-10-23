const test = require('node:test');
const assert = require('node:assert/strict');
const { parseArgs, validateEnvironment, assertIdentity, main, EXPECTED_SERVER } = require('../scripts/backfill_tmdb_content_relations.cjs');

// Synthetic values only. No DB connection or TMDB request is made in these tests.
const localEnv = { TMDB_API_KEY: 'test-key', DB_HOST: '127.0.0.1', DB_PORT: '3306', DB_NAME: 'login_db', DB_USER: 'u', DB_PASSWORD: 'p' };
const deployEnv = { ...localEnv, DB_HOST: 'litcut-db.example.ap-northeast-2.rds.amazonaws.com' };
const deployArgs = ['--target', 'deployment', '--confirm-host', deployEnv.DB_HOST, '--confirm-server', 'ip-10-0-0-1', '--confirm-db', 'login_db'];
const rejects = (fn, pattern) => assert.throws(fn, pattern);

test('default mode is dry-run on the local target; --apply must be explicit', () => {
  assert.deepEqual(parseArgs([]), { apply: false, target: 'local', confirmDbName: null, confirmHost: null, confirmServer: null, confirmDatabase: null, report: null });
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

// Full run on synthetic data: new genre links counted against content_genre, writes in apply mode.
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const runBackfill = async ({ apply }) => {
  const writes = [];
  const identity = { database_name: 'login_db', hostname: 'ip-10-0-0-1', port: 3306 };
  const pool = {
    async execute(statement, params = []) {
      if (statement.includes('@@hostname')) return [[identity]];
      if (statement.includes('FROM content\n') || statement.includes('FROM content WHERE') || /FROM content\s+WHERE deleted_at/.test(statement)) {
        return [[{ content_id: '1', tmdb_id: '100', content_type: 'MOVIE' }, { content_id: '2', tmdb_id: '200', content_type: 'MOVIE' }]];
      }
      if (statement.includes('FROM tmdb_genre_mapping')) {
        return [[{ content_type: 'MOVIE', tmdb_genre_id: 28, genre_id: 1 }, { content_type: 'MOVIE', tmdb_genre_id: 12, genre_id: 1 }, { content_type: 'MOVIE', tmdb_genre_id: 80, genre_id: 6 }]];
      }
      if (statement.includes('FROM tmdb_ott_provider_mapping')) return [[{ region_code: 'KR', tmdb_provider_id: 8, ott_id: 1 }]];
      if (statement.includes('information_schema.columns')) return [[{ column_count: 1 }]];
      if (statement.includes('FROM content_genre WHERE content_id')) return [params[0] === '1' ? [{ genre_id: 1 }] : []];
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
  const oldFetch = global.fetch;
  global.fetch = async (url) => {
    const { pathname } = new URL(url);
    const body = pathname.endsWith('/watch/providers')
      ? { results: { KR: { flatrate: [{ provider_id: 8 }], link: null } } }
      : { genres: pathname.includes('/100') ? [{ id: 28 }, { id: 12 }] : [{ id: 80 }, { id: 99 }], vote_count: pathname.includes('/100') ? 1200 : 7 };
    return { ok: true, json: async () => body };
  };
  const reportPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'backfill-')), 'report.json');
  try {
    await main({ argv: [...deployArgs, '--report', reportPath, ...(apply ? ['--apply'] : [])], env: deployEnv, createPool: () => pool });
  } finally {
    global.fetch = oldFetch;
  }
  return { report: JSON.parse(fs.readFileSync(reportPath, 'utf8')), writes };
};

test('dry-run counts only genre links missing from content_genre and writes nothing', async () => {
  const { report, writes } = await runBackfill({ apply: false });
  assert.equal(report.mode, 'DRY_RUN');
  assert.equal(report.requests, 4, 'detail + watch/providers per content');
  assert.equal(report.proposedGenreLinks, 2, 'content 1 -> 액션(1) once, content 2 -> 스릴러(6)');
  assert.equal(report.newGenreLinks, 1, 'content 1 already has 액션');
  assert.equal(report.contentsWithNewGenres, 1);
  assert.deepEqual(report.newGenreLinksByGenreId, { 6: 1 });
  assert.equal(report.proposedVoteCounts, 2);
  assert.deepEqual(report.unmappedGenreIds.map((x) => x.ids), [[99]]);
  assert.deepEqual(writes, []);
});

test('apply inserts genre/OTT links with INSERT IGNORE and updates only vote_count', async () => {
  const { report, writes } = await runBackfill({ apply: true });
  assert.equal(report.mode, 'APPLY');
  assert.deepEqual(writes.map(([statement]) => statement), [
    'INSERT IGNORE INTO', 'INSERT IGNORE INTO', 'UPDATE content SET',
    'INSERT IGNORE INTO', 'INSERT IGNORE INTO', 'UPDATE content SET',
  ]);
  assert.deepEqual(writes.filter(([s]) => s.startsWith('UPDATE')).map(([, p]) => p), [[1200, '1'], [7, '2']]);
  assert.equal(report.updatedVoteCounts, 2);
});
