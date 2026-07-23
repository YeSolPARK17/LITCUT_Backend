const express = require('express');
const swaggerJsdoc = require('swagger-jsdoc');
const swaggerUi = require('swagger-ui-express');
const pool = require('./db');

const app = express();
app.use(express.json());

const swaggerSpec = swaggerJsdoc({
  definition: {
    openapi: '3.0.0',
    info: {
      title: 'Binge API',
      version: '1.0.0',
    },
    servers: [
      {
        url: 'http://127.0.0.1:3000',
      },
    ],
    paths: {
      '/api/db-test': {
        get: {
          summary: 'DB connection test',
          responses: {
            200: { description: 'DB connection successful' },
            500: { description: 'DB connection failed' },
          },
        },
      },
      '/api/contents': {
        get: {
          summary: 'Get content list from DB',
          parameters: [
            {
              name: 'limit',
              in: 'query',
              schema: { type: 'integer', example: 20 },
            },
            {
              name: 'offset',
              in: 'query',
              schema: { type: 'integer', example: 0 },
            },
          ],
          responses: {
            200: { description: 'Content list' },
            500: { description: 'Failed to load contents' },
          },
        },
        post: {
          summary: 'Create content',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['tmdbId', 'title', 'contentType'],
                  properties: {
                    tmdbId: { type: 'integer', example: 100001 },
                    title: { type: 'string', example: 'Test Movie' },
                    contentType: {
                      type: 'string',
                      enum: ['MOVIE', 'DRAMA'],
                      example: 'MOVIE',
                    },
                    releaseYear: { type: 'integer', example: 2026 },
                    overview: { type: 'string', example: 'Test overview' },
                    posterUrl: {
                      type: 'string',
                      example: 'https://example.com/poster.jpg',
                    },
                  },
                },
              },
            },
          },
          responses: {
            201: { description: 'Content created' },
            400: { description: 'Invalid request' },
            500: { description: 'Failed to create content' },
          },
        },
      },
      '/api/contents/{contentId}/scene-records': {
        get: {
          summary: 'Get scene records for content',
          parameters: [
            { name: 'contentId', in: 'path', required: true, schema: { type: 'integer' } },
            { name: 'userId', in: 'query', schema: { type: 'integer' } },
          ],
          responses: {
            200: { description: 'Scene record list' },
            500: { description: 'Failed to load scene records' },
          },
        },
        post: {
          summary: 'Create scene record',
          responses: {
            201: { description: 'Scene record created' },
            400: { description: 'Invalid request' },
          },
        },
      },
      '/api/contents/{contentId}/overall-reviews': {
        get: {
          summary: 'Get overall reviews for content',
          parameters: [
            { name: 'contentId', in: 'path', required: true, schema: { type: 'integer' } },
            { name: 'userId', in: 'query', schema: { type: 'integer' } },
          ],
          responses: {
            200: { description: 'Overall review list' },
            500: { description: 'Failed to load overall reviews' },
          },
        },
        post: {
          summary: 'Create overall review',
          responses: {
            201: { description: 'Overall review created' },
            400: { description: 'Invalid request' },
          },
        },
      },
      '/api/contents/{contentId}/episode-records': {
        get: {
          summary: 'Get episode records for drama content',
          parameters: [
            { name: 'contentId', in: 'path', required: true, schema: { type: 'integer' } },
            { name: 'userId', in: 'query', schema: { type: 'integer' } },
            { name: 'episodeNumber', in: 'query', schema: { type: 'integer' } },
          ],
          responses: {
            200: { description: 'Episode record list' },
            500: { description: 'Failed to load episode records' },
          },
        },
        post: {
          summary: 'Create episode record',
          responses: {
            201: { description: 'Episode record created' },
            400: { description: 'Invalid request' },
          },
        },
      },
    },
  },
  apis: [],
});

app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));

const toPositiveInt = (value, fallback) => {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) return fallback;
  return parsed;
};

const toNonNegativeInt = (value, fallback) => {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) return fallback;
  return parsed;
};

const isMissing = (value) => value === undefined || value === null || value === '';

const sendServerError = (res, error, message) => {
  console.error(error);
  res.status(500).json({
    success: false,
    message,
  });
};

app.get('/api/db-test', async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT DATABASE() AS databaseName');

    res.json({
      success: true,
      message: 'DB connection successful',
      database: rows[0].databaseName,
    });
  } catch (error) {
    console.error(error);

    res.status(500).json({
      success: false,
      message: 'DB connection failed',
    });
  }
});

app.post('/api/contents', async (req, res) => {
  try {
    const { tmdbId, title, contentType, releaseYear, overview, posterUrl } = req.body;

    if (!tmdbId || !title || !contentType) {
      return res.status(400).json({
        success: false,
        message: 'tmdbId, title, contentType are required',
      });
    }

    if (!['MOVIE', 'DRAMA'].includes(contentType)) {
      return res.status(400).json({
        success: false,
        message: 'contentType must be MOVIE or DRAMA',
      });
    }

    const sql = `
      INSERT INTO content (
        tmdb_id,
        title,
        content_type,
        release_year,
        overview,
        poster_url
      )
      VALUES (?, ?, ?, ?, ?, ?)
    `;

    const [result] = await pool.execute(sql, [
      tmdbId,
      title,
      contentType,
      releaseYear || null,
      overview || null,
      posterUrl || null,
    ]);

    res.status(201).json({
      success: true,
      message: 'Content created',
      contentId: result.insertId,
    });
  } catch (error) {
    console.error(error);

    res.status(500).json({
      success: false,
      message: 'Failed to create content',
    });
  }
});

app.get('/api/contents', async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit || 20), 100);
    const offset = Number(req.query.offset || 0);

    const sql = `
      SELECT
        c.content_id AS contentId,
        c.tmdb_id AS tmdbId,
        c.title,
        c.content_type AS contentType,
        c.release_year AS releaseYear,
        c.overview,
        c.poster_url AS posterUrl,
        GROUP_CONCAT(DISTINCT g.genre_name ORDER BY g.genre_name SEPARATOR ',') AS genres,
        GROUP_CONCAT(DISTINCT o.ott_name ORDER BY o.ott_name SEPARATOR ',') AS ottProviders
      FROM content c
      LEFT JOIN content_genre cg ON cg.content_id = c.content_id
      LEFT JOIN genre g ON g.genre_id = cg.genre_id
      LEFT JOIN content_ott co ON co.content_id = c.content_id
      LEFT JOIN ott_provider o ON o.ott_id = co.ott_id
      WHERE c.deleted_at IS NULL
      GROUP BY c.content_id
      ORDER BY c.created_at DESC
      LIMIT ? OFFSET ?
    `;

    const [rows] = await pool.query(sql, [limit, offset]);
    const contents = rows.map((row) => ({
      ...row,
      genres: row.genres ? row.genres.split(',') : [],
      ottProviders: row.ottProviders ? row.ottProviders.split(',') : [],
    }));

    res.json({
      success: true,
      count: contents.length,
      contents,
    });
  } catch (error) {
    console.error(error);

    res.status(500).json({
      success: false,
      message: 'Failed to load contents',
    });
  }
});

app.post('/api/contents/:contentId/scene-records', async (req, res) => {
  try {
    const contentId = Number(req.params.contentId);
    const { userId, episodeNumber, sceneTitle, sceneTime, imageUrl, oneLineReview } = req.body;

    if (!Number.isInteger(contentId) || contentId <= 0) {
      return res.status(400).json({ success: false, message: 'contentId must be a positive integer' });
    }

    if (isMissing(userId) || isMissing(sceneTitle) || isMissing(sceneTime)) {
      return res.status(400).json({
        success: false,
        message: 'userId, sceneTitle, sceneTime are required',
      });
    }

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
      userId,
      contentId,
      episodeNumber || null,
      sceneTitle,
      sceneTime,
      imageUrl || null,
      oneLineReview || null,
    ]);

    res.status(201).json({
      success: true,
      message: 'Scene record created',
      sceneRecordId: result.insertId,
    });
  } catch (error) {
    sendServerError(res, error, 'Failed to create scene record');
  }
});

app.get('/api/contents/:contentId/scene-records', async (req, res) => {
  try {
    const contentId = Number(req.params.contentId);
    const limit = Math.min(toPositiveInt(req.query.limit, 20), 100);
    const offset = toNonNegativeInt(req.query.offset, 0);
    const params = [contentId];

    if (!Number.isInteger(contentId) || contentId <= 0) {
      return res.status(400).json({ success: false, message: 'contentId must be a positive integer' });
    }

    let whereSql = 'sr.content_id = ? AND sr.deleted_at IS NULL';
    if (!isMissing(req.query.userId)) {
      whereSql += ' AND sr.user_id = ?';
      params.push(Number(req.query.userId));
    }

    const sql = `
      SELECT
        sr.scene_record_id AS sceneRecordId,
        sr.user_id AS userId,
        sr.content_id AS contentId,
        sr.episode_number AS episodeNumber,
        sr.scene_title AS sceneTitle,
        sr.scene_time AS sceneTime,
        sr.image_url AS imageUrl,
        sr.one_line_review AS oneLineReview,
        sr.created_at AS createdAt,
        sr.updated_at AS updatedAt
      FROM scene_record sr
      WHERE ${whereSql}
      ORDER BY sr.created_at DESC
      LIMIT ? OFFSET ?
    `;

    const [sceneRecords] = await pool.query(sql, [...params, limit, offset]);

    res.json({
      success: true,
      count: sceneRecords.length,
      sceneRecords,
    });
  } catch (error) {
    sendServerError(res, error, 'Failed to load scene records');
  }
});

app.patch('/api/scene-records/:sceneRecordId', async (req, res) => {
  try {
    const sceneRecordId = Number(req.params.sceneRecordId);
    const { episodeNumber, sceneTitle, sceneTime, imageUrl, oneLineReview } = req.body;

    if (!Number.isInteger(sceneRecordId) || sceneRecordId <= 0) {
      return res.status(400).json({ success: false, message: 'sceneRecordId must be a positive integer' });
    }

    const sql = `
      UPDATE scene_record
      SET
        episode_number = COALESCE(?, episode_number),
        scene_title = COALESCE(?, scene_title),
        scene_time = COALESCE(?, scene_time),
        image_url = COALESCE(?, image_url),
        one_line_review = COALESCE(?, one_line_review),
        updated_at = NOW()
      WHERE scene_record_id = ? AND deleted_at IS NULL
    `;

    const [result] = await pool.execute(sql, [
      episodeNumber ?? null,
      sceneTitle ?? null,
      sceneTime ?? null,
      imageUrl ?? null,
      oneLineReview ?? null,
      sceneRecordId,
    ]);

    if (result.affectedRows === 0) {
      return res.status(404).json({ success: false, message: 'Scene record not found' });
    }

    res.json({ success: true, message: 'Scene record updated' });
  } catch (error) {
    sendServerError(res, error, 'Failed to update scene record');
  }
});

app.delete('/api/scene-records/:sceneRecordId', async (req, res) => {
  try {
    const sceneRecordId = Number(req.params.sceneRecordId);

    if (!Number.isInteger(sceneRecordId) || sceneRecordId <= 0) {
      return res.status(400).json({ success: false, message: 'sceneRecordId must be a positive integer' });
    }

    const [result] = await pool.execute(
      'UPDATE scene_record SET deleted_at = NOW() WHERE scene_record_id = ? AND deleted_at IS NULL',
      [sceneRecordId],
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ success: false, message: 'Scene record not found' });
    }

    res.json({ success: true, message: 'Scene record deleted' });
  } catch (error) {
    sendServerError(res, error, 'Failed to delete scene record');
  }
});

app.post('/api/contents/:contentId/overall-reviews', async (req, res) => {
  try {
    const contentId = Number(req.params.contentId);
    const { userId, reviewText } = req.body;

    if (!Number.isInteger(contentId) || contentId <= 0) {
      return res.status(400).json({ success: false, message: 'contentId must be a positive integer' });
    }

    if (isMissing(userId) || isMissing(reviewText)) {
      return res.status(400).json({
        success: false,
        message: 'userId, reviewText are required',
      });
    }

    const [result] = await pool.execute(
      'INSERT INTO overall_review (user_id, content_id, review_text) VALUES (?, ?, ?)',
      [userId, contentId, reviewText],
    );

    res.status(201).json({
      success: true,
      message: 'Overall review created',
      overallReviewId: result.insertId,
    });
  } catch (error) {
    sendServerError(res, error, 'Failed to create overall review');
  }
});

app.get('/api/contents/:contentId/overall-reviews', async (req, res) => {
  try {
    const contentId = Number(req.params.contentId);
    const limit = Math.min(toPositiveInt(req.query.limit, 20), 100);
    const offset = toNonNegativeInt(req.query.offset, 0);
    const params = [contentId];

    if (!Number.isInteger(contentId) || contentId <= 0) {
      return res.status(400).json({ success: false, message: 'contentId must be a positive integer' });
    }

    let whereSql = 'orev.content_id = ? AND orev.deleted_at IS NULL';
    if (!isMissing(req.query.userId)) {
      whereSql += ' AND orev.user_id = ?';
      params.push(Number(req.query.userId));
    }

    const sql = `
      SELECT
        orev.overall_review_id AS overallReviewId,
        orev.user_id AS userId,
        orev.content_id AS contentId,
        orev.review_text AS reviewText,
        orev.created_at AS createdAt,
        orev.updated_at AS updatedAt
      FROM overall_review orev
      WHERE ${whereSql}
      ORDER BY orev.created_at DESC
      LIMIT ? OFFSET ?
    `;

    const [overallReviews] = await pool.query(sql, [...params, limit, offset]);

    res.json({
      success: true,
      count: overallReviews.length,
      overallReviews,
    });
  } catch (error) {
    sendServerError(res, error, 'Failed to load overall reviews');
  }
});

app.patch('/api/overall-reviews/:overallReviewId', async (req, res) => {
  try {
    const overallReviewId = Number(req.params.overallReviewId);
    const { reviewText } = req.body;

    if (!Number.isInteger(overallReviewId) || overallReviewId <= 0) {
      return res.status(400).json({ success: false, message: 'overallReviewId must be a positive integer' });
    }

    if (isMissing(reviewText)) {
      return res.status(400).json({ success: false, message: 'reviewText is required' });
    }

    const [result] = await pool.execute(
      'UPDATE overall_review SET review_text = ?, updated_at = NOW() WHERE overall_review_id = ? AND deleted_at IS NULL',
      [reviewText, overallReviewId],
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ success: false, message: 'Overall review not found' });
    }

    res.json({ success: true, message: 'Overall review updated' });
  } catch (error) {
    sendServerError(res, error, 'Failed to update overall review');
  }
});

app.delete('/api/overall-reviews/:overallReviewId', async (req, res) => {
  try {
    const overallReviewId = Number(req.params.overallReviewId);

    if (!Number.isInteger(overallReviewId) || overallReviewId <= 0) {
      return res.status(400).json({ success: false, message: 'overallReviewId must be a positive integer' });
    }

    const [result] = await pool.execute(
      'UPDATE overall_review SET deleted_at = NOW() WHERE overall_review_id = ? AND deleted_at IS NULL',
      [overallReviewId],
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ success: false, message: 'Overall review not found' });
    }

    res.json({ success: true, message: 'Overall review deleted' });
  } catch (error) {
    sendServerError(res, error, 'Failed to delete overall review');
  }
});

app.post('/api/contents/:contentId/episode-records', async (req, res) => {
  const connection = await pool.getConnection();

  try {
    const contentId = Number(req.params.contentId);
    const { userId, episodeNumber, reviewText, emotionIds } = req.body;

    if (!Number.isInteger(contentId) || contentId <= 0) {
      return res.status(400).json({ success: false, message: 'contentId must be a positive integer' });
    }

    if (isMissing(userId) || isMissing(episodeNumber) || isMissing(reviewText)) {
      return res.status(400).json({
        success: false,
        message: 'userId, episodeNumber, reviewText are required',
      });
    }

    await connection.beginTransaction();

    const [result] = await connection.execute(
      'INSERT INTO episode_record (user_id, content_id, episode_number, review_text) VALUES (?, ?, ?, ?)',
      [userId, contentId, episodeNumber, reviewText],
    );

    if (Array.isArray(emotionIds) && emotionIds.length > 0) {
      const values = emotionIds.map((emotionId) => [result.insertId, emotionId]);
      await connection.query(
        'INSERT INTO episode_record_emotion (episode_record_id, emotion_id) VALUES ?',
        [values],
      );
    }

    await connection.commit();

    res.status(201).json({
      success: true,
      message: 'Episode record created',
      episodeRecordId: result.insertId,
    });
  } catch (error) {
    await connection.rollback();
    sendServerError(res, error, 'Failed to create episode record');
  } finally {
    connection.release();
  }
});

app.get('/api/contents/:contentId/episode-records', async (req, res) => {
  try {
    const contentId = Number(req.params.contentId);
    const limit = Math.min(toPositiveInt(req.query.limit, 20), 100);
    const offset = toNonNegativeInt(req.query.offset, 0);
    const params = [contentId];

    if (!Number.isInteger(contentId) || contentId <= 0) {
      return res.status(400).json({ success: false, message: 'contentId must be a positive integer' });
    }

    let whereSql = 'er.content_id = ? AND er.deleted_at IS NULL';
    if (!isMissing(req.query.userId)) {
      whereSql += ' AND er.user_id = ?';
      params.push(Number(req.query.userId));
    }
    if (!isMissing(req.query.episodeNumber)) {
      whereSql += ' AND er.episode_number = ?';
      params.push(Number(req.query.episodeNumber));
    }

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
      WHERE ${whereSql}
      GROUP BY er.episode_record_id
      ORDER BY er.created_at DESC
      LIMIT ? OFFSET ?
    `;

    const [rows] = await pool.query(sql, [...params, limit, offset]);
    const episodeRecords = rows.map((row) => ({
      ...row,
      emotionIds: row.emotionIds ? row.emotionIds.split(',').map(Number) : [],
    }));

    res.json({
      success: true,
      count: episodeRecords.length,
      episodeRecords,
    });
  } catch (error) {
    sendServerError(res, error, 'Failed to load episode records');
  }
});

app.patch('/api/episode-records/:episodeRecordId', async (req, res) => {
  const connection = await pool.getConnection();

  try {
    const episodeRecordId = Number(req.params.episodeRecordId);
    const { episodeNumber, reviewText, emotionIds } = req.body;

    if (!Number.isInteger(episodeRecordId) || episodeRecordId <= 0) {
      return res.status(400).json({ success: false, message: 'episodeRecordId must be a positive integer' });
    }

    await connection.beginTransaction();

    const [result] = await connection.execute(
      `
        UPDATE episode_record
        SET
          episode_number = COALESCE(?, episode_number),
          review_text = COALESCE(?, review_text),
          updated_at = NOW()
        WHERE episode_record_id = ? AND deleted_at IS NULL
      `,
      [episodeNumber ?? null, reviewText ?? null, episodeRecordId],
    );

    if (result.affectedRows === 0) {
      await connection.rollback();
      return res.status(404).json({ success: false, message: 'Episode record not found' });
    }

    if (Array.isArray(emotionIds)) {
      await connection.execute(
        'DELETE FROM episode_record_emotion WHERE episode_record_id = ?',
        [episodeRecordId],
      );

      if (emotionIds.length > 0) {
        const values = emotionIds.map((emotionId) => [episodeRecordId, emotionId]);
        await connection.query(
          'INSERT INTO episode_record_emotion (episode_record_id, emotion_id) VALUES ?',
          [values],
        );
      }
    }

    await connection.commit();

    res.json({ success: true, message: 'Episode record updated' });
  } catch (error) {
    await connection.rollback();
    sendServerError(res, error, 'Failed to update episode record');
  } finally {
    connection.release();
  }
});

app.delete('/api/episode-records/:episodeRecordId', async (req, res) => {
  try {
    const episodeRecordId = Number(req.params.episodeRecordId);

    if (!Number.isInteger(episodeRecordId) || episodeRecordId <= 0) {
      return res.status(400).json({ success: false, message: 'episodeRecordId must be a positive integer' });
    }

    const [result] = await pool.execute(
      'UPDATE episode_record SET deleted_at = NOW() WHERE episode_record_id = ? AND deleted_at IS NULL',
      [episodeRecordId],
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ success: false, message: 'Episode record not found' });
    }

    res.json({ success: true, message: 'Episode record deleted' });
  } catch (error) {
    sendServerError(res, error, 'Failed to delete episode record');
  }
});

const port = Number(process.env.PORT || 3000);
app.listen(port, () => {
  console.log(`Server running: http://127.0.0.1:${port}`);
  console.log(`Swagger docs: http://127.0.0.1:${port}/api-docs`);
});
