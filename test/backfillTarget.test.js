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
