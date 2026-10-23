// Genre names of one content as one string ("판타지, 코미디"), the same everywhere the API returns
// genres (search, home/explore cards, archive tab, chat). Order:
//   1. animation (internal genre mapped from TMDB 16) first,
//   2. TMDB genre order (content_genre.sort_order; keyword links come after the genres),
//   3. 휴먼·드라마 (internal genre mapped from TMDB 18) last, so it is the representative genre only
//      when there is no other,
//   4. by name when the order is unknown.
// The schema (repositories/contentSchema.js) decides which parts exist; without sort_order or
// tmdb_genre_mapping it falls back to name order, as before.
const ANIMATION_TMDB_GENRE = 16;
const HUMAN_DRAMA_TMDB_GENRE = 18;

const genreNameColumn = (schema) => (schema.hasColumn('genre', 'name') && !schema.hasColumn('genre', 'genre_name') ? 'name' : 'genre_name');

const genreListSql = (schema, { contentColumn = 'c.content_id' } = {}) => {
  const name = genreNameColumn(schema);
  const mapped = schema.hasTable('tmdb_genre_mapping');
  const sortOrder = schema.hasColumn('content_genre', 'sort_order');
  const order = [
    mapped && 'ani.genre_id IS NULL',
    mapped && 'hum.genre_id IS NOT NULL',
    sortOrder && 'cg.sort_order IS NULL',
    sortOrder && 'cg.sort_order',
    `g.${name}`,
  ].filter(Boolean).join(', ');
  const joins = mapped ? `
      LEFT JOIN (SELECT DISTINCT genre_id FROM tmdb_genre_mapping WHERE tmdb_genre_id = ${ANIMATION_TMDB_GENRE}) ani ON ani.genre_id = cg.genre_id
      LEFT JOIN (SELECT DISTINCT genre_id FROM tmdb_genre_mapping WHERE tmdb_genre_id = ${HUMAN_DRAMA_TMDB_GENRE}) hum ON hum.genre_id = cg.genre_id` : '';
  return `(
      SELECT GROUP_CONCAT(g.${name} ORDER BY ${order} SEPARATOR ', ')
      FROM content_genre cg
      INNER JOIN genre g ON g.genre_id = cg.genre_id${joins}
      WHERE cg.content_id = ${contentColumn}
    )`;
};

// The representative genre: the first of the ordered list.
const firstGenre = (genres) => {
  if (!genres) return null;
  const first = String(genres).split(',')[0].trim();
  return first || null;
};

module.exports = { firstGenre, genreListSql, genreNameColumn };
