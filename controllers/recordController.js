const pool = require('../config/db');
const { createContentSchema } = require('../repositories/contentSchema');
const { firstGenre, genreListSql } = require('../repositories/genreListSql');

// Optional genre columns for the archive list (repositories/contentSchema.js).
const recordSchema = createContentSchema({ db: pool });
const errorResponse = require('../utils/errorResponse');
const databaseError = require('../utils/databaseError');
const { getCurrentUserId } = require('../utils/currentUser');
const { logWarning } = require('../utils/logger');
const { errorCode } = require('../utils/redact');
const { deleteImage, isSceneImageKey } = require('../services/s3Service');
// Review text sentiment: scheduled after a successful save, never awaited (off unless
// REVIEW_SENTIMENT_ANALYZE_ENABLED=true). See services/reviewSentiment.js.
const reviewSentiment = require('../services/reviewSentiment');

const toPositiveInteger = (value) => {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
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
// Overall/episode text is optional since the app made the emotion required (app PR #36, 2026-11-11).
// A record still needs text or at least one emotion. Missing/null text is stored as '' (never NULL:
// the app's response models declare reviewText as a non-null String).
const RECORD_CONTENT_REQUIRED = 'reviewText or emotionIds is required.';
const readOptionalText = (body, key) => {
  const present = hasOwn(body, key);
  if (!present || body[key] === null) return { present, value: '' };
  if (typeof body[key] !== 'string') return { present, invalid: true };
  return { present, value: body[key] };
};
const hasText = (value) => typeof value === 'string' && value.trim() !== '';
const CONTENT_RECORD_PREVIEW_LIMIT = 5;
const parseEmotionIds = (value) => {
  if (!Array.isArray(value) || value.some((id) => !Number.isSafeInteger(id) || id < 1) || new Set(value).size !== value.length) {
    return null;
  }
  return value;
};
const validateEmotionIds = async (connection, emotionIds) => {
  if (emotionIds.length === 0) return true;
  const placeholders = emotionIds.map(() => '?').join(', ');
  const [rows] = await connection.execute(
    `SELECT emotion_id FROM emotion WHERE emotion_id IN (${placeholders})`,
    emotionIds,
  );
  return rows.length === emotionIds.length;
};
const insertOverallReviewEmotions = async (connection, overallReviewId, emotionIds) => {
  if (emotionIds.length === 0) return;
  await connection.query(
    'INSERT INTO overall_review_emotion (overall_review_id, emotion_id) VALUES ?',
    [emotionIds.map((emotionId) => [overallReviewId, emotionId])],
  );
};
// Chip order on screen (displayOrder 1..5). IDs never change; only names and order do
// (2026-10-26: 2 인상적이에요 -> 놀랐어요, 3 흥미로워요 -> 애매해요, order 1, 2, 4, 3, 5).
const EMOTION_OPTIONS = [
  { emotionId: 1, emotionName: '설레요', chipImageUrl: null, displayOrder: 1 },
  { emotionId: 2, emotionName: '놀랐어요', chipImageUrl: null, displayOrder: 2 },
  { emotionId: 4, emotionName: '화나요', chipImageUrl: null, displayOrder: 3 },
  { emotionId: 3, emotionName: '애매해요', chipImageUrl: null, displayOrder: 4 },
  { emotionId: 5, emotionName: '슬퍼요', chipImageUrl: null, displayOrder: 5 },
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

// sceneEndTime (seconds) is optional; omitted, null or '' means no end time. It may not be
// earlier than sceneTime. Column: scripts/migrations/20261021-social-email-and-scene-end-time.sql
const SCENE_END_TIME_MESSAGE = 'sceneEndTime must be a number greater than or equal to sceneTime.';
const parseSceneEndTime = (value) => {
  if (isBlank(value)) return { value: null };
  const parsed = Number(value);
  return Number.isFinite(parsed) ? { value: parsed } : { error: true };
};

// Manual drag-to-reorder within one content (scene_record.display_order, 0 = first). Rows without a
// position (content never reordered, or cleared with null) follow, newest first. New scenes of an
// ordered content get MAX + 1 in createSceneRecord, so they go last.
// Column: scripts/migrations/20261026-scene-record-display-order.sql
const SCENE_RECORD_ORDER = 'ORDER BY display_order IS NULL, display_order ASC, created_at DESC, scene_record_id DESC';
const MAX_DISPLAY_ORDER = 2147483647;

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

    // Names come from the DB; displayOrder always comes from EMOTION_OPTIONS (no DB column).
    const emotions = rows.length === EMOTION_OPTIONS.length
      ? rows.map((row) => ({
        ...row,
        displayOrder: EMOTION_OPTIONS.find((emotion) => emotion.emotionId === Number(row.emotionId)).displayOrder,
      }))
      : EMOTION_OPTIONS;

    return res.status(200).json({
      success: true,
      emotions,
    });
  } catch (error) {
    return databaseError(res,error,req);
  }
};

const updateWatchStatus = async (req, res) => {
  const userId = getCurrentUserId(req,res);
  if (userId === null) return;
  const contentId = toPositiveInteger(req.params.contentId);
  const watchStatus = normalizeWatchStatus(req.body.status);

  if (!validateContentId(res, contentId)) {
    return;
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
    return databaseError(res,error,req);
  }
};

const getUserContentState = async (req, res) => {
  const userId = getCurrentUserId(req,res);
  if (userId === null) return;
  const contentId = toPositiveInteger(req.params.contentId);
  if (!validateContentId(res, contentId)) return;

  try {
    const [[row]] = await pool.execute(
      `SELECT watch_status AS watchStatus, is_favorite AS isFavorite
         FROM user_content_status
        WHERE user_id = ? AND content_id = ? AND deleted_at IS NULL
        ORDER BY user_content_id DESC LIMIT 1`,
      [userId, contentId],
    );
    return res.status(200).json({
      success: true,
      userId,
      contentId,
      watchStatus: row?.watchStatus || null,
      isFavorite: Boolean(row?.isFavorite),
    });
  } catch (error) {
    return databaseError(res,error,req);
  }
};

const updateUserContentState = async (req, res) => {
  const userId = getCurrentUserId(req,res);
  if (userId === null) return;
  const contentId = toPositiveInteger(req.params.contentId);
  if (!validateContentId(res, contentId)) return;
  if (typeof req.body.isFavorite !== 'boolean') {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'Boolean isFavorite is required.');
  }

  try {
    await pool.execute(
      `INSERT INTO user_content_status (user_id, content_id, watch_status, is_favorite)
       VALUES (?, ?, 'WANT_TO_WATCH', ?)
       ON DUPLICATE KEY UPDATE
         is_favorite = VALUES(is_favorite),
         last_recorded_at = last_recorded_at`,
      [userId, contentId, req.body.isFavorite],
    );
    return res.status(200).json({ success: true, userId, contentId, isFavorite: req.body.isFavorite });
  } catch (error) {
    return databaseError(res,error,req);
  }
};

const getContentRecords = async (req, res) => {
  const userId = getCurrentUserId(req,res);
  if (userId === null) return;
  const contentId = toPositiveInteger(req.params.contentId);

  if (!validateContentId(res, contentId)) {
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
        updated_at AS updatedAt,
        (SELECT GROUP_CONCAT(ore.emotion_id ORDER BY ore.emotion_id SEPARATOR ',')
           FROM overall_review_emotion ore
          WHERE ore.overall_review_id = overall_review.overall_review_id) AS emotionIds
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
        scene_end_time AS sceneEndTime,
        image_url AS imageUrl,
        one_line_review AS oneLineReview,
        display_order AS displayOrder,
        created_at AS createdAt,
        updated_at AS updatedAt
      FROM scene_record
      WHERE content_id = ?
        AND user_id = ?
        AND deleted_at IS NULL
      ${SCENE_RECORD_ORDER}
      LIMIT ?
    `;

    const episodeRecordSql = `
      SELECT
        er.episode_record_id AS episodeRecordId,
        er.user_id AS userId,
        er.content_id AS contentId,
        er.episode_number AS episodeNumber,
        COALESCE(er.review_text, '') AS reviewText,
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
      sceneRecords,
      episodeRecords: episodeRows.map((row) => ({
        ...row,
        emotionIds: row.emotionIds ? row.emotionIds.split(',').map(Number) : [],
      })),
      overallReviews: overallReviews.map((row) => ({
        ...row,
        emotionIds: row.emotionIds ? row.emotionIds.split(',').map(Number) : [],
      })),
    });
  } catch (error) {
    return databaseError(res,error,req);
  }
};

const getRecordContents = async (req, res) => {
  const userId = getCurrentUserId(req,res);
  if (userId === null) return;
  const pageParams = getPageParams(req, res);
  if (!pageParams) {
    return;
  }

  const { contentType, watchStatus, archiveStatus } = req.query;
  if (contentType && !['MOVIE', 'DRAMA'].includes(contentType)) {
    return errorResponse(res, 400, 'INVALID_FILTER', 'contentType must be MOVIE or DRAMA.');
  }
  if (watchStatus && !Object.hasOwn(WATCH_STATUS_OPTIONS, watchStatus)) {
    return errorResponse(res, 400, 'INVALID_FILTER', 'watchStatus is invalid.');
  }
  if (archiveStatus !== undefined && !['IN_PROGRESS', 'COMPLETED'].includes(archiveStatus)) {
    return errorResponse(res, 400, 'INVALID_FILTER', 'archiveStatus must be IN_PROGRESS or COMPLETED.');
  }
  const archiveFilters = [];
  const archiveParams = [];
  if (contentType) {
    archiveFilters.push('c.content_type = ?');
    archiveParams.push(contentType);
  }
  if (watchStatus) {
    archiveFilters.push('ucs.watch_status = ?');
    archiveParams.push(watchStatus);
  }
  const archiveWhere = archiveFilters.length > 0 ? `AND ${archiveFilters.join(' AND ')}` : '';
  // Record completion is independent of the user's viewing status: any overall review, or
  // completion marked without one (user_content_status.completed_at, PUT .../archive-status).
  const archiveStatusSql = "CASE WHEN SUM(CASE WHEN r.record_type = 'OVERALL' THEN 1 ELSE 0 END) > 0 OR MAX(ucs.completed_at) IS NOT NULL THEN 'COMPLETED' ELSE 'IN_PROGRESS' END";
  const archiveHaving = archiveStatus === undefined ? '' : `HAVING ${archiveStatusSql} = ?`;
  const archiveStatusParams = archiveStatus === undefined ? [] : [archiveStatus];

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
        ${genreListSql(await recordSchema.get())} AS genres,
        ucs.watch_status AS watchStatus,
        MAX(ucs.completed_at) AS completedAt,
        COUNT(*) AS totalRecordCount,
        SUM(CASE WHEN r.record_type = 'OVERALL' THEN 1 ELSE 0 END) AS overallReviewCount,
        SUM(CASE WHEN r.record_type = 'SCENE' THEN 1 ELSE 0 END) AS sceneRecordCount,
        SUM(CASE WHEN r.record_type = 'EPISODE' THEN 1 ELSE 0 END) AS episodeRecordCount,
        MIN(r.created_at) AS firstRecordAt,
        MAX(COALESCE(r.updated_at, r.created_at)) AS latestRecordAt
      FROM (${recordsUnionSql}) r
      INNER JOIN content c ON c.content_id = r.content_id
      LEFT JOIN user_content_status ucs
        ON ucs.user_id = ? AND ucs.content_id = c.content_id AND ucs.deleted_at IS NULL
      WHERE c.deleted_at IS NULL
        ${archiveWhere}
      GROUP BY
        c.content_id,
        c.tmdb_id,
        c.title,
        c.content_type,
        c.release_year,
        c.overview,
        c.poster_url
        , ucs.watch_status
      ${archiveHaving}
      ORDER BY firstRecordAt ASC, c.content_id ASC
      LIMIT ? OFFSET ?
    `;

    const countSql = `
      SELECT COUNT(*) AS totalElements
      FROM (
        SELECT r.content_id
        FROM (${recordsUnionSql}) r
        INNER JOIN content c ON c.content_id = r.content_id
        LEFT JOIN user_content_status ucs
          ON ucs.user_id = ? AND ucs.content_id = c.content_id AND ucs.deleted_at IS NULL
        WHERE c.deleted_at IS NULL
          ${archiveWhere}
        GROUP BY r.content_id
        ${archiveHaving}
      ) grouped
    `;

    const recordParams = [userId, userId, userId];
    const [[rows], [countRows]] = await Promise.all([
      pool.query(sql, [...recordParams, userId, ...archiveParams, ...archiveStatusParams, pageParams.limit, pageParams.offset]),
      pool.query(countSql, [...recordParams, userId, ...archiveParams, ...archiveStatusParams]),
    ]);

    return res.status(200).json({
      success: true,
      userId,
      contents: rows.map((row) => ({
        ...row,
        // Same as GET /api/contents: genre = representative genre, genres = ordered list.
        genre: firstGenre(row.genres),
        genres: row.genres || null,
        overview: row.overview || '',
        archiveStatus: Number(row.overallReviewCount) > 0 || row.completedAt ? 'COMPLETED' : 'IN_PROGRESS',
        completedAt: row.completedAt || null,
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
    return databaseError(res,error,req);
  }
};

const createSceneRecord = async (req, res) => {
  const userId = getCurrentUserId(req,res);
  if (userId === null) return;
  const contentId = toPositiveInteger(req.params.contentId);
  const {
    episodeNumber,
    sceneTitle,
    sceneTime,
    sceneEndTime,
    imageUrl,
    oneLineReview,
  } = req.body;

  if (!validateContentId(res, contentId)) {
    return;
  }

  if (isBlank(sceneTitle) || isBlank(sceneTime)) {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'sceneTitle and sceneTime are required.');
  }

  const endTime = parseSceneEndTime(sceneEndTime);
  if (endTime.error || (endTime.value !== null && endTime.value < Number(sceneTime))) {
    return errorResponse(res, 400, 'INVALID_REQUEST', SCENE_END_TIME_MESSAGE);
  }

  const parsedEpisodeNumber = isBlank(episodeNumber) ? null : toPositiveInteger(episodeNumber);
  if (!isBlank(episodeNumber) && !parsedEpisodeNumber) {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'episodeNumber must be an integer greater than or equal to 1.');
  }

  try {
    // Once the user has ordered this content's scenes, a new scene goes last (MAX + 1). Before
    // that, MAX is NULL and so is the new display_order (newest-first order is kept). The MAX is
    // read in a derived table because MySQL does not allow a subquery on the insert target.
    const sql = `
      INSERT INTO scene_record (
        user_id,
        content_id,
        episode_number,
        scene_title,
        scene_time,
        scene_end_time,
        image_url,
        one_line_review,
        display_order
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, LEAST(current_order.max_order + 1, ${MAX_DISPLAY_ORDER})
      FROM (
        SELECT MAX(display_order) AS max_order
        FROM scene_record
        WHERE user_id = ?
          AND content_id = ?
          AND deleted_at IS NULL
      ) AS current_order
    `;

    const [result] = await pool.execute(sql, [
      userId,
      contentId,
      parsedEpisodeNumber,
      sceneTitle,
      Number(sceneTime),
      endTime.value,
      imageUrl || null,
      oneLineReview || null,
      userId,
      contentId,
    ]);

    if (!isBlank(oneLineReview)) {
      reviewSentiment.scheduleAnalysis({ recordType: 'SCENE', recordId: result.insertId, userId });
    }
    return res.status(201).json({
      success: true,
      sceneRecordId: result.insertId,
    });
  } catch (error) {
    return databaseError(res,error,req);
  }
};

const getSceneRecords = async (req, res) => {
  const userId = getCurrentUserId(req,res);
  if (userId === null) return;
  const contentId = toPositiveInteger(req.params.contentId);

  if (!validateContentId(res, contentId)) {
    return;
  }

  const pageParams = getPageParams(req, res);
  if (!pageParams) {
    return;
  }

  const where = ['content_id = ?', 'deleted_at IS NULL'];
  const params = [contentId];

  where.push('user_id = ?');
  params.push(userId);

  try {
    const sql = `
      SELECT
        scene_record_id AS sceneRecordId,
        user_id AS userId,
        content_id AS contentId,
        episode_number AS episodeNumber,
        scene_title AS sceneTitle,
        scene_time AS sceneTime,
        scene_end_time AS sceneEndTime,
        image_url AS imageUrl,
        one_line_review AS oneLineReview,
        display_order AS displayOrder,
        created_at AS createdAt,
        updated_at AS updatedAt
      FROM scene_record
      WHERE ${where.join(' AND ')}
      ${SCENE_RECORD_ORDER}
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
    return databaseError(res,error,req);
  }
};

const updateSceneRecord = async (req, res) => {
  const userId = getCurrentUserId(req,res);
  if (userId === null) return;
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

  const hasEndTime = hasOwn(req.body, 'sceneEndTime');
  const endTime = hasEndTime ? parseSceneEndTime(req.body.sceneEndTime) : null;
  if (hasEndTime) {
    if (endTime.error) {
      return errorResponse(res, 400, 'INVALID_REQUEST', SCENE_END_TIME_MESSAGE);
    }
    updates.push('scene_end_time = ?');
    params.push(endTime.value);
  }

  if (hasOwn(req.body, 'imageUrl')) {
    updates.push('image_url = ?');
    params.push(isBlank(req.body.imageUrl) ? null : req.body.imageUrl);
  }

  if (hasOwn(req.body, 'oneLineReview')) {
    updates.push('one_line_review = ?');
    params.push(isBlank(req.body.oneLineReview) ? null : req.body.oneLineReview);
  }

  // A request that only moves the record (displayOrder) keeps updated_at, so reordering never
  // changes the home "recent record" or the archive dates. updated_at is ON UPDATE
  // CURRENT_TIMESTAMP, so it has to be assigned to itself explicitly.
  const touchesContent = updates.length > 0;

  if (hasOwn(req.body, 'displayOrder')) {
    const { displayOrder } = req.body;
    const parsedDisplayOrder = displayOrder === null || displayOrder === '' ? null : Number(displayOrder);

    if (parsedDisplayOrder !== null
      && (!['number', 'string'].includes(typeof displayOrder) || !Number.isInteger(parsedDisplayOrder)
        || parsedDisplayOrder < 0 || parsedDisplayOrder > MAX_DISPLAY_ORDER)) {
      return errorResponse(res, 400, 'INVALID_REQUEST', 'displayOrder must be an integer greater than or equal to 0, or null.');
    }

    updates.push('display_order = ?');
    params.push(parsedDisplayOrder);
  }

  if (updates.length === 0) {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'At least one field is required.');
  }

  try {
    // When only one of start/end is sent, compare it with the stored other one.
    const hasStartTime = hasOwn(req.body, 'sceneTime');
    if (hasStartTime || hasEndTime) {
      let start = hasStartTime ? Number(req.body.sceneTime) : null;
      let end = hasEndTime ? endTime.value : null;
      if (!hasStartTime || !hasEndTime) {
        const [[stored]] = await pool.execute(
          'SELECT scene_time, scene_end_time FROM scene_record WHERE scene_record_id = ? AND user_id = ? AND deleted_at IS NULL',
          [sceneRecordId, userId],
        );
        if (!stored) {
          return errorResponse(res, 404, 'NOT_FOUND', 'Scene record was not found.');
        }
        if (!hasStartTime) start = Number(stored.scene_time);
        if (!hasEndTime) end = stored.scene_end_time === null ? null : Number(stored.scene_end_time);
      }
      if (end !== null && end < start) {
        return errorResponse(res, 400, 'INVALID_REQUEST', SCENE_END_TIME_MESSAGE);
      }
    }

    const [result] = await pool.execute(
      `
        UPDATE scene_record
        SET
          ${updates.join(',\n          ')},
          updated_at = ${touchesContent ? 'CURRENT_TIMESTAMP' : 'updated_at'}
        WHERE scene_record_id = ?
          AND user_id = ?
          AND deleted_at IS NULL
      `,
      [...params, sceneRecordId, userId],
    );

    if (result.affectedRows === 0) {
      return errorResponse(res, 404, 'NOT_FOUND', 'Scene record was not found.');
    }

    if (hasOwn(req.body, 'oneLineReview')) {
      reviewSentiment.scheduleAnalysis({ recordType: 'SCENE', recordId: sceneRecordId, userId });
    }
    return res.status(200).json({
      success: true,
      sceneRecordId,
    });
  } catch (error) {
    return databaseError(res,error,req);
  }
};


const createOverallReview = async (req, res) => {
  const userId = getCurrentUserId(req,res);
  if (userId === null) return;
  const contentId = toPositiveInteger(req.params.contentId);
  const body = req.body || {};
  const text = readOptionalText(body, 'reviewText');
  const emotionIds = body.emotionIds === undefined || body.emotionIds === null ? [] : parseEmotionIds(body.emotionIds);

  if (!validateContentId(res, contentId)) {
    return;
  }

  if (text.invalid) {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'reviewText must be a string.');
  }

  if (emotionIds === null) {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'emotionIds must be an array of unique positive integer IDs.');
  }

  if (!hasText(text.value) && emotionIds.length === 0) {
    return errorResponse(res, 400, 'INVALID_REQUEST', RECORD_CONTENT_REQUIRED);
  }
  const reviewText = text.value;

  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    if (!(await validateEmotionIds(connection, emotionIds))) {
      await connection.rollback();
      return errorResponse(res, 400, 'INVALID_EMOTION_IDS', 'One or more emotionIds are invalid.');
    }

    const [result] = await connection.execute(
      `
        INSERT INTO overall_review (
          user_id,
          content_id,
          review_text
        )
        VALUES (?, ?, ?)
      `,
      [userId, contentId, reviewText],
    );
    await insertOverallReviewEmotions(connection, result.insertId, emotionIds);
    // Completion time = the first overall review, unless the content was marked completed before.
    await markArchiveCompleted(connection, userId, contentId);
    await connection.commit();

    if (hasText(reviewText)) {
      reviewSentiment.scheduleAnalysis({ recordType: 'OVERALL', recordId: result.insertId, userId });
    }
    return res.status(201).json({
      success: true,
      overallReviewId: result.insertId,
    });
  } catch (error) {
    if (connection) await connection.rollback();
    return databaseError(res,error,req);
  } finally {
    connection?.release();
  }
};

const getOverallReviews = async (req, res) => {
  const userId = getCurrentUserId(req,res);
  if (userId === null) return;
  const contentId = toPositiveInteger(req.params.contentId);

  if (!validateContentId(res, contentId)) {
    return;
  }

  const pageParams = getPageParams(req, res);
  if (!pageParams) {
    return;
  }

  const where = ['content_id = ?', 'deleted_at IS NULL'];
  const params = [contentId];

  where.push('user_id = ?');
  params.push(userId);

  try {
    const sql = `
      SELECT
        overall_review_id AS overallReviewId,
        user_id AS userId,
        content_id AS contentId,
        review_text AS reviewText,
        created_at AS createdAt,
        updated_at AS updatedAt,
        (SELECT GROUP_CONCAT(ore.emotion_id ORDER BY ore.emotion_id SEPARATOR ',')
           FROM overall_review_emotion ore
          WHERE ore.overall_review_id = overall_review.overall_review_id) AS emotionIds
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
      overallReviews: rows.map((row) => ({
        ...row,
        emotionIds: row.emotionIds ? row.emotionIds.split(',').map(Number) : [],
      })),
      page: pageParams.page,
      size: pageParams.size,
      totalElements: Number(countRows[0].totalElements),
    });
  } catch (error) {
    return databaseError(res,error,req);
  }
};

const updateOverallReview = async (req, res) => {
  const userId = getCurrentUserId(req,res);
  if (userId === null) return;
  const overallReviewId = toPositiveInteger(req.params.overallReviewId);
  const body = req.body || {};
  const text = readOptionalText(body, 'reviewText');
  const hasEmotionIds = hasOwn(body, 'emotionIds');
  const emotionIds = hasEmotionIds ? parseEmotionIds(body.emotionIds) : null;

  if (!validateRecordId(res, 'overallReviewId', overallReviewId)) {
    return;
  }

  if (text.invalid) {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'reviewText must be a string.');
  }

  if (hasEmotionIds && emotionIds === null) {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'emotionIds must be an array of unique positive integer IDs.');
  }

  // Omitted reviewText keeps the stored text.
  if (!text.present && !hasEmotionIds) {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'At least one field is required.');
  }

  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    const [[ownedReview]] = await connection.execute(
      `SELECT overall_review_id, review_text,
          (SELECT COUNT(*) FROM overall_review_emotion ore
            WHERE ore.overall_review_id = overall_review.overall_review_id) AS emotion_count
        FROM overall_review
        WHERE overall_review_id = ? AND user_id = ? AND deleted_at IS NULL
        FOR UPDATE`,
      [overallReviewId, userId],
    );
    if (!ownedReview) {
      await connection.rollback();
      return errorResponse(res, 404, 'NOT_FOUND', 'Overall review was not found.');
    }

    const finalText = text.present ? text.value : ownedReview.review_text;
    const finalEmotionCount = hasEmotionIds ? emotionIds.length : Number(ownedReview.emotion_count || 0);
    if (!hasText(finalText) && finalEmotionCount === 0) {
      await connection.rollback();
      return errorResponse(res, 400, 'INVALID_REQUEST', RECORD_CONTENT_REQUIRED);
    }

    if (hasEmotionIds && !(await validateEmotionIds(connection, emotionIds))) {
      await connection.rollback();
      return errorResponse(res, 400, 'INVALID_EMOTION_IDS', 'One or more emotionIds are invalid.');
    }

    const [result] = await connection.execute(
      `UPDATE overall_review SET ${text.present ? 'review_text = ?, ' : ''}updated_at = CURRENT_TIMESTAMP
        WHERE overall_review_id = ? AND user_id = ? AND deleted_at IS NULL`,
      [...(text.present ? [text.value] : []), overallReviewId, userId],
    );
    if (result.affectedRows === 0) {
      await connection.rollback();
      return errorResponse(res, 404, 'NOT_FOUND', 'Overall review was not found.');
    }

    if (hasEmotionIds) {
      await connection.execute(
        'DELETE FROM overall_review_emotion WHERE overall_review_id = ?',
        [overallReviewId],
      );
      await insertOverallReviewEmotions(connection, overallReviewId, emotionIds);
    }
    await connection.commit();

    if (text.present) {
      reviewSentiment.scheduleAnalysis({ recordType: 'OVERALL', recordId: overallReviewId, userId });
    }
    return res.status(200).json({
      success: true,
      overallReviewId,
    });
  } catch (error) {
    if (connection) await connection.rollback();
    return databaseError(res,error,req);
  } finally {
    connection?.release();
  }
};


const createEpisodeRecord = async (req, res) => {
  const userId = getCurrentUserId(req,res);
  if (userId === null) return;
  const contentId = toPositiveInteger(req.params.contentId);
  const body = req.body || {};
  const { episodeNumber } = body;
  const text = readOptionalText(body, 'reviewText');
  const emotionIds = body.emotionIds === undefined || body.emotionIds === null ? [] : parseEmotionIds(body.emotionIds);

  if (!validateContentId(res, contentId)) {
    return;
  }

  if (!toPositiveInteger(episodeNumber)) {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'episodeNumber must be an integer greater than or equal to 1.');
  }

  if (text.invalid) {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'reviewText must be a string.');
  }

  if (emotionIds === null) {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'emotionIds must be an array of unique positive integer IDs.');
  }

  if (!hasText(text.value) && emotionIds.length === 0) {
    return errorResponse(res, 400, 'INVALID_REQUEST', RECORD_CONTENT_REQUIRED);
  }
  const reviewText = text.value;

  let connection;
  try {
    connection = await pool.getConnection();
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
      [userId, contentId, Number(episodeNumber), reviewText],
    );

    if (emotionIds.length > 0) {
      const values = emotionIds.map((emotionId) => [result.insertId, emotionId]);
      await connection.query(
        'INSERT INTO episode_record_emotion (episode_record_id, emotion_id) VALUES ?',
        [values],
      );
    }

    await connection.commit();

    if (hasText(reviewText)) {
      reviewSentiment.scheduleAnalysis({ recordType: 'EPISODE', recordId: result.insertId, userId });
    }
    return res.status(201).json({
      success: true,
      episodeRecordId: result.insertId,
    });
  } catch (error) {
    if (connection) await connection.rollback();
    return databaseError(res,error,req);
  } finally {
    connection?.release();
  }
};

const getEpisodeRecords = async (req, res) => {
  const userId = getCurrentUserId(req,res);
  if (userId === null) return;
  const contentId = toPositiveInteger(req.params.contentId);

  if (!validateContentId(res, contentId)) {
    return;
  }

  const pageParams = getPageParams(req, res);
  if (!pageParams) {
    return;
  }

  const episodeNumber = getOptionalPositiveInteger(req, res, 'episodeNumber');
  if (episodeNumber === null) {
    return;
  }

  const where = ['er.content_id = ?', 'er.deleted_at IS NULL'];
  const params = [contentId];

  where.push('er.user_id = ?');
  params.push(userId);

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
        COALESCE(er.review_text, '') AS reviewText,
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
    return databaseError(res,error,req);
  }
};

const updateEpisodeRecord = async (req, res) => {
  const userId = getCurrentUserId(req,res);
  if (userId === null) return;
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

  const text = readOptionalText(req.body, 'reviewText');
  if (text.present) {
    if (text.invalid) {
      return errorResponse(res, 400, 'INVALID_REQUEST', 'reviewText must be a string.');
    }

    updates.push('review_text = ?');
    params.push(text.value);
  }

  if (hasOwn(req.body, 'emotionIds') && !Array.isArray(req.body.emotionIds)) {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'emotionIds must be an array.');
  }

  if (updates.length === 0 && !hasOwn(req.body, 'emotionIds')) {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'At least one field is required.');
  }

  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    // Lock the parent before any emotion mutation; missing/foreign/deleted all 404.
    const [[owned]] = await connection.execute(
      `SELECT episode_record_id, review_text,
          (SELECT COUNT(*) FROM episode_record_emotion ere WHERE ere.episode_record_id = episode_record.episode_record_id) AS emotion_count
        FROM episode_record WHERE episode_record_id = ? AND user_id = ? AND deleted_at IS NULL FOR UPDATE`,
      [episodeRecordId,userId],
    );
    if (!owned) {
      await connection.rollback();
      return errorResponse(res,404,'NOT_FOUND','Episode record was not found.');
    }

    const finalText = text.present ? text.value : owned.review_text;
    const finalEmotionCount = hasOwn(req.body, 'emotionIds') ? req.body.emotionIds.length : Number(owned.emotion_count || 0);
    if (!hasText(finalText) && finalEmotionCount === 0) {
      await connection.rollback();
      return errorResponse(res, 400, 'INVALID_REQUEST', RECORD_CONTENT_REQUIRED);
    }

    const [result] = await connection.execute(
      `
        UPDATE episode_record
        SET
          ${updates.length > 0 ? `${updates.join(',\n          ')},` : ''}
          updated_at = CURRENT_TIMESTAMP
        WHERE episode_record_id = ?
          AND user_id = ?
          AND deleted_at IS NULL
      `,
      [...params, episodeRecordId, userId],
    );

    if (result.affectedRows === 0) {
      await connection.rollback();
      return errorResponse(res, 404, 'NOT_FOUND', 'Episode record was not found.');
    }

    if (hasOwn(req.body, 'emotionIds')) {
      await connection.execute(
        `DELETE ere FROM episode_record_emotion ere
         INNER JOIN episode_record er ON er.episode_record_id = ere.episode_record_id
         WHERE ere.episode_record_id = ? AND er.user_id = ? AND er.deleted_at IS NULL`,
        [episodeRecordId, userId],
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

    if (text.present) {
      reviewSentiment.scheduleAnalysis({ recordType: 'EPISODE', recordId: episodeRecordId, userId });
    }
    return res.status(200).json({
      success: true,
      episodeRecordId,
    });
  } catch (error) {
    if (connection) await connection.rollback();
    return databaseError(res,error,req);
  } finally {
    connection?.release();
  }
};


// ── Archive state (records tab) ──
// Same rules as GET /api/records/contents: any overall review, or completed_at set -> COMPLETED;
// other records only -> IN_PROGRESS; no records -> not in the archive list. completed_at
// (user_content_status) is the only stored part; it is set by PUT .../archive-status
// { completed: true } and by the first overall review, and cleared by { completed: false }, when
// the content has no record left, or when the last overall review goes and the completion came
// from an overall review (clearReviewCompletion, 2026-11-21).
const readArchiveState = async (db, userId, contentId) => {
  const [[row]] = await db.execute(
    `
      SELECT
        (SELECT COUNT(*) FROM overall_review WHERE user_id = ? AND content_id = ? AND deleted_at IS NULL) AS overallReviewCount,
        (SELECT COUNT(*) FROM scene_record WHERE user_id = ? AND content_id = ? AND deleted_at IS NULL) AS sceneRecordCount,
        (SELECT COUNT(*) FROM episode_record WHERE user_id = ? AND content_id = ? AND deleted_at IS NULL) AS episodeRecordCount,
        (SELECT completed_at FROM user_content_status WHERE user_id = ? AND content_id = ? AND deleted_at IS NULL LIMIT 1) AS completedAt
    `,
    [userId, contentId, userId, contentId, userId, contentId, userId, contentId],
  );
  const overallReviewCount = Number(row?.overallReviewCount || 0);
  const sceneRecordCount = Number(row?.sceneRecordCount || 0);
  const episodeRecordCount = Number(row?.episodeRecordCount || 0);
  const completedAt = row?.completedAt || null;
  const inArchive = overallReviewCount + sceneRecordCount + episodeRecordCount > 0;

  return {
    inArchive,
    archiveStatus: inArchive ? (overallReviewCount > 0 || completedAt ? 'COMPLETED' : 'IN_PROGRESS') : null,
    completedAt: inArchive ? completedAt : null,
    overallReviewCount,
    sceneRecordCount,
    episodeRecordCount,
  };
};

// Sets completed_at once (an earlier completion time is kept). A content without a status row
// gets one; watch_status is NOT NULL there, so that new row says WATCHED. An existing row keeps
// its watch status and favorite. last_recorded_at is left as it is (as in the favorite toggle).
const markArchiveCompleted = (db, userId, contentId) => db.execute(
  `
    INSERT INTO user_content_status (user_id, content_id, watch_status, completed_at)
    VALUES (?, ?, 'WATCHED', CURRENT_TIMESTAMP)
    ON DUPLICATE KEY UPDATE
      completed_at = COALESCE(completed_at, CURRENT_TIMESTAMP),
      last_recorded_at = last_recorded_at
  `,
  [userId, contentId],
);

const clearArchiveCompleted = (db, userId, contentId) => db.execute(
  `
    UPDATE user_content_status
    SET completed_at = NULL, last_recorded_at = last_recorded_at
    WHERE user_id = ? AND content_id = ? AND deleted_at IS NULL AND completed_at IS NOT NULL
  `,
  [userId, contentId],
);

// After the last overall review of a content is deleted: a completion that the first overall review
// set goes too, so the content is IN_PROGRESS again (2026-11-21). There is no stored source of the
// completion; it came from an overall review when completed_at lies within 5 seconds after the
// creation of one of the caller's overall reviews of that content (deleted ones included):
// markArchiveCompleted runs in the review's own transaction and keeps an earlier time. A completion
// marked earlier (swipe, PUT .../archive-status) is older than every review and stays.
// Watch status is not touched.
const REVIEW_COMPLETION_WINDOW_SECONDS = 5;
const clearReviewCompletion = (db, userId, contentId) => db.execute(
  `
    UPDATE user_content_status ucs
    SET ucs.completed_at = NULL, ucs.last_recorded_at = ucs.last_recorded_at
    WHERE ucs.user_id = ? AND ucs.content_id = ? AND ucs.deleted_at IS NULL AND ucs.completed_at IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM overall_review r
        WHERE r.user_id = ucs.user_id AND r.content_id = ucs.content_id AND r.deleted_at IS NULL
      )
      AND EXISTS (
        SELECT 1 FROM overall_review r
        WHERE r.user_id = ucs.user_id AND r.content_id = ucs.content_id
          AND ucs.completed_at BETWEEN r.created_at AND r.created_at + INTERVAL ${REVIEW_COMPLETION_WINDOW_SECONDS} SECOND
      )
  `,
  [userId, contentId],
);

// After a deletion: a content with no record left leaves the archive, and its completion goes too
// (recording it again starts IN_PROGRESS). With records left, a completion marked without an
// overall review stays (see clearReviewCompletion for one that came from an overall review).
const archiveStateAfterDelete = async (db, userId, contentId) => {
  const archive = await readArchiveState(db, userId, contentId);
  if (!archive.inArchive) await clearArchiveCompleted(db, userId, contentId);
  return archive;
};

// PUT /api/contents/{contentId}/archive-status { completed: true | false }
// true: completes the content without an overall review (completed_at). Only a content with at
//   least one record (it is in the records tab); otherwise 409 ARCHIVE_RECORD_REQUIRED.
// false: back to IN_PROGRESS. Not possible while an overall review exists (that alone makes it
//   COMPLETED): 409 OVERALL_REVIEW_EXISTS and nothing changes.
// Watch status (watch-status / user-state) is independent and never changed by this API.
const updateArchiveStatus = async (req, res) => {
  const userId = getCurrentUserId(req,res);
  if (userId === null) return;
  const contentId = toPositiveInteger(req.params.contentId);

  if (!validateContentId(res, contentId)) {
    return;
  }
  const completed = req.body?.completed;
  if (typeof completed !== 'boolean') {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'completed must be true or false.');
  }

  let connection;
  let archive;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    // Serializes with other completion changes of this content.
    const [[content]] = await connection.execute(
      'SELECT content_id FROM content WHERE content_id = ? AND deleted_at IS NULL FOR UPDATE',
      [contentId],
    );
    if (!content) {
      await connection.rollback();
      return errorResponse(res, 404, 'NOT_FOUND', 'Content was not found.');
    }

    const before = await readArchiveState(connection, userId, contentId);
    if (completed && !before.inArchive) {
      await connection.rollback();
      return errorResponse(res, 409, 'ARCHIVE_RECORD_REQUIRED', 'Only a content with at least one record can be completed.');
    }
    if (!completed && before.overallReviewCount > 0) {
      await connection.rollback();
      return errorResponse(res, 409, 'OVERALL_REVIEW_EXISTS', 'A content with an overall review stays completed. Delete its overall reviews to mark it in progress.');
    }

    if (completed) await markArchiveCompleted(connection, userId, contentId);
    else await clearArchiveCompleted(connection, userId, contentId);

    archive = await readArchiveState(connection, userId, contentId);
    await connection.commit();
  } catch (error) {
    if (connection) await connection.rollback();
    return databaseError(res,error,req);
  } finally {
    connection?.release();
  }

  return res.status(200).json({
    success: true,
    contentId,
    archive,
  });
};

// Runs after the DB commit. A failure never fails the request; it is logged for manual cleanup.
// Only our S3 keys are deleted (device URIs and external URLs are skipped), and only when no other
// active scene record still points at the same key.
const removeSceneImages = async (imageUrls) => {
  for (const key of new Set(imageUrls.filter(isSceneImageKey))) {
    try {
      const [[inUse]] = await pool.execute(
        'SELECT scene_record_id FROM scene_record WHERE image_url = ? AND deleted_at IS NULL LIMIT 1',
        [key],
      );
      if (inUse) continue;
      await deleteImage(key);
    } catch (error) {
      logWarning('scene_image_delete_failed', { imageKey: key, code: errorCode(error), reason: error?.name || null });
    }
  }
};

// Static table/column names only; nothing here comes from a request.
// Missing, foreign and already deleted records are all the same 404 (no ID probing).
const deleteOwnedRecord = ({ table, idColumn, idName, notFoundMessage, hasImage = false, afterDelete = null }) => async (req, res) => {
  const userId = getCurrentUserId(req,res);
  if (userId === null) return;
  const recordId = toPositiveInteger(req.params[idName]);

  if (!validateRecordId(res, idName, recordId)) {
    return;
  }

  let connection;
  let owned;
  let archive;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    [[owned]] = await connection.execute(
      `SELECT content_id AS contentId${hasImage ? ', image_url AS imageUrl' : ''}
         FROM ${table}
        WHERE ${idColumn} = ? AND user_id = ? AND deleted_at IS NULL
        FOR UPDATE`,
      [recordId, userId],
    );
    if (!owned) {
      await connection.rollback();
      return errorResponse(res, 404, 'NOT_FOUND', notFoundMessage);
    }

    await connection.execute(
      `
        UPDATE ${table}
        SET deleted_at = CURRENT_TIMESTAMP
        WHERE ${idColumn} = ?
          AND user_id = ?
          AND deleted_at IS NULL
      `,
      [recordId, userId],
    );

    if (afterDelete) await afterDelete(connection, userId, owned.contentId);
    archive = await archiveStateAfterDelete(connection, userId, owned.contentId);
    await connection.commit();
  } catch (error) {
    if (connection) await connection.rollback();
    return databaseError(res,error,req);
  } finally {
    connection?.release();
  }

  if (hasImage) await removeSceneImages([owned.imageUrl]);

  return res.status(200).json({
    success: true,
    [idName]: recordId,
    contentId: Number(owned.contentId),
    archive,
  });
};

const deleteSceneRecord = deleteOwnedRecord({
  table: 'scene_record', idColumn: 'scene_record_id', idName: 'sceneRecordId',
  notFoundMessage: 'Scene record was not found.', hasImage: true,
});
const deleteOverallReview = deleteOwnedRecord({
  table: 'overall_review', idColumn: 'overall_review_id', idName: 'overallReviewId',
  notFoundMessage: 'Overall review was not found.',
  // The last overall review gone: a completion it caused goes too (movies and dramas alike).
  afterDelete: clearReviewCompletion,
});
const deleteEpisodeRecord = deleteOwnedRecord({
  table: 'episode_record', idColumn: 'episode_record_id', idName: 'episodeRecordId',
  notFoundMessage: 'Episode record was not found.',
});

// All of the caller's records for one content, in one transaction. Watch status and favorite
// (user_content_status) are kept: they are not records. The archive completion (completed_at) is
// cleared, as the content leaves the archive.
const deleteContentRecords = async (req, res) => {
  const userId = getCurrentUserId(req,res);
  if (userId === null) return;
  const contentId = toPositiveInteger(req.params.contentId);

  if (!validateContentId(res, contentId)) {
    return;
  }

  let connection;
  let sceneImages;
  let deletedCounts;
  let archive;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    const lockOwned = (table, extra = '') => connection.execute(
      `SELECT ${table}_id AS id${extra} FROM ${table}
        WHERE user_id = ? AND content_id = ? AND deleted_at IS NULL
        FOR UPDATE`,
      [userId, contentId],
    );
    const [[overallRows], [sceneRows], [episodeRows]] = [
      await lockOwned('overall_review'),
      await lockOwned('scene_record', ', image_url AS imageUrl'),
      await lockOwned('episode_record'),
    ];

    if (overallRows.length + sceneRows.length + episodeRows.length === 0) {
      await connection.rollback();
      return errorResponse(res, 404, 'NOT_FOUND', 'No records were found for this content.');
    }

    for (const table of ['overall_review', 'scene_record', 'episode_record']) {
      await connection.execute(
        `
          UPDATE ${table}
          SET deleted_at = CURRENT_TIMESTAMP
          WHERE user_id = ?
            AND content_id = ?
            AND deleted_at IS NULL
        `,
        [userId, contentId],
      );
    }

    archive = await archiveStateAfterDelete(connection, userId, contentId);
    await connection.commit();

    sceneImages = sceneRows.map((row) => row.imageUrl);
    deletedCounts = {
      overallReviewCount: overallRows.length,
      sceneRecordCount: sceneRows.length,
      episodeRecordCount: episodeRows.length,
    };
  } catch (error) {
    if (connection) await connection.rollback();
    return databaseError(res,error,req);
  } finally {
    connection?.release();
  }

  await removeSceneImages(sceneImages);

  return res.status(200).json({
    success: true,
    contentId,
    deletedCounts,
    archive,
  });
};

// Static query definitions; no table/column name comes from a request.
const ownedRecord = ({table,id,param,fields,emotions=false,overallEmotions=false}) => async (req,res) => {
  const userId = getCurrentUserId(req,res);
  if (userId === null) return;
  const recordId = toPositiveInteger(req.params[param]);
  if (!validateRecordId(res,param,recordId)) return;
  try {
    const [[row]] = await pool.query(
      `SELECT r.${id} AS ${param}, r.content_id AS contentId,
              r.user_id AS userId, r.created_at AS createdAt, r.updated_at AS updatedAt,
              ${fields}${overallEmotions ? ", (SELECT GROUP_CONCAT(ore.emotion_id ORDER BY ore.emotion_id SEPARATOR ',') FROM overall_review_emotion ore WHERE ore.overall_review_id = r.overall_review_id) AS emotionIds" : ''}
       FROM ${table} r
       ${emotions ? 'LEFT JOIN episode_record_emotion ere ON ere.episode_record_id = r.episode_record_id' : ''}
       WHERE r.${id} = ? AND r.user_id = ? AND r.deleted_at IS NULL
       ${emotions ? 'GROUP BY r.episode_record_id' : ''}`,
      [recordId,userId],
    );
    if (!row) return errorResponse(res,404,'NOT_FOUND','Record was not found.');
    if (emotions) row.emotionIds = row.emotionIds ? row.emotionIds.split(',').map(Number) : [];
    if (overallEmotions) row.emotionIds = row.emotionIds ? row.emotionIds.split(',').map(Number) : [];
    return res.json({success:true,record:row});
  } catch (error) {
    return databaseError(res,error,req);
  }
};
const getSceneRecord = ownedRecord({table:'scene_record',id:'scene_record_id',param:'sceneRecordId',
  fields:'r.episode_number AS episodeNumber, r.scene_title AS sceneTitle, r.scene_time AS sceneTime, r.scene_end_time AS sceneEndTime, r.image_url AS imageUrl, r.one_line_review AS oneLineReview, r.display_order AS displayOrder'});
const getOverallReview = ownedRecord({table:'overall_review',id:'overall_review_id',param:'overallReviewId',overallEmotions:true,fields:'r.review_text AS reviewText'});
const getEpisodeRecord = ownedRecord({table:'episode_record',id:'episode_record_id',param:'episodeRecordId',emotions:true,
  fields:"r.episode_number AS episodeNumber, COALESCE(r.review_text, '') AS reviewText, GROUP_CONCAT(DISTINCT ere.emotion_id ORDER BY ere.emotion_id) AS emotionIds"});

module.exports = {
  getSceneRecord,
  getOverallReview,
  getEpisodeRecord,
  createEpisodeRecord,
  createOverallReview,
  createSceneRecord,
  deleteContentRecords,
  deleteEpisodeRecord,
  deleteOverallReview,
  deleteSceneRecord,
  getContentRecords,
  getUserContentState,
  getEpisodeRecords,
  getEmotions,
  getOverallReviews,
  getRecordContents,
  getSceneRecords,
  updateArchiveStatus,
  updateWatchStatus,
  updateUserContentState,
  updateEpisodeRecord,
  updateOverallReview,
  updateSceneRecord,
};
