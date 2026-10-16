#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const mysql = require('mysql2/promise');

const ROOT = path.resolve(__dirname, '..');
const MIGRATIONS = path.join(ROOT, 'scripts', 'migrations');
const ENV_FILE = 'C:\\Users\\YESOL\\Documents\\GitHub\\LITCUT_Backend\\.env';
const BACKUP_DIR = 'C:\\Users\\YESOL\\litcut_backups';
const DB_EXPECTED = 'login_db';
const HOST_EXPECTED = '127.0.0.1';
const PORT_EXPECTED = 3306;
const SERVER_EXPECTED = 'DESKTOP-SD1P8RT';
const ONBOARDING_TABLES = [
  'user_onboarding_profile', 'user_preferred_genre', 'user_interested_content',
  'onboarding_mood', 'user_preferred_mood', 'user_preferred_ott',
];
const MAPPING_TABLES = ['tmdb_genre_mapping', 'tmdb_ott_provider_mapping'];
const ALL_NEW_TABLES = [...ONBOARDING_TABLES, ...MAPPING_TABLES];
const PARTIAL_DROP_ORDER = [
  'user_preferred_ott', 'user_preferred_mood', 'user_preferred_genre',
  'user_interested_content', 'onboarding_mood', 'user_onboarding_profile',
];
const BASELINE_TABLES = [
  'auth_phone_challenge', 'auth_proof', 'auth_rate_limit', 'auth_refresh_token', 'auth_session',
  'auth_social_grant', 'content', 'content_genre', 'content_ott', 'emotion', 'episode_record',
  'episode_record_emotion', 'genre', 'ott_provider', 'overall_review', 'overall_review_emotion',
  'recommendation', 'scene_record', 'user', 'user_content_status', 'user_social_account',
];
const EXPECTED_PARENT_SCHEMA = [
  ['user', 'user_id'], ['content', 'content_id'], ['genre', 'genre_id'], ['ott_provider', 'ott_id'],
].map(([table, primaryKey]) => ({
  table, engine: 'InnoDB', collation: 'utf8mb4_unicode_ci', primaryKey,
  columnType: 'bigint unsigned', nullable: 'NO',
}));
const GENRES = ['액션', '로맨스', 'SF', '코미디', '애니메이션', '스릴러', '공포', '판타지', '히어로'];
const OTTS = ['Netflix', 'TVING', 'Coupang Play', 'Disney+', 'WATCHA', 'Wavve', 'Laftel', 'Apple TV+', 'Amazon Prime Video'];
const MOODS = [
  ['IMMERSIVE', '몰입감 있는', 1], ['MOVING', '감동적인', 2], ['CHEERFUL', '유쾌한', 3],
  ['SUSPENSEFUL', '긴장감 넘치는', 4], ['CALM', '잔잔한', 5], ['EXCITING', '설레는', 6],
  ['THOUGHT_PROVOKING', '생각할 거리가 있는', 7], ['WARM', '따뜻한', 8], ['SATISFYING', '통쾌한', 9],
  ['LINGERING', '여운이 남는', 10], ['SPOOKY', '오싹한', 11], ['UNPREDICTABLE', '예측할 수 없는', 12],
];
const EXPECTED_GENRE_MAPPINGS = [
  ['MOVIE',28,'Action','액션'], ['MOVIE',10749,'Romance','로맨스'], ['MOVIE',878,'Science Fiction','SF'],
  ['MOVIE',35,'Comedy','코미디'], ['MOVIE',16,'Animation','애니메이션'], ['MOVIE',53,'Thriller','스릴러'],
  ['MOVIE',27,'Horror','공포'], ['MOVIE',14,'Fantasy','판타지'], ['DRAMA',10759,'Action & Adventure','액션'],
  ['DRAMA',35,'Comedy','코미디'], ['DRAMA',16,'Animation','애니메이션'], ['DRAMA',10765,'Sci-Fi & Fantasy','SF'],
  ['DRAMA',10765,'Sci-Fi & Fantasy','판타지'], ['DRAMA',9648,'Mystery','스릴러'], ['DRAMA',80,'Crime','스릴러'],
];
const EXPECTED_OTT_MAPPINGS = [
  [8,'Netflix','Netflix','넷플릭스',1], [1883,'TVING','TVING','티빙',2],
  [1881,'Coupang Play','Coupang Play','쿠팡플레이',3], [337,'Disney Plus','Disney+','디즈니+',4],
  [97,'Watcha','WATCHA','왓챠',5], [356,'wavve','Wavve','웨이브',6],
  [350,'Apple TV','Apple TV+','Apple TV',8], [119,'Amazon Prime Video','Amazon Prime Video','아마존 프라임',9],
];
let RUNTIME_TARGET = { target: 'local', host: HOST_EXPECTED, server: SERVER_EXPECTED };
const APPLY_STAGES = [
  'proposed_preflight_onboarding_local_apply.sql',
  'proposed_create_user_onboarding_tables.sql',
  'proposed_verify_onboarding_schema.sql',
  'proposed_preflight_onboarding_mood_seed.sql',
  'proposed_seed_onboarding_moods.sql',
  'proposed_create_tmdb_reference_mapping_tables.sql',
  'proposed_verify_tmdb_reference_mapping_schema.sql',
  'proposed_preflight_onboarding_reference_seed.sql',
  'proposed_apply_onboarding_genre_catalog.sql',
  'proposed_apply_onboarding_ott_catalog.sql',
  'proposed_apply_onboarding_tmdb_genre_mappings.sql',
  'proposed_apply_onboarding_tmdb_ott_mappings.sql',
  'proposed_verify_onboarding_reference_seed.sql',
  'proposed_preflight_legacy_onboarding_snapshot.sql',
  'proposed_snapshot_legacy_onboarding_users.sql',
  'proposed_verify_legacy_onboarding_snapshot.sql',
];

class StopError extends Error {
  constructor(code, detail = '') { super(code); this.code = code; this.detail = detail; }
}

function parseEnv(file) {
  if (!fs.existsSync(file)) throw new StopError('ENV_FILE_MISSING');
  const env = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match) continue;
    let value = match[2].trim();
    if (value.startsWith('"') || value.startsWith("'")) {
      const quote = value[0];
      const end = value.lastIndexOf(quote);
      if (end === 0) throw new StopError('ENV_PARSE_ERROR');
      value = value.slice(1, end);
      if (quote === '"') value = value.replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    } else {
      value = value.replace(/\s+#.*$/, '').trim();
    }
    env[match[1]] = value;
  }
  return env;
}

function configFromEnv(env, options = {}) {
  const target = options.target || 'local';
  if (env.DB_NAME !== DB_EXPECTED || String(env.DB_PORT) !== String(PORT_EXPECTED)) throw new StopError('DB_ENV_TARGET_MISMATCH');
  if (target === 'local' && env.DB_HOST !== HOST_EXPECTED) throw new StopError('DB_ENV_TARGET_MISMATCH');
  if (target === 'deployment') {
    if (!env.DB_HOST || ['127.0.0.1','localhost','::1'].includes(env.DB_HOST) || options.confirmHost !== env.DB_HOST || options.confirmDatabase !== DB_EXPECTED || !options.confirmServer) {
      throw new StopError('DEPLOYMENT_TARGET_CONFIRMATION_REQUIRED');
    }
  } else if (target !== 'local') throw new StopError('INVALID_TARGET');
  if (!env.DB_USER || !env.DB_PASSWORD) throw new StopError('DB_CREDENTIALS_MISSING');
  return { host: env.DB_HOST, port: PORT_EXPECTED, database: DB_EXPECTED, user: env.DB_USER, password: env.DB_PASSWORD };
}

function splitSql(source) {
  const statements = [];
  let current = '';
  let quote = null;
  let lineComment = false;
  let blockComment = false;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (lineComment) {
      if (ch === '\n') { lineComment = false; current += '\n'; }
      continue;
    }
    if (blockComment) {
      if (ch === '*' && next === '/') { blockComment = false; i += 1; }
      continue;
    }
    if (quote) {
      current += ch;
      if (ch === '\\' && quote !== '`' && next) { current += next; i += 1; continue; }
      if (ch === quote) {
        if (next === quote) { current += next; i += 1; }
        else quote = null;
      }
      continue;
    }
    if (ch === '-' && next === '-' && (i + 2 === source.length || /\s/.test(source[i + 2]))) { lineComment = true; i += 1; continue; }
    if (ch === '#') { lineComment = true; continue; }
    if (ch === '/' && next === '*') { blockComment = true; i += 1; continue; }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; current += ch; continue; }
    if (ch === ';') {
      if (current.trim()) statements.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (quote || blockComment) throw new StopError('SQL_PARSE_ERROR');
  if (current.trim()) statements.push(current.trim());
  return statements;
}

function sqlFile(name) {
  const fullPath = path.join(MIGRATIONS, name);
  if (!fs.existsSync(fullPath)) throw new StopError('SQL_FILE_MISSING', name);
  return splitSql(fs.readFileSync(fullPath, 'utf8'));
}

async function queryRows(connection, sql, values = []) {
  const [rows] = await connection.execute(sql, values);
  return normalizeRowKeys(rows);
}

function normalizeRowKeys(rows) {
  return rows.map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key.toLowerCase(), value])));
}

function validationError(stage, table, item, expected, actual, code = 'VERIFICATION_MISMATCH') {
  return new StopError(code, `stage=${stage}; table=${table}; item=${item}; expected=${expected}; actual=${actual}`);
}

function validateInnoDbRows(rows, tables) {
  const normalized = normalizeRowKeys(rows);
  const byTable = new Map(normalized.map(row => [row.table_name, row.engine]));
  for (const table of tables) {
    const actual = byTable.get(table) || 'MISSING';
    if (actual !== 'InnoDB') throw validationError('verify_engine', table, 'ENGINE', 'InnoDB', actual, 'SCHEMA_ENGINE_MISMATCH');
  }
}

function validateEmptyPartialCounts(rows) {
  const counts = new Map(rows.map(row => [row.table_name, Number(row.row_count)]));
  for (const table of ONBOARDING_TABLES) {
    const actual = counts.has(table) ? counts.get(table) : 'MISSING';
    if (actual !== 0) throw validationError('cleanup_preflight', table, 'row_count', 0, actual, 'PARTIAL_TABLE_NOT_EMPTY_OR_MISSING');
  }
}

function validateTableSet(actualNames, expectedNames, stage) {
  const actual = [...actualNames].sort();
  const expected = [...expectedNames].sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw validationError(stage, 'database', 'base_table_names', JSON.stringify(expected), JSON.stringify(actual), 'TABLE_SET_MISMATCH');
  }
}

async function executeFile(connection, name, onStatement) {
  const statements = sqlFile(name);
  for (let index = 0; index < statements.length; index += 1) {
    const statement = statements[index];
    const keyword = statement.match(/^([A-Za-z]+)/)?.[1]?.toUpperCase();
    if (keyword === 'START') await connection.beginTransaction();
    else if (keyword === 'COMMIT') await connection.commit();
    else if (keyword === 'ROLLBACK') await connection.rollback();
    else {
      const [result] = await connection.query(statement);
      if (onStatement) await onStatement({ statement, result, index, total: statements.length });
    }
  }
  return statements.length;
}

async function verifyServer(connection) {
  const rows = await queryRows(connection,
    'SELECT VERSION() AS version, @@hostname AS hostname, @@port AS port, DATABASE() AS database_name, @@lower_case_table_names AS lct');
  const identity = rows[0];
  const expectedServer = RUNTIME_TARGET.target === 'local' ? SERVER_EXPECTED : RUNTIME_TARGET.server;
  if (!identity || identity.hostname !== expectedServer || Number(identity.port) !== PORT_EXPECTED || identity.database_name !== DB_EXPECTED) {
    throw validationError('target_preflight', 'database', 'identity', `${expectedServer}:${PORT_EXPECTED}/${DB_EXPECTED}`,
      `${identity?.hostname || 'MISSING'}:${identity?.port ?? 'MISSING'}/${identity?.database_name || 'MISSING'}`, 'MYSQL_SERVER_IDENTITY_MISMATCH');
  }
  console.log(`Target: ${RUNTIME_TARGET.host}:${PORT_EXPECTED}/${DB_EXPECTED} (server ${expectedServer}, MySQL ${identity.version})`);
  return identity;
}

async function scalar(connection, sql, values = []) {
  const rows = await queryRows(connection, sql, values);
  if (!rows.length) throw new StopError('PREFLIGHT_QUERY_EMPTY');
  return rows[0];
}

async function diagnoseParentSchema(connection) {
  const tables = EXPECTED_PARENT_SCHEMA.map(parent => parent.table);
  const actualRows = await queryRows(connection,
    `SELECT LOWER(t.table_name) AS table_key, t.table_name AS actual_table_name,
            t.engine AS engine_name, t.table_collation AS collation_name,
            c.column_name AS pk_name, c.column_type AS pk_type, c.is_nullable AS pk_nullable
     FROM information_schema.tables t
     LEFT JOIN information_schema.columns c
       ON c.table_schema=t.table_schema AND LOWER(c.table_name)=LOWER(t.table_name) AND c.column_key='PRI'
     WHERE t.table_schema=DATABASE() AND LOWER(t.table_name) IN (${tables.map(() => '?').join(',')})
     ORDER BY t.table_name, c.ordinal_position`, tables);
  const actualByTable = new Map();
  for (const row of actualRows) {
    const current = actualByTable.get(row.table_key) || { actualTableName: row.actual_table_name, primaryKeys: [] };
    current.engine = row.engine_name;
    current.collation = row.collation_name;
    if (row.pk_name) current.primaryKeys.push({
      name: row.pk_name, type: String(row.pk_type).toLowerCase(), nullable: row.pk_nullable,
    });
    actualByTable.set(row.table_key, current);
  }
  const mismatches = [];
  for (const expected of EXPECTED_PARENT_SCHEMA) {
    const actual = actualByTable.get(expected.table.toLowerCase());
    const actualPk = actual?.primaryKeys?.length === 1 ? actual.primaryKeys[0] : null;
    const comparisons = [
      ['ENGINE', expected.engine, actual?.engine || 'MISSING'],
      ['TABLE_COLLATION', expected.collation, actual?.collation || 'MISSING'],
      ['PK_COLUMN', expected.primaryKey, actualPk?.name || (actual?.primaryKeys?.length ? 'COMPOSITE_OR_MULTIPLE' : 'MISSING')],
      ['COLUMN_TYPE', expected.columnType, actualPk?.type || 'MISSING'],
      ['IS_NULLABLE', expected.nullable, actualPk?.nullable || 'MISSING'],
    ];
    for (const [field, want, got] of comparisons) {
      const pass = String(want).toLowerCase() === String(got).toLowerCase();
      console.log(`SCHEMA ${pass ? 'PASS' : 'MISMATCH'} | ${expected.table} | ${field} | expected=${want} | actual=${got}`);
      if (!pass) mismatches.push({ table: expected.table, field, expected: want, actual: got });
    }
  }
  if (mismatches.length) {
    const detail = mismatches.map(row => `${row.table}.${row.field}: expected=${row.expected}, actual=${row.actual}`).join('; ');
    throw new StopError('PARENT_SCHEMA_MISMATCH', detail);
  }
  return actualByTable;
}

async function runLocalPreflight(connection) {
  await verifyServer(connection);
  await executeFile(connection, 'proposed_preflight_onboarding_local_apply.sql');
  await diagnoseParentSchema(connection);
  const existing = await queryRows(connection,
    `SELECT table_name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name IN (${ALL_NEW_TABLES.map(() => '?').join(',')}) ORDER BY table_name`, ALL_NEW_TABLES);
  if (existing.length) {
    for (const row of existing) console.log(`VERIFY MISMATCH | stage=preflight | table=${row.table_name} | item=table_absent | expected=absent | actual=present`);
    throw validationError('preflight', existing[0].table_name, 'table_absent', 'absent', 'present', 'ALREADY_APPLIED_OR_PARTIAL');
  }

  const constraintNames = [
    'fk_user_onboarding_profile_user','chk_user_onboarding_profile_state','fk_user_preferred_genre_profile',
    'fk_user_preferred_genre_genre','fk_user_interested_content_profile','fk_user_interested_content_content',
    'uk_onboarding_mood_sort_order','fk_user_preferred_mood_profile','fk_user_preferred_mood_mood',
    'fk_user_preferred_ott_profile','fk_user_preferred_ott_provider','fk_tmdb_genre_mapping_genre',
    'fk_tmdb_ott_provider_mapping_provider',
  ];
  const collisions = await queryRows(connection,
    `SELECT constraint_name FROM information_schema.table_constraints WHERE constraint_schema=DATABASE() AND constraint_name IN (${constraintNames.map(() => '?').join(',')})`, constraintNames);
  if (collisions.length) {
    for (const row of collisions) console.log(`VERIFY MISMATCH | stage=preflight | table=database | item=constraint_name | expected=unused | actual=${row.constraint_name}`);
    throw validationError('preflight', 'database', 'constraint_name', 'unused', collisions[0].constraint_name, 'CONSTRAINT_NAME_COLLISION');
  }

  const counts = await scalar(connection,
    `SELECT (SELECT COUNT(*) FROM \`user\`) AS users,
            (SELECT COUNT(*) FROM \`user\` WHERE status='ACTIVE' AND deleted_at IS NULL) AS active_users,
            (SELECT COUNT(*) FROM genre) AS genres,
            (SELECT COUNT(*) FROM ott_provider) AS otts,
            (SELECT COUNT(*) FROM content_genre) AS content_genre_rows,
            (SELECT COUNT(*) FROM content_ott) AS content_ott_rows`);
  for (const [table, actual] of [['genre', Number(counts.genres)], ['ott_provider', Number(counts.otts)]]) {
    if (actual !== 0) throw validationError('preflight', table, 'row_count', 0, actual, 'REFERENCE_DATA_NOT_EMPTY');
  }
  const nameCollisions = await queryRows(connection,
    `SELECT 'genre' AS kind, genre_name AS name FROM genre WHERE genre_name IN (${GENRES.map(() => '?').join(',')})
     UNION ALL SELECT 'ott', ott_name FROM ott_provider WHERE ott_name IN (${OTTS.map(() => '?').join(',')})`, [...GENRES, ...OTTS]);
  if (nameCollisions.length) throw validationError('preflight', nameCollisions[0].kind, 'name', 'no seed-name collision', nameCollisions[0].name, 'REFERENCE_NAME_COLLISION');
  console.log(`Preflight: target tables absent; FK parents compatible; users=${counts.users}, active=${counts.active_users}, genres=${counts.genres}, ott=${counts.otts}, content_genre=${counts.content_genre_rows}, content_ott=${counts.content_ott_rows}`);
  return counts;
}

async function assertTableExists(connection, tableName) {
  const rows = await queryRows(connection,
    'SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name=?', [tableName]);
  if (Number(rows[0].n) !== 1) throw validationError('create_tables', tableName, 'table_exists', 1, Number(rows[0].n), 'DDL_STAGE_INCOMPLETE');
}

async function createTables(connection, fileName, expectedTables) {
  const statements = sqlFile(fileName);
  if (statements.length !== expectedTables.length) throw validationError('create_tables', fileName, 'statement_count', expectedTables.length, statements.length, 'DDL_STATEMENT_COUNT_MISMATCH');
  for (let i = 0; i < statements.length; i += 1) {
    await connection.query(statements[i]);
    await assertTableExists(connection, expectedTables[i]);
    console.log(`PASS DDL ${expectedTables[i]}`);
  }
}

async function verifyConstraintSet(connection, tables, expectedConstraints) {
  const marks = tables.map(() => '?').join(',');
  const rows = await queryRows(connection,
    `SELECT table_name, constraint_name FROM information_schema.table_constraints WHERE constraint_schema=DATABASE() AND table_name IN (${marks})`, tables);
  for (const name of expectedConstraints) {
    const table = tables.find(candidate => name.includes(candidate)) || tables.join(',');
    const row = rows.find(candidate => candidate.constraint_name === name);
    const actual = row ? `${row.table_name}.${row.constraint_name}` : 'MISSING';
    if (!row || row.table_name !== table) throw validationError('verify_constraints', table, 'constraint', `${table}.${name}`, actual, 'SCHEMA_CONSTRAINT_MISSING');
  }
}

async function verifyColumns(connection, expectedByTable) {
  const tables = Object.keys(expectedByTable);
  const rows = await queryRows(connection,
    `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name IN (${tables.map(() => '?').join(',')}) ORDER BY table_name, ordinal_position`, tables);
  const byTable = new Map(tables.map(name => [name, []]));
  for (const row of rows) byTable.get(row.table_name)?.push(row.column_name);
  for (const [table, expected] of Object.entries(expectedByTable)) {
    const actual = byTable.get(table) || [];
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw validationError('verify_columns', table, 'columns', JSON.stringify(expected), JSON.stringify(actual), 'SCHEMA_COLUMN_SET_MISMATCH');
    }
  }
}

async function verifyInnoDb(connection, tables) {
  const rows = await queryRows(connection,
    `SELECT table_name, engine FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name IN (${tables.map(() => '?').join(',')})`, tables);
  const normalized = normalizeRowKeys(rows);
  for (const table of tables) {
    const actual = normalized.find(row => row.table_name === table)?.engine || 'MISSING';
    console.log(`VERIFY ${actual === 'InnoDB' ? 'PASS' : 'MISMATCH'} | stage=verify_engine | table=${table} | item=ENGINE | expected=InnoDB | actual=${actual}`);
  }
  validateInnoDbRows(rows, tables);
}

async function insertMoodSeed(connection) {
  const preflight = sqlFile('proposed_preflight_onboarding_mood_seed.sql');
  await executeFile(connection, 'proposed_preflight_onboarding_mood_seed.sql');
  const preflightResults = [];
  for (const statement of preflight) preflightResults.push(await queryRows(connection, statement));
  if (Number(preflightResults[0]?.[0]?.existing_moods) !== 0 || preflightResults[1]?.length !== 0) {
    throw new StopError('ALREADY_APPLIED_OR_PARTIAL', 'onboarding_mood');
  }
  await connection.beginTransaction();
  try {
    const statements = sqlFile('proposed_seed_onboarding_moods.sql').filter(sql => !/^START\s+TRANSACTION$/i.test(sql));
    if (statements.length !== 1) throw validationError('seed_moods', 'onboarding_mood', 'statement_count', 1, statements.length, 'MOOD_SEED_STATEMENT_COUNT_MISMATCH');
    await connection.query(statements[0]);
    const rows = await queryRows(connection, 'SELECT mood_code, display_name, sort_order FROM onboarding_mood ORDER BY sort_order');
    const same = rows.length === MOODS.length && rows.every((row, i) => row.mood_code === MOODS[i][0] && row.display_name === MOODS[i][1] && Number(row.sort_order) === MOODS[i][2]);
    if (!same) throw validationError('seed_moods', 'onboarding_mood', 'rows', JSON.stringify(MOODS), JSON.stringify(rows), 'MOOD_SEED_VALIDATION_MISMATCH');
    await connection.commit();
    console.log('PASS seed moods=12 (committed after exact validation)');
  } catch (error) {
    await connection.rollback();
    throw error;
  }
}

async function runReferenceSeed(connection, baseline) {
  const [counts, genreNames, ottNames, genreMaps, ottMaps] = await Promise.all([
    scalar(connection, `SELECT (SELECT COUNT(*) FROM genre) AS genres, (SELECT COUNT(*) FROM ott_provider) AS otts,
      (SELECT COUNT(*) FROM onboarding_mood) AS moods, (SELECT COUNT(*) FROM tmdb_genre_mapping) AS genre_maps,
      (SELECT COUNT(*) FROM tmdb_ott_provider_mapping) AS ott_maps`),
    queryRows(connection, `SELECT genre_name FROM genre WHERE genre_name IN (${GENRES.map(() => '?').join(',')})`, GENRES),
    queryRows(connection, `SELECT ott_name FROM ott_provider WHERE ott_name IN (${OTTS.map(() => '?').join(',')})`, OTTS),
    queryRows(connection, 'SELECT content_type, tmdb_genre_id FROM tmdb_genre_mapping'),
    queryRows(connection, 'SELECT region_code, tmdb_provider_id FROM tmdb_ott_provider_mapping'),
  ]);
  if (Number(counts.genres) !== 0 || Number(counts.otts) !== 0 || Number(counts.moods) !== 12 || Number(counts.genre_maps) !== 0 || Number(counts.ott_maps) !== 0 || genreNames.length || ottNames.length || genreMaps.length || ottMaps.length) {
    throw new StopError('ALREADY_APPLIED_OR_CONFLICTING_SEED');
  }
  await executeFile(connection, 'proposed_preflight_onboarding_reference_seed.sql');

  const beforeRelations = await scalar(connection, 'SELECT COUNT(*) AS cg FROM content_genre');
  const beforeOttRelations = await scalar(connection, 'SELECT COUNT(*) AS co FROM content_ott');
  await connection.beginTransaction();
  try {
    for (const file of [
      'proposed_apply_onboarding_genre_catalog.sql',
      'proposed_apply_onboarding_ott_catalog.sql',
      'proposed_apply_onboarding_tmdb_genre_mappings.sql',
      'proposed_apply_onboarding_tmdb_ott_mappings.sql',
    ]) {
      const statements = sqlFile(file).filter(sql => !/^START\s+TRANSACTION$/i.test(sql));
      if (statements.length !== 1) throw validationError('reference_seed', file, 'statement_count', 1, statements.length, 'SEED_STATEMENT_COUNT_MISMATCH');
      await connection.query(statements[0]);
      console.log(`PASS DML ${file}`);
    }
    const after = await scalar(connection,
      `SELECT (SELECT COUNT(*) FROM genre) AS genres,
              (SELECT COUNT(*) FROM ott_provider) AS otts,
              (SELECT COUNT(*) FROM onboarding_mood) AS moods,
              (SELECT COUNT(*) FROM tmdb_genre_mapping) AS genre_maps,
              (SELECT COUNT(*) FROM tmdb_ott_provider_mapping) AS ott_maps,
              (SELECT COUNT(*) FROM content_genre) AS content_genre_rows,
              (SELECT COUNT(*) FROM content_ott) AS content_ott_rows`);
    await executeFile(connection, 'proposed_verify_onboarding_reference_seed.sql');
    const referenceChecks = [
      ['genre', 'row_count', 9, Number(after.genres)], ['ott_provider', 'row_count', 9, Number(after.otts)],
      ['onboarding_mood', 'row_count', 12, Number(after.moods)], ['tmdb_genre_mapping', 'row_count', 15, Number(after.genre_maps)],
      ['tmdb_ott_provider_mapping', 'row_count', 8, Number(after.ott_maps)],
      ['content_genre', 'row_count_unchanged', Number(beforeRelations.cg), Number(after.content_genre_rows)],
      ['content_ott', 'row_count_unchanged', Number(beforeOttRelations.co), Number(after.content_ott_rows)],
    ];
    for (const [table, item, expected, actual] of referenceChecks) {
      if (expected !== actual) throw validationError('reference_seed', table, item, expected, actual, 'REFERENCE_SEED_VALIDATION_MISMATCH');
    }
    const moodRows = await queryRows(connection, 'SELECT mood_code, display_name, sort_order FROM onboarding_mood ORDER BY sort_order');
    if (moodRows.length !== MOODS.length || !moodRows.every((row, i) => row.mood_code === MOODS[i][0] && row.display_name === MOODS[i][1] && Number(row.sort_order) === MOODS[i][2])) throw validationError('reference_seed', 'onboarding_mood', 'values', JSON.stringify(MOODS), JSON.stringify(moodRows), 'MOOD_SEED_VALIDATION_MISMATCH');
    const genres = await queryRows(connection, 'SELECT genre_name FROM genre ORDER BY genre_name');
    const genreSet = new Set(genres.map(row => row.genre_name));
    if (genres.length !== GENRES.length || GENRES.some(name => !genreSet.has(name))) throw validationError('reference_seed', 'genre', 'names', JSON.stringify(GENRES), JSON.stringify(genres.map(row => row.genre_name)), 'GENRE_SEED_VALIDATION_MISMATCH');
    const otts = await queryRows(connection, 'SELECT ott_name FROM ott_provider ORDER BY ott_name');
    const ottSet = new Set(otts.map(row => row.ott_name));
    if (otts.length !== OTTS.length || OTTS.some(name => !ottSet.has(name))) throw validationError('reference_seed', 'ott_provider', 'names', JSON.stringify(OTTS), JSON.stringify(otts.map(row => row.ott_name)), 'OTT_SEED_VALIDATION_MISMATCH');
    const forbiddenAds = await queryRows(connection, 'SELECT tmdb_provider_id FROM tmdb_ott_provider_mapping WHERE region_code=? AND tmdb_provider_id=?', ['KR', 1796]);
    if (forbiddenAds.length) throw new StopError('UNEXPECTED_AD_TIER_PROVIDER_MAPPING');
    const actualGenreMappings = await queryRows(connection,
      `SELECT m.content_type, m.tmdb_genre_id, m.source_name, g.genre_name
       FROM tmdb_genre_mapping m JOIN genre g ON g.genre_id=m.genre_id
       ORDER BY m.content_type, m.tmdb_genre_id, g.genre_name`);
    const normalizedGenreMappings = actualGenreMappings.map(row => [row.content_type, Number(row.tmdb_genre_id), row.source_name, row.genre_name]);
    const sortMappings = rows => rows.map(row => JSON.stringify(row)).sort();
    if (JSON.stringify(sortMappings(normalizedGenreMappings)) !== JSON.stringify(sortMappings(EXPECTED_GENRE_MAPPINGS))) throw validationError('reference_seed', 'tmdb_genre_mapping', 'rows', JSON.stringify(EXPECTED_GENRE_MAPPINGS), JSON.stringify(normalizedGenreMappings), 'TMDB_GENRE_MAPPING_VALIDATION_MISMATCH');
    const actualOttMappings = await queryRows(connection,
      `SELECT m.tmdb_provider_id, m.source_name, p.ott_name, m.display_name_ko, m.sort_order
       FROM tmdb_ott_provider_mapping m JOIN ott_provider p ON p.ott_id=m.ott_id
       WHERE m.region_code='KR' ORDER BY m.sort_order`);
    const normalizedOttMappings = actualOttMappings.map(row => [Number(row.tmdb_provider_id), row.source_name, row.ott_name, row.display_name_ko, Number(row.sort_order)]);
    if (JSON.stringify(sortMappings(normalizedOttMappings)) !== JSON.stringify(sortMappings(EXPECTED_OTT_MAPPINGS))) throw validationError('reference_seed', 'tmdb_ott_provider_mapping', 'rows', JSON.stringify(EXPECTED_OTT_MAPPINGS), JSON.stringify(normalizedOttMappings), 'TMDB_OTT_MAPPING_VALIDATION_MISMATCH');
    await connection.commit();
    console.log(`PASS reference seed committed: genre=9, ott=9, mood=12, tmdbGenre=15, tmdbOtt=8; content_genre=${after.content_genre_rows}, content_ott=${after.content_ott_rows}`);
  } catch (error) {
    await connection.rollback();
    throw error;
  }
}

async function snapshotLegacy(connection) {
  await executeFile(connection, 'proposed_preflight_legacy_onboarding_snapshot.sql');
  const preflight = await scalar(connection,
    "SELECT COUNT(*) AS total_users,\n            SUM(status='ACTIVE' AND deleted_at IS NULL) AS active_users,\n            MAX(user_id) AS max_user_id,\n            (SELECT COUNT(*) FROM user_onboarding_profile) AS existing_profiles\n     FROM `user`");
  if (Number(preflight.existing_profiles) !== 0) throw new StopError('ALREADY_APPLIED_OR_PARTIAL', 'legacy snapshot');
  const activeCount = Number(preflight.active_users || 0);
  await connection.beginTransaction();
  try {
    const statements = sqlFile('proposed_snapshot_legacy_onboarding_users.sql').filter(sql => !/^START\s+TRANSACTION$/i.test(sql));
    if (statements.length !== 1) throw validationError('legacy_snapshot', 'user_onboarding_profile', 'statement_count', 1, statements.length, 'SNAPSHOT_STATEMENT_COUNT_MISMATCH');
    const [result] = await connection.query(statements[0]);
    if (Number(result.affectedRows) !== activeCount) throw validationError('legacy_snapshot', 'user_onboarding_profile', 'affected_rows', activeCount, Number(result.affectedRows), 'SNAPSHOT_AFFECTED_ROWS_MISMATCH');
    const [statusRows, missingRows] = await Promise.all([
      queryRows(connection, 'SELECT onboarding_status, COUNT(*) AS n FROM user_onboarding_profile GROUP BY onboarding_status'),
      queryRows(connection, `SELECT COUNT(*) AS n FROM \`user\` u LEFT JOIN user_onboarding_profile p ON p.user_id=u.user_id WHERE u.status='ACTIVE' AND u.deleted_at IS NULL AND p.user_id IS NULL`),
    ]);
    await executeFile(connection, 'proposed_verify_legacy_onboarding_snapshot.sql');
    const legacyCount = Number(statusRows.find(row => row.onboarding_status === 'LEGACY_SKIPPED')?.n || 0);
    const completedCount = Number(statusRows.find(row => row.onboarding_status === 'COMPLETED')?.n || 0);
    if (legacyCount !== activeCount) throw validationError('legacy_snapshot', 'user_onboarding_profile', 'LEGACY_SKIPPED_count', activeCount, legacyCount, 'LEGACY_SNAPSHOT_VALIDATION_MISMATCH');
    if (completedCount !== 0) throw validationError('legacy_snapshot', 'user_onboarding_profile', 'COMPLETED_count', 0, completedCount, 'LEGACY_SNAPSHOT_VALIDATION_MISMATCH');
    if (Number(missingRows[0].n) !== 0) throw validationError('legacy_snapshot', 'user_onboarding_profile', 'active_users_without_profile', 0, Number(missingRows[0].n), 'LEGACY_SNAPSHOT_VALIDATION_MISMATCH');
    await connection.commit();
    console.log(`PASS legacy snapshot committed: active=${activeCount}, LEGACY_SKIPPED=${legacyCount}, missing=0`);
  } catch (error) {
    await connection.rollback();
    throw error;
  }
}

async function checkBackup(filePath, expectedTableCount, backupDir) {
  if (!filePath) throw new StopError('BACKUP_FILE_REQUIRED');
  const absolute = path.resolve(filePath);
  if (!absolute.toLowerCase().startsWith(path.resolve(backupDir).toLowerCase() + path.sep)) throw new StopError('BACKUP_PATH_OUTSIDE_APPROVED_DIR');
  if (!fs.existsSync(absolute)) throw new StopError('BACKUP_FILE_MISSING');
  const contents = fs.readFileSync(absolute, 'utf8');
  const createCount = (contents.match(/^CREATE TABLE /gm) || []).length;
  if (!contents.includes('-- Dump completed on ') || createCount !== expectedTableCount) throw new StopError('BACKUP_VALIDATION_FAILED');
  console.log(`Backup verified: tables=${createCount}, dump-completed=yes`);
}

function localTimestamp() {
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
}

function redactMySqlStderr(stderr, password) {
  let safe = String(stderr || '');
  if (password) safe = safe.split(password).join('[REDACTED]');
  safe = safe.replace(/(password\s*[=:]\s*)[^\s,;]+/gi, '$1[REDACTED]');
  return safe.trim();
}

async function createBackup(config, connection, backupDir) {
  await verifyServer(connection);
  const row = await scalar(connection, "SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema=DATABASE() AND table_type='BASE TABLE'");
  const expectedCount = Number(row.n);
  fs.mkdirSync(backupDir, { recursive: true });
  const output = path.join(backupDir, `login_db_before_onboarding_${localTimestamp()}.sql`);
  if (fs.existsSync(output)) throw new StopError('BACKUP_PATH_ALREADY_EXISTS');
  const args = [
    '--no-defaults', `--host=${config.host}`, `--port=${config.port}`, `--user=${config.user}`,
    '--single-transaction', '--routines', '--triggers', '--events', '--hex-blob',
    '--set-gtid-purged=OFF', '--no-tablespaces', '--default-character-set=utf8mb4',
    `--databases=${DB_EXPECTED}`, `--result-file=${output}`,
  ];
  const result = await new Promise((resolve, reject) => {
    const childEnv = {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      WINDIR: process.env.WINDIR,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      MYSQL_PWD: config.password,
    };
    const child = spawn('mysqldump', args, { env: childEnv, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.once('error', () => reject(new StopError('MYSQLDUMP_START_FAILED')));
    child.once('close', (exitCode) => resolve({ exitCode, stderr }));
  });
  if (result.exitCode !== 0) {
    const detail = redactMySqlStderr(result.stderr, config.password);
    throw new StopError('MYSQLDUMP_FAILED', `exit=${result.exitCode}${detail ? `; ${detail}` : ''}`);
  }
  await checkBackup(output, expectedCount, backupDir);
  const stat = fs.statSync(output);
  const hash = crypto.createHash('sha256').update(fs.readFileSync(output)).digest('hex');
  console.log(`Backup complete: ${output}; bytes=${stat.size}; sha256=${hash}`);
}

async function verifyFinal(connection) {
  const tables = await queryRows(connection,
    `SELECT table_name FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name IN (${ALL_NEW_TABLES.map(() => '?').join(',')})`, ALL_NEW_TABLES);
  if (tables.length !== 8) throw validationError('final_verify', 'onboarding_and_tmdb_mapping', 'table_count', 8, tables.length, 'FINAL_TABLE_COUNT_MISMATCH');
  const counts = await scalar(connection,
    `SELECT (SELECT COUNT(*) FROM onboarding_mood) AS moods,
            (SELECT COUNT(*) FROM genre) AS genres,
            (SELECT COUNT(*) FROM ott_provider) AS otts,
            (SELECT COUNT(*) FROM tmdb_genre_mapping) AS genre_maps,
            (SELECT COUNT(*) FROM tmdb_ott_provider_mapping) AS ott_maps,
            (SELECT COUNT(*) FROM \`user\` WHERE status='ACTIVE' AND deleted_at IS NULL) AS active_users,
            (SELECT COUNT(*) FROM \`user\` u JOIN user_onboarding_profile p ON p.user_id=u.user_id WHERE u.status='ACTIVE' AND u.deleted_at IS NULL AND p.onboarding_status='LEGACY_SKIPPED') AS legacy_active,
            (SELECT COUNT(*) FROM \`user\` u LEFT JOIN user_onboarding_profile p ON p.user_id=u.user_id WHERE u.status='ACTIVE' AND u.deleted_at IS NULL AND p.user_id IS NULL) AS missing_active`);
  const checks = [
    ['onboarding_mood', 12, Number(counts.moods)], ['genre', 9, Number(counts.genres)], ['ott_provider', 9, Number(counts.otts)],
    ['tmdb_genre_mapping', 15, Number(counts.genre_maps)], ['tmdb_ott_provider_mapping', 8, Number(counts.ott_maps)],
    ['user_onboarding_profile.active_LEGACY_SKIPPED', Number(counts.active_users), Number(counts.legacy_active)],
    ['user_onboarding_profile.active_without_profile', 0, Number(counts.missing_active)],
  ];
  for (const [table, expected, actual] of checks) if (expected !== actual) throw validationError('final_verify', table, 'row_count', expected, actual, 'FINAL_COUNT_MISMATCH');
  console.log(`FINAL PASS: tables=8, mood=12, genre=9, ott=9, tmdbGenre=15, tmdbOtt=8, activeLegacy=${counts.legacy_active}`);
}

async function cleanupPartialTables(connection) {
  await verifyServer(connection);
  const nameRows = await queryRows(connection,
    "SELECT table_name FROM information_schema.tables WHERE table_schema=DATABASE() AND table_type='BASE TABLE' ORDER BY table_name");
  const before = nameRows.map(row => row.table_name);
  const expectedBefore = [...BASELINE_TABLES, ...ONBOARDING_TABLES];
  validateTableSet(before, expectedBefore, 'cleanup_preflight');
  const countRows = [];
  for (const table of ONBOARDING_TABLES) {
    const rows = await queryRows(connection, `SELECT COUNT(*) AS row_count FROM \`${table}\``);
    countRows.push({ table_name: table, row_count: rows[0].row_count });
  }
  console.log(`Partial table row counts: ${countRows.map(row => `${row.table_name}=${row.row_count}`).join(', ')}`);
  validateEmptyPartialCounts(countRows);
  console.log(`Cleanup preflight PASS: ${countRows.map(row => `${row.table_name}=0`).join(', ')}`);
  for (const table of PARTIAL_DROP_ORDER) {
    await connection.query(`DROP TABLE \`${table}\``);
    const exists = await queryRows(connection,
      'SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name=?', [table]);
    if (Number(exists[0].n) !== 0) throw validationError('cleanup_drop', table, 'table_exists', 0, Number(exists[0].n), 'DROP_VERIFICATION_MISMATCH');
    console.log(`PASS DROP ${table}`);
  }
  const afterRows = await queryRows(connection,
    "SELECT table_name FROM information_schema.tables WHERE table_schema=DATABASE() AND table_type='BASE TABLE' ORDER BY table_name");
  const after = afterRows.map(row => row.table_name);
  validateTableSet(after, BASELINE_TABLES, 'cleanup_final_verify');
  console.log(`Cleanup complete: dropped=${PARTIAL_DROP_ORDER.length}; remaining_base_tables=${after.length}; original_21_preserved=yes`);
}

async function verifyBackfill(connection) {
  await verifyServer(connection);
  const totals = await scalar(connection,
    'SELECT (SELECT COUNT(*) FROM content_genre) AS content_genre_rows, (SELECT COUNT(*) FROM content_ott) AS content_ott_rows');
  const genreCoverage = await queryRows(connection,
    `SELECT g.genre_name, COUNT(cg.content_id) AS relation_rows, COUNT(DISTINCT cg.content_id) AS content_count
     FROM genre g LEFT JOIN content_genre cg ON cg.genre_id=g.genre_id
     GROUP BY g.genre_id, g.genre_name ORDER BY g.genre_id`);
  const ottCoverage = await queryRows(connection,
    `SELECT p.ott_name, COUNT(co.content_id) AS relation_rows, COUNT(DISTINCT co.content_id) AS content_count
     FROM ott_provider p LEFT JOIN content_ott co ON co.ott_id=p.ott_id
     GROUP BY p.ott_id, p.ott_name ORDER BY p.ott_id`);
  console.log(`BACKFILL COUNTS: content_genre=${totals.content_genre_rows}; content_ott=${totals.content_ott_rows}`);
  for (const row of genreCoverage) console.log(`GENRE ${row.genre_name}: relation_rows=${row.relation_rows}; content_count=${row.content_count}`);
  for (const row of ottCoverage) console.log(`OTT ${row.ott_name}: relation_rows=${row.relation_rows}; content_count=${row.content_count}`);
  return { totals, genreCoverage, ottCoverage };
}

function parseArgs(args) {
  const modes = args.filter(arg => ['--backup', '--diagnose', '--cleanup-partial', '--verify-backfill', '--check', '--apply'].includes(arg));
  if (modes.length !== 1) throw new StopError('USAGE', 'choose exactly one of --backup, --diagnose, --cleanup-partial, --verify-backfill, --check, --apply');
  const value = name => {
    const prefix = `${name}=`;
    const inline = args.find(arg => arg.startsWith(prefix));
    if (inline) return inline.slice(prefix.length);
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : null;
  };
  return {
    mode: modes[0], target: value('--target') || 'local',
    envFile: value('--env-file') || ENV_FILE, backupFile: value('--backup-file'),
    backupDir: value('--backup-dir') || BACKUP_DIR,
    confirmHost: value('--confirm-host'), confirmServer: value('--confirm-server'), confirmDatabase: value('--confirm-db'),
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const config = configFromEnv(parseEnv(options.envFile), options);
  RUNTIME_TARGET = { target: options.target, host: config.host, server: options.target === 'local' ? SERVER_EXPECTED : options.confirmServer };
  for (const name of APPLY_STAGES) sqlFile(name);
  console.log(`Prepared SQL stages: ${APPLY_STAGES.length}; mode=${options.mode}; target=${options.target}`);
  let connection;
  try {
    connection = await mysql.createConnection({ ...config, charset: 'utf8mb4', supportBigNumbers: true, bigNumberStrings: true, dateStrings: true });
    if (options.mode === '--backup') {
      await createBackup(config, connection, options.backupDir);
      return;
    }
    if (options.mode === '--diagnose') {
      await verifyServer(connection);
      const names = await queryRows(connection,
        'SELECT table_name AS table_name FROM information_schema.tables WHERE table_schema=DATABASE() AND table_type=\'BASE TABLE\' ORDER BY table_name');
      console.log(`Existing base tables (${names.length}): ${names.map(row => row.table_name).join(', ')}`);
      await diagnoseParentSchema(connection);
      console.log('DIAGNOSE PASS: read-only parent schema metadata only.');
      return;
    }
    if (options.mode === '--cleanup-partial') {
      await cleanupPartialTables(connection);
      return;
    }
    if (options.mode === '--verify-backfill') {
      await verifyBackfill(connection);
      return;
    }
    const initial = await runLocalPreflight(connection);
    if (options.mode === '--check') {
      console.log('CHECK PASS: read-only preflight only; no SQL changes made.');
      return;
    }
    const tableCount = Number((await scalar(connection, "SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema=DATABASE() AND table_type='BASE TABLE'")).n);
    await checkBackup(options.backupFile, tableCount, options.backupDir);
    // Re-run the critical preflight immediately before the first DDL.
    const current = await runLocalPreflight(connection);
    if (Number(current.users) !== Number(initial.users) || Number(current.active_users) !== Number(initial.active_users)) throw new StopError('USER_COHORT_CHANGED_AFTER_CHECK');

    await createTables(connection, 'proposed_create_user_onboarding_tables.sql', ONBOARDING_TABLES);
    await executeFile(connection, 'proposed_verify_onboarding_schema.sql');
    await verifyInnoDb(connection, ONBOARDING_TABLES);
    await verifyColumns(connection, {
      user_onboarding_profile: ['user_id','preferred_content_type','onboarding_status','completed_at','created_at','updated_at'],
      user_preferred_genre: ['user_id','genre_id'],
      user_interested_content: ['user_id','content_id'],
      onboarding_mood: ['mood_code','display_name','sort_order','is_active'],
      user_preferred_mood: ['user_id','mood_code'],
      user_preferred_ott: ['user_id','ott_id'],
    });
    await verifyConstraintSet(connection, ONBOARDING_TABLES, [
      'fk_user_onboarding_profile_user','chk_user_onboarding_profile_state','fk_user_preferred_genre_profile',
      'fk_user_preferred_genre_genre','fk_user_interested_content_profile','fk_user_interested_content_content',
      'uk_onboarding_mood_sort_order','fk_user_preferred_mood_profile','fk_user_preferred_mood_mood',
      'fk_user_preferred_ott_profile','fk_user_preferred_ott_provider',
    ]);
    await insertMoodSeed(connection);
    await createTables(connection, 'proposed_create_tmdb_reference_mapping_tables.sql', MAPPING_TABLES);
    await executeFile(connection, 'proposed_verify_tmdb_reference_mapping_schema.sql');
    await verifyInnoDb(connection, MAPPING_TABLES);
    await verifyColumns(connection, {
      tmdb_genre_mapping: ['content_type','tmdb_genre_id','genre_id','source_name'],
      tmdb_ott_provider_mapping: ['region_code','tmdb_provider_id','ott_id','source_name','display_name_ko','is_onboarding_enabled','sort_order'],
    });
    await verifyConstraintSet(connection, MAPPING_TABLES, ['fk_tmdb_genre_mapping_genre','fk_tmdb_ott_provider_mapping_provider']);
    await runReferenceSeed(connection, initial);
    await snapshotLegacy(connection);
    await verifyFinal(connection);
  } finally {
    if (connection) await connection.end().catch(() => {});
  }
}

if (require.main === module) {
  main().catch(error => {
    const code = error instanceof StopError ? error.code : 'UNEXPECTED_FAILURE';
    const detail = error instanceof StopError ? error.detail : '';
    console.error(`STOP: ${code}${detail ? ` (${detail})` : ''}. No automatic retry or cleanup was attempted.`);
    process.exitCode = 1;
  });
}

module.exports = { APPLY_STAGES, EXPECTED_PARENT_SCHEMA, ONBOARDING_TABLES, PARTIAL_DROP_ORDER, BASELINE_TABLES, splitSql, configFromEnv, parseEnv, parseArgs, redactMySqlStderr, normalizeRowKeys, validateInnoDbRows, validateEmptyPartialCounts, validateTableSet };
