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

  // Records with an emotion, newest first: episode records, and overall reviews when the
  // overall_review_emotion table exists. Only active contents.
  const getEmotionRecords = async (userId, limit = 20) => {
    const episodeSql = `
      SELECT er.content_id, ere.emotion_id, er.updated_at AS recorded_at, c.title, c.content_type, c.tmdb_id
      FROM episode_record er
      INNER JOIN episode_record_emotion ere ON ere.episode_record_id = er.episode_record_id
      INNER JOIN content c ON c.content_id = er.content_id AND c.deleted_at IS NULL
      WHERE er.user_id = ? AND er.deleted_at IS NULL`;
    const overallSql = `
      SELECT r.content_id, ore.emotion_id, r.updated_at AS recorded_at, c.title, c.content_type, c.tmdb_id
      FROM overall_review r
      INNER JOIN overall_review_emotion ore ON ore.overall_review_id = r.overall_review_id
      INNER JOIN content c ON c.content_id = r.content_id AND c.deleted_at IS NULL
      WHERE r.user_id = ? AND r.deleted_at IS NULL`;
    const order = 'ORDER BY recorded_at DESC, content_id DESC LIMIT ?';
    try {
      const [rows] = await db.query(`${episodeSql} UNION ALL ${overallSql} ${order}`, [userId, userId, limit]);
      return rows;
    } catch (error) {
      if (error.code !== NO_SUCH_TABLE) throw error;
      const [rows] = await db.query(`${episodeSql} ${order}`, [userId, limit]);
      return rows;
    }
  };

  return {
    getContentOttRows,
    getEmotionRecords,
    getGenres,
    getOttProviders,
    getTmdbGenreMapping,
    getTmdbOttMapping,
    insertContentOtt,
  };
};

module.exports = { ...createExploreRepository(), createExploreRepository };
