// Read-only local inventory. Counts and FK metadata only, never personal rows.
require('../../config/env').loadEnv();
const mysql = require('mysql2/promise');
(async () => {
  let db;
  try {
    if (!['127.0.0.1', 'localhost', '::1'].includes(process.env.DB_HOST)) throw { code: 'LOCAL_ONLY' };
    db = await mysql.createConnection({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT),
      user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME, connectTimeout: 5000 });
    const [tables] = await db.query('SELECT TABLE_NAME,ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE=\'BASE TABLE\' ORDER BY TABLE_NAME');
    for (const table of tables) {
      const identifier = '`' + table.TABLE_NAME.replaceAll('`', '``') + '`';
      const [[count]] = await db.query('SELECT COUNT(*) AS row_count FROM ' + identifier);
      console.log(JSON.stringify({ ...table, ...count }));
    }
    console.log(JSON.stringify((await db.query('SELECT k.TABLE_NAME,k.COLUMN_NAME,k.REFERENCED_TABLE_NAME,k.REFERENCED_COLUMN_NAME,r.DELETE_RULE,r.UPDATE_RULE FROM information_schema.KEY_COLUMN_USAGE k JOIN information_schema.REFERENTIAL_CONSTRAINTS r ON r.CONSTRAINT_SCHEMA=k.CONSTRAINT_SCHEMA AND r.TABLE_NAME=k.TABLE_NAME AND r.CONSTRAINT_NAME=k.CONSTRAINT_NAME WHERE k.TABLE_SCHEMA=DATABASE() AND k.REFERENCED_TABLE_NAME IS NOT NULL ORDER BY k.TABLE_NAME,k.ORDINAL_POSITION'))[0]));
    const [hasRecommendation] = await db.query("SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='recommendation'");
    if (hasRecommendation.length) console.log(JSON.stringify((await db.query('SELECT recommendation_type,COUNT(*) AS row_count FROM recommendation GROUP BY recommendation_type'))[0]));
    if (tables.some(t => t.TABLE_NAME === 'user_content_status')) {
      console.log(JSON.stringify((await db.query('SHOW CREATE TABLE user_content_status'))[0]));
      console.log(JSON.stringify((await db.query('SELECT COUNT(*) AS total_states, SUM(is_favorite=1 AND deleted_at IS NULL) AS active_favorites FROM user_content_status'))[0]));
    }
  } catch (error) { console.log('BLOCKED: ' + (error.code || 'INSPECTION_FAILED')); process.exitCode = 1; }
  finally { if (db) await db.end(); }
})();
