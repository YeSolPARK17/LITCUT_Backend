const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// content_genre is written only through the shared rules of services/contentGenreLinks.js (used by
// scripts/backfill_tmdb_content_relations.cjs and, for contents without links, by
// services/contentGenreLinker.js), and genre rows only by reviewed migrations
// (docs/RECOMMENDATION_CONTRACT.md). No other runtime code and no recommendation batch code
// (recommendation/, e.g. the TF-IDF writers) may write either table.

const ROOT = path.join(__dirname, '..');
// recommendation/ may be partly or not at all on a branch (recommendation/writers lives on
// feat/tfidf-pipeline); missing folders are skipped.
const CHECKED_DIRS = ['controllers', 'services', 'repositories', 'routes', 'middleware', 'recommendation'];
const SKIPPED_DIRS = new Set(['node_modules', 'output', '__pycache__', 'data']);
const EXTENSIONS = new Set(['.js', '.cjs', '.mjs', '.py']);

// SQL writes, and the writer plans of recommendation/writers (insert(plan, '<table>', ...)).
const SQL_WRITE = /\b(INSERT(\s+IGNORE)?\s+INTO|UPDATE|DELETE\s+FROM|REPLACE\s+INTO)\s+`?(content_genre|genre)`?[\s(]/i;
const PLAN_WRITE = /\b(insert|update|remove|del)\(\s*plan\s*,\s*['"`](content_genre|genre)['"`]/;
const writes = (line) => SQL_WRITE.test(line) || PLAN_WRITE.test(line);

const filesIn = (dir) => {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return SKIPPED_DIRS.has(entry.name) ? [] : filesIn(full);
    return EXTENSIONS.has(path.extname(entry.name)) ? [full] : [];
  });
};

// The one runtime module allowed to write content_genre (inserts only; never genre).
const SHARED_WRITER = path.join(ROOT, 'services', 'contentGenreLinks.js');

test('no runtime or recommendation code writes content_genre or genre, except the shared genre-link module', () => {
  const offenders = [...CHECKED_DIRS.flatMap((dir) => filesIn(path.join(ROOT, dir))), path.join(ROOT, 'app.js')]
    .filter((file) => file !== SHARED_WRITER)
    .flatMap((file) => fs.readFileSync(file, 'utf8').split(/\r?\n/)
      .map((line, index) => (writes(line) ? `${path.relative(ROOT, file)}:${index + 1}` : null))
      .filter(Boolean));
  assert.deepEqual(offenders, []);
});

test('the shared module only inserts content_genre links: no genre writes, no updates or deletes of links', () => {
  const lines = fs.readFileSync(SHARED_WRITER, 'utf8').split(/\r?\n/).filter(writes);
  assert.ok(lines.length > 0, 'the shared module is the writer');
  assert.ok(lines.every((line) => /INSERT(\s+IGNORE)?\s+INTO content_genre/.test(line)), lines.join('\n'));
});

test('the patterns still see a writer: the backfill SQL and the old TF-IDF writer plan line', () => {
  const backfill = fs.readFileSync(path.join(ROOT, 'scripts', 'backfill_tmdb_content_relations.cjs'), 'utf8');
  assert.ok(backfill.split(/\r?\n/).some(writes), 'backfill writes content_genre');
  // recommendation/writers/plans.js before feat/tfidf-pipeline 6973da5 removed it.
  assert.ok(writes("if (!exists) insert(plan, 'content_genre', { content_id: contentId, genre_id: genreId });"));
  assert.ok(!writes("const [rows] = await select('content_genre', filter, ids);"), 'reads are fine');
  assert.ok(!writes('FROM content_genre cg INNER JOIN genre g ON g.genre_id = cg.genre_id'));
});

test('a missing folder is skipped, not an error', () => {
  assert.deepEqual(filesIn(path.join(ROOT, 'recommendation', 'no-such-folder')), []);
});
