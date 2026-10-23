const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// content_genre is written only by scripts/backfill_tmdb_content_relations.cjs, and genre rows only by
// reviewed migrations (docs/RECOMMENDATION_CONTRACT.md). The app's runtime code must not write either.

const ROOT = path.join(__dirname, '..');
const RUNTIME_DIRS = ['controllers', 'services', 'repositories', 'routes', 'middleware'];
const WRITE = /\b(INSERT(\s+IGNORE)?\s+INTO|UPDATE|DELETE\s+FROM|REPLACE\s+INTO)\s+`?(content_genre|genre)`?[\s(]/i;

const filesIn = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(dir, entry.name);
  if (entry.isDirectory()) return filesIn(full);
  return entry.name.endsWith('.js') ? [full] : [];
});

test('no runtime code writes content_genre or genre (the backfill is the only writer)', () => {
  const offenders = [...RUNTIME_DIRS.flatMap((dir) => filesIn(path.join(ROOT, dir))), path.join(ROOT, 'app.js')]
    .flatMap((file) => fs.readFileSync(file, 'utf8').split(/\r?\n/)
      .map((line, index) => (WRITE.test(line) ? `${path.relative(ROOT, file)}:${index + 1}` : null))
      .filter(Boolean));
  assert.deepEqual(offenders, []);
});

test('the backfill does write content_genre (the check above would notice a moved writer)', () => {
  const backfill = fs.readFileSync(path.join(ROOT, 'scripts', 'backfill_tmdb_content_relations.cjs'), 'utf8');
  assert.match(backfill, WRITE);
});
