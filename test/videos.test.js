const assert = require('node:assert/strict');
const test = require('node:test');

// No real TMDB/YouTube/DB calls: db and tmdbClient are replaced, and any fetch fails the test.
const controllerPath = require.resolve('../controllers/contentController');
const dbPath = require.resolve('../config/db');
const tmdbPath = require.resolve('../services/tmdbClient');
const videoFormatPath = require.resolve('../services/videoFormat');
const cachePath = require.resolve('../services/memoryCache');
const realTmdb = require('../services/tmdbClient');
const { pickTmdbVideos } = require('../services/videoFormat');

const VIDEO_KEYS = [
  'key', 'name', 'type', 'official', 'language', 'publishedAt', 'webUrl', 'appUrlIos', 'appUrlAndroid', 'thumbnailUrl',
  'videoId', 'title', 'url', 'embedUrl', 'channelTitle', 'source',
].sort();

const clearModules = () => {
  for (const modulePath of [controllerPath, dbPath, tmdbPath, videoFormatPath, cachePath]) {
    delete require.cache[modulePath];
  }
};

const raw = (key, extra = {}) => ({
  key, name: key, site: 'YouTube', type: 'Trailer', official: true, iso_639_1: 'ko', published_at: '2025-01-01T00:00:00.000Z', ...extra,
});

const setup = (t, { rows = [], tmdbVideos = [], pageDetail = null } = {}) => {
  clearModules();
  const oldFetch = global.fetch;
  const calls = { db: [], tmdbVideos: [], fetch: [] };
  global.fetch = async (url) => {
    calls.fetch.push(String(url));
    throw new Error('no network call is expected');
  };
  require.cache[dbPath] = {
    exports: {
      query: async (sql, params) => {
        calls.db.push({ sql, params });
        if (sql.includes('OR tmdb_id = ?')) {
          return [rows.filter((row) => row.content_type === params[0] && (row.content_id === params[1] || row.tmdb_id === params[2]))];
        }
        return [rows.filter((row) => (sql.includes('content_id = ?') ? row.content_id === params[0] : row.tmdb_id === params[0])
          && (params.length < 2 || row.content_type === params[1]))];
      },
    },
  };
  require.cache[tmdbPath] = {
    exports: {
      ...realTmdb,
      getVideosFromTmdb: async (args) => { calls.tmdbVideos.push(args); return { videos: tmdbVideos.slice(0, args.maxResults), source: 'TMDB' }; },
      getContentPageDetailFromTmdb: async () => (typeof pageDetail === 'function' ? pageDetail() : pageDetail),
    },
  };
  t.after(() => {
    global.fetch = oldFetch;
    clearModules();
  });

  const controller = require('../controllers/contentController');
  const call = async (handler, req) => {
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
    await controller[handler]({ query: {}, params: {}, headers: {}, ...req }, res);
    return res;
  };
  return { calls, videos: (query) => call('getVideos', { query }), detail: (params) => call('getContentPageDetail', { params }) };
};

test('pickTmdbVideos keeps official YouTube Trailer/Teaser/Clip/Featurette in ko or en only', () => {
  const videos = pickTmdbVideos([
    raw('vimeo', { site: 'Vimeo' }),
    raw('unofficial', { official: false }),
    raw('bts', { type: 'Behind the Scenes' }),
    raw('opening', { type: 'Opening Credits' }),
    raw('ja', { iso_639_1: 'ja' }),
    raw('no-language', { iso_639_1: null }),
    raw('bad key!'),
    raw('trailer'),
    raw('teaser', { type: 'Teaser' }),
    raw('clip', { type: 'Clip' }),
    raw('featurette', { type: 'Featurette' }),
  ], 10);
  assert.deepEqual(videos.map((v) => v.key).sort(), ['clip', 'featurette', 'teaser', 'trailer']);
});

test('pickTmdbVideos sorts Korean first, then Trailer > Teaser > others, then newest first, and dedupes by key', () => {
  const videos = pickTmdbVideos([
    raw('en-trailer', { iso_639_1: 'en', published_at: '2026-01-01T00:00:00.000Z' }),
    raw('ko-clip-new', { type: 'Clip', published_at: '2025-06-01T00:00:00.000Z' }),
    raw('ko-featurette-old', { type: 'Featurette', published_at: '2024-01-01T00:00:00.000Z' }),
    raw('ko-teaser', { type: 'Teaser' }),
    raw('ko-trailer-old', { published_at: '2024-01-01T00:00:00.000Z' }),
    raw('ko-trailer-new', { published_at: '2025-03-01T00:00:00.000Z' }),
    raw('ko-trailer-new', { name: 'duplicate', published_at: '2020-01-01T00:00:00.000Z' }),
    raw('en-teaser', { iso_639_1: 'en', type: 'Teaser' }),
  ], 10);
  assert.deepEqual(videos.map((v) => v.key), [
    'ko-trailer-new', 'ko-trailer-old', 'ko-teaser', 'ko-clip-new', 'ko-featurette-old', 'en-trailer', 'en-teaser',
  ]);
  assert.equal(videos[0].name, 'ko-trailer-new');
  assert.equal(pickTmdbVideos(videos.map(() => raw('x')), 1).length, 1);
});

test('pickTmdbVideos item has web, app and thumbnail links plus legacy fields', () => {
  const [video] = pickTmdbVideos([raw('abc123', { name: '공식 예고편', published_at: '2025-01-01T00:00:00.000Z' })], 1);
  assert.deepEqual(Object.keys(video).sort(), VIDEO_KEYS);
  assert.deepEqual(video, {
    key: 'abc123',
    name: '공식 예고편',
    type: 'Trailer',
    official: true,
    language: 'ko',
    publishedAt: '2025-01-01T00:00:00.000Z',
    webUrl: 'https://www.youtube.com/watch?v=abc123',
    appUrlIos: 'youtube://www.youtube.com/watch?v=abc123',
    appUrlAndroid: 'vnd.youtube:abc123',
    thumbnailUrl: 'https://img.youtube.com/vi/abc123/hqdefault.jpg',
    videoId: 'abc123',
    title: '공식 예고편',
    url: 'https://www.youtube.com/watch?v=abc123',
    embedUrl: 'https://www.youtube.com/embed/abc123',
    channelTitle: null,
    source: 'TMDB',
  });
});

test('pickTmdbVideos returns [] for no official videos or a malformed list', () => {
  assert.deepEqual(pickTmdbVideos([raw('a', { official: false })], 5), []);
  assert.deepEqual(pickTmdbVideos(undefined, 5), []);
  assert.deepEqual(pickTmdbVideos([null, 1, 'x'], 5), []);
});

test('getVideosFromTmdb uses movie for MOVIE, tv for DRAMA, and asks for ko/en videos', async (t) => {
  delete require.cache[tmdbPath];
  delete require.cache[cachePath];
  const oldFetch = global.fetch;
  const oldKey = process.env.TMDB_API_KEY;
  process.env.TMDB_API_KEY = 'fake-tmdb-key-for-tests';
  const urls = [];
  global.fetch = async (url) => {
    urls.push(new URL(url));
    return { ok: true, json: async () => ({ results: [raw('k1'), raw('fan', { official: false })] }) };
  };
  t.after(() => {
    global.fetch = oldFetch;
    if (oldKey === undefined) delete process.env.TMDB_API_KEY;
    else process.env.TMDB_API_KEY = oldKey;
    delete require.cache[tmdbPath];
    delete require.cache[cachePath];
  });
  const client = require('../services/tmdbClient');
  await client.getVideosFromTmdb({ contentId: 1234567, contentType: 'MOVIE', maxResults: 3 });
  const drama = await client.getVideosFromTmdb({ contentId: 1234567, contentType: 'DRAMA', maxResults: 3 });
  assert.equal(urls[0].pathname, '/3/movie/1234567/videos');
  assert.equal(urls[1].pathname, '/3/tv/1234567/videos');
  assert.equal(urls[0].searchParams.get('include_video_language'), 'ko,en');
  assert.deepEqual(drama.videos.map((v) => v.key), ['k1']);
});

const officialVideos = (...keys) => pickTmdbVideos(keys.map((key) => raw(key)), keys.length);

test('internal contentId is resolved to its TMDB id and content type before calling TMDB', async (t) => {
  const { calls, videos } = setup(t, {
    rows: [{ content_id: 285, tmdb_id: 1234567, content_type: 'MOVIE', title: '범죄도시: 도쿄버스트' }],
    tmdbVideos: officialVideos('a', 'b', 'c', 'd'),
  });
  const res = await videos({ contentId: '285' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(calls.tmdbVideos, [{ contentId: 1234567, contentType: 'MOVIE', maxResults: 3 }]);
  assert.deepEqual(calls.db[0].params, [285]);
  assert.equal(res.body.contentId, '285');
  assert.equal(res.body.tmdbId, '1234567');
  assert.equal(res.body.contentType, 'MOVIE');
  assert.equal(res.body.source, 'TMDB');
  assert.equal(res.body.videos.length, 3);
  assert.equal(calls.fetch.length, 0);
});

test('a DRAMA content id queries TMDB as a TV show', async (t) => {
  const { calls, videos } = setup(t, {
    rows: [{ content_id: 40, tmdb_id: 285, content_type: 'DRAMA', title: '드라마' }],
    tmdbVideos: officialVideos('tv1'),
  });
  const res = await videos({ contentId: '40', maxResults: '10' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(calls.tmdbVideos, [{ contentId: 285, contentType: 'DRAMA', maxResults: 10 }]);
  assert.equal(res.body.contentType, 'DRAMA');
});

test('unknown or type-mismatched contentId is 404; bad parameter combinations are 400', async (t) => {
  const { calls, videos } = setup(t, { rows: [{ content_id: 40, tmdb_id: 285, content_type: 'DRAMA', title: '드라마' }] });
  const missing = await videos({ contentId: '999' });
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.body.code, 'NOT_FOUND');
  assert.equal((await videos({ contentId: '40', contentType: 'MOVIE' })).statusCode, 404);
  for (const query of [
    { contentId: '40', tmdbId: '285', contentType: 'DRAMA' },
    { tmdbId: '285' },
    { contentId: 'abc' },
    { contentId: '1.5' },
    { contentId: '40', contentType: 'ANIME' },
    { contentId: '40', maxResults: '11' },
    { contentId: '40', maxResults: '0' },
    {},
  ]) {
    const res = await videos(query);
    assert.equal(res.statusCode, 400, JSON.stringify(query));
    assert.equal(res.body.code, 'INVALID_REQUEST');
  }
  assert.equal(calls.tmdbVideos.length, 0);
});

test('legacy tmdbId + contentType still works without a DB row', async (t) => {
  const { calls, videos } = setup(t, { tmdbVideos: officialVideos('legacy') });
  const res = await videos({ tmdbId: '496243', contentType: 'MOVIE' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(calls.tmdbVideos, [{ contentId: 496243, contentType: 'MOVIE', maxResults: 3 }]);
  assert.equal(res.body.contentId, null);
  assert.equal(res.body.tmdbId, '496243');
  assert.equal(res.body.videos[0].videoId, 'legacy');
});

test('no official TMDB videos: empty list with source NONE and no YouTube search', async (t) => {
  const { calls, videos } = setup(t, { rows: [{ content_id: 285, tmdb_id: 1234567, content_type: 'MOVIE', title: '범죄도시' }] });
  const res = await videos({ contentId: '285' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.videos, []);
  assert.equal(res.body.source, 'NONE');
  assert.equal(calls.fetch.length, 0);
});

test('query-only request no longer searches YouTube: 200 with an empty list', async (t) => {
  const { calls, videos } = setup(t);
  const res = await videos({ query: '범죄도시 예고편' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { success: true, contentId: null, tmdbId: null, contentType: null, videos: [], source: 'NONE' });
  assert.equal(calls.fetch.length, 0);
  assert.equal(calls.tmdbVideos.length, 0);
});

test('detail page without official videos returns [] and videosSource NONE', async (t) => {
  const { calls, detail } = setup(t, {
    rows: [{ content_id: 285, tmdb_id: 1234567, content_type: 'MOVIE', title: '범죄도시' }],
    pageDetail: { content: { contentId: 1234567, title: '범죄도시' }, videos: [], source: 'TMDB' },
  });
  const res = await detail({ contentType: 'MOVIE', contentId: '285' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.videos, []);
  assert.equal(res.body.videosSource, 'NONE');
  assert.equal(calls.fetch.length, 0);
});

test('detail page keeps TMDB videos and reports videosSource TMDB', async (t) => {
  const { detail } = setup(t, {
    rows: [{ content_id: 285, tmdb_id: 1234567, content_type: 'MOVIE', title: '범죄도시' }],
    pageDetail: { content: { contentId: 1234567, title: '범죄도시' }, videos: officialVideos('t1'), source: 'TMDB' },
  });
  const res = await detail({ contentType: 'MOVIE', contentId: '285' });
  assert.equal(res.body.videosSource, 'TMDB');
  assert.deepEqual(res.body.videos.map((v) => v.videoId), ['t1']);
  assert.deepEqual(Object.keys(res.body.videos[0]).sort(), VIDEO_KEYS);
});

test('detail page TMDB timeout returns 502 UPSTREAM_API_ERROR', async (t) => {
  const { detail } = setup(t, {
    rows: [{ content_id: 285, tmdb_id: 1234567, content_type: 'DRAMA', title: '드라마' }],
    pageDetail: () => { throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }); },
  });
  const res = await detail({ contentType: 'DRAMA', contentId: '285' });
  assert.equal(res.statusCode, 502);
  assert.equal(res.body.code, 'UPSTREAM_API_ERROR');
});
