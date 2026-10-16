'use strict';

// Read-only bridge used by build_content_mapping.py. It intentionally contains
// only SELECT statements and never prints connection configuration or secrets.
const path = require('path');

const projectRoot = path.resolve(__dirname, '..', '..');
const { loadEnv, validateEnv } = require(path.join(projectRoot, 'config', 'env'));

loadEnv();
if (typeof validateEnv === 'function') {
  validateEnv();
} else {
  // Support the committed backend, which exports loadEnv without validateEnv.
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

const pool = require(path.join(projectRoot, 'config', 'db'));

const main = async () => {
  const [columns] = await pool.query(`
    SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY
    FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = 'content'
    ORDER BY ORDINAL_POSITION
  `);

  const available = new Set(columns.map((column) => column.COLUMN_NAME));
  const desired = [
    'content_id', 'tmdb_id', 'content_type', 'title', 'original_title',
    'release_date', 'release_year', 'overview', 'deleted_at',
  ];
  const selected = desired.filter((column) => available.has(column));
  if (!selected.includes('content_id') || !selected.includes('title') || !selected.includes('content_type')) {
    throw new Error('content table is missing required mapping columns');
  }

  const [contents] = await pool.query(`
    SELECT ${selected.map((column) => `\`${column}\``).join(', ')}
    FROM content
    ORDER BY content_id
  `);

  process.stdout.write(JSON.stringify({ columns, selectedColumns: selected, contents }));
};

main()
  .catch((error) => {
    process.stderr.write(`DB_READ_FAILED:${error.code || 'ERROR'}:${error.message}\n`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
