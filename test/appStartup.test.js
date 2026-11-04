const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { execFileSync } = require('child_process');

// Inline (not a file under test/, which node --test would run as a test).
const CHILD = String.raw`// Child process: starts app.js with a fake DB pool and a fake similarity provider lifecycle, then sends itself
// SIGTERM once listening. Prints the startup/shutdown lines in order.
const path = require('path');
const root = process.env.APP_ROOT;
const mode = process.argv[1] || 'ready';

// AUTH_MAIL_PROVIDER set (empty) so a local .env cannot make startup open an SMTP connection.
Object.assign(process.env, { DB_HOST: '127.0.0.1', DB_PORT: '3306', DB_USER: 'fixture', DB_PASSWORD: 'fixture', DB_NAME: 'fixture', PORT: '0', HOST: '127.0.0.1', AUTH_MAIL_PROVIDER: '' });
const run = async () => [[]];
require.cache[require.resolve(path.join(root, 'config/db'))] = { exports: { query: run, execute: run, getConnection: async () => ({ query: run, execute: run, release() {} }) } };

const similarPath = require.resolve(path.join(root, 'services/similarByGroup'));
const real = require(similarPath);
require.cache[similarPath].exports = {
  ...real,
  initializeSimilarityProvider: async () => {
    console.log('provider init start');
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    console.log(mode === 'fail' ? 'Similarity provider: tfidf failed(TFIDF_MODEL_POINTER_MISSING)' : 'Similarity provider: tfidf ready');
  },
  closeSimilarityProvider: async () => { console.log('provider closed'); },
};

const { startServer } = require(path.join(root, 'app.js'));
startServer().then((server) => {
  server.on('listening', () => process.emit('SIGTERM'));
});
`;

// Keep host credentials out of this isolated fixture; the child sets its fake DB config.
const fixtureEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/authorization|cookie|password|passwd|secret|token|apikey|credential|phone|birthdate|name|smscode|otp/i.test(key.replace(/[^a-z0-9]/gi, ''))));
const start = (mode) => execFileSync(process.execPath, ['-e', CHILD, mode], { encoding: 'utf8', timeout: 20000, env: { ...fixtureEnv, APP_ROOT: path.join(__dirname, '..') } })
  .split(/\r?\n/).filter((line) => /provider|Server listening|Shutting down/.test(line) && !line.startsWith('Mail provider:'));

test('startup: the similarity provider is initialized before listening; SIGTERM closes it after the server', () => {
  const lines = start('ready');
  assert.deepEqual(lines.map((line) => line.replace(/127\.0\.0\.1:\d+/, 'HOST')), [
    'provider init start', 'Similarity provider: tfidf ready', 'Server listening on HOST', 'Shutting down (SIGTERM)', 'provider closed',
  ]);
});

test('startup: a failed provider initialization still starts the server', () => {
  const lines = start('fail');
  assert.equal(lines[1], 'Similarity provider: tfidf failed(TFIDF_MODEL_POINTER_MISSING)');
  assert.match(lines[2], /^Server listening on /);
});
