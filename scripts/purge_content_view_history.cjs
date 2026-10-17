/*
 * Daily retention purge for user_content_view_history (recent views older than 30 days).
 * Default mode is dry-run: prints how many rows would be deleted. Rows are deleted only with --apply.
 * DB settings come from .env (--env-file, default: the repository .env); passwords are never CLI args.
 * Targets (same confirmation style as scripts/backfill_tmdb_content_relations.cjs):
 *   local (default): 127.0.0.1:3306/login_db on the developer server only;
 *     --apply also requires --confirm-db-name login_db.
 *   deployment: --target deployment --confirm-host <DB_HOST> --confirm-server <@@hostname>
 *     --confirm-db login_db. Every value must match the environment and the
 *     connected server, or nothing is read or deleted.
 * Output is one JSON line per run (counts, cutoff, status); no credentials, user IDs or SQL text.
 */
'use strict';

const path = require('node:path');
const mysql = require('mysql2/promise');

const RETENTION_DAYS = 30;
const EXPECTED_HOST = '127.0.0.1';
const EXPECTED_PORT = 3306;
const EXPECTED_DATABASE = 'login_db';
const EXPECTED_SERVER = 'DESKTOP-SD1P8RT';
const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '::1'];
const LOCK_NAME = 'litcut_purge_content_view_history';
const DEFAULT_BATCH_SIZE = 1000;
const DEFAULT_MAX_BATCHES = 200;

const parseArgs = (args) => {
  const value = (name) => {
    const inline = args.find((arg) => arg.startsWith(`${name}=`));
    if (inline) return inline.slice(name.length + 1);
    const index = args.indexOf(name);
    return index < 0 ? null : args[index + 1] ?? null;
  };
  const integer = (name, fallback, max) => {
    const raw = value(name);
    if (raw === null) return fallback;
    if (!/^[1-9][0-9]*$/.test(raw) || Number(raw) > max) throw new Error(`${name} must be an integer between 1 and ${max}.`);
    return Number(raw);
  };
  return {
    apply: args.includes('--apply'),
    target: value('--target') || 'local',
    confirmDbName: value('--confirm-db-name'),
    confirmHost: value('--confirm-host'),
    confirmServer: value('--confirm-server'),
    confirmDatabase: value('--confirm-db'),
    envFile: value('--env-file'),
    batchSize: integer('--batch-size', DEFAULT_BATCH_SIZE, 10000),
    maxBatches: integer('--max-batches', DEFAULT_MAX_BATCHES, 10000),
  };
};

// Returns the MySQL server identity (@@hostname) the connection must report.
const validateEnvironment = (env, options) => {
  if (options.target === 'local') {
    if (env.DB_HOST !== EXPECTED_HOST || String(env.DB_PORT) !== String(EXPECTED_PORT) || env.DB_NAME !== EXPECTED_DATABASE || !env.DB_USER || !env.DB_PASSWORD) {
      throw new Error('Purge is restricted to 127.0.0.1:3306/login_db; environment target mismatch.');
    }
    if (options.apply && options.confirmDbName !== env.DB_NAME) {
      throw new Error('Apply mode requires --confirm-db-name to exactly match DB_NAME.');
    }
    return EXPECTED_SERVER;
  }
  if (options.target === 'deployment') {
    if (!env.DB_HOST || LOOPBACK_HOSTS.includes(env.DB_HOST) || options.confirmHost !== env.DB_HOST
      || String(env.DB_PORT) !== String(EXPECTED_PORT) || env.DB_NAME !== EXPECTED_DATABASE
      || options.confirmDatabase !== EXPECTED_DATABASE || !options.confirmServer) {
      throw new Error('Deployment target requires --confirm-host <DB_HOST>, --confirm-server <@@hostname> and --confirm-db login_db matching the environment.');
    }
    if (!env.DB_USER || !env.DB_PASSWORD) throw new Error('DB_USER and DB_PASSWORD are required.');
    return options.confirmServer;
  }
  throw new Error('Unknown --target; use local or deployment.');
};

const assertIdentity = (identity, expectedServer) => {
  if (!identity || identity.database_name !== EXPECTED_DATABASE || identity.hostname !== expectedServer || Number(identity.port) !== EXPECTED_PORT) {
    throw new Error('Connected MySQL identity mismatch; nothing was read or deleted.');
  }
};

const logLine = (write, entry) => write(`${JSON.stringify({ at: new Date().toISOString(), job: 'purge_content_view_history', ...entry })}\n`);

const main = async ({
  argv = process.argv.slice(2), env = process.env, createPool = mysql.createPool,
  stdout = (line) => process.stdout.write(line),
} = {}) => {
  const options = parseArgs(argv);
  if (env === process.env) {
    require('../config/env').loadEnv(options.envFile ? path.resolve(options.envFile) : undefined);
  }
  const expectedServer = validateEnvironment(env, options);
  const started = Date.now();
  const summary = { mode: options.apply ? 'APPLY' : 'DRY_RUN', target: options.target, database: env.DB_NAME, retentionDays: RETENTION_DAYS };
  const pool = createPool({
    host: env.DB_HOST,
    port: Number(env.DB_PORT || EXPECTED_PORT),
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    database: env.DB_NAME,
    connectionLimit: 1,
    supportBigNumbers: true,
    bigNumberStrings: true,
  });
  let db;
  let locked = false;
  try {
    db = await pool.getConnection();
    const [identityRows] = await db.execute('SELECT DATABASE() AS database_name, @@hostname AS hostname, @@port AS port');
    assertIdentity(identityRows[0], expectedServer);
    // One run at a time; a second overlapping run exits without touching rows.
    const [[lock]] = await db.execute('SELECT GET_LOCK(?, 0) AS acquired', [LOCK_NAME]);
    if (Number(lock?.acquired) !== 1) {
      logLine(stdout, { ...summary, status: 'SKIPPED_LOCKED', durationMs: Date.now() - started });
      return { ...summary, status: 'SKIPPED_LOCKED' };
    }
    locked = true;
    // Fixed cutoff for the whole run so the dry-run count and batches use the same boundary.
    // Matches the list filter: rows with last_viewed_at <= cutoff are already hidden from GET.
    const [[{ cutoff }]] = await db.execute(
      `SELECT DATE_FORMAT(DATE_SUB(UTC_TIMESTAMP(6), INTERVAL ${RETENTION_DAYS} DAY), '%Y-%m-%d %H:%i:%s.%f') AS cutoff`,
    );
    const [[{ matched }]] = await db.execute(
      'SELECT COUNT(*) AS matched FROM user_content_view_history WHERE last_viewed_at <= ?', [cutoff],
    );
    const result = { ...summary, cutoffUtc: cutoff, matched: Number(matched), deleted: 0, batches: 0, remaining: Number(matched) };
    if (options.apply) {
      while (result.batches < options.maxBatches) {
        const [deleted] = await db.execute(
          `DELETE FROM user_content_view_history WHERE last_viewed_at <= ?
           ORDER BY last_viewed_at, user_id, content_id LIMIT ${options.batchSize}`, [cutoff],
        );
        result.batches += 1;
        result.deleted += deleted.affectedRows;
        if (deleted.affectedRows < options.batchSize) break;
      }
      const [[{ remaining }]] = await db.execute(
        'SELECT COUNT(*) AS remaining FROM user_content_view_history WHERE last_viewed_at <= ?', [cutoff],
      );
      result.remaining = Number(remaining);
    }
    result.status = options.apply && result.remaining > 0 ? 'INCOMPLETE' : 'OK';
    result.durationMs = Date.now() - started;
    logLine(stdout, result);
    return result;
  } finally {
    if (db) {
      if (locked) await db.execute('SELECT RELEASE_LOCK(?)', [LOCK_NAME]).catch(() => {});
      db.release();
    }
    await pool.end();
  }
};

// Runs for `node scripts/...`; does not run when tests require the module.
if (require.main === module) {
  main().then((result) => {
    if (result.status === 'INCOMPLETE') process.exitCode = 3;
  }).catch((error) => {
    // Driver errors log their code only (their messages can name the DB user/host);
    // this script's own validation messages carry no secrets.
    const code = /^[A-Z0-9_]+$/.test(String(error.code || '')) ? error.code : null;
    logLine((line) => process.stderr.write(line), code
      ? { status: 'FAILED', errorCode: code }
      : { status: 'FAILED', errorCode: 'PURGE_PRECONDITION', message: String(error.message || '').slice(0, 160) });
    process.exitCode = 1;
  });
}

module.exports = { parseArgs, validateEnvironment, assertIdentity, main, EXPECTED_SERVER, RETENTION_DAYS, LOCK_NAME };
