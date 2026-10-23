const test = require('node:test');
const assert = require('node:assert/strict');
const { firstGenre, genreListSql } = require('../repositories/genreListSql');
const { toHomeContent } = require('../services/homeCards');

// One ordered genre list for search, home/explore cards, archive and chat:
// animation first, TMDB order, 휴먼·드라마 last, name order when the order is unknown.

const schemaWith = ({ sortOrder = false, mapping = false, nameColumn = 'genre_name' } = {}) => {
  const columns = {
    content_genre: new Set(['content_id', 'genre_id', ...(sortOrder ? ['sort_order'] : [])]),
    genre: new Set(['genre_id', nameColumn]),
    ...(mapping ? { tmdb_genre_mapping: new Set(['content_type', 'tmdb_genre_id', 'genre_id']) } : {}),
  };
  return {
    hasColumn: (table, column) => Boolean(columns[table]?.has(column)),
    hasTable: (table) => Boolean(columns[table]),
  };
};

const orderOf = (sql) => sql.match(/ORDER BY (.+) SEPARATOR/)[1];

test('full schema: animation first, 휴먼·드라마 last, then TMDB order, then name', () => {
  const sql = genreListSql(schemaWith({ sortOrder: true, mapping: true }));
  assert.equal(orderOf(sql), 'ani.genre_id IS NULL, hum.genre_id IS NOT NULL, cg.sort_order IS NULL, cg.sort_order, g.genre_name');
  assert.match(sql, /tmdb_genre_id = 16\) ani ON ani\.genre_id = cg\.genre_id/);
  assert.match(sql, /tmdb_genre_id = 18\) hum ON hum\.genre_id = cg\.genre_id/);
  assert.match(sql, /WHERE cg\.content_id = c\.content_id/);
});

test('before the migration: name order as before; mapping without sort_order still puts animation first', () => {
  assert.equal(orderOf(genreListSql(schemaWith())), 'g.genre_name');
  assert.doesNotMatch(genreListSql(schemaWith()), /tmdb_genre_mapping|sort_order/);
  assert.equal(orderOf(genreListSql(schemaWith({ mapping: true }))), 'ani.genre_id IS NULL, hum.genre_id IS NOT NULL, g.genre_name');
});

test('an empty (failed) schema detection keeps the canonical genre_name column', () => {
  const empty = { hasColumn: () => false, hasTable: () => false };
  assert.equal(orderOf(genreListSql(empty)), 'g.genre_name');
  assert.match(genreListSql(schemaWith({ nameColumn: 'name' })), /GROUP_CONCAT\(g\.name ORDER BY g\.name/);
});

test('genre is the representative (first) genre; genres is the ordered list', () => {
  assert.equal(firstGenre('판타지, 코미디'), '판타지');
  assert.equal(firstGenre(''), null);
  assert.equal(firstGenre(null), null);
  const card = toHomeContent({ content_id: 1, title: '모아나', content_type: 'MOVIE', genres: '가족, 판타지, 코미디' });
  assert.equal(card.genre, '가족');
  assert.equal(card.genres, '가족, 판타지, 코미디');
});
