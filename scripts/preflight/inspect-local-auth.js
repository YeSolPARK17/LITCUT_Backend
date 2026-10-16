// Read-only, explicit loopback only. Never prints credentials or personal rows.
require('../../config/env').loadEnv();
const mysql = require('mysql2/promise');
(async () => {
  if (!['localhost', '127.0.0.1', '::1'].includes(process.env.DB_HOST)) {
    console.log('BLOCKED: DB_HOST is not explicit loopback; no connection attempted');
    process.exitCode = 1; return;
  }
  let connection;
  try {
    connection = await mysql.createConnection({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT),
      user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME, connectTimeout: 5000 });
    for (const sql of [
      'SELECT VERSION() AS version, @@lower_case_table_names AS lower_case_table_names, @@character_set_database AS charset_name, @@collation_database AS collation_name',
      'SELECT TABLE_NAME, ENGINE, TABLE_COLLATION FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()',
      "SELECT TABLE_NAME,COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT,EXTRA,COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND LOWER(TABLE_NAME)='user'",
      "SELECT TABLE_NAME,INDEX_NAME,COLUMN_NAME,NON_UNIQUE FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND LOWER(TABLE_NAME)='user'",
      "SELECT TABLE_NAME,COLUMN_NAME,REFERENCED_TABLE_NAME,REFERENCED_COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=DATABASE() AND (LOWER(TABLE_NAME)='user' OR LOWER(REFERENCED_TABLE_NAME)='user')",
      "SELECT TRIGGER_NAME,EVENT_MANIPULATION,ACTION_TIMING FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE() AND LOWER(EVENT_OBJECT_TABLE)='user'",
      "SELECT CONSTRAINT_NAME,CONSTRAINT_TYPE FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA=DATABASE() AND LOWER(TABLE_NAME)='user'",
    ]) console.log(JSON.stringify((await connection.query(sql))[0]));
    const [tables] = await connection.query("SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND LOWER(TABLE_NAME)='user'");
    for (const { TABLE_NAME } of tables) {
      const identifier = '`' + TABLE_NAME.replaceAll('`', '``') + '`';
      console.log(JSON.stringify((await connection.query('SHOW CREATE TABLE ' + identifier))[0]));
      console.log(JSON.stringify((await connection.query('SELECT COUNT(*) AS total, SUM(nickname IS NULL) AS null_nickname FROM ' + identifier))[0]));
      console.log(JSON.stringify((await connection.query('SELECT COUNT(*) AS duplicate_nickname_groups FROM (SELECT nickname FROM ' + identifier + ' GROUP BY nickname HAVING COUNT(*)>1) d'))[0]));
      console.log(JSON.stringify((await connection.query('SELECT SUM(email IS NULL) AS null_email, SUM(password IS NULL) AS null_password, MAX(CHAR_LENGTH(email)) AS max_email_length, MAX(CHAR_LENGTH(password)) AS max_password_length, SUM(NOT (active_email <=> CASE WHEN deleted_at IS NULL THEN email ELSE NULL END)) AS active_email_mismatches FROM ' + identifier))[0]));
    }
  } catch (error) { console.log('BLOCKED: ' + (error.code || 'CONNECTION_FAILED')); process.exitCode = 1; }
  finally { if (connection) await connection.end(); }
})();
