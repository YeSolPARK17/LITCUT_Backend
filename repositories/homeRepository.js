const pool = require('../config/db');

const HOME_CONTENT_SELECT = `
  c.content_id,
  c.title,
  c.poster_url,
  c.content_type,
  c.release_year,
  (
    SELECT GROUP_CONCAT(g.genre_name ORDER BY g.genre_name SEPARATOR ', ')
    FROM content_genre cg
    INNER JOIN genre g ON g.genre_id = cg.genre_id
    WHERE cg.content_id = c.content_id
  ) AS genres
`;

const createHomeRepository = (db = pool) => {
  const queryUserByTableName = async ({ tableName, userId }) => {
    const [rows] = await db.query(
      `
        SELECT user_id, nickname
        FROM \`${tableName}\`
        WHERE user_id = ?
        LIMIT 1
      `,
      [userId],
    );

    return rows[0] || null;
  };

  const getUserById = async (userId) => {
    try {
      return await queryUserByTableName({ tableName: 'user', userId });
    } catch (error) {
      if (error.code !== 'ER_NO_SUCH_TABLE') throw error;
      return queryUserByTableName({ tableName: 'USER', userId });
    }
  };

  const getRecentRecord = async (userId) => {
    const [rows] = await db.query(
      `
        SELECT
          records.content_id,
          c.title,
          c.poster_url,
          c.release_year,
          records.episode_number,
          records.description,
          c.content_type,
          records.record_id,
          records.record_type,
          records.created_at,
          records.updated_at,
          records.recent_record_at
        FROM (
          SELECT
            content_id,
            NULL AS episode_number,
            review_text AS description,
            overall_review_id AS record_id,
            'OVERALL' AS record_type,
            created_at,
            updated_at,
            COALESCE(updated_at, created_at) AS recent_record_at
          FROM overall_review
          WHERE user_id = ? AND deleted_at IS NULL
          UNION ALL
          SELECT
            content_id,
            episode_number,
            COALESCE(one_line_review, scene_title) AS description,
            scene_record_id AS record_id,
            'SCENE' AS record_type,
            created_at,
            updated_at,
            COALESCE(updated_at, created_at) AS recent_record_at
          FROM scene_record
          WHERE user_id = ? AND deleted_at IS NULL
          UNION ALL
          SELECT
            content_id,
            episode_number,
            review_text AS description,
            episode_record_id AS record_id,
            'EPISODE' AS record_type,
            created_at,
            updated_at,
            COALESCE(updated_at, created_at) AS recent_record_at
          FROM episode_record
          WHERE user_id = ? AND deleted_at IS NULL
        ) records
        INNER JOIN content c ON c.content_id = records.content_id
        WHERE c.deleted_at IS NULL
        ORDER BY
          records.recent_record_at DESC,
          records.record_id DESC,
          records.record_type ASC
        LIMIT 1
      `,
      [userId, userId, userId],
    );

    return rows[0] || null;
  };

  const getRecommendedContents = async ({ userId, contentType, limit }) => {
    const [rows] = await db.query(
      `
        SELECT ${HOME_CONTENT_SELECT}
        FROM recommendation r
        INNER JOIN content c ON c.content_id = r.content_id
        WHERE r.user_id = ?
          AND c.content_type = ?
          AND r.deleted_at IS NULL
          AND c.deleted_at IS NULL
        ORDER BY COALESCE(r.updated_at, r.created_at) DESC, r.recommendation_id DESC
        LIMIT ?
      `,
      [userId, contentType, limit],
    );

    return rows;
  };

  const getPopularContents = async ({ contentType, limit }) => {
    const [rows] = await db.query(
      `
        SELECT ${HOME_CONTENT_SELECT}
        FROM content c
        LEFT JOIN user_content_status ucs
          ON ucs.content_id = c.content_id
          AND ucs.deleted_at IS NULL
        WHERE c.deleted_at IS NULL
          AND c.content_type = ?
        GROUP BY
          c.content_id,
          c.title,
          c.poster_url,
          c.content_type,
          c.release_year
        ORDER BY COUNT(ucs.user_id) DESC, c.release_year DESC, c.content_id DESC
        LIMIT ?
      `,
      [contentType, limit],
    );

    return rows;
  };

  const getNewContents = async (limit) => {
    const [rows] = await db.query(
      `
        SELECT ${HOME_CONTENT_SELECT}
        FROM content c
        WHERE c.deleted_at IS NULL
        ORDER BY c.created_at DESC, c.content_id DESC
        LIMIT ?
      `,
      [limit],
    );

    return rows;
  };

  return { getNewContents, getPopularContents, getRecentRecord, getRecommendedContents, getUserById };
};

module.exports = { ...createHomeRepository(), createHomeRepository };
