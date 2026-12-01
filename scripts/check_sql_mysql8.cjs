/*
 * MySQL 8.0 check of every SQL statement the review sentiment feature sends:
 *   scripts/verify_sentiment_reco.cjs, scripts/check_review_sentiment.cjs,
 *   scripts/backfill_review_sentiment.cjs, services/reviewSentiment.js and the seed-rule reads of
 *   repositories/exploreRepository.js.
 *
 * 1. Static (always): no MySQL 8.0 reserved word as an unquoted alias (AS lag broke the server run,
 *    2026-12-01: LAG is reserved since 8.0.2), one statement per call (no ';'), only '?' placeholders
 *    and as many as parameters.
 * 2. EXPLAIN (with a DB): each read statement as EXPLAIN <sql> on a READ ONLY session, so MySQL parses
 *    it and resolves every table and column against the real schema without running it. Write
 *    statements (the server's upsert) get the static check only (EXPLAIN INSERT is refused in a READ
 *    ONLY session).
 *
 * Usage (repository root; DB settings from .env, as the server):
 *   node scripts/check_sql_mysql8.cjs            static + EXPLAIN on the DB of .env (read only)
 *   node scripts/check_sql_mysql8.cjs --static   static only (no DB)
 * Prints statement names and OK / error code + MySQL message (parameters are dummies: 0).
 * Exit code 1 when anything fails. test/sqlMysql8.test.js runs the same checks (EXPLAIN when
 * LITCUT_MYSQL8_TEST_DB is set, see docs/REVIEW_TEXT_SENTIMENT.md).
 */
'use strict';

// MySQL 8.0 reserved words (https://dev.mysql.com/doc/refman/8.0/en/keywords.html, "(R)"), the ones
// a column alias or table alias could plausibly collide with, including all added in 8.0.
const RESERVED = new Set(`
ACCESSIBLE ADD ALL ALTER ANALYZE AND AS ASC ASENSITIVE BEFORE BETWEEN BIGINT BINARY BLOB BOTH BY CALL
CASCADE CASE CHANGE CHAR CHARACTER CHECK COLLATE COLUMN CONDITION CONSTRAINT CONTINUE CONVERT CREATE
CROSS CUBE CUME_DIST CURRENT_DATE CURRENT_TIME CURRENT_TIMESTAMP CURRENT_USER CURSOR DATABASE DATABASES
DAY_HOUR DAY_MICROSECOND DAY_MINUTE DAY_SECOND DEC DECIMAL DECLARE DEFAULT DELAYED DELETE DENSE_RANK
DESC DESCRIBE DETERMINISTIC DISTINCT DISTINCTROW DIV DOUBLE DROP DUAL EACH ELSE ELSEIF EMPTY ENCLOSED
ESCAPED EXCEPT EXISTS EXIT EXPLAIN FALSE FETCH FIRST_VALUE FLOAT FLOAT4 FLOAT8 FOR FORCE FOREIGN FROM
FULLTEXT FUNCTION GENERATED GET GRANT GROUP GROUPING GROUPS HAVING HIGH_PRIORITY HOUR_MICROSECOND
HOUR_MINUTE HOUR_SECOND IF IGNORE IN INDEX INFILE INNER INOUT INSENSITIVE INSERT INT INT1 INT2 INT3 INT4
INT8 INTEGER INTERSECT INTERVAL INTO IO_AFTER_GTIDS IO_BEFORE_GTIDS IS ITERATE JOIN JSON_TABLE KEY KEYS
KILL LAG LAST_VALUE LATERAL LEAD LEADING LEAVE LEFT LIKE LIMIT LINEAR LINES LOAD LOCALTIME
LOCALTIMESTAMP LOCK LONG LONGBLOB LONGTEXT LOOP LOW_PRIORITY MASTER_BIND MASTER_SSL_VERIFY_SERVER_CERT
MATCH MAXVALUE MEDIUMBLOB MEDIUMINT MEDIUMTEXT MIDDLEINT MINUTE_MICROSECOND MINUTE_SECOND MOD MODIFIES
NATURAL NOT NO_WRITE_TO_BINLOG NTH_VALUE NTILE NULL NUMERIC OF ON OPTIMIZE OPTIMIZER_COSTS OPTION
OPTIONALLY OR ORDER OUT OUTER OUTFILE OVER PARTITION PERCENT_RANK PRECISION PRIMARY PROCEDURE PURGE
RANGE RANK READ READS READ_WRITE REAL RECURSIVE REFERENCES REGEXP RELEASE RENAME REPEAT REPLACE REQUIRE
RESIGNAL RESTRICT RETURN REVOKE RIGHT RLIKE ROW ROWS ROW_NUMBER SCHEMA SCHEMAS SECOND_MICROSECOND
SELECT SENSITIVE SEPARATOR SET SHOW SIGNAL SMALLINT SPATIAL SPECIFIC SQL SQLEXCEPTION SQLSTATE
SQLWARNING SQL_BIG_RESULT SQL_CALC_FOUND_ROWS SQL_SMALL_RESULT SSL STARTING STORED STRAIGHT_JOIN SYSTEM
TABLE TERMINATED THEN TINYBLOB TINYINT TINYTEXT TO TRAILING TRIGGER TRUE UNDO UNION UNIQUE UNLOCK
UNSIGNED UPDATE USAGE USE USING UTC_DATE UTC_TIME UTC_TIMESTAMP VALUES VARBINARY VARCHAR VARCHARACTER
VARYING VIRTUAL WHEN WHERE WHILE WINDOW WITH WRITE XOR YEAR_MONTH ZEROFILL
`.trim().split(/\s+/));

// Text outside quoted strings (placeholders and keywords inside '...' do not count).
const outsideQuotes = (sql) => sql.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/g, "''");

// Static problems of one statement: [] when fine.
const staticProblems = ({ sql, params = [] }) => {
  const problems = [];
  const text = outsideQuotes(sql);
  for (const match of text.matchAll(/\bAS\s+([A-Za-z_][A-Za-z0-9_$]*)/gi)) {
    if (RESERVED.has(match[1].toUpperCase())) problems.push(`reserved word as alias: ${match[1]}`);
  }
  // Table aliases: FROM/JOIN <table> <alias> (an alias equal to a clause keyword is the next clause).
  const CLAUSES = new Set(['WHERE', 'ON', 'INNER', 'LEFT', 'RIGHT', 'CROSS', 'JOIN', 'GROUP', 'ORDER', 'LIMIT', 'UNION', 'USING', 'AS', 'SET', 'HAVING', 'WINDOW', 'FOR', 'STRAIGHT_JOIN', 'NATURAL']);
  for (const match of text.matchAll(/\b(?:FROM|JOIN)\s+`?[A-Za-z_][A-Za-z0-9_$]*`?\s+([A-Za-z_][A-Za-z0-9_$]*)/gi)) {
    const alias = match[1].toUpperCase();
    if (!CLAUSES.has(alias) && RESERVED.has(alias)) problems.push(`reserved word as table alias: ${match[1]}`);
  }
  if (/;\s*\S/.test(text) || /;\s*$/.test(text)) problems.push('more than one statement (;)');
  if (/(^|[^:]):[A-Za-z_][A-Za-z0-9_]*/.test(text.replace(/\d{1,2}:\d{2}/g, ''))) problems.push('named placeholder');
  const placeholders = (text.match(/\?/g) || []).length;
  if (placeholders !== params.length) problems.push(`placeholders ${placeholders} != params ${params.length}`);
  return problems;
};

// A db stand-in that records every statement and answers with rows of the shape the callers read.
const recordingDb = (answer = () => [[]]) => {
  const statements = [];
  const run = async (sql, params = []) => {
    const text = typeof sql === 'string' ? sql : sql?.sql;
    statements.push({ sql: text, params });
    return answer(text, params);
  };
  return { statements, db: { query: run, execute: run, end: async () => {} } };
};

// Every statement of the feature, with dummy parameters (0 / '0'), named.
const collectStatements = async () => {
  const out = [];
  const add = (name, { sql, params }, write = false) => out.push({ name, sql, params, write });

  // scripts/verify_sentiment_reco.cjs
  const { SQL } = require('./verify_sentiment_reco.cjs');
  add('verify.recorded_contents', { sql: SQL.recordedContents, params: [0, 0, 0] });
  add('verify.content_titles', { sql: SQL.contentTitles(2), params: [0, 0] });
  add('verify.analysis_lag', { sql: SQL.analysisLag, params: [0, 0] });
  add('verify.max_episode', { sql: SQL.maxEpisode, params: [0, 0] });

  // repositories/exploreRepository.js (seed rules)
  const { createExploreRepository } = require('../repositories/exploreRepository');
  const repo = recordingDb();
  const explore = createExploreRepository(repo.db);
  await explore.getEmotionRecords('0', 2000);
  await explore.getSeedStatuses('0');
  await explore.getTextSentimentRecords('0', 2000);
  await explore.getTextSentimentRecords('0', 2000, { includeIconRecords: true });
  ['explore.emotion_records', 'explore.seed_statuses', 'explore.text_sentiment_records', 'explore.text_sentiment_records_with_icons']
    .forEach((name, index) => add(name, repo.statements[index]));

  // scripts/check_review_sentiment.cjs
  const check = recordingDb((sql) => (sql.includes('information_schema') || sql.startsWith('SELECT COUNT(*) AS n FROM review_text_sentiment') ? [[{ n: 1 }]] : [[]]));
  const log = console.log;
  console.log = () => {};
  try { await require('./check_review_sentiment.cjs').main({ db: check.db, env: {} }); } finally { console.log = log; }
  check.statements.forEach((statement, index) => add(`check_review_sentiment.${index + 1}`, statement));

  // scripts/backfill_review_sentiment.cjs (--check with the table, --check before the migration, a page)
  const backfill = require('./backfill_review_sentiment.cjs');
  for (const exists of [true, false]) {
    const b = recordingDb((sql) => (sql.includes('information_schema') ? [[{ n: exists ? 1 : 0 }]] : [[{ targets: 0, short_texts: 0, chars: 0 }]]));
    console.log = () => {};
    try { await backfill.check(b.db, { types: ['OVERALL', 'EPISODE'], rpm: 60 }); } finally { console.log = log; }
    b.statements.forEach((statement, index) => add(`backfill.check${exists ? '' : '_no_table'}.${index + 1}`, statement));
  }
  for (const type of ['OVERALL', 'EPISODE']) add(`backfill.page.${type}`, { sql: backfill.pageQuery(type), params: [0] });

  // services/reviewSentiment.js (server analysis): read text, read hash, upsert
  const { createReviewSentimentService } = require('../services/reviewSentiment');
  for (const type of ['OVERALL', 'EPISODE']) {
    const s = recordingDb((sql) => (sql.includes('text_hash FROM') ? [[]] : [[{ text: '분석할 감상평' }]]));
    const service = createReviewSentimentService({
      db: s.db, env: {}, warn: () => {},
      classifier: { configured: () => true, classify: async () => ({ label: 'POS', confidence: 0.9, model: 'm' }) },
    });
    await service.analyzeRecord({ recordType: type, recordId: 0, userId: 0 });
    s.statements.forEach((statement, index) => add(`reviewSentiment.${type}.${index + 1}`, statement, /^\s*INSERT/i.test(statement.sql)));
  }
  return out;
};

// EXPLAIN every read statement on a READ ONLY connection. connection: mysql2/promise connection.
const explainAll = async (connection, statements) => {
  const { safeSqlMessage } = require('./verify_sentiment_reco.cjs');
  await connection.query('SET SESSION TRANSACTION READ ONLY');
  const results = [];
  for (const statement of statements) {
    if (statement.write) { results.push({ name: statement.name, skipped: 'write (static only)' }); continue; }
    try {
      await connection.query(`EXPLAIN ${statement.sql}`, statement.params);
      results.push({ name: statement.name, ok: true });
    } catch (error) {
      results.push({ name: statement.name, ok: false, code: error.code || null, errno: error.errno ?? null, message: safeSqlMessage(error.sqlMessage) });
    }
  }
  return results;
};

const main = async () => {
  process.env.LOG_FILE_ENABLED = 'false';
  require('../config/env').loadEnv();
  const staticOnly = process.argv.includes('--static');
  const statements = await collectStatements();
  let failed = 0;
  console.log(`문장 ${statements.length}개`);
  for (const statement of statements) {
    const problems = staticProblems(statement);
    if (problems.length) { failed += 1; console.log(`STATIC FAIL ${statement.name}: ${problems.join('; ')}`); }
  }
  if (!failed) console.log('정적 검사: 모두 OK');
  if (!staticOnly) {
    const mysql = require('mysql2/promise');
    const connection = await mysql.createConnection({
      host: process.env.DB_HOST, port: Number(process.env.DB_PORT), user: process.env.DB_USER,
      password: process.env.DB_PASSWORD, database: process.env.DB_NAME,
    });
    try {
      const [[{ version }]] = await connection.query('SELECT VERSION() AS version');
      console.log(`MySQL ${version}`);
      for (const result of await explainAll(connection, statements)) {
        if (result.skipped) console.log(`SKIP ${result.name}: ${result.skipped}`);
        else if (result.ok) console.log(`OK   ${result.name}`);
        else { failed += 1; console.log(`FAIL ${result.name}: ${result.code} | errno ${result.errno} | ${result.message}`); }
      }
    } finally {
      await connection.end().catch(() => {});
    }
  }
  if (failed) process.exitCode = 1;
};

if (require.main === module) {
  main().catch((error) => {
    const { describeFailure } = require('./verify_sentiment_reco.cjs');
    console.error(describeFailure(error));
    process.exit(1);
  });
}

module.exports = { RESERVED, staticProblems, collectStatements, explainAll, recordingDb };
