// Genre rules for content_genre, shared by scripts/backfill_tmdb_content_relations.cjs and the app's
// save paths (services/contentGenreLinker.js), so both link the same genres in the same order:
//   - tmdb_genre_mapping (TMDB genre -> internal genre; a row is unused when the title also has one
//     of skip_if_tmdb_genre_ids, e.g. Adventure -> 액션 except on family/animation films),
//   - tmdb_keyword_genre_mapping (TMDB keyword -> internal genre; TV has no Romance genre),
//   - content_genre.sort_order: position of the TMDB genre, keyword links KEYWORD_SORT_OFFSET + position.
// No DB pool is required here: every function takes the connection to use.

const KEYWORD_SORT_OFFSET = 100;

const parseIdList = (value) => String(value ?? '').split(',').map((id) => Number(id.trim())).filter((id) => Number.isSafeInteger(id) && id > 0);

// Internal genre links for one title. genreRules: [{ content_type, tmdb_genre_id, genre_id,
// skip_if_tmdb_genre_ids }], keywordRules: [{ content_type, tmdb_keyword_id, genre_id }].
// Returns links in display order with sortOrder, the genres whose links are managed by conditional
// rules (for the backfill cleanup), and the TMDB genre IDs no rule maps.
const planGenreLinks = ({ contentType, tmdbGenreIds, tmdbKeywordIds = [], genreRules, keywordRules = [] }) => {
  const present = new Set(tmdbGenreIds);
  const links = new Map();
  const add = (genreId, sortOrder) => {
    const key = String(genreId);
    if (!links.has(key) || links.get(key) > sortOrder) links.set(key, sortOrder);
  };
  const unmapped = [];
  tmdbGenreIds.forEach((tmdbGenreId, position) => {
    const rules = genreRules.filter((rule) => rule.content_type === contentType && Number(rule.tmdb_genre_id) === tmdbGenreId);
    if (!rules.length) unmapped.push(tmdbGenreId);
    for (const rule of rules) {
      if (parseIdList(rule.skip_if_tmdb_genre_ids).some((id) => present.has(id))) continue;
      add(rule.genre_id, position);
    }
  });
  tmdbKeywordIds.forEach((keywordId, position) => {
    for (const rule of keywordRules) {
      if (rule.content_type === contentType && Number(rule.tmdb_keyword_id) === keywordId) add(rule.genre_id, KEYWORD_SORT_OFFSET + position);
    }
  });
  const conditionalGenreIds = new Set(genreRules
    .filter((rule) => rule.content_type === contentType && parseIdList(rule.skip_if_tmdb_genre_ids).length)
    .map((rule) => String(rule.genre_id)));
  return {
    links: [...links.entries()].map(([genreId, sortOrder]) => ({ genreId, sortOrder })).sort((a, b) => a.sortOrder - b.sortOrder),
    conditionalGenreIds,
    unmappedGenreIds: unmapped,
  };
};

// Positive integer IDs of a TMDB list ([{ id }]) or of a plain ID list, de-duplicated, in order.
const idsOf = (list) => [...new Set((Array.isArray(list) ? list : [])
  .map((item) => (typeof item === 'object' && item !== null ? item.id : item))
  .filter((id) => Number.isSafeInteger(id) && id > 0))];

// Which optional parts exist, then the rules. tmdb_genre_mapping is required (the reviewed
// onboarding migration); skip_if_tmdb_genre_ids, tmdb_keyword_genre_mapping and
// content_genre.sort_order are optional.
const loadGenreRules = async (db) => {
  const [schemaRows] = await db.execute(
    `SELECT table_name AS table_name, column_name AS column_name FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND ((table_name = 'content_genre' AND column_name = 'sort_order')
         OR (table_name = 'tmdb_genre_mapping' AND column_name = 'skip_if_tmdb_genre_ids')
         OR table_name = 'tmdb_keyword_genre_mapping')`,
  );
  const hasSchema = (table, column) => schemaRows.some((r) => String(r.table_name ?? r.TABLE_NAME).toLowerCase() === table
    && (!column || String(r.column_name ?? r.COLUMN_NAME).toLowerCase() === column));
  const sortOrderColumn = hasSchema('content_genre', 'sort_order');
  const conditionalMappings = hasSchema('tmdb_genre_mapping', 'skip_if_tmdb_genre_ids');
  const [genreRules] = await db.execute(conditionalMappings
    ? 'SELECT content_type, tmdb_genre_id, genre_id, skip_if_tmdb_genre_ids FROM tmdb_genre_mapping'
    : 'SELECT content_type, tmdb_genre_id, genre_id FROM tmdb_genre_mapping');
  const [keywordRules] = hasSchema('tmdb_keyword_genre_mapping')
    ? await db.execute('SELECT content_type, tmdb_keyword_id, genre_id FROM tmdb_keyword_genre_mapping')
    : [[]];
  return { genreRules, keywordRules, sortOrderColumn, conditionalMappings };
};

// Whether a title of this type can get a keyword link at all (decides if keywords are worth a call).
const hasKeywordRules = (rules, contentType) => rules.keywordRules.some((rule) => rule.content_type === contentType);

// One link. With sort_order, an existing link only gets its order updated (the backfill re-run).
// affectedRows: 1 inserted, 2 sort_order changed, 0 unchanged.
const writeGenreLink = (connection, { contentId, genreId, sortOrder, sortOrderColumn }) => (sortOrderColumn
  ? connection.execute(
    'INSERT INTO content_genre (content_id, genre_id, sort_order) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE sort_order = VALUES(sort_order)',
    [contentId, genreId, sortOrder],
  )
  : connection.execute('INSERT IGNORE INTO content_genre (content_id, genre_id) VALUES (?, ?)', [contentId, genreId]));

// Links for a content that has none yet; a content that already has a link is left as it is.
// The content row is locked so two save paths cannot both see "no links" for the same content.
// Returns the number of links written (0: it already had links, or the plan was empty).
const linkGenresIfNone = async (pool, { contentId, links, sortOrderColumn }) => {
  if (!links.length) return 0;
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [locked] = await connection.execute('SELECT content_id FROM content WHERE content_id = ? AND deleted_at IS NULL FOR UPDATE', [contentId]);
    const [[existing]] = await connection.execute('SELECT COUNT(*) AS links FROM content_genre WHERE content_id = ?', [contentId]);
    if (!locked.length || Number(existing.links) > 0) {
      await connection.rollback();
      return 0;
    }
    for (const link of links) {
      await writeGenreLink(connection, { contentId, genreId: link.genreId, sortOrder: link.sortOrder, sortOrderColumn });
    }
    await connection.commit();
    return links.length;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

module.exports = {
  KEYWORD_SORT_OFFSET,
  hasKeywordRules,
  idsOf,
  linkGenresIfNone,
  loadGenreRules,
  parseIdList,
  planGenreLinks,
  writeGenreLink,
};
