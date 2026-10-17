const test = require('node:test');
const assert = require('node:assert/strict');
const { parseArgs, validateEnvironment, assertIdentity, main, EXPECTED_SERVER, LOCK_NAME } = require('../scripts/purge_content_view_history.cjs');

// Synthetic values only. No DB connection is made in these tests.
const localEnv = { DB_HOST: '127.0.0.1', DB_PORT: '3306', DB_NAME: 'login_db', DB_USER: 'u', DB_PASSWORD: 'synthetic-secret' };
const deployEnv = { ...localEnv, DB_HOST: 'litcut-db.example.us-west-1.rds.amazonaws.com' };
const deployArgs = ['--target', 'deployment', '--confirm-host', deployEnv.DB_HOST, '--confirm-server', 'ip-10-0-0-1', '--confirm-db', 'login_db'];
const rejects = (fn, pattern) => assert.throws(fn, pattern);
const CUTOFF = '2026-09-17 19:00:00.000000';

// Fake single connection: answers identity/lock/cutoff/count, deletes `expired` rows in batches.
const fakeDb = ({ identity = { database_name: 'login_db', hostname: EXPECTED_SERVER, port: 3306 }, expired = 0, lock = 1 } = {}) => {
  const sql = [];
  let left = expired;
  const state = { released: false, ended: false, sql };
  const connection = {
    async execute(statement, params = []) {
      sql.push({ statement, params });
      if (/@@hostname/.test(statement)) return [[identity]];
      if (/GET_LOCK/.test(statement)) return [[{ acquired: lock }]];
      if (/RELEASE_LOCK/.test(statement)) return [[{ released: 1 }]];
      if (/AS cutoff/.test(statement)) return [[{ cutoff: CUTOFF }]];
      if (/COUNT\(\*\)/.test(statement)) return [[{ matched: String(left), remaining: String(left) }]];
      if (/^DELETE/.test(statement)) {
        const limit = Number(/LIMIT (\d+)/.exec(statement)[1]);
        const n = Math.min(limit, left); left -= n;
        return [{ affectedRows: n }];
      }
      throw new Error(`unexpected SQL: ${statement}`);
    },
    release() { state.released = true; },
  };
  state.pool = { async getConnection() { return connection; }, async end() { state.ended = true; } };
  return state;
};
const run = async (argv, f, env = localEnv) => {
  const lines = [];
  const result = await main({ argv, env, createPool: () => f.pool, stdout: (line) => lines.push(line) });
  return { result, lines };
};

test('purge: default is dry-run on the local target; --apply must be explicit', () => {
  const options = parseArgs([]);
  assert.equal(options.apply, false);
  assert.equal(options.target, 'local');
  assert.equal(options.batchSize, 1000);
  assert.equal(parseArgs([...deployArgs, '--apply']).apply, true);
  assert.equal(parseArgs(['--env-file=/srv/app/.env']).envFile, '/srv/app/.env');
  for (const bad of [['--batch-size', '0'], ['--batch-size', '10001'], ['--max-batches', 'x']]) rejects(() => parseArgs(bad), /must be an integer/);
});

test('purge: local and deployment confirmations match the backfill runner rules', () => {
  assert.equal(validateEnvironment(localEnv, parseArgs([])), EXPECTED_SERVER);
  rejects(() => validateEnvironment(deployEnv, parseArgs([])), /restricted to 127\.0\.0\.1/);
  rejects(() => validateEnvironment(localEnv, parseArgs(['--apply'])), /--confirm-db-name/);
  assert.equal(validateEnvironment(localEnv, parseArgs(['--apply', '--confirm-db-name', 'login_db'])), EXPECTED_SERVER);
  assert.equal(validateEnvironment(deployEnv, parseArgs([...deployArgs, '--apply'])), 'ip-10-0-0-1');
  const without = (flag) => { const a = [...deployArgs]; a.splice(a.indexOf(flag), 2); return a; };
  const swap = (flag, value) => deployArgs.map((v, i) => (deployArgs[i - 1] === flag ? value : v));
  for (const args of [swap('--confirm-host', 'other.example.com'), swap('--confirm-db', 'login_db2'),
    without('--confirm-host'), without('--confirm-server'), without('--confirm-db')]) {
    rejects(() => validateEnvironment(deployEnv, parseArgs(args)), /Deployment target requires/);
  }
  rejects(() => validateEnvironment({ ...deployEnv, DB_HOST: 'localhost' }, parseArgs(swap('--confirm-host', 'localhost'))), /Deployment target requires/);
  rejects(() => validateEnvironment({ ...deployEnv, DB_PASSWORD: '' }, parseArgs(deployArgs)), /DB_USER and DB_PASSWORD/);
  rejects(() => validateEnvironment(localEnv, parseArgs(['--target', 'prod'])), /Unknown --target/);
  rejects(() => assertIdentity({ database_name: 'login_db', hostname: 'other', port: 3306 }, 'ip-10-0-0-1'), /identity mismatch/);
});

test('purge: confirmation mismatch rejects before any connection is created', async () => {
  let created = 0;
  await assert.rejects(main({ argv: ['--target', 'deployment', '--confirm-db', 'login_db'], env: deployEnv, createPool: () => { created += 1; } }), /Deployment target requires/);
  assert.equal(created, 0);
});

test('purge: server identity mismatch stops before counting or deleting', async () => {
  const f = fakeDb({ identity: { database_name: 'login_db', hostname: 'some-other-server', port: 3306 }, expired: 5 });
  await assert.rejects(run([...deployArgs, '--apply'], f, deployEnv), /identity mismatch/);
  assert.equal(f.sql.length, 1);
  assert.ok(f.released && f.ended);
});

test('purge: dry-run counts expired rows with a fixed cutoff and never deletes', async () => {
  const f = fakeDb({ expired: 7 });
  const { result, lines } = await run([], f);
  assert.equal(result.mode, 'DRY_RUN');
  assert.equal(result.matched, 7);
  assert.equal(result.deleted, 0);
  assert.equal(result.status, 'OK');
  assert.equal(f.sql.some(({ statement }) => /^DELETE/.test(statement)), false);
  assert.ok(f.sql.find(({ statement }) => /COUNT/.test(statement)).params.includes(CUTOFF));
  assert.match(f.sql.find(({ statement }) => /AS cutoff/.test(statement)).statement, /INTERVAL 30 DAY/);
});

test('purge: apply deletes in bounded batches with the same cutoff and logs one line without secrets', async () => {
  const f = fakeDb({ expired: 2500 });
  const { result, lines } = await run(['--apply', '--confirm-db-name', 'login_db'], f);
  assert.deepEqual([result.matched, result.deleted, result.batches, result.remaining, result.status], [2500, 2500, 3, 0, 'OK']);
  const deletes = f.sql.filter(({ statement }) => /^DELETE/.test(statement));
  assert.ok(deletes.every(({ statement, params }) => /last_viewed_at <= \?/.test(statement) && /LIMIT 1000/.test(statement) && params[0] === CUTOFF));
  assert.equal(lines.length, 1);
  const logged = JSON.parse(lines[0]);
  assert.equal(logged.job, 'purge_content_view_history');
  assert.equal(logged.deleted, 2500);
  assert.doesNotMatch(lines[0], /synthetic-secret|127\.0\.0\.1|DB_USER/);
  assert.ok(f.sql.some(({ statement }) => /RELEASE_LOCK/.test(statement)));
});

test('purge: max-batches leaves an INCOMPLETE result instead of looping forever', async () => {
  const f = fakeDb({ expired: 50 });
  const { result } = await run(['--apply', '--confirm-db-name', 'login_db', '--batch-size', '10', '--max-batches', '2'], f);
  assert.deepEqual([result.deleted, result.remaining, result.status], [20, 30, 'INCOMPLETE']);
});

test('purge: an overlapping run that cannot take the lock skips without reading rows', async () => {
  const f = fakeDb({ expired: 9, lock: 0 });
  const { result, lines } = await run(['--apply', '--confirm-db-name', 'login_db'], f);
  assert.equal(result.status, 'SKIPPED_LOCKED');
  assert.equal(f.sql.some(({ statement }) => /COUNT|^DELETE|RELEASE_LOCK/.test(statement)), false);
  assert.equal(JSON.parse(lines[0]).status, 'SKIPPED_LOCKED');
  assert.ok(f.sql.find(({ statement }) => /GET_LOCK/.test(statement)).params.includes(LOCK_NAME));
});
