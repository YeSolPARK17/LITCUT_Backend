const pool = require('../config/db');

const NO_SUCH_TABLE = 'ER_NO_SUCH_TABLE';

const inList = (values) => values.map(() => '?').join(', ');

const createExploreRepository = (db = pool) => {
  const getOttProviders = async () => {
    const [rows] = await db.query('SELECT ott_id, ott_name FROM ott_provider');
    return rows;
  };

  // Approved TMDB provider -> ott_id mapping. null when the mapping table is not created yet, so
  // the caller can fall back to matching by OTT name.
  const getTmdbOttMapping = async () => {
    try {
      const [rows] = await db.query(
        "SELECT tmdb_provider_id, ott_id, display_name_ko FROM tmdb_ott_provider_mapping WHERE region_code = 'KR'",
      );
      return rows;
    } catch (error) {
      if (error.code === NO_SUCH_TABLE) return null;
      throw error;
    }
  };

  // [] when content_ott does not exist: every content is then looked up on TMDB (and not stored).
  const getContentOttRows = async (contentIds) => {
    if (!contentIds.length) return [];
    try {
      const [rows] = await db.query(
        `SELECT content_id, ott_id FROM content_ott WHERE content_id IN (${inList(contentIds)})`,
        contentIds,
      );
      return rows;
    } catch (error) {
      if (error.code === NO_SUCH_TABLE) return [];
      throw error;
    }
  };

  // Adds providers confirmed by TMDB. Existing rows (and their watch_url) are kept.
  const insertContentOtt = async (pairs) => {
    if (!pairs.length) return;
    await db.query('INSERT IGNORE INTO content_ott (content_id, ott_id) VALUES ?', [pairs.map(({ contentId, ottId }) => [contentId, ottId])]);
  };

  const getGenres = async (genreIds) => {
    if (!genreIds.length) return [];
    const [rows] = await db.query(`SELECT genre_id, genre_name FROM genre WHERE genre_id IN (${inList(genreIds)})`, genreIds);
    return rows;
  };

  // Internal genre -> TMDB genre IDs, with skip_if_tmdb_genre_ids when that column exists.
  // null when the mapping table is not created yet.
  const getTmdbGenreMapping = async (genreIds) => {
    if (!genreIds.length) return [];
    const select = (columns) => db.query(
      `SELECT ${columns} FROM tmdb_genre_mapping WHERE genre_id IN (${inList(genreIds)})`,
      genreIds,
    );
    try {
      try {
        const [rows] = await select('content_type, tmdb_genre_id, genre_id, skip_if_tmdb_genre_ids');
        return rows;
      } catch (error) {
        if (error.code !== 'ER_BAD_FIELD_ERROR') throw error;
        const [rows] = await select('content_type, tmdb_genre_id, genre_id');
        return rows;
      }
    } catch (error) {
      if (error.code === NO_SUCH_TABLE) return null;
      throw error;
    }
  };

  // GENRE fallback (no TF-IDF): the user's recorded contents (any active overall review, episode
  // or scene record), the most recently recorded first.
  const getRecordAnchors = async (userId, limit = 10) => {
    const [rows] = await db.query(
      `SELECT r.content_id, c.title, c.content_type, MAX(r.recorded_at) AS recorded_at
       FROM (
         SELECT content_id, updated_at AS recorded_at FROM overall_review WHERE user_id = ? AND deleted_at IS NULL
         UNION ALL SELECT content_id, updated_at FROM episode_record WHERE user_id = ? AND deleted_at IS NULL
         UNION ALL SELECT content_id, updated_at FROM scene_record WHERE user_id = ? AND deleted_at IS NULL
       ) r
       INNER JOIN content c ON c.content_id = r.content_id AND c.deleted_at IS NULL
       GROUP BY r.content_id, c.title, c.content_type
       ORDER BY recorded_at DESC, r.content_id DESC
       LIMIT ?`,
      [userId, userId, userId, limit],
    );
    return rows;
  };

  // Genres of the given contents in display order (content_genre.sort_order, then name; by name
  // only before the sort_order migration).
  const getContentGenres = async (contentIds) => {
    if (!contentIds.length) return [];
    const select = (order) => db.query(
      `SELECT cg.content_id, g.genre_id, g.genre_name
       FROM content_genre cg
       INNER JOIN genre g ON g.genre_id = cg.genre_id
       WHERE cg.content_id IN (${inList(contentIds)})
       ORDER BY cg.content_id, ${order}`,
      contentIds,
    );
    try {
      const [rows] = await select('cg.sort_order IS NULL, cg.sort_order, g.genre_name');
      return rows;
    } catch (error) {
      if (error.code !== 'ER_BAD_FIELD_ERROR') throw error;
      const [rows] = await select('g.genre_name');
      return rows;
    }
  };

  // Active contents sharing at least one of genreIds, most shared genres first, then by popularity.
  // excludeIds are left out here already, so the limit is spent on usable candidates.
  const getSameGenreContentIds = async ({ genreIds, excludeIds = [], limit }) => {
    if (!genreIds.length) return [];
    const exclusion = excludeIds.length ? `AND c.content_id NOT IN (${inList(excludeIds)})` : '';
    const [rows] = await db.query(
      `SELECT c.content_id, COUNT(DISTINCT cg.genre_id) AS shared_genres
       FROM content_genre cg
       INNER JOIN content c ON c.content_id = cg.content_id AND c.deleted_at IS NULL
       WHERE cg.genre_id IN (${inList(genreIds)}) ${exclusion}
       GROUP BY c.content_id, c.popularity
       ORDER BY shared_genres DESC, c.popularity IS NULL, c.popularity DESC, c.content_id DESC
       LIMIT ?`,
      [...genreIds, ...excludeIds, limit],
    );
    return rows;
  };

  // Records with an emotion, newest first (one row per record and emotion): episode records, and
  // overall reviews when the overall_review_emotion table exists. Only active contents.
  // source/record_id/episode_number/created_at let services/seedEligibility.js group the rows per
  // record and order episodes.
  const getEmotionRecords = async (userId, limit = 20) => {
    const episodeSql = `
      SELECT er.content_id, ere.emotion_id, er.updated_at AS recorded_at, c.title, c.content_type, c.tmdb_id,
        'EPISODE' AS source, er.episode_record_id AS record_id, er.episode_number, er.created_at
      FROM episode_record er
      INNER JOIN episode_record_emotion ere ON ere.episode_record_id = er.episode_record_id
      INNER JOIN content c ON c.content_id = er.content_id AND c.deleted_at IS NULL
      WHERE er.user_id = ? AND er.deleted_at IS NULL`;
    const overallSql = `
      SELECT r.content_id, ore.emotion_id, r.updated_at AS recorded_at, c.title, c.content_type, c.tmdb_id,
        'OVERALL' AS source, r.overall_review_id AS record_id, NULL AS episode_number, r.created_at
      FROM overall_review r
      INNER JOIN overall_review_emotion ore ON ore.overall_review_id = r.overall_review_id
      INNER JOIN content c ON c.content_id = r.content_id AND c.deleted_at IS NULL
      WHERE r.user_id = ? AND r.deleted_at IS NULL`;
    const order = 'ORDER BY recorded_at DESC, content_id DESC, record_id DESC LIMIT ?';
    try {
      const [rows] = await db.query(`${episodeSql} UNION ALL ${overallSql} ${order}`, [userId, userId, limit]);
      return rows;
    } catch (error) {
      if (error.code !== NO_SUCH_TABLE) throw error;
      const [rows] = await db.query(`${episodeSql} ${order}`, [userId, limit]);
      return rows;
    }
  };

  // Review text sentiment for the seed rules (REVIEW_SENTIMENT_USE_IN_RECO=true only): overall reviews
  // and episode records of the user that have NO emotion icon, are not deleted, and whose stored
  // result still matches the current text (text_hash = SHA-256 of the text, NULL as ''). Labels
  // POS/NEG/MIXED only; the confidence threshold is applied by services/seedEligibility.js.
  // Same row shape as getEmotionRecords, with label and confidence instead of emotion_id.
  // review_text_sentiment or overall_review_emotion missing (migration not applied) -> [].
  // includeIconRecords (REVIEW_SENTIMENT_OVERRIDE_ICON): records with an icon too, and every row
  // carries has_icon (1/0). Without it the SQL is the icon-less one above (no has_icon column).
  const getTextSentimentRecords = async (userId, limit = 2000, { includeIconRecords = false } = {}) => {
    const episodeIcon = 'EXISTS (SELECT 1 FROM episode_record_emotion ere WHERE ere.episode_record_id = er.episode_record_id)';
    const overallIcon = 'EXISTS (SELECT 1 FROM overall_review_emotion ore WHERE ore.overall_review_id = r.overall_review_id)';
    const episodeSql = `
      SELECT er.content_id, s.label, s.confidence, er.updated_at AS recorded_at, c.title, c.content_type, c.tmdb_id,
        'EPISODE' AS source, er.episode_record_id AS record_id, er.episode_number, er.created_at${includeIconRecords ? `, ${episodeIcon} AS has_icon` : ''}
      FROM episode_record er
      INNER JOIN review_text_sentiment s ON s.record_type = 'EPISODE' AND s.record_id = er.episode_record_id
        AND s.user_id = er.user_id AND s.text_hash = SHA2(COALESCE(er.review_text, ''), 256)
      INNER JOIN content c ON c.content_id = er.content_id AND c.deleted_at IS NULL
      WHERE er.user_id = ? AND er.deleted_at IS NULL AND s.label IN ('POS', 'NEG', 'MIXED')
        ${includeIconRecords ? '' : `AND NOT ${episodeIcon}`}`;
    const overallSql = `
      SELECT r.content_id, s.label, s.confidence, r.updated_at AS recorded_at, c.title, c.content_type, c.tmdb_id,
        'OVERALL' AS source, r.overall_review_id AS record_id, NULL AS episode_number, r.created_at${includeIconRecords ? `, ${overallIcon} AS has_icon` : ''}
      FROM overall_review r
      INNER JOIN review_text_sentiment s ON s.record_type = 'OVERALL' AND s.record_id = r.overall_review_id
        AND s.user_id = r.user_id AND s.text_hash = SHA2(COALESCE(r.review_text, ''), 256)
      INNER JOIN content c ON c.content_id = r.content_id AND c.deleted_at IS NULL
      WHERE r.user_id = ? AND r.deleted_at IS NULL AND s.label IN ('POS', 'NEG', 'MIXED')
        ${includeIconRecords ? '' : `AND NOT ${overallIcon}`}`;
    try {
      const [rows] = await db.query(
        `${episodeSql} UNION ALL ${overallSql} ORDER BY recorded_at DESC, content_id DESC, record_id DESC LIMIT ?`,
        [userId, userId, limit],
      );
      return rows;
    } catch (error) {
      if (error.code === NO_SUCH_TABLE) return [];
      throw error;
    }
  };

  // Per content of the user: watch status, completed_at and whether an overall review exists (with
  // or without an emotion). Input of the seed rules (services/seedEligibility.js). Read only.
  const getSeedStatuses = async (userId) => {
    const [rows] = await db.query(
      `SELECT t.content_id, MAX(t.watch_status) AS watch_status, MAX(t.completed_at) AS completed_at,
         MAX(t.has_overall_review) AS has_overall_review
       FROM (
         SELECT content_id, watch_status, completed_at, 0 AS has_overall_review
         FROM user_content_status WHERE user_id = ? AND deleted_at IS NULL
         UNION ALL
         SELECT content_id, NULL, NULL, 1 FROM overall_review WHERE user_id = ? AND deleted_at IS NULL
       ) t
       GROUP BY t.content_id`,
      [userId, userId],
    );
    return rows;
  };

  return {
    getSeedStatuses,
    getContentOttRows,
    getEmotionRecords,
    getTextSentimentRecords,
    getContentGenres,
    getGenres,
    getRecordAnchors,
    getSameGenreContentIds,
    getOttProviders,
    getTmdbGenreMapping,
    getTmdbOttMapping,
    insertContentOtt,
  };
};

module.exports = { ...createExploreRepository(), createExploreRepository };
