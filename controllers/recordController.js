const pool = require('../config/db');
const errorResponse = require('../utils/errorResponse');

const toPositiveInteger = (value) => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
};

const toNonNegativeInteger = (value, fallback) => {
  if (value === undefined) {
    return fallback;
  }

  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
};

const isBlank = (value) => value === undefined || value === null || value === '';
const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const CONTENT_RECORD_PREVIEW_LIMIT = 5;
const EMOTION_OPTIONS = [
  { emotionId: 1, emotionName: '설레요', chipImageUrl: null },
  { emotionId: 2, emotionName: '인상적이에요', chipImageUrl: null },
  { emotionId: 3, emotionName: '흥미로워요', chipImageUrl: null },
  { emotionId: 4, emotionName: '화나요', chipImageUrl: null },
  { emotionId: 5, emotionName: '슬퍼요', chipImageUrl: null },
];
const WATCH_STATUS_OPTIONS = {
  WANT_TO_WATCH: '보고싶어요',
  WATCHING: '보는 중',
  WATCHED: '다 봄',
  DROPPED: '하차',
  NOT_INTERESTED: '관심없음',
};
const WATCH_STATUS_ALIASES = Object.entries(WATCH_STATUS_OPTIONS).reduce((aliases, [status, label]) => {
  aliases[status] = status;
  aliases[label] = status;
  return aliases;
}, {});

const validateContentId = (res, contentId) => {
  if (!contentId) {
    errorResponse(res, 400, 'INVALID_REQUEST', 'contentId must be an integer greater than or equal to 1.');
    return false;
  }

  return true;
};

const validateRecordId = (res, idName, id) => {
  if (!id) {
    errorResponse(res, 400, 'INVALID_REQUEST', `${idName} must be an integer greater than or equal to 1.`);
    return false;
  }

  return true;
};

const normalizeWatchStatus = (value) => {
  if (typeof value !== 'string') {
    return null;
  }

  const trimmed = value.trim();
  return WATCH_STATUS_ALIASES[trimmed] || null;
};

const getPageParams = (req, res) => {
  const page = toNonNegativeInteger(req.query.page, 0);
  const size = toPositiveInteger(req.query.size ?? 20);

  if (page === null) {
    errorResponse(res, 400, 'INVALID_PAGE', 'page must be an integer greater than or equal to 0.');
    return null;
  }

  if (size === null || size > 100) {
    errorResponse(res, 400, 'INVALID_SIZE', 'size must be an integer between 1 and 100.');
    return null;
  }

  return {
    limit: size,
    offset: page * size,
    page,
    size,
  };
};

const getOptionalPositiveInteger = (req, res, name) => {
  if (req.query[name] === undefined) {
    return undefined;
  }

  const parsed = toPositiveInteger(req.query[name]);
  if (!parsed) {
    errorResponse(res, 400, 'INVALID_REQUEST', `${name} must be an integer greater than or equal to 1.`);
    return null;
  }

  return parsed;
};

const getRequiredPositiveInteger = (req, res, name) => {
  const parsed = toPositiveInteger(req.query[name]);
  if (!parsed) {
    errorResponse(res, 400, 'INVALID_REQUEST', `${name} must be an integer greater than or equal to 1.`);
    return null;
  }

  return parsed;
};

const getEmotions = async (req, res) => {
  try {
    const [rows] = await pool.query(
      `
        SELECT
          emotion_id AS emotionId,
          emotion_name AS emotionName,
          chip_image_url AS chipImageUrl
        FROM emotion
        WHERE emotion_id IN (?, ?, ?, ?, ?)
        ORDER BY FIELD(emotion_id, ?, ?, ?, ?, ?)
      `,
      [
        ...EMOTION_OPTIONS.map((emotion) => emotion.emotionId),
        ...EMOTION_OPTIONS.map((emotion) => emotion.emotionId),
      ],
    );

    return res.status(200).json({
      success: true,
      emotions: rows.length === EMOTION_OPTIONS.length ? rows : EMOTION_OPTIONS,
    });
  } catch (error) {
    return errorResponse(res, 500, 'DATABASE_ERROR', error.message);
  }
};

const updateWatchStatus = async (req, res) => {
  const contentId = toPositiveInteger(req.params.contentId);
  const userId = toPositiveInteger(req.body.userId);
  const watchStatus = normalizeWatchStatus(req.body.status);

  if (!validateContentId(res, contentId)) {
    return;
  }

  if (!userId) {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'userId must be an integer greater than or equal to 1.');
  }

  if (!watchStatus) {
    return errorResponse(
      res,
      400,
      'INVALID_WATCH_STATUS',
      'status must be one of WANT_TO_WATCH, WATCHING, WATCHED, DROPPED, NOT_INTERESTED, 보고싶어요, 보는 중, 다 봄, 하차, 관심없음.',
    );
  }

  try {
    await pool.execute(
      `
        INSERT INTO user_content_status (
          user_id,
          content_id,
          watch_status
        )
        VALUES (?, ?, ?)
        ON DUPLICATE KEY UPDATE
          watch_status = VALUES(watch_status),
          last_recorded_at = CURRENT_TIMESTAMP
      `,
      [userId, contentId, watchStatus],
    );

    return res.status(200).json({
      success: true,
      userId,
      contentId,
      status: watchStatus,
      statusLabel: WATCH_STATUS_OPTIONS[watchStatus],
    });
  } catch (error) {
    return errorResponse(res, 500, 'DATABASE_ERROR', error.message);
  }
};

const getContentRecords = async (req, res) => {
  const contentId = toPositiveInteger(req.params.contentId);

  if (!validateContentId(res, contentId)) {
    return;
  }

  const userId = getRequiredPositiveInteger(req, res, 'userId');
  if (userId === null) {
    return;
  }

  try {
    const overallReviewSql = `
      SELECT
        overall_review_id AS overallReviewId,
        user_id AS userId,
        content_id AS contentId,
        review_text AS reviewText,
        created_at AS createdAt,
        updated_at AS updatedAt
      FROM overall_review
      WHERE content_id = ?
        AND user_id = ?
        AND deleted_at IS NULL
      ORDER BY created_at DESC, overall_review_id DESC
      LIMIT ?
    `;

    const sceneRecordSql = `
      SELECT
        scene_record_id AS sceneRecordId,
        user_id AS userId,
        content_id AS contentId,
        episode_number AS episodeNumber,
        scene_title AS sceneTitle,
        scene_time AS sceneTime,
        image_url AS imageUrl,
        one_line_review AS oneLineReview,
        created_at AS createdAt,
        updated_at AS updatedAt
      FROM scene_record
      WHERE content_id = ?
        AND user_id = ?
        AND deleted_at IS NULL
      ORDER BY created_at DESC, scene_record_id DESC
      LIMIT ?
    `;

    const episodeRecordSql = `
      SELECT
        er.episode_record_id AS episodeRecordId,
        er.user_id AS userId,
        er.content_id AS contentId,
        er.episode_number AS episodeNumber,
        er.review_text AS reviewText,
        er.created_at AS createdAt,
        er.updated_at AS updatedAt,
        GROUP_CONCAT(ere.emotion_id ORDER BY ere.emotion_id SEPARATOR ',') AS emotionIds
      FROM episode_record er
      LEFT JOIN episode_record_emotion ere ON ere.episode_record_id = er.episode_record_id
      WHERE er.content_id = ?
        AND er.user_id = ?
        AND er.deleted_at IS NULL
      GROUP BY er.episode_record_id
      ORDER BY er.created_at DESC, er.episode_record_id DESC
      LIMIT ?
    `;

    const [[overallReviews], [sceneRecords], [episodeRows]] = await Promise.all([
      pool.query(overallReviewSql, [contentId, userId, CONTENT_RECORD_PREVIEW_LIMIT]),
      pool.query(sceneRecordSql, [contentId, userId, CONTENT_RECORD_PREVIEW_LIMIT]),
      pool.query(episodeRecordSql, [contentId, userId, CONTENT_RECORD_PREVIEW_LIMIT]),
    ]);

    return res.status(200).json({
      success: true,
      contentId,
      userId,
      overallReviews,
      sceneRecords,
      episodeRecords: episodeRows.map((row) => ({
        ...row,
        emotionIds: row.emotionIds ? row.emotionIds.split(',').map(Number) : [],
      })),
    });
  } catch (error) {
    return errorResponse(res, 500, 'DATABASE_ERROR', error.message);
  }
};

const getRecordContents = async (req, res) => {
  const userId = getRequiredPositiveInteger(req, res, 'userId');
  if (userId === null) {
    return;
  }

  const pageParams = getPageParams(req, res);
  if (!pageParams) {
    return;
  }

  const recordsUnionSql = `
    SELECT content_id, 'OVERALL' AS record_type, created_at, updated_at
    FROM overall_review
    WHERE user_id = ?
      AND deleted_at IS NULL
    UNION ALL
    SELECT content_id, 'SCENE' AS record_type, created_at, updated_at
    FROM scene_record
    WHERE user_id = ?
      AND deleted_at IS NULL
    UNION ALL
    SELECT content_id, 'EPISODE' AS record_type, created_at, updated_at
    FROM episode_record
    WHERE user_id = ?
      AND deleted_at IS NULL
  `;

  try {
    const sql = `
      SELECT
        c.content_id AS contentId,
        c.tmdb_id AS tmdbId,
        c.title,
        c.content_type AS contentType,
        c.release_year AS releaseYear,
        c.overview,
        c.poster_url AS posterUrl,
        COUNT(*) AS totalRecordCount,
        SUM(CASE WHEN r.record_type = 'OVERALL' THEN 1 ELSE 0 END) AS overallReviewCount,
        SUM(CASE WHEN r.record_type = 'SCENE' THEN 1 ELSE 0 END) AS sceneRecordCount,
        SUM(CASE WHEN r.record_type = 'EPISODE' THEN 1 ELSE 0 END) AS episodeRecordCount,
        MAX(COALESCE(r.updated_at, r.created_at)) AS latestRecordAt
      FROM (${recordsUnionSql}) r
      INNER JOIN content c ON c.content_id = r.content_id
      WHERE c.deleted_at IS NULL
      GROUP BY
        c.content_id,
        c.tmdb_id,
        c.title,
        c.content_type,
        c.release_year,
        c.overview,
        c.poster_url
      ORDER BY latestRecordAt DESC, c.content_id DESC
      LIMIT ? OFFSET ?
    `;

    const countSql = `
      SELECT COUNT(*) AS totalElements
      FROM (
        SELECT r.content_id
        FROM (${recordsUnionSql}) r
        INNER JOIN content c ON c.content_id = r.content_id
        WHERE c.deleted_at IS NULL
        GROUP BY r.content_id
      ) grouped
    `;

    const recordParams = [userId, userId, userId];
    const [[rows], [countRows]] = await Promise.all([
      pool.query(sql, [...recordParams, pageParams.limit, pageParams.offset]),
      pool.query(countSql, recordParams),
    ]);

    return res.status(200).json({
      success: true,
      userId,
      contents: rows.map((row) => ({
        ...row,
        overview: row.overview || '',
        totalRecordCount: Number(row.totalRecordCount),
        overallReviewCount: Number(row.overallReviewCount),
        sceneRecordCount: Number(row.sceneRecordCount),
        episodeRecordCount: Number(row.episodeRecordCount),
      })),
      page: pageParams.page,
      size: pageParams.size,
      totalElements: Number(countRows[0].totalElements),
    });
  } catch (error) {
    return errorResponse(res, 500, 'DATABASE_ERROR', error.message);
  }
};

const createSceneRecord = async (req, res) => {
  const contentId = toPositiveInteger(req.params.contentId);
  const {
    userId,
    episodeNumber,
    sceneTitle,
    sceneTime,
    imageUrl,
    oneLineReview,
  } = req.body;

  if (!validateContentId(res, contentId)) {
    return;
  }

  if (!toPositiveInteger(userId) || isBlank(sceneTitle) || isBlank(sceneTime)) {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'userId, sceneTitle, sceneTime are required.');
  }

  const parsedEpisodeNumber = isBlank(episodeNumber) ? null : toPositiveInteger(episodeNumber);
  if (!isBlank(episodeNumber) && !parsedEpisodeNumber) {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'episodeNumber must be an integer greater than or equal to 1.');
  }

  try {
    const sql = `
      INSERT INTO scene_record (
        user_id,
        content_id,
        episode_number,
        scene_title,
        scene_time,
        image_url,
        one_line_review
      )
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `;

    const [result] = await pool.execute(sql, [
      Number(userId),
      contentId,
      parsedEpisodeNumber,
      sceneTitle,
      Number(sceneTime),
      imageUrl || null,
      oneLineReview || null,
    ]);

    return res.status(201).json({
      success: true,
      sceneRecordId: result.insertId,
    });
  } catch (error) {
    return errorResponse(res, 500, 'DATABASE_ERROR', error.message);
  }
};

const getSceneRecords = async (req, res) => {
  const contentId = toPositiveInteger(req.params.contentId);

  if (!validateContentId(res, contentId)) {
    return;
  }

  const pageParams = getPageParams(req, res);
  if (!pageParams) {
    return;
  }

  const userId = getOptionalPositiveInteger(req, res, 'userId');
  if (userId === null) {
    return;
  }

  const where = ['content_id = ?', 'deleted_at IS NULL'];
  const params = [contentId];

  if (userId !== undefined) {
    where.push('user_id = ?');
    params.push(userId);
  }

  try {
    const sql = `
      SELECT
        scene_record_id AS sceneRecordId,
        user_id AS userId,
        content_id AS contentId,
        episode_number AS episodeNumber,
        scene_title AS sceneTitle,
        scene_time AS sceneTime,
        image_url AS imageUrl,
        one_line_review AS oneLineReview,
        created_at AS createdAt,
        updated_at AS updatedAt
      FROM scene_record
      WHERE ${where.join(' AND ')}
      ORDER BY created_at DESC, scene_record_id DESC
      LIMIT ? OFFSET ?
    `;

    const countSql = `
      SELECT COUNT(*) AS totalElements
      FROM scene_record
      WHERE ${where.join(' AND ')}
    `;

    const [[rows], [countRows]] = await Promise.all([
      pool.query(sql, [...params, pageParams.limit, pageParams.offset]),
      pool.query(countSql, params),
    ]);

    return res.status(200).json({
      success: true,
      sceneRecords: rows,
      page: pageParams.page,
      size: pageParams.size,
      totalElements: Number(countRows[0].totalElements),
    });
  } catch (error) {
    return errorResponse(res, 500, 'DATABASE_ERROR', error.message);
  }
};

const updateSceneRecord = async (req, res) => {
  const sceneRecordId = toPositiveInteger(req.params.sceneRecordId);

  if (!validateRecordId(res, 'sceneRecordId', sceneRecordId)) {
    return;
  }

  const updates = [];
  const params = [];

  if (hasOwn(req.body, 'episodeNumber')) {
    const { episodeNumber } = req.body;
    const parsedEpisodeNumber = isBlank(episodeNumber) ? null : toPositiveInteger(episodeNumber);

    if (!isBlank(episodeNumber) && !parsedEpisodeNumber) {
      return errorResponse(res, 400, 'INVALID_REQUEST', 'episodeNumber must be an integer greater than or equal to 1.');
    }

    updates.push('episode_number = ?');
    params.push(parsedEpisodeNumber);
  }

  if (hasOwn(req.body, 'sceneTitle')) {
    if (isBlank(req.body.sceneTitle)) {
      return errorResponse(res, 400, 'INVALID_REQUEST', 'sceneTitle must not be blank.');
    }

    updates.push('scene_title = ?');
    params.push(req.body.sceneTitle);
  }

  if (hasOwn(req.body, 'sceneTime')) {
    if (isBlank(req.body.sceneTime) || !Number.isFinite(Number(req.body.sceneTime))) {
      return errorResponse(res, 400, 'INVALID_REQUEST', 'sceneTime must be a number.');
    }

    updates.push('scene_time = ?');
    params.push(Number(req.body.sceneTime));
  }

  if (hasOwn(req.body, 'imageUrl')) {
    updates.push('image_url = ?');
    params.push(isBlank(req.body.imageUrl) ? null : req.body.imageUrl);
  }

  if (hasOwn(req.body, 'oneLineReview')) {
    updates.push('one_line_review = ?');
    params.push(isBlank(req.body.oneLineReview) ? null : req.body.oneLineReview);
  }

  if (updates.length === 0) {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'At least one field is required.');
  }

  try {
    const [result] = await pool.execute(
      `
        UPDATE scene_record
        SET
          ${updates.join(',\n          ')},
          updated_at = CURRENT_TIMESTAMP
        WHERE scene_record_id = ?
          AND deleted_at IS NULL
      `,
      [...params, sceneRecordId],
    );

    if (result.affectedRows === 0) {
      return errorResponse(res, 404, 'NOT_FOUND', 'Scene record was not found.');
    }

    return res.status(200).json({
      success: true,
      sceneRecordId,
    });
  } catch (error) {
    return errorResponse(res, 500, 'DATABASE_ERROR', error.message);
  }
};

const deleteSceneRecord = async (req, res) => {
  const sceneRecordId = toPositiveInteger(req.params.sceneRecordId);

  if (!validateRecordId(res, 'sceneRecordId', sceneRecordId)) {
    return;
  }

  try {
    const [result] = await pool.execute(
      `
        UPDATE scene_record
        SET deleted_at = CURRENT_TIMESTAMP
        WHERE scene_record_id = ?
          AND deleted_at IS NULL
      `,
      [sceneRecordId],
    );

    if (result.affectedRows === 0) {
      return errorResponse(res, 404, 'NOT_FOUND', 'Scene record was not found.');
    }

    return res.status(200).json({
      success: true,
      sceneRecordId,
    });
  } catch (error) {
    return errorResponse(res, 500, 'DATABASE_ERROR', error.message);
  }
};

const createOverallReview = async (req, res) => {
  const contentId = toPositiveInteger(req.params.contentId);
  const { userId, reviewText } = req.body;

  if (!validateContentId(res, contentId)) {
    return;
  }

  if (!toPositiveInteger(userId) || isBlank(reviewText)) {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'userId and reviewText are required.');
  }

  try {
    const [result] = await pool.execute(
      `
        INSERT INTO overall_review (
          user_id,
          content_id,
          review_text
        )
        VALUES (?, ?, ?)
      `,
      [Number(userId), contentId, reviewText],
    );

    return res.status(201).json({
      success: true,
      overallReviewId: result.insertId,
    });
  } catch (error) {
    return errorResponse(res, 500, 'DATABASE_ERROR', error.message);
  }
};

const getOverallReviews = async (req, res) => {
  const contentId = toPositiveInteger(req.params.contentId);

  if (!validateContentId(res, contentId)) {
    return;
  }

  const pageParams = getPageParams(req, res);
  if (!pageParams) {
    return;
  }

  const userId = getOptionalPositiveInteger(req, res, 'userId');
  if (userId === null) {
    return;
  }

  const where = ['content_id = ?', 'deleted_at IS NULL'];
  const params = [contentId];

  if (userId !== undefined) {
    where.push('user_id = ?');
    params.push(userId);
  }

  try {
    const sql = `
      SELECT
        overall_review_id AS overallReviewId,
        user_id AS userId,
        content_id AS contentId,
        review_text AS reviewText,
        created_at AS createdAt,
        updated_at AS updatedAt
      FROM overall_review
      WHERE ${where.join(' AND ')}
      ORDER BY created_at DESC, overall_review_id DESC
      LIMIT ? OFFSET ?
    `;

    const countSql = `
      SELECT COUNT(*) AS totalElements
      FROM overall_review
      WHERE ${where.join(' AND ')}
    `;

    const [[rows], [countRows]] = await Promise.all([
      pool.query(sql, [...params, pageParams.limit, pageParams.offset]),
      pool.query(countSql, params),
    ]);

    return res.status(200).json({
      success: true,
      overallReviews: rows,
      page: pageParams.page,
      size: pageParams.size,
      totalElements: Number(countRows[0].totalElements),
    });
  } catch (error) {
    return errorResponse(res, 500, 'DATABASE_ERROR', error.message);
  }
};

const updateOverallReview = async (req, res) => {
  const overallReviewId = toPositiveInteger(req.params.overallReviewId);
  const { reviewText } = req.body;

  if (!validateRecordId(res, 'overallReviewId', overallReviewId)) {
    return;
  }

  if (isBlank(reviewText)) {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'reviewText is required.');
  }

  try {
    const [result] = await pool.execute(
      `
        UPDATE overall_review
        SET
          review_text = ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE overall_review_id = ?
          AND deleted_at IS NULL
      `,
      [reviewText, overallReviewId],
    );

    if (result.affectedRows === 0) {
      return errorResponse(res, 404, 'NOT_FOUND', 'Overall review was not found.');
    }

    return res.status(200).json({
      success: true,
      overallReviewId,
    });
  } catch (error) {
    return errorResponse(res, 500, 'DATABASE_ERROR', error.message);
  }
};

const deleteOverallReview = async (req, res) => {
  const overallReviewId = toPositiveInteger(req.params.overallReviewId);

  if (!validateRecordId(res, 'overallReviewId', overallReviewId)) {
    return;
  }

  try {
    const [result] = await pool.execute(
      `
        UPDATE overall_review
        SET deleted_at = CURRENT_TIMESTAMP
        WHERE overall_review_id = ?
          AND deleted_at IS NULL
      `,
      [overallReviewId],
    );

    if (result.affectedRows === 0) {
      return errorResponse(res, 404, 'NOT_FOUND', 'Overall review was not found.');
    }

    return res.status(200).json({
      success: true,
      overallReviewId,
    });
  } catch (error) {
    return errorResponse(res, 500, 'DATABASE_ERROR', error.message);
  }
};

const createEpisodeRecord = async (req, res) => {
  const contentId = toPositiveInteger(req.params.contentId);
  const {
    userId,
    episodeNumber,
    reviewText,
    emotionIds,
  } = req.body;

  if (!validateContentId(res, contentId)) {
    return;
  }

  if (!toPositiveInteger(userId) || !toPositiveInteger(episodeNumber) || isBlank(reviewText)) {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'userId, episodeNumber, and reviewText are required.');
  }

  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const [result] = await connection.execute(
      `
        INSERT INTO episode_record (
          user_id,
          content_id,
          episode_number,
          review_text
        )
        VALUES (?, ?, ?, ?)
      `,
      [Number(userId), contentId, Number(episodeNumber), reviewText],
    );

    if (Array.isArray(emotionIds) && emotionIds.length > 0) {
      const values = emotionIds.map((emotionId) => [result.insertId, emotionId]);
      await connection.query(
        'INSERT INTO episode_record_emotion (episode_record_id, emotion_id) VALUES ?',
        [values],
      );
    }

    await connection.commit();

    return res.status(201).json({
      success: true,
      episodeRecordId: result.insertId,
    });
  } catch (error) {
    await connection.rollback();
    return errorResponse(res, 500, 'DATABASE_ERROR', error.message);
  } finally {
    connection.release();
  }
};

const getEpisodeRecords = async (req, res) => {
  const contentId = toPositiveInteger(req.params.contentId);

  if (!validateContentId(res, contentId)) {
    return;
  }

  const pageParams = getPageParams(req, res);
  if (!pageParams) {
    return;
  }

  const userId = getOptionalPositiveInteger(req, res, 'userId');
  if (userId === null) {
    return;
  }

  const episodeNumber = getOptionalPositiveInteger(req, res, 'episodeNumber');
  if (episodeNumber === null) {
    return;
  }

  const where = ['er.content_id = ?', 'er.deleted_at IS NULL'];
  const params = [contentId];

  if (userId !== undefined) {
    where.push('er.user_id = ?');
    params.push(userId);
  }

  if (episodeNumber !== undefined) {
    where.push('er.episode_number = ?');
    params.push(episodeNumber);
  }

  try {
    const sql = `
      SELECT
        er.episode_record_id AS episodeRecordId,
        er.user_id AS userId,
        er.content_id AS contentId,
        er.episode_number AS episodeNumber,
        er.review_text AS reviewText,
        er.created_at AS createdAt,
        er.updated_at AS updatedAt,
        GROUP_CONCAT(ere.emotion_id ORDER BY ere.emotion_id SEPARATOR ',') AS emotionIds
      FROM episode_record er
      LEFT JOIN episode_record_emotion ere ON ere.episode_record_id = er.episode_record_id
      WHERE ${where.join(' AND ')}
      GROUP BY er.episode_record_id
      ORDER BY er.created_at DESC, er.episode_record_id DESC
      LIMIT ? OFFSET ?
    `;

    const countSql = `
      SELECT COUNT(*) AS totalElements
      FROM episode_record er
      WHERE ${where.join(' AND ')}
    `;

    const [[rows], [countRows]] = await Promise.all([
      pool.query(sql, [...params, pageParams.limit, pageParams.offset]),
      pool.query(countSql, params),
    ]);

    return res.status(200).json({
      success: true,
      episodeRecords: rows.map((row) => ({
        ...row,
        emotionIds: row.emotionIds ? row.emotionIds.split(',').map(Number) : [],
      })),
      page: pageParams.page,
      size: pageParams.size,
      totalElements: Number(countRows[0].totalElements),
    });
  } catch (error) {
    return errorResponse(res, 500, 'DATABASE_ERROR', error.message);
  }
};

const updateEpisodeRecord = async (req, res) => {
  const episodeRecordId = toPositiveInteger(req.params.episodeRecordId);

  if (!validateRecordId(res, 'episodeRecordId', episodeRecordId)) {
    return;
  }

  const updates = [];
  const params = [];

  if (hasOwn(req.body, 'episodeNumber')) {
    const { episodeNumber } = req.body;
    const parsedEpisodeNumber = toPositiveInteger(episodeNumber);

    if (!parsedEpisodeNumber) {
      return errorResponse(res, 400, 'INVALID_REQUEST', 'episodeNumber must be an integer greater than or equal to 1.');
    }

    updates.push('episode_number = ?');
    params.push(parsedEpisodeNumber);
  }

  if (hasOwn(req.body, 'reviewText')) {
    if (isBlank(req.body.reviewText)) {
      return errorResponse(res, 400, 'INVALID_REQUEST', 'reviewText must not be blank.');
    }

    updates.push('review_text = ?');
    params.push(req.body.reviewText);
  }

  if (hasOwn(req.body, 'emotionIds') && !Array.isArray(req.body.emotionIds)) {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'emotionIds must be an array.');
  }

  if (updates.length === 0 && !hasOwn(req.body, 'emotionIds')) {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'At least one field is required.');
  }

  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const [result] = await connection.execute(
      `
        UPDATE episode_record
        SET
          ${updates.length > 0 ? `${updates.join(',\n          ')},` : ''}
          updated_at = CURRENT_TIMESTAMP
        WHERE episode_record_id = ?
          AND deleted_at IS NULL
      `,
      [...params, episodeRecordId],
    );

    if (result.affectedRows === 0) {
      await connection.rollback();
      return errorResponse(res, 404, 'NOT_FOUND', 'Episode record was not found.');
    }

    if (hasOwn(req.body, 'emotionIds')) {
      await connection.execute(
        'DELETE FROM episode_record_emotion WHERE episode_record_id = ?',
        [episodeRecordId],
      );

      if (req.body.emotionIds.length > 0) {
        const values = req.body.emotionIds.map((emotionId) => [episodeRecordId, emotionId]);
        await connection.query(
          'INSERT INTO episode_record_emotion (episode_record_id, emotion_id) VALUES ?',
          [values],
        );
      }
    }

    await connection.commit();

    return res.status(200).json({
      success: true,
      episodeRecordId,
    });
  } catch (error) {
    await connection.rollback();
    return errorResponse(res, 500, 'DATABASE_ERROR', error.message);
  } finally {
    connection.release();
  }
};

const deleteEpisodeRecord = async (req, res) => {
  const episodeRecordId = toPositiveInteger(req.params.episodeRecordId);

  if (!validateRecordId(res, 'episodeRecordId', episodeRecordId)) {
    return;
  }

  try {
    const [result] = await pool.execute(
      `
        UPDATE episode_record
        SET deleted_at = CURRENT_TIMESTAMP
        WHERE episode_record_id = ?
          AND deleted_at IS NULL
      `,
      [episodeRecordId],
    );

    if (result.affectedRows === 0) {
      return errorResponse(res, 404, 'NOT_FOUND', 'Episode record was not found.');
    }

    return res.status(200).json({
      success: true,
      episodeRecordId,
    });
  } catch (error) {
    return errorResponse(res, 500, 'DATABASE_ERROR', error.message);
  }
};

module.exports = {
  createEpisodeRecord,
  createOverallReview,
  createSceneRecord,
  deleteEpisodeRecord,
  deleteOverallReview,
  deleteSceneRecord,
  getContentRecords,
  getEpisodeRecords,
  getEmotions,
  getOverallReviews,
  getRecordContents,
  getSceneRecords,
  updateWatchStatus,
  updateEpisodeRecord,
  updateOverallReview,
  updateSceneRecord,
};
