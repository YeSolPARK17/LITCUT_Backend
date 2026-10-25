const test = require('node:test');
const assert = require('node:assert/strict');
const { buildOptionFile } = require('../scripts/write_mysql_client_config.cjs');

test('option file quotes values and escapes quotes/backslashes; missing or multi-line values are rejected', () => {
  const text = buildOptionFile({ DB_HOST: 'db.example.rds.amazonaws.com', DB_PORT: '3306', DB_USER: 'app', DB_PASSWORD: 'p"a\\s#s' });
  assert.match(text, /^\[client\]\n/);
  assert.match(text, /host="db\.example\.rds\.amazonaws\.com"/);
  // p"a\s#s -> "p\"a\\s#s"
  assert.match(text, /password="p\\"a\\\\s#s"/);
  assert.match(text, /ssl-mode=REQUIRED/);
  assert.throws(() => buildOptionFile({ DB_HOST: 'h', DB_PORT: '3306', DB_USER: 'u' }), /DB_PASSWORD is missing/);
  assert.throws(() => buildOptionFile({ DB_HOST: 'h', DB_PORT: '3306', DB_USER: 'u', DB_PASSWORD: 'a\nb' }), /single-line/);
});
