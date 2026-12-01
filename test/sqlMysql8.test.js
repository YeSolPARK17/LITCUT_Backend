// MySQL 8.0 syntax of the review sentiment SQL (scripts/check_sql_mysql8.cjs) and the failure
// output of scripts/verify_sentiment_reco.cjs. 2026-12-01: "AS lag" failed on the server
// (ER_PARSE_ERROR, LAG is reserved since MySQL 8.0.2).
//
// Static checks always run. EXPLAIN on a real MySQL 8 runs only when LITCUT_MYSQL8_TEST_DB is set,
// e.g. LITCUT_MYSQL8_TEST_DB=127.0.0.1:3399/login_db (user LITCUT_MYSQL8_TEST_USER, default root;
// password LITCUT_MYSQL8_TEST_PASSWORD, default empty). Setup: docs/REVIEW_TEXT_SENTIMENT.md 10절.
const test = require('node:test');
const assert = require('node:assert/strict');
const { staticProblems, collectStatements, explainAll } = require('../scripts/check_sql_mysql8.cjs');
const { safeSqlMessage, describeFailure, verify, SQL } = require('../scripts/verify_sentiment_reco.cjs');

test('every statement of the feature passes the MySQL 8.0 static check', async () => {
  const statements = await collectStatements();
  assert.ok(statements.length >= 28, `collected ${statements.length}`);
  assert.equal(new Set(statements.map((s) => s.name)).size, statements.length, 'unique names');
  for (const statement of statements) assert.deepEqual(staticProblems(statement), [], statement.name);
  assert.match(SQL.analysisLag, /AS lag_seconds/);
  assert.doesNotMatch(SQL.analysisLag, /AS lag\b/);
});

test('static check catches reserved aliases, several statements, named and miscounted placeholders', () => {
  assert.deepEqual(staticProblems({ sql: 'SELECT 1 AS lag FROM t WHERE a = ?', params: [1] }), ['reserved word as alias: lag']);
  assert.deepEqual(staticProblems({ sql: 'SELECT x AS `rank` FROM t', params: [] }), [], 'a quoted alias is fine');
  assert.deepEqual(staticProblems({ sql: 'SELECT x AS rank, y AS row_number FROM t', params: [] }),
    ['reserved word as alias: rank', 'reserved word as alias: row_number']);
  assert.deepEqual(staticProblems({ sql: 'SELECT * FROM review_text_sentiment rank', params: [] }), ['reserved word as table alias: rank']);
  assert.deepEqual(staticProblems({ sql: 'SELECT * FROM review_text_sentiment s INNER JOIN content lateral ON 1', params: [] }), ['reserved word as table alias: lateral']);
  assert.deepEqual(staticProblems({ sql: "SELECT 'lag ?' AS label_text FROM t", params: [] }), [], 'quoted text is ignored');
  assert.deepEqual(staticProblems({ sql: 'SELECT 1; SELECT 2', params: [] }), ['more than one statement (;)']);
  assert.deepEqual(staticProblems({ sql: 'SELECT * FROM t WHERE id = :id', params: [] }), ['named placeholder']);
  assert.deepEqual(staticProblems({ sql: 'SELECT * FROM t WHERE a = ? AND b = ?', params: [1] }), ['placeholders 2 != params 1']);
});

test('failure output: step name, code, errno and the MySQL message without parameter values or personal data', () => {
  const error = Object.assign(new Error('x'), {
    code: 'ER_PARSE_ERROR', errno: 1064, stage: 'analysis_lag',
    sqlMessage: "You have an error in your SQL syntax; check the manual that corresponds to your MySQL server version for the right syntax to use near 'lag\n    FROM review_text_sentiment s\n    WHERE s.user_id = 26 AND s.model <> 'rule:short-text' AND x = 'a.b@example.com'' at line 2",
  });
  const out = describeFailure(error);
  assert.match(out, /^확인 실패 \[analysis_lag\]: ER_PARSE_ERROR \| errno 1064 \| You have an error in your SQL syntax/);
  assert.match(out, /near 'lag/);
  assert.match(out, /s\.user_id = \?/);
  assert.match(out, /'rule:short-text'/, 'SQL constants of the feature are kept');
  assert.doesNotMatch(out, /26|example\.com/);
  assert.match(out, /at line 2/);
  assert.equal(safeSqlMessage(null), null);
  assert.equal(describeFailure(Object.assign(new Error('사용법'), { code: 'USAGE' })), '사용법');
  assert.equal(describeFailure(new TypeError('boom')), '확인 실패: TypeError', 'no message text for other errors');
});

test('verify: a failing query is reported with its step name', async () => {
  const parseError = Object.assign(new Error('parse'), { code: 'ER_PARSE_ERROR', errno: 1064, sqlMessage: "near 'x' at line 1" });
  const deps = {
    exploreRepository: { getEmotionRecords: async () => [], getSeedStatuses: async () => [], getTextSentimentRecords: async () => [] },
    db: { query: async (sql) => { if (sql.includes('TIMESTAMPDIFF')) throw parseError; return [[]]; } },
  };
  const options = { userId: '7', contentId: null, simulate: null, forceFlags: false, explore: false, json: false };
  const error = await verify({ options, deps, env: {} }).catch((e) => e);
  assert.equal(error.stage, 'analysis_lag');
  assert.match(describeFailure(error), /\[analysis_lag\]: ER_PARSE_ERROR \| errno 1064/);
});

const live = process.env.LITCUT_MYSQL8_TEST_DB;
test('EXPLAIN on a real MySQL 8 (LITCUT_MYSQL8_TEST_DB)', { skip: live ? false : 'LITCUT_MYSQL8_TEST_DB not set' }, async () => {
  const match = /^([^:/]+):(\d+)\/(\w+)$/.exec(live);
  assert.ok(match, 'LITCUT_MYSQL8_TEST_DB=host:port/database');
  const mysql = require('mysql2/promise');
  const connection = await mysql.createConnection({
    host: match[1], port: Number(match[2]), database: match[3],
    user: process.env.LITCUT_MYSQL8_TEST_USER || 'root', password: process.env.LITCUT_MYSQL8_TEST_PASSWORD || '',
  });
  try {
    const [[{ version }]] = await connection.query('SELECT VERSION() AS version');
    assert.match(version, /^8\./);
    const results = await explainAll(connection, await collectStatements());
    assert.deepEqual(results.filter((r) => !r.ok && !r.skipped), [], 'every read statement parses and resolves on this schema');
    // The statement that broke the server run fails here too.
    const [old] = await explainAll(connection, [{ name: 'old', sql: 'SELECT 1 AS lag', params: [] }]);
    assert.equal(old.code, 'ER_PARSE_ERROR');
  } finally {
    await connection.end();
  }
});
