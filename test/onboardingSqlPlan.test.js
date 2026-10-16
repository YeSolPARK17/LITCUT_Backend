const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { APPLY_STAGES, EXPECTED_PARENT_SCHEMA, ONBOARDING_TABLES, PARTIAL_DROP_ORDER, BASELINE_TABLES, splitSql, configFromEnv, parseArgs, redactMySqlStderr, normalizeRowKeys, validateInnoDbRows, validateEmptyPartialCounts, validateTableSet } = require('../scripts/apply_onboarding_migration.cjs');

const migrationDir = path.join(__dirname, '..', 'scripts', 'migrations');
const read = name => fs.readFileSync(path.join(migrationDir, name), 'utf8');
const codeOnly = sql => sql.replace(/^\s*--.*$/gm, '');
const count = (text, pattern) => [...text.matchAll(pattern)].length;

test('onboarding schema DDL creates six tables without mood seed or legacy snapshot', () => {
  const sql = read('proposed_create_user_onboarding_tables.sql');
  assert.equal(count(sql, /CREATE TABLE `/g), 6);
  assert.doesNotMatch(sql, /INSERT\s+INTO\s+`onboarding_mood`/i);
  assert.doesNotMatch(sql, /INSERT\s+INTO\s+`user_onboarding_profile`/i);
  assert.doesNotMatch(codeOnly(sql), /IF\s+NOT\s+EXISTS/i);
});

test('mood seed contains exactly twelve distinct fixed codes and leaves commit to review', () => {
  const sql = read('proposed_seed_onboarding_moods.sql');
  assert.equal(count(sql, /^\s*\('([A-Z_]+)',\s*'[^']+',\s*\d+\)(?:,|;)$/gm), 12);
  assert.equal(new Set([...sql.matchAll(/^\s*\('([A-Z_]+)'/gm)].map(match => match[1])).size, 12);
  assert.match(codeOnly(sql), /START TRANSACTION/i);
  assert.doesNotMatch(codeOnly(sql), /\bCOMMIT\s*;/i);
  assert.doesNotMatch(codeOnly(sql), /CREATE TABLE/i);
});

test('canonical mapping DDL is two tables with one-to-many genre key support', () => {
  const sql = read('proposed_create_tmdb_reference_mapping_tables.sql');
  assert.equal(count(codeOnly(sql), /CREATE TABLE `/g), 2);
  assert.match(codeOnly(sql), /PRIMARY KEY \(`content_type`, `tmdb_genre_id`, `genre_id`\)/);
  assert.doesNotMatch(codeOnly(sql), /IF\s+NOT\s+EXISTS/i);
});

test('reference-data apply is split, strict, transactional, and excludes content relation backfill', () => {
  const files = [
    'proposed_apply_onboarding_genre_catalog.sql',
    'proposed_apply_onboarding_ott_catalog.sql',
    'proposed_apply_onboarding_tmdb_genre_mappings.sql',
    'proposed_apply_onboarding_tmdb_ott_mappings.sql',
  ].map(name => codeOnly(read(name)));
  assert.equal(count(files[0], /\('[^']+'\)/g), 9);
  assert.equal(count(files[1], /\('[^']+'\)/g), 9);
  assert.equal(count(files[2], /UNION ALL SELECT/g) + 1, 15);
  assert.equal(count(files[3], /UNION ALL SELECT/g) + 1, 8);
  for (const sql of files) {
    assert.doesNotMatch(sql, /INSERT\s+IGNORE/i);
    assert.doesNotMatch(sql, /\bCOMMIT\s*;/i);
    assert.doesNotMatch(sql, /\b(?:INSERT|UPDATE|DELETE)\s+`content_(?:genre|ott)`/i);
  }
  assert.match(files[0], /START TRANSACTION/i);
  assert.equal(count(files[2], /10765/g), 2);
  assert.match(read('proposed_apply_onboarding_tmdb_genre_mappings.sql'), /recommendation/i);
  assert.doesNotMatch(files[3], /1796/);
});

test('legacy snapshot is a separate strict active-user insert with no upsert', () => {
  const sql = read('proposed_snapshot_legacy_onboarding_users.sql');
  assert.match(sql, /START TRANSACTION/i);
  assert.match(sql, /status`\s*=\s*'ACTIVE'/);
  assert.match(sql, /deleted_at`\s+IS\s+NULL/i);
  assert.match(sql, /INSERT INTO `user_onboarding_profile`/i);
  assert.doesNotMatch(sql, /ON DUPLICATE|INSERT\s+IGNORE/i);
  assert.doesNotMatch(sql, /\bCOMMIT\s*;/i);
});

test('preflight and verification SQL contains no database-changing statements', () => {
  const names = [
    'proposed_preflight_onboarding_local_apply.sql',
    'proposed_verify_onboarding_schema.sql',
    'proposed_preflight_onboarding_mood_seed.sql',
    'proposed_verify_tmdb_reference_mapping_schema.sql',
    'proposed_preflight_onboarding_reference_seed.sql',
    'proposed_verify_onboarding_reference_seed.sql',
    'proposed_preflight_legacy_onboarding_snapshot.sql',
    'proposed_verify_legacy_onboarding_snapshot.sql',
  ];
  for (const name of names) {
    assert.doesNotMatch(codeOnly(read(name)), /\b(?:CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|TRUNCATE|START|COMMIT|ROLLBACK)\b/i, name);
  }
});

test('runner declares all sixteen staged SQL files and splits statements without breaking quoted semicolons', () => {
  assert.equal(APPLY_STAGES.length, 16);
  for (const name of APPLY_STAGES) assert(fs.existsSync(path.join(migrationDir, name)), name);
  assert.equal(splitSql("SELECT 'a;b'; -- comment;\nSELECT `column`; /* x;y */ SELECT 3;").length, 3);
  assert.equal(parseArgs(['--check']).target, 'local');
  assert.throws(() => parseArgs(['--check', '--apply']));
});

test('runner pins local mode to loopback login_db and deployment mode requires exact typed target', () => {
  const local = { DB_HOST: '127.0.0.1', DB_PORT: '3306', DB_NAME: 'login_db', DB_USER: 'u', DB_PASSWORD: 'x' };
  assert.equal(configFromEnv(local).host, '127.0.0.1');
  assert.throws(() => configFromEnv({ ...local, DB_HOST: 'db.example' }), { code: 'DB_ENV_TARGET_MISMATCH' });
  assert.throws(() => configFromEnv({ ...local, DB_HOST: 'db.example' }, { target: 'deployment' }), { code: 'DEPLOYMENT_TARGET_CONFIRMATION_REQUIRED' });
  const remote = configFromEnv({ ...local, DB_HOST: 'db.example' }, {
    target: 'deployment', confirmHost: 'db.example', confirmServer: 'db-server-1', confirmDatabase: 'login_db',
  });
  assert.equal(remote.host, 'db.example');
  const incomplete = parseArgs(['--apply', '--target=deployment', '--confirm-host=db.example']);
  assert.throws(() => configFromEnv({ ...local, DB_HOST: 'db.example' }, incomplete), { code: 'DEPLOYMENT_TARGET_CONFIRMATION_REQUIRED' });
});

test('runner accepts a reviewed backup path and redacts password values from mysqldump errors', () => {
  assert.equal(parseArgs(['--apply', '--backup-file', 'C:\\backup\\snapshot.sql']).backupFile, 'C:\\backup\\snapshot.sql');
  assert.equal(redactMySqlStderr('mysqldump: Access denied; password=shh', 'shh'), 'mysqldump: Access denied; password=[REDACTED]');
  assert.equal(redactMySqlStderr('mysqldump: failed for user', 'secret').includes('secret'), false);
});

test('deployment backup options remain compatible with MySQL 8.4', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'apply_onboarding_migration.cjs'), 'utf8');
  assert.match(source, /--set-gtid-purged=OFF/);
  assert.match(source, /--single-transaction/);
  assert.match(source, /--routines/);
  assert.match(source, /--triggers/);
  assert.match(source, /--no-tablespaces/);
});

test('runner parent expectations match canonical schema.sql engine, collation and unsigned nullable PKs', () => {
  const schema = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'schema.sql'), 'utf8');
  for (const expected of EXPECTED_PARENT_SCHEMA) {
    const tablePattern = new RegExp('CREATE TABLE `'+expected.table+'` \\(([\\s\\S]*?)\\) ENGINE=([^;]+);', 'i');
    const match = schema.match(tablePattern);
    assert(match, `schema.sql table ${expected.table}`);
    const pkPattern = new RegExp('^\\s*`'+expected.primaryKey+'`\\s+([^,\\r\\n]+)', 'mi');
    const pk = match[1].match(pkPattern);
    assert(pk, `schema.sql PK ${expected.table}.${expected.primaryKey}`);
    assert.match(match[2], new RegExp('^'+expected.engine+'\\b', 'i'));
    assert.match(match[2], new RegExp('COLLATE='+expected.collation, 'i'));
    assert.match(pk[1], /^bigint unsigned NOT NULL/i);
    assert.equal(expected.nullable, 'NO');
  }
});

test('information_schema uppercase result keys normalize before every metadata validator reads them', () => {
  const [row] = normalizeRowKeys([{
    TABLE_KEY: 'user', ACTUAL_TABLE_NAME: 'user', ENGINE_NAME: 'InnoDB',
    COLLATION_NAME: 'utf8mb4_unicode_ci', PK_NAME: 'user_id', PK_TYPE: 'BIGINT UNSIGNED', PK_NULLABLE: 'NO',
  }]);
  assert.deepEqual(row, {
    table_key: 'user', actual_table_name: 'user', engine_name: 'InnoDB',
    collation_name: 'utf8mb4_unicode_ci', pk_name: 'user_id', pk_type: 'BIGINT UNSIGNED', pk_nullable: 'NO',
  });
  const [engine] = normalizeRowKeys([{ TABLE_NAME: 'onboarding_mood', ENGINE: 'InnoDB' }]);
  assert.equal(engine.table_name, 'onboarding_mood');
  assert.equal(engine.engine, 'InnoDB');
  const [constraint] = normalizeRowKeys([{ TABLE_NAME: 'user_preferred_genre', CONSTRAINT_NAME: 'fk_user_preferred_genre_profile' }]);
  assert.equal(constraint.table_name, 'user_preferred_genre');
  assert.equal(constraint.constraint_name, 'fk_user_preferred_genre_profile');
  validateInnoDbRows([{ TABLE_NAME: 'user_onboarding_profile', ENGINE: 'InnoDB' }], ['user_onboarding_profile']);
  assert.throws(() => validateInnoDbRows([{ TABLE_NAME: 'user_onboarding_profile', ENGINE: 'MyISAM' }], ['user_onboarding_profile']), error =>
    error.code === 'SCHEMA_ENGINE_MISMATCH' && error.detail === 'stage=verify_engine; table=user_onboarding_profile; item=ENGINE; expected=InnoDB; actual=MyISAM');
});

test('partial cleanup validators require all six exact tables to be empty and preserve the baseline set', () => {
  const rows = ONBOARDING_TABLES.map(table => ({ TABLE_NAME: table, ROW_COUNT: '0' }));
  validateEmptyPartialCounts(normalizeRowKeys(rows));
  assert.throws(() => validateEmptyPartialCounts(normalizeRowKeys(ONBOARDING_TABLES.map((table, i) => ({ TABLE_NAME: table, ROW_COUNT: String(i === 2 ? 1 : 0) })))), { code: 'PARTIAL_TABLE_NOT_EMPTY_OR_MISSING' });
  assert.throws(() => validateEmptyPartialCounts(normalizeRowKeys(ONBOARDING_TABLES.slice(1).map(table => ({ TABLE_NAME: table, ROW_COUNT: '0' })))), { code: 'PARTIAL_TABLE_NOT_EMPTY_OR_MISSING' });
  assert.equal(PARTIAL_DROP_ORDER.length, 6);
  validateTableSet([...BASELINE_TABLES, ...ONBOARDING_TABLES], [...BASELINE_TABLES, ...ONBOARDING_TABLES], 'test');
  assert.throws(() => validateTableSet(BASELINE_TABLES.slice(1), BASELINE_TABLES, 'test'), { code: 'TABLE_SET_MISMATCH' });
});

test('old combined drafts are preserved as non-executable archives', () => {
  for (const [name, banner] of [
    ['proposed_add_user_onboarding_preferences.sql', /SUPERSEDED COMBINED DRAFT — DO NOT EXECUTE/],
    ['proposed_add_tmdb_reference_mappings.sql', /SUPERSEDED DRAFT — DO NOT EXECUTE/],
    ['proposed_seed_onboarding_reference_data.sql', /SUPERSEDED COMBINED PREFLIGHT\/APPLY DRAFT — DO NOT EXECUTE/],
  ]) {
    const archived = read(name);
    assert.match(archived, /^\/\* SUPERSEDED ARCHIVE — intentionally non-executable\./);
    assert.match(archived, banner);
    assert.match(archived, /\*\/\s*$/);
    assert.equal(count(archived, /\/\*/g), 1);
    assert.equal(count(archived, /\*\//g), 1);
  }
});
