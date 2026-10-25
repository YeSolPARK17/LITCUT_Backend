/*
 * Writes a MySQL client option file from .env (DB_HOST, DB_PORT, DB_USER, DB_PASSWORD), mode 600,
 * so SQL files can be run by hand with `mysql --defaults-extra-file=<file> login_db` without typing
 * or printing the password. Nothing is printed except the file path.
 *   node scripts/write_mysql_client_config.cjs ~/.litcut-deploy.cnf
 * Delete the file when done (rm ~/.litcut-deploy.cnf). An existing file is never overwritten.
 */
'use strict';

const fs = require('node:fs');

// Option file values: double-quoted, with backslash and double quote escaped.
const quote = (value) => `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

const buildOptionFile = (env) => {
  for (const name of ['DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD']) {
    if (!env[name]) throw new Error(`${name} is missing in .env`);
  }
  if (/[\r\n]/.test(`${env.DB_HOST}${env.DB_PORT}${env.DB_USER}${env.DB_PASSWORD}`)) throw new Error('DB values must be single-line');
  return [
    '[client]',
    `host=${quote(env.DB_HOST)}`,
    `port=${quote(env.DB_PORT)}`,
    `user=${quote(env.DB_USER)}`,
    `password=${quote(env.DB_PASSWORD)}`,
    'ssl-mode=REQUIRED',
    'default-character-set=utf8mb4',
    '',
  ].join('\n');
};

const main = (target = process.argv[2]) => {
  if (!target) throw new Error('usage: node scripts/write_mysql_client_config.cjs <path>');
  require('../config/env').loadEnv();
  fs.writeFileSync(target, buildOptionFile(process.env), { mode: 0o600, flag: 'wx' });
  process.stdout.write(`Wrote ${target} (mode 600). Remove it after use.\n`);
};

if (require.main === module) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`${error.code === 'EEXIST' ? 'File exists; remove it first.' : error.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = { buildOptionFile, quote };
