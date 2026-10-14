'use strict';

// Read-only bridge for offline personalization. Every statement is SELECT-only.
const path = require('path');
const root = path.resolve(__dirname, '..', '..');
const { loadEnv, validateEnv } = require(path.join(root, 'config', 'env'));
loadEnv();
if (typeof validateEnv === 'function') {
  validateEnv();
} else {
  // The committed backend exports loadEnv only. Keep this bridge independent
  // of local, uncommitted backend validation changes.
  const required = ['DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME'];
  const missing = required.filter(key => !process.env[key]?.trim());
  if (missing.length) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }
  const port = Number(process.env.DB_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('DB_PORT must be an integer between 1 and 65535.');
  }
}
const pool = require(path.join(root, 'config', 'db'));

const main = async () => {
  const tableNames = ['user', 'user_content_status', 'episode_record', 'overall_review', 'scene_record'];
  const counts = {};
  for (const table of tableNames) {
    const [rows] = await pool.query(`SELECT COUNT(*) AS row_count FROM \`${table}\``);
    counts[table] = Number(rows[0].row_count);
  }
  const [statusCounts] = await pool.query(`
    SELECT watch_status, COUNT(*) AS count
    FROM user_content_status
    WHERE deleted_at IS NULL
    GROUP BY watch_status
    ORDER BY watch_status
  `);
  const [perUser] = await pool.query(`
    SELECT user_id, COUNT(*) AS interaction_count
    FROM user_content_status
    WHERE deleted_at IS NULL
    GROUP BY user_id
    ORDER BY user_id
  `);
  const [interactions] = await pool.query(`
    SELECT ucs.user_id, c.tmdb_id, c.title AS content_title,
           c.content_type, ucs.watch_status AS interaction_status
    FROM user_content_status AS ucs
    INNER JOIN \`user\` AS u ON u.user_id = ucs.user_id
    INNER JOIN content AS c ON c.content_id = ucs.content_id
    WHERE ucs.deleted_at IS NULL
      AND u.deleted_at IS NULL
      AND c.deleted_at IS NULL
    ORDER BY ucs.user_id, ucs.user_content_id
  `);
  process.stdout.write(JSON.stringify({ counts, statusCounts, perUser, interactions }));
};

main()
  .catch(error => {
    process.stderr.write(`DB_READ_FAILED:${error.code || 'ERROR'}:${error.message}\n`);
    process.exitCode = 1;
  })
  .finally(async () => pool.end());
