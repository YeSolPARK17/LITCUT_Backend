const {
  getContentDetailsFromTmdb,
  getContentPageDetailFromTmdb,
  getContentsFromTmdb,
  getVideosFromTmdb,
} = require('../services/tmdbClient');
const homeService = require('../services/homeService');
const exploreService = require('../services/exploreService');
const pool = require('../config/db');
const errorResponse = require('../utils/errorResponse');
const { getCurrentUserId } = require('../utils/currentUser');

const allowedContentTypes = ['MOVIE', 'DRAMA'];
const allowedSorts = ['latest', 'title', 'releaseYear', 'popularity', 'rating'];
const SEARCH_DEFAULT_SIZE = 20;
const SEARCH_MAX_SIZE = 50;
const AUTOCOMPLETE_DEFAULT_SIZE = 10;
const AUTOCOMPLETE_MAX_SIZE = 20;

let contentSchemaCache = null;

const toApiContent = (row) => ({
  contentId: row.content_id,
  tmdbId: row.tmdb_id,
  title: row.title,
  contentType: row.content_type,
  releaseDate: row.release_date || null,
  releaseYear: row.release_year,
  genre: row.genres || row.genre || null,
  genres: row.genres || row.genre || null,
  overview: row.overview || '',
  posterUrl: row.poster_url,
  popularity: row.popularity ?? null,
  voteAverage: row.vote_average ?? null,
});

const toAutocompleteContent = (row) => ({
  contentId: row.content_id,
  title: row.title,
  contentType: row.content_type,
  releaseYear: row.release_year,
  posterUrl: row.poster_url,
});

const toPositiveInteger = (value, fallback) => {
  if (value === undefined) {
    return fallback;
  }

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

const getContentSchema = async () => {
  if (contentSchemaCache) {
    return contentSchemaCache;
  }

  const [columnRows] = await pool.query(
    `
      SELECT table_name, column_name
      FROM information_schema.columns
      WHERE table_schema = DATABASE()
        AND table_name IN (
          'content',
          'genre',
          'content_genre',
          'ott_provider',
          'content_ott',
          'watch_provider',
          'platform',
          'content_watch_provider',
          'content_platform'
        )
    `,
  );

  const columnsByTable = columnRows.reduce((acc, row) => {
    const tableName = String(row.table_name).toLowerCase();
    const columnName = String(row.column_name).toLowerCase();

    if (!acc[tableName]) {
      acc[tableName] = new Set();
    }

    acc[tableName].add(columnName);
    return acc;
  }, {});

  const hasColumn = (table, column) => Boolean(columnsByTable[table]?.has(column));
  const hasTable = (table) => Boolean(columnsByTable[table]);

  contentSchemaCache = {
    hasColumn,
    hasTable,
    contentColumns: columnsByTable.content || new Set(),
  };

  return contentSchemaCache;
};

const columnOrNull = (schema, column, alias = column) => (
  schema.hasColumn('content', column) ? `c.${column} AS ${alias}` : `NULL AS ${alias}`
);

const genreColumnOrNull = (schema) => {
  if (schema.hasColumn('content', 'genres')) {
    return 'c.genres AS genres';
  }

  if (schema.hasColumn('content', 'genre')) {
    return 'c.genre AS genres';
  }

  if (schema.hasTable('content_genre') && schema.hasTable('genre')) {
    const genreNameColumn = schema.hasColumn('genre', 'genre_name') ? 'genre_name' : 'name';

    return `
      (
        SELECT GROUP_CONCAT(g.${genreNameColumn} ORDER BY g.${genreNameColumn} SEPARATOR ', ')
        FROM content_genre cg
        INNER JOIN genre g ON g.genre_id = cg.genre_id
        WHERE cg.content_id = c.content_id
      ) AS genres
    `;
  }

  return 'NULL AS genres';
};

const getOrderBy = (sort, schema) => {
  if (sort === 'title') {
    return 'c.title ASC, c.release_year DESC, c.content_id DESC';
  }

  if (sort === 'popularity' && schema.hasColumn('content', 'popularity')) {
    return 'c.popularity DESC, c.release_year DESC, c.content_id DESC';
  }

  if (sort === 'rating' && schema.hasColumn('content', 'vote_average')) {
    return 'c.vote_average DESC, c.release_year DESC, c.content_id DESC';
  }

  return 'c.release_year IS NULL ASC, c.release_year DESC, c.created_at DESC, c.content_id DESC';
};

const addGenreFilter = ({ schema, where, params, genre }) => {
  if (!genre) {
    return;
  }

  if (schema.hasColumn('content', 'genre')) {
    where.push('c.genre LIKE ?');
    params.push(`%${genre}%`);
    return;
  }

  if (schema.hasColumn('content', 'genres')) {
    where.push('c.genres LIKE ?');
    params.push(`%${genre}%`);
    return;
  }

  if (schema.hasTable('content_genre') && schema.hasTable('genre')) {
    const genreNameColumn = schema.hasColumn('genre', 'genre_name') ? 'genre_name' : 'name';
    where.push(`
      EXISTS (
        SELECT 1
        FROM content_genre cg
        INNER JOIN genre g ON g.genre_id = cg.genre_id
        WHERE cg.content_id = c.content_id
          AND g.${genreNameColumn} = ?
      )
    `);
    params.push(genre);
  }
};

const addPlatformFilter = ({ schema, where, params, platform }) => {
  if (!platform) {
    return;
  }

  for (const column of ['platform', 'platforms', 'watch_provider', 'watch_providers']) {
    if (schema.hasColumn('content', column)) {
      where.push(`c.${column} LIKE ?`);
      params.push(`%${platform}%`);
      return;
    }
  }

  if (schema.hasTable('content_watch_provider') && schema.hasTable('watch_provider')) {
    const providerNameColumn = schema.hasColumn('watch_provider', 'provider_name') ? 'provider_name' : 'name';
    where.push(`
      EXISTS (
        SELECT 1
        FROM content_watch_provider cwp
        INNER JOIN watch_provider wp ON wp.provider_id = cwp.provider_id
        WHERE cwp.content_id = c.content_id
          AND wp.${providerNameColumn} = ?
      )
    `);
    params.push(platform);
    return;
  }

  if (schema.hasTable('content_platform') && schema.hasTable('platform')) {
    const platformNameColumn = schema.hasColumn('platform', 'platform_name') ? 'platform_name' : 'name';
    where.push(`
      EXISTS (
        SELECT 1
        FROM content_platform cp
        INNER JOIN platform p ON p.platform_id = cp.platform_id
        WHERE cp.content_id = c.content_id
          AND p.${platformNameColumn} = ?
      )
    `);
    params.push(platform);
    return;
  }

  // Canonical base schema uses content_ott / ott_provider.
  if (schema.hasTable('content_ott') && schema.hasTable('ott_provider')) {
    where.push(`
      EXISTS (
        SELECT 1
        FROM content_ott co
        INNER JOIN ott_provider op ON op.ott_id = co.ott_id
        WHERE co.content_id = c.content_id
          AND op.ott_name = ?
      )
    `);
    params.push(platform);
  }
};

const findContentsFromDb = async ({
  keyword,
  contentType,
  releaseYear,
  genre,
  platform,
  page,
  size,
  sort,
}) => {
  const schema = await getContentSchema();
  const where = ['c.deleted_at IS NULL'];
  const params = [];

  if (keyword) {
    where.push('c.title LIKE ?');
    params.push(`%${keyword}%`);
  }

  if (contentType) {
    where.push('c.content_type = ?');
    params.push(contentType);
  }

  if (releaseYear) {
    where.push('c.release_year = ?');
    params.push(releaseYear);
  }

  addGenreFilter({ schema, where, params, genre });
  addPlatformFilter({ schema, where, params, platform });

  const offset = page * size;
  const sql = `
    SELECT
      c.content_id,
      c.tmdb_id,
      c.title,
      c.content_type,
      ${columnOrNull(schema, 'release_date', 'release_date')},
      c.release_year,
      ${genreColumnOrNull(schema)},
      c.overview,
      c.poster_url,
      ${columnOrNull(schema, 'popularity', 'popularity')},
      ${columnOrNull(schema, 'vote_average', 'vote_average')}
    FROM content c
    WHERE ${where.join(' AND ')}
    ORDER BY ${getOrderBy(sort, schema)}
    LIMIT ? OFFSET ?
  `;

  const countSql = `
    SELECT COUNT(*) AS totalElements
    FROM content c
    WHERE ${where.join(' AND ')}
  `;

  const [rows] = await pool.query(sql, [...params, size, offset]);
  const [countRows] = await pool.query(countSql, params);
  const totalElements = Number(countRows[0].totalElements);

  return {
    contents: rows.map(toApiContent),
    page,
    size,
    totalElements,
    totalPages: Math.ceil(totalElements / size),
    hasNext: offset + rows.length < totalElements,
    sort,
    filters: {
      query: keyword || null,
      contentType: contentType || null,
      releaseYear: releaseYear || null,
      genre: genre || null,
      platform: platform || null,
    },
    source: 'DB',
  };
};

const findAutocompleteContentsFromDb = async ({ keyword, contentType, size }) => {
  const where = ['deleted_at IS NULL', 'title LIKE ?'];
  const params = [`%${keyword}%`];

  if (contentType) {
    where.push('content_type = ?');
    params.push(contentType);
  }

  const [rows] = await pool.query(
    `
      SELECT
        content_id,
        title,
        content_type,
        release_year,
        poster_url
      FROM content
      WHERE ${where.join(' AND ')}
      ORDER BY
        CASE WHEN title LIKE ? THEN 0 ELSE 1 END,
        title ASC,
        release_year DESC,
        content_id DESC
      LIMIT ?
    `,
    [...params, `${keyword}%`, size],
  );

  return rows.map(toAutocompleteContent);
};

const saveTmdbContentsToDb = async (contents) => {
  if (contents.length === 0) {
    return;
  }

  const sql = `
    INSERT INTO content (
      tmdb_id,
      title,
      content_type,
      release_year,
      release_date,
      overview,
      poster_url,
      popularity,
      vote_average
    )
    VALUES ?
    ON DUPLICATE KEY UPDATE
      title = VALUES(title),
      release_year = VALUES(release_year),
      release_date = VALUES(release_date),
      overview = VALUES(overview),
      poster_url = VALUES(poster_url),
      popularity = VALUES(popularity),
      vote_average = VALUES(vote_average),
      updated_at = CURRENT_TIMESTAMP
  `;

  const values = contents.map((content) => [
    content.contentId,
    content.title,
    content.contentType,
    content.releaseYear || null,
    content.releaseDate || null,
    content.overview || null,
    content.posterUrl || null,
    content.popularity ?? null,
    content.voteAverage ?? null,
  ]);

  await pool.query(sql, [values]);
};

const resolveContentIdentity = async ({ contentId, contentType }) => {
  const sql = `
    SELECT
      content_id,
      tmdb_id
    FROM content
    WHERE deleted_at IS NULL
      AND content_type = ?
      AND (content_id = ? OR tmdb_id = ?)
    ORDER BY
      CASE WHEN content_id = ? THEN 0 ELSE 1 END
    LIMIT 1
  `;

  const [rows] = await pool.query(sql, [contentType, contentId, contentId, contentId]);
  const row = rows[0];

  if (!row) {
    return {
      dbContentId: null,
      tmdbContentId: contentId,
    };
  }

  return {
    dbContentId: row.content_id,
    tmdbContentId: row.tmdb_id,
  };
};

const findContentIdByTmdbId = async ({ tmdbId, contentType }) => {
  const [rows] = await pool.query(
    `
      SELECT content_id
      FROM content
      WHERE deleted_at IS NULL
        AND content_type = ?
        AND tmdb_id = ?
      LIMIT 1
    `,
    [contentType, tmdbId],
  );

  return rows[0]?.content_id || null;
};

const ensureDbContent = async ({ detailContent, contentType, fallbackDbContentId }) => {
  const tmdbId = detailContent.contentId;

  if (fallbackDbContentId) {
    return {
      dbContentId: fallbackDbContentId,
      tmdbId,
    };
  }

  await saveTmdbContentsToDb([detailContent]);

  return {
    dbContentId: await findContentIdByTmdbId({ tmdbId, contentType }),
    tmdbId,
  };
};

const findMyContentRecord = async ({
  userId,
  dbContentId,
}) => {
  if (!userId || !dbContentId) {
    return null;
  }

  const overallReviewSql = `
    SELECT
      overall_review_id,
      review_text,
      updated_at,
      (SELECT GROUP_CONCAT(ore.emotion_id ORDER BY ore.emotion_id SEPARATOR ',')
         FROM overall_review_emotion ore
        WHERE ore.overall_review_id = overall_review.overall_review_id) AS emotion_ids
    FROM overall_review
    WHERE user_id = ?
      AND content_id = ?
      AND deleted_at IS NULL
    ORDER BY updated_at DESC, overall_review_id DESC
    LIMIT 1
  `;

  const sceneRecordSql = `
    SELECT
      scene_record_id,
      episode_number,
      scene_title,
      scene_time,
      scene_end_time,
      image_url,
      one_line_review,
      updated_at
    FROM scene_record
    WHERE user_id = ?
      AND content_id = ?
      AND deleted_at IS NULL
    ORDER BY updated_at DESC, scene_record_id DESC
    LIMIT 1
  `;

  const episodeRecordSql = `
    SELECT
      episode_record_id,
      episode_number,
      review_text,
      updated_at
    FROM episode_record
    WHERE user_id = ?
      AND content_id = ?
      AND deleted_at IS NULL
      AND review_text IS NOT NULL
    ORDER BY updated_at DESC, episode_record_id DESC
    LIMIT 1
  `;

  try {
    const [[overallReviewRows], [sceneRecordRows], [episodeRecordRows]] = await Promise.all([
      pool.query(overallReviewSql, [userId, dbContentId]),
      pool.query(sceneRecordSql, [userId, dbContentId]),
      pool.query(episodeRecordSql, [userId, dbContentId]),
    ]);

    const overallReview = overallReviewRows[0] || null;
    const sceneRecord = sceneRecordRows[0] || null;
    const episodeRecord = episodeRecordRows[0] || null;

    if (!overallReview && !sceneRecord && !episodeRecord) {
      return null;
    }

    return {
      overallReview: overallReview ? {
        overallReviewId: overallReview.overall_review_id,
        reviewText: overallReview.review_text,
        updatedAt: overallReview.updated_at,
        emotionIds: overallReview.emotion_ids ? overallReview.emotion_ids.split(',').map(Number) : [],
      } : null,
      bestScene: sceneRecord ? {
        sceneRecordId: sceneRecord.scene_record_id,
        episodeNumber: sceneRecord.episode_number,
        sceneTitle: sceneRecord.scene_title,
        sceneTime: sceneRecord.scene_time,
        sceneEndTime: sceneRecord.scene_end_time ?? null,
        imageUrl: sceneRecord.image_url,
        oneLineReview: sceneRecord.one_line_review,
        updatedAt: sceneRecord.updated_at,
      } : null,
      latestEpisodeReview: episodeRecord ? {
        episodeRecordId: episodeRecord.episode_record_id,
        episodeNumber: episodeRecord.episode_number,
        reviewText: episodeRecord.review_text,
        updatedAt: episodeRecord.updated_at,
      } : null,
    };
  } catch (error) {
    if (['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'].includes(error.code)) {
      return null;
    }

    throw error;
  }
};

const findUserContentState = async ({ userId, dbContentId }) => {
  if (!userId || !dbContentId) return null;
  const [[row]] = await pool.query(
    `SELECT watch_status AS watchStatus, is_favorite AS isFavorite
       FROM user_content_status
      WHERE user_id = ? AND content_id = ? AND deleted_at IS NULL
      ORDER BY user_content_id DESC LIMIT 1`,
    [userId, dbContentId],
  );
  return row ? { watchStatus: row.watchStatus, isFavorite: Boolean(row.isFavorite) } : null;
};

const createContent = async (req, res) => {
  const {
    tmdbId, title, contentType,
    releaseYear, releaseDate, overview, posterUrl,
    genres, popularity, voteAverage,
  } = req.body;

  if (!tmdbId || !title || !contentType) {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'tmdbId, title, contentType are required.');
  }

  if (!allowedContentTypes.includes(contentType)) {
    return errorResponse(res, 400, 'INVALID_FILTER', 'contentType must be MOVIE or DRAMA.');
  }

  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const [result] = await connection.execute(
      `
        INSERT INTO content (
          tmdb_id, title, content_type,
          release_year, release_date, overview, poster_url,
          popularity, vote_average
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      [
        tmdbId, title, contentType,
        releaseYear || null, releaseDate || null, overview || null, posterUrl || null,
        popularity ?? null, voteAverage ?? null,
      ],
    );

    const contentId = result.insertId;

    if (Array.isArray(genres) && genres.length > 0) {
      const genreNames = genres.filter((g) => typeof g === 'string' && g.trim()).map((g) => g.trim());

      if (genreNames.length > 0) {
        await connection.query(
          'INSERT IGNORE INTO genre (genre_name) VALUES ?',
          [genreNames.map((g) => [g])],
        );

        const [genreRows] = await connection.query(
          'SELECT genre_id FROM genre WHERE genre_name IN (?)',
          [genreNames],
        );

        if (genreRows.length > 0) {
          await connection.query(
            'INSERT IGNORE INTO content_genre (content_id, genre_id) VALUES ?',
            [genreRows.map((g) => [contentId, g.genre_id])],
          );
        }
      }
    }

    await connection.commit();

    return res.status(201).json({
      success: true,
      contentId,
    });
  } catch (error) {
    await connection.rollback();
    return errorResponse(res, 500, 'DATABASE_ERROR', 'The request could not be completed.');
  } finally {
    connection.release();
  }
};

const getContents = async (req, res) => {
  const keyword = req.query.keyword ?? req.query.query ?? '';
  const {
    contentType,
    genre,
    platform,
  } = req.query;
  const sort = req.query.sort ?? 'latest';
  const page = toNonNegativeInteger(req.query.page, 0);
  const size = toPositiveInteger(req.query.size, SEARCH_DEFAULT_SIZE);
  const releaseYearRaw = req.query.releaseYear;
  const releaseYear = releaseYearRaw === undefined ? null : Number(releaseYearRaw);

  if (page === null) {
    return errorResponse(res, 400, 'INVALID_PAGE', 'page must be an integer greater than or equal to 0.');
  }

  if (size === null || size > SEARCH_MAX_SIZE) {
    return errorResponse(res, 400, 'INVALID_SIZE', `size must be an integer between 1 and ${SEARCH_MAX_SIZE}.`);
  }

  if (contentType && !allowedContentTypes.includes(contentType)) {
    return errorResponse(res, 400, 'INVALID_FILTER', 'contentType must be MOVIE or DRAMA.');
  }

  if (releaseYearRaw !== undefined && (!Number.isInteger(releaseYear) || releaseYear < 1900 || releaseYear > 2155)) {
    return errorResponse(res, 400, 'INVALID_FILTER', 'releaseYear must be an integer between 1900 and 2155.');
  }

  if (!allowedSorts.includes(sort)) {
    return errorResponse(res, 400, 'INVALID_SORT', 'sort must be latest, title, releaseYear, popularity, or rating.');
  }

  try {
    const dbResult = await findContentsFromDb({
      keyword,
      contentType,
      releaseYear,
      genre,
      platform,
      page,
      size,
      sort,
    });

    if (dbResult.contents.length > 0) {
      return res.status(200).json(dbResult);
    }

    const tmdbResult = await getContentsFromTmdb({
      query: keyword,
      contentType,
      page,
      size,
    });

    await saveTmdbContentsToDb(tmdbResult.contents);

    const refreshedDbResult = await findContentsFromDb({
      keyword,
      contentType,
      releaseYear,
      genre,
      platform,
      page,
      size,
      sort,
    });

    return res.status(200).json({
      ...refreshedDbResult,
      source: 'TMDB_SAVED_TO_DB',
      upstream: {
        totalElements: tmdbResult.totalElements,
        totalPages: tmdbResult.totalPages,
      },
    });
  } catch (error) {
    return errorResponse(res, 500, 'CONTENT_LOOKUP_ERROR', 'The request could not be completed.');
  }
};

const getContentAutocomplete = async (req, res) => {
  const keyword = String(req.query.query ?? req.query.keyword ?? '').trim();
  const { contentType } = req.query;
  const size = toPositiveInteger(req.query.size, AUTOCOMPLETE_DEFAULT_SIZE);

  if (!keyword) {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'query is required.');
  }

  if (size === null || size > AUTOCOMPLETE_MAX_SIZE) {
    return errorResponse(res, 400, 'INVALID_SIZE', `size must be an integer between 1 and ${AUTOCOMPLETE_MAX_SIZE}.`);
  }

  if (contentType && !allowedContentTypes.includes(contentType)) {
    return errorResponse(res, 400, 'INVALID_FILTER', 'contentType must be MOVIE or DRAMA.');
  }

  try {
    return res.status(200).json({
      success: true,
      query: keyword,
      suggestions: await findAutocompleteContentsFromDb({
        keyword,
        contentType,
        size,
      }),
    });
  } catch (error) {
    return errorResponse(res, 500, 'CONTENT_AUTOCOMPLETE_ERROR', 'The request could not be completed.');
  }
};

const getHomeView = async (req, res) => {
  const userId = getCurrentUserId(req,res);
  if (userId === null) return;

  try {
    return res.status(200).json({
      success: true,
      // layout=rows adds the five home rows; any other value keeps the existing response.
      data: await homeService.getHomeView({ userId, layout: req.query.layout === 'rows' ? 'rows' : null }),
    });
  } catch (error) {
    return errorResponse(res, 500, 'HOME_LOOKUP_ERROR', 'The request could not be completed.');
  }
};

// Explore tab ("나를 위한 추천"): five sections per user.
const getExploreView = async (req, res) => {
  const userId = getCurrentUserId(req,res);
  if (userId === null) return;

  try {
    return res.status(200).json({
      success: true,
      data: await exploreService.getExploreView({ userId }),
    });
  } catch (error) {
    return errorResponse(res, 500, 'EXPLORE_LOOKUP_ERROR', 'The request could not be completed.');
  }
};

const getContentDetails = async (req, res) => {
  const { contentType } = req.params;
  const contentId = Number(req.params.contentId);

  if (!allowedContentTypes.includes(contentType)) {
    return errorResponse(res, 400, 'INVALID_FILTER', 'contentType must be MOVIE or DRAMA.');
  }

  if (!Number.isInteger(contentId) || contentId < 1) {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'contentId must be an integer greater than or equal to 1.');
  }

  try {
    const result = await getContentDetailsFromTmdb({
      contentId,
      contentType,
    });

    return res.status(200).json(result);
  } catch (error) {
    return errorResponse(res, 502, 'UPSTREAM_API_ERROR', 'The request could not be completed.');
  }
};

// Same as getContentPageDetailFromTmdb's default videoLimit.
const DETAIL_VIDEO_LIMIT = 8;

// Official TMDB YouTube videos only; nothing is substituted when there are none.
const toVideosSource = (videos) => (videos.length ? 'TMDB' : 'NONE');

// similarContents come straight from TMDB, so their contentId is a TMDB ID. Each item also
// carries tmdbId and a detailPath on the TMDB-ID route, which never guesses the ID kind.
const toSimilarContent = (item) => ({
  ...item,
  tmdbId: item.contentId,
  detailPath: `/api/contents/tmdb/${item.contentType}/${item.contentId}/detail`,
});

// Shared by both detail routes; only how the path ID is interpreted differs (resolveIdentity).
const respondContentPageDetail = async ({ res, contentType, resolveIdentity }) => {
  try {
    const contentIdentity = await resolveIdentity();

    const detailResult = await getContentPageDetailFromTmdb({
      contentId: contentIdentity.tmdbContentId,
      contentType,
    });

    const ensuredContent = await ensureDbContent({
      detailContent: detailResult.content,
      contentType,
      fallbackDbContentId: contentIdentity.dbContentId,
    });

    const videos = (detailResult.videos || []).slice(0, DETAIL_VIDEO_LIMIT);

    return res.status(200).json({
      ...detailResult,
      videos,
      videosSource: toVideosSource(videos),
      similarContents: (detailResult.similarContents || []).map(toSimilarContent),
      content: {
        ...detailResult.content,
        contentId: ensuredContent.dbContentId,
        tmdbId: ensuredContent.tmdbId,
      },
      // Compatibility placeholders contain no private data. Personal data is /me.
      myRecord: null,
      userState: null,
    });
  } catch (error) {
    if (error.code?.startsWith('ER_')) {
      return errorResponse(res, 500, 'CONTENT_DETAIL_LOOKUP_ERROR', 'The request could not be completed.');
    }

    return errorResponse(res, 502, 'UPSTREAM_API_ERROR', 'The request could not be completed.');
  }
};

// contentId is the internal ID first, then a TMDB ID (legacy). Prefer the TMDB-ID route below
// whenever the caller holds a TMDB ID, because a TMDB ID can equal another title's internal ID.
const getContentPageDetail = async (req, res) => {
  const { contentType } = req.params;
  const contentId = Number(req.params.contentId);

  if (!allowedContentTypes.includes(contentType)) {
    return errorResponse(res, 400, 'INVALID_FILTER', 'contentType must be MOVIE or DRAMA.');
  }

  if (!Number.isInteger(contentId) || contentId < 1) {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'contentId must be an integer greater than or equal to 1.');
  }

  return respondContentPageDetail({
    res,
    contentType,
    resolveIdentity: () => resolveContentIdentity({ contentId, contentType }),
  });
};

// GET /api/contents/tmdb/:contentType/:tmdbId/detail: the path ID is always a TMDB ID.
const getTmdbContentPageDetail = async (req, res) => {
  const { contentType } = req.params;
  const tmdbId = Number(req.params.tmdbId);

  if (!allowedContentTypes.includes(contentType)) {
    return errorResponse(res, 400, 'INVALID_FILTER', 'contentType must be MOVIE or DRAMA.');
  }

  if (!/^[1-9][0-9]*$/.test(String(req.params.tmdbId)) || !Number.isSafeInteger(tmdbId)) {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'tmdbId must be an integer greater than or equal to 1.');
  }

  return respondContentPageDetail({
    res,
    contentType,
    resolveIdentity: async () => ({
      dbContentId: await findContentIdByTmdbId({ tmdbId, contentType }),
      tmdbContentId: tmdbId,
    }),
  });
};

const getPersonalContentDetail = async (req,res) => {
  const userId = getCurrentUserId(req,res);
  if (userId === null) return;
  const { contentType } = req.params;
  const contentId = Number(req.params.contentId);
  if (!allowedContentTypes.includes(contentType)) return errorResponse(res,400,'INVALID_FILTER','contentType must be MOVIE or DRAMA.');
  if (!Number.isSafeInteger(contentId) || contentId < 1) return errorResponse(res,400,'INVALID_REQUEST','contentId must be a positive integer.');
  try {
    const identity = await resolveContentIdentity({contentId,contentType});
    if (!identity.dbContentId) return errorResponse(res,404,'NOT_FOUND','Content was not found.');
    const [myRecord,userState] = await Promise.all([
      findMyContentRecord({userId,dbContentId:identity.dbContentId}),
      findUserContentState({userId,dbContentId:identity.dbContentId}),
    ]);
    return res.json({success:true,contentId:identity.dbContentId,myRecord,userState});
  } catch {
    return errorResponse(res,500,'CONTENT_DETAIL_LOOKUP_ERROR','The request could not be completed.');
  }
};

const VIDEO_DEFAULT_RESULTS = 3;
const VIDEO_MAX_RESULTS = 10;

const parseVideoId = (value) => {
  if (value === undefined || value === '') return undefined;
  const parsed = Number(value);
  return /^\d+$/.test(String(value)) && Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
};

const findContentForVideos = async ({ contentId, tmdbId, contentType }) => {
  const where = ['deleted_at IS NULL'];
  const params = [];
  if (contentId) {
    where.push('content_id = ?');
    params.push(contentId);
  } else {
    where.push('tmdb_id = ?');
    params.push(tmdbId);
  }
  if (contentType) {
    where.push('content_type = ?');
    params.push(contentType);
  }
  const [rows] = await pool.query(
    `SELECT content_id, tmdb_id, content_type, title FROM content WHERE ${where.join(' AND ')} LIMIT 1`,
    params,
  );
  return rows[0] || null;
};

// contentId is the internal content.content_id. tmdbId + contentType is the legacy TMDB form.
const getVideos = async (req, res) => {
  const query = typeof req.query.query === 'string' ? req.query.query.trim() : '';
  const { contentType } = req.query;
  const contentId = parseVideoId(req.query.contentId);
  const tmdbId = parseVideoId(req.query.tmdbId);
  const maxResults = Number(req.query.maxResults ?? VIDEO_DEFAULT_RESULTS);

  if (contentId === null || tmdbId === null) {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'contentId and tmdbId must be positive integers.');
  }
  if (contentId && tmdbId) {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'Send either contentId or tmdbId, not both.');
  }
  if (!contentId && !tmdbId && !query) {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'contentId, tmdbId with contentType, or query is required.');
  }
  if (contentType !== undefined && !allowedContentTypes.includes(contentType)) {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'contentType must be MOVIE or DRAMA.');
  }
  if (tmdbId && !contentType) {
    return errorResponse(res, 400, 'INVALID_REQUEST', 'contentType is required with tmdbId.');
  }
  if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > VIDEO_MAX_RESULTS) {
    return errorResponse(res, 400, 'INVALID_REQUEST', `maxResults must be an integer between 1 and ${VIDEO_MAX_RESULTS}.`);
  }

  // Query-only requests used to search YouTube. Only official TMDB videos are served now.
  if (!contentId && !tmdbId) {
    return res.status(200).json({ success: true, contentId: null, tmdbId: null, contentType: null, videos: [], source: 'NONE' });
  }

  let row;
  try {
    row = await findContentForVideos({ contentId, tmdbId, contentType });
  } catch {
    return errorResponse(res, 500, 'DATABASE_ERROR', 'The request could not be completed.');
  }
  if (contentId && !row) {
    return errorResponse(res, 404, 'NOT_FOUND', 'Content was not found.');
  }

  const target = {
    contentId: row ? String(row.content_id) : null,
    tmdbId: row?.tmdb_id ?? tmdbId ?? null,
    contentType: row?.content_type || contentType,
  };

  try {
    const videos = target.tmdbId
      ? (await getVideosFromTmdb({ contentId: target.tmdbId, contentType: target.contentType, maxResults })).videos
      : [];

    return res.status(200).json({
      success: true,
      contentId: target.contentId,
      tmdbId: target.tmdbId === null ? null : String(target.tmdbId),
      contentType: target.contentType,
      videos,
      source: toVideosSource(videos),
    });
  } catch {
    return errorResponse(res, 502, 'UPSTREAM_API_ERROR', 'The request could not be completed.');
  }
};

module.exports = {
  getPersonalContentDetail,
  createContent,
  getContentAutocomplete,
  getContentDetails,
  getContentPageDetail,
  getContents,
  getTmdbContentPageDetail,
  getExploreView,
  getHomeView,
  getVideos,
};
