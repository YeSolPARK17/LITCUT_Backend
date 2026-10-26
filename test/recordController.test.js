const assert = require('node:assert/strict');
const test = require('node:test');

const controllerPath = require.resolve('../controllers/recordController');
const dbPath = require.resolve('../config/db');

const loadController = ({
  executeResult = { insertId: 10, affectedRows: 1 },
  queryRows = [],
  countRows = [{ totalElements: 0 }],
  queryHandler = null,
  connection = null,
} = {}) => {
  delete require.cache[controllerPath];
  delete require.cache[dbPath];

  const calls = [];
  const pool = {
    execute: async (sql, params = []) => {
      calls.push({ method: 'execute', sql, params });
      return [executeResult];
    },
    query: async (sql, params = []) => {
      if (String(sql?.sql ?? sql).includes('information_schema')) return [[]]; // schema detection: not part of these SQL checks
      calls.push({ method: 'query', sql, params });

      if (queryHandler) {
        return queryHandler(sql, params);
      }

      if (sql.includes('COUNT(*)')) {
        return [countRows];
      }

      return [queryRows];
    },
    getConnection: async () => connection,
  };

  require.cache[dbPath] = { exports: pool };

  return {
    controller: require('../controllers/recordController'),
    calls,
  };
};

const mockRes = () => {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };

  return res;
};

test('createSceneRecord allows movie scene without episodeNumber', async () => {
  const { controller, calls } = loadController({
    executeResult: { insertId: 21 },
  });
  const req = { user: { id: '7' },
    params: { contentId: '1' },
    body: {
      userId: 7,
      sceneTitle: 'Ending scene',
      sceneTime: 3600,
    },
  };
  const res = mockRes();

  await controller.createSceneRecord(req, res);

  assert.equal(res.statusCode, 201);
  assert.equal(res.body.sceneRecordId, 21);
  assert.equal(calls[0].params[2], null);
});

test('getEmotions returns DB names in screen order with displayOrder', async () => {
  // The query sorts by FIELD(emotion_id, 1, 2, 4, 3, 5); the mock returns rows in that order.
  const { controller, calls } = loadController({
    queryRows: [
      { emotionId: 1, emotionName: '설레요', chipImageUrl: null },
      { emotionId: 2, emotionName: '놀랐어요', chipImageUrl: null },
      { emotionId: 4, emotionName: '화나요', chipImageUrl: null },
      { emotionId: 3, emotionName: '애매해요', chipImageUrl: null },
      { emotionId: 5, emotionName: '슬퍼요', chipImageUrl: 'https://example.com/sad.png' },
    ],
  });
  const res = mockRes();

  await controller.getEmotions({}, res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(calls[0].params, [1, 2, 4, 3, 5, 1, 2, 4, 3, 5]);
  assert.deepEqual(res.body.emotions, [
    { emotionId: 1, emotionName: '설레요', chipImageUrl: null, displayOrder: 1 },
    { emotionId: 2, emotionName: '놀랐어요', chipImageUrl: null, displayOrder: 2 },
    { emotionId: 4, emotionName: '화나요', chipImageUrl: null, displayOrder: 3 },
    { emotionId: 3, emotionName: '애매해요', chipImageUrl: null, displayOrder: 4 },
    { emotionId: 5, emotionName: '슬퍼요', chipImageUrl: 'https://example.com/sad.png', displayOrder: 5 },
  ]);
});

test('getEmotions falls back to fixed five options when DB is not synced', async () => {
  const { controller } = loadController({
    queryRows: [
      { emotionId: 1, emotionName: '설렘', chipImageUrl: null },
      { emotionId: 6, emotionName: '감동', chipImageUrl: null },
    ],
  });
  const res = mockRes();

  await controller.getEmotions({}, res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.emotions, [
    { emotionId: 1, emotionName: '설레요', chipImageUrl: null, displayOrder: 1 },
    { emotionId: 2, emotionName: '놀랐어요', chipImageUrl: null, displayOrder: 2 },
    { emotionId: 4, emotionName: '화나요', chipImageUrl: null, displayOrder: 3 },
    { emotionId: 3, emotionName: '애매해요', chipImageUrl: null, displayOrder: 4 },
    { emotionId: 5, emotionName: '슬퍼요', chipImageUrl: null, displayOrder: 5 },
  ]);
});

test('getContentRecords returns all record groups for a user and content', async () => {
  const { controller, calls } = loadController({
    queryHandler: async (sql) => {
      if (sql.includes('overall_review')) {
        return [[{ overallReviewId: 3, reviewText: 'Overall' }]];
      }

      if (sql.includes('scene_record')) {
        return [[{ sceneRecordId: 4, sceneTitle: 'Scene' }]];
      }

      if (sql.includes('episode_record')) {
        return [[{ episodeRecordId: 5, episodeNumber: 1, reviewText: 'Episode', emotionIds: '1,6' }]];
      }

      return [[]];
    },
  });
  const req = { user: { id: '7' },
    params: { contentId: '1' },
    query: { userId: '7' },
  };
  const res = mockRes();

  await controller.getContentRecords(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.contentId, 1);
  assert.equal(res.body.userId, '7');
  assert.equal(res.body.overallReviews[0].overallReviewId, 3);
  assert.deepEqual(res.body.overallReviews[0].emotionIds, []);
  assert.equal(res.body.sceneRecords[0].sceneRecordId, 4);
  assert.deepEqual(res.body.episodeRecords[0].emotionIds, [1, 6]);
  assert.deepEqual(calls.map((call) => call.params), [[1, '7', 5], [1, '7', 5], [1, '7', 5]]);
});

test('getContentRecords requires authenticated user', async () => {
  const { controller } = loadController();
  const req = {
    params: { contentId: '1' },
    query: {},
  };
  const res = mockRes();

  await controller.getContentRecords(req, res);

  assert.equal(res.statusCode, 401);
  assert.equal(res.body.code, 'AUTHENTICATION_REQUIRED');
});

test('updateWatchStatus upserts normalized status', async () => {
  const { controller, calls } = loadController({
    executeResult: { affectedRows: 1 },
  });
  const req = { user: { id: '7' },
    params: { contentId: '1' },
    body: {
      userId: 7,
      status: '보는 중',
    },
  };
  const res = mockRes();

  await controller.updateWatchStatus(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.status, 'WATCHING');
  assert.equal(res.body.statusLabel, '보는 중');
  assert.match(calls[0].sql, /INSERT INTO user_content_status/);
  assert.match(calls[0].sql, /ON DUPLICATE KEY UPDATE/);
  assert.deepEqual(calls[0].params, ['7', 1, 'WATCHING']);
});

test('updateWatchStatus rejects invalid status', async () => {
  const { controller, calls } = loadController();
  const req = { user: { id: '7' },
    params: { contentId: '1' },
    body: {
      userId: 7,
      status: '잠깐 보류',
    },
  };
  const res = mockRes();

  await controller.updateWatchStatus(req, res);

  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, 'INVALID_WATCH_STATUS');
  assert.equal(calls.length, 0);
});

test('getRecordContents returns contents grouped by user records', async () => {
  const { controller, calls } = loadController({
    queryHandler: async (sql) => {
      if (sql.includes('COUNT(*) AS totalElements')) {
        return [[{ totalElements: 1 }]];
      }

      return [[
        {
          contentId: 1,
          tmdbId: 496243,
          title: 'Parasite',
          contentType: 'MOVIE',
          releaseYear: 2019,
          overview: null,
          posterUrl: 'https://example.com/poster.jpg',
          totalRecordCount: '3',
          overallReviewCount: '1',
          sceneRecordCount: '1',
          episodeRecordCount: '1',
          latestRecordAt: '2026-05-13T07:00:00.000Z',
          genres: '스릴러, 코미디',
        },
      ]];
    },
  });
  const req = { user: { id: '7' },
    query: { userId: '7', page: '0', size: '5' },
  };
  const res = mockRes();

  await controller.getRecordContents(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.userId, '7');
  assert.equal(res.body.contents[0].contentId, 1);
  // Same format as GET /api/contents.
  assert.equal(res.body.contents[0].genre, '스릴러');
  assert.equal(res.body.contents[0].genres, '스릴러, 코미디');
  assert.match(calls.find((call) => call.sql.includes('LIMIT ? OFFSET ?')).sql, /GROUP_CONCAT\(g\.genre_name ORDER BY .+\) AS genres/s);
  assert.equal(res.body.contents[0].overview, '');
  assert.equal(res.body.contents[0].totalRecordCount, 3);
  assert.equal(res.body.contents[0].overallReviewCount, 1);
  assert.equal(res.body.contents[0].sceneRecordCount, 1);
  assert.equal(res.body.contents[0].episodeRecordCount, 1);
  assert.equal(res.body.page, 0);
  assert.equal(res.body.size, 5);
  assert.equal(res.body.totalElements, 1);
  assert.deepEqual(calls[0].params, ['7', '7', '7', '7', 5, 0]);
  assert.deepEqual(calls[1].params, ['7', '7', '7', '7']);
});

test('getUserContentState returns watch and favorite state', async () => {
  const { controller } = loadController({
    executeResult: [{ watchStatus: 'WATCHED', isFavorite: 1 }],
  });
  const req = { user: { id: '7' }, params: { contentId: '25' }, query: { userId: '7' } };
  const res = mockRes();

  await controller.getUserContentState(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.watchStatus, 'WATCHED');
  assert.equal(res.body.isFavorite, true);
});

test('updateUserContentState changes favorite without replacing watch status', async () => {
  const { controller, calls } = loadController();
  const req = { user: { id: '7' }, params: { contentId: '25' }, body: { userId: 7, isFavorite: false } };
  const res = mockRes();

  await controller.updateUserContentState(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.isFavorite, false);
  assert.match(calls[0].sql, /is_favorite = VALUES\(is_favorite\)/);
});

test('getRecordContents requires authenticated user', async () => {
  const { controller } = loadController();
  const req = {
    query: {},
  };
  const res = mockRes();

  await controller.getRecordContents(req, res);

  assert.equal(res.statusCode, 401);
  assert.equal(res.body.code, 'AUTHENTICATION_REQUIRED');
});

test('updateSceneRecord can clear nullable fields', async () => {
  const { controller, calls } = loadController({
    executeResult: { affectedRows: 1 },
  });
  const req = { user: { id: '7' },
    params: { sceneRecordId: '14' },
    body: {
      episodeNumber: null,
      imageUrl: null,
      oneLineReview: '',
    },
  };
  const res = mockRes();

  await controller.updateSceneRecord(req, res);

  assert.equal(res.statusCode, 200);
  assert.match(calls[0].sql, /episode_number = \?/);
  assert.match(calls[0].sql, /image_url = \?/);
  assert.match(calls[0].sql, /one_line_review = \?/);
  assert.deepEqual(calls[0].params, [null, null, null, 14, '7']);
});

test('getEpisodeRecords returns emotionIds as number array', async () => {
  const { controller } = loadController({
    queryRows: [
      {
        episodeRecordId: 8,
        userId: 7,
        contentId: 1,
        episodeNumber: 1,
        reviewText: 'Good',
        emotionIds: '1,6',
      },
    ],
    countRows: [{ totalElements: 1 }],
  });
  const req = { user: { id: '7' },
    params: { contentId: '1' },
    query: { userId: '7' },
  };
  const res = mockRes();

  await controller.getEpisodeRecords(req, res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.episodeRecords[0].emotionIds, [1, 6]);
});

test('updateEpisodeRecord can replace emotions only', async () => {
  const calls = [];
  const connection = {
    beginTransaction: async () => calls.push({ method: 'beginTransaction' }),
    execute: async (sql, params = []) => {
      calls.push({ method: 'execute', sql, params });
      if (sql.includes('FOR UPDATE')) return [[{ episode_record_id: 8 }]];
      return [{ affectedRows: 1 }];
    },
    query: async (sql, params = []) => {
      if (String(sql?.sql ?? sql).includes('information_schema')) return [[]]; // schema detection: not part of these SQL checks
      calls.push({ method: 'query', sql, params });
      return [{}];
    },
    commit: async () => calls.push({ method: 'commit' }),
    rollback: async () => calls.push({ method: 'rollback' }),
    release: () => calls.push({ method: 'release' }),
  };
  const { controller } = loadController({ connection });
  const req = { user: { id: '7' },
    params: { episodeRecordId: '8' },
    body: {
      emotionIds: [2, 6],
    },
  };
  const res = mockRes();

  await controller.updateEpisodeRecord(req, res);

  assert.equal(res.statusCode, 200);
  assert.match(calls[2].sql, /updated_at = CURRENT_TIMESTAMP/);
  assert.deepEqual(calls[2].params, [8, '7']);
  assert.match(calls[3].sql, /DELETE ere FROM episode_record_emotion/);
  assert.deepEqual(calls[4].params, [[[8, 2], [8, 6]]]);
});
