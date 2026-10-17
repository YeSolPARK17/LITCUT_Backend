const assert = require('node:assert/strict');
const test = require('node:test');

// No real TMDB/YouTube/DB calls: db and tmdbClient are replaced, YouTube goes through a fake fetch.
const controllerPath = require.resolve('../controllers/contentController');
const dbPath = require.resolve('../config/db');
const tmdbPath = require.resolve('../services/tmdbClient');
const youtubePath = require.resolve('../services/youtubeClient');
const videoServicePath = require.resolve('../services/videoService');
const videoFormatPath = require.resolve('../services/videoFormat');
const cachePath = require.resolve('../services/memoryCache');
const realTmdb = require('../services/tmdbClient');

const VIDEO_KEYS = ['videoId', 'title', 'type', 'official', 'publishedAt', 'thumbnailUrl', 'url', 'embedUrl', 'channelTitle', 'source'].sort();
const FAKE_YOUTUBE_KEY = 'fake-youtube-key-for-tests';

const clearModules = () => {
  for (const modulePath of [controllerPath, dbPath, tmdbPath, youtubePath, videoServicePath, videoFormatPath, cachePath]) {
    delete require.cache[modulePath];
  }
};

const youtubeSearchBody = (ids) => ({
  items: ids.map((id) => ({
    id: { videoId: id },
    snippet: { title: `영상 ${id}`, channelTitle: '공식 채널', publishedAt: '2026-01-01T00:00:00Z', thumbnails: { high: { url: `https://i.ytimg.com/vi/${id}/hq.jpg` } } },
  })),
});

const setup = (t, { rows = [], tmdbVideos = [], tmdbTitle = 'TMDB 제목', pageDetail = null, youtubeKey = null, youtubeResponse = null } = {}) => {
  clearModules();
  const oldFetch = global.fetch;
  const oldKey = process.env.YOUTUBE_API_KEY;
  if (youtubeKey) process.env.YOUTUBE_API_KEY = youtubeKey;
  else delete process.env.YOUTUBE_API_KEY;

  const calls = { db: [], tmdbVideos: [], tmdbDetail: [], youtube: [] };
  global.fetch = async (url) => {
    const parsed = new URL(url);
    assert.equal(parsed.hostname, 'www.googleapis.com', 'only the YouTube fetch is expected');
    calls.youtube.push(parsed);
    return youtubeResponse ? youtubeResponse(parsed) : { ok: true, json: async () => youtubeSearchBody([]) };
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
      getContentDetailsFromTmdb: async (args) => { calls.tmdbDetail.push(args); return { content: { title: tmdbTitle } }; },
      getContentPageDetailFromTmdb: async () => pageDetail,
    },
  };
  t.after(() => {
    global.fetch = oldFetch;
    if (oldKey === undefined) delete process.env.YOUTUBE_API_KEY;
    else process.env.YOUTUBE_API_KEY = oldKey;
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

const { toVideoItem } = require('../services/videoFormat');
const tmdbVideo = (videoId, extra = {}) => toVideoItem({ videoId, title: videoId, type: 'Trailer', official: true, source: 'TMDB', ...extra });

test('pickTmdbVideos keeps YouTube only, prefers Korean then English, official trailers first, dedupes by key', () => {
  const { pickTmdbVideos } = require('../services/videoFormat');
  const ko = pickTmdbVideos([
    { key: 'vimeo', site: 'Vimeo', iso_639_1: 'ko', type: 'Trailer', official: true },
    { key: 'en1', site: 'YouTube', iso_639_1: 'en', type: 'Trailer', official: true },
    { key: 'ko-clip', site: 'YouTube', iso_639_1: 'ko', type: 'Clip', official: true, name: 'clip' },
    { key: 'ko-teaser', site: 'YouTube', iso_639_1: 'ko', type: 'Teaser', official: false, name: 'teaser' },
    { key: 'ko-trailer', site: 'YouTube', iso_639_1: 'ko', type: 'Trailer', official: true, name: 'trailer' },
    { key: 'ko-trailer', site: 'YouTube', iso_639_1: 'ko', type: 'Trailer', official: true, name: 'duplicate' },
  ], 10);
  assert.deepEqual(ko.map((v) => v.videoId), ['ko-trailer', 'ko-clip', 'ko-teaser']);
  assert.equal(ko[0].title, 'trailer');

  const en = pickTmdbVideos([
    { key: 'en-clip', site: 'YouTube', iso_639_1: 'en', type: 'Clip', official: true },
    { key: 'en-trailer', site: 'YouTube', iso_639_1: 'en', type: 'Trailer', official: true },
    { key: 'ja', site: 'YouTube', iso_639_1: 'ja', type: 'Trailer', official: true },
  ], 1);
  assert.deepEqual(en.map((v) => v.videoId), ['en-trailer']);
  assert.deepEqual(Object.keys(en[0]).sort(), VIDEO_KEYS);
  assert.equal(en[0].source, 'TMDB');
  assert.equal(en[0].channelTitle, null);
  assert.equal(en[0].embedUrl, 'https://www.youtube.com/embed/en-trailer');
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
    return { ok: true, json: async () => ({ results: [{ key: 'k1', site: 'YouTube', iso_639_1: 'ko', type: 'Trailer', official: true }] }) };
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
  assert.equal(urls[0].searchParams.get('include_video_language'), 'ko,en,null');
  assert.equal(drama.videos[0].source, 'TMDB');
});

test('internal contentId is resolved to its TMDB id and content type before calling TMDB', async (t) => {
  const { calls, videos } = setup(t, {
    rows: [{ content_id: 285, tmdb_id: 1234567, content_type: 'MOVIE', title: '범죄도시: 도쿄버스트' }],
    tmdbVideos: [tmdbVideo('a'), tmdbVideo('b'), tmdbVideo('c'), tmdbVideo('d')],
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
  assert.equal(calls.youtube.length, 0);
});

test('a DRAMA content id queries TMDB as a TV show', async (t) => {
  const { calls, videos } = setup(t, {
    rows: [{ content_id: 40, tmdb_id: 285, content_type: 'DRAMA', title: '드라마' }],
    tmdbVideos: [tmdbVideo('tv1')],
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
  const { calls, videos } = setup(t, { tmdbVideos: [tmdbVideo('legacy')] });
  const res = await videos({ tmdbId: '496243', contentType: 'MOVIE' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(calls.tmdbVideos, [{ contentId: 496243, contentType: 'MOVIE', maxResults: 3 }]);
  assert.equal(res.body.contentId, null);
  assert.equal(res.body.tmdbId, '496243');
  assert.equal(res.body.videos[0].videoId, 'legacy');
});

test('no TMDB videos and no YouTube key: empty list with YOUTUBE_NOT_CONFIGURED, no fetch', async (t) => {
  const { calls, videos } = setup(t, { rows: [{ content_id: 285, tmdb_id: 1234567, content_type: 'MOVIE', title: '범죄도시' }] });
  const res = await videos({ contentId: '285' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.videos, []);
  assert.equal(res.body.source, 'YOUTUBE_NOT_CONFIGURED');
  assert.equal(calls.youtube.length, 0);
});

test('no TMDB videos: server searches "<title> 공식 예고편" on YouTube without a query, and caches it', async (t) => {
  const { calls, videos } = setup(t, {
    rows: [{ content_id: 285, tmdb_id: 1234567, content_type: 'MOVIE', title: '범죄도시' }],
    youtubeKey: FAKE_YOUTUBE_KEY,
    youtubeResponse: () => ({ ok: true, json: async () => youtubeSearchBody(['y1', 'y2', 'y1', 'y3', 'y4']) }),
  });
  const res = await videos({ contentId: '285' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.source, 'YOUTUBE');
  assert.equal(calls.youtube.length, 1);
  assert.equal(calls.youtube[0].searchParams.get('q'), '범죄도시 공식 예고편');
  assert.deepEqual(res.body.videos.map((v) => v.videoId), ['y1', 'y2', 'y3']);
  const [first] = res.body.videos;
  assert.deepEqual(Object.keys(first).sort(), VIDEO_KEYS);
  assert.deepEqual(first, {
    videoId: 'y1', title: '영상 y1', type: null, official: null, publishedAt: '2026-01-01T00:00:00Z',
    thumbnailUrl: 'https://i.ytimg.com/vi/y1/hq.jpg', url: 'https://www.youtube.com/watch?v=y1',
    embedUrl: 'https://www.youtube.com/embed/y1', channelTitle: '공식 채널', source: 'YOUTUBE',
  });

  const again = await videos({ contentId: '285', maxResults: '4' });
  assert.equal(calls.youtube.length, 1, 'second request is served from cache');
  assert.deepEqual(again.body.videos.map((v) => v.videoId), ['y1', 'y2', 'y3', 'y4']);
});

test('legacy tmdbId without a DB row uses the TMDB title for the YouTube fallback', async (t) => {
  const { calls, videos } = setup(t, {
    tmdbTitle: '미등록 작품',
    youtubeKey: FAKE_YOUTUBE_KEY,
    youtubeResponse: () => ({ ok: true, json: async () => youtubeSearchBody(['z1']) }),
  });
  const res = await videos({ tmdbId: '777', contentType: 'DRAMA' });
  assert.equal(res.body.source, 'YOUTUBE');
  assert.deepEqual(calls.tmdbDetail, [{ contentId: 777, contentType: 'DRAMA' }]);
  assert.equal(calls.youtube[0].searchParams.get('q'), '미등록 작품 공식 예고편');
});

test('YouTube quota errors return an empty list and pause further YouTube calls', async (t) => {
  const { calls, videos } = setup(t, {
    rows: [{ content_id: 1, tmdb_id: 11, content_type: 'MOVIE', title: 'A' }, { content_id: 2, tmdb_id: 22, content_type: 'MOVIE', title: 'B' }],
    youtubeKey: FAKE_YOUTUBE_KEY,
    youtubeResponse: () => ({ ok: false, status: 403, json: async () => ({ error: { errors: [{ reason: 'quotaExceeded' }] } }) }),
  });
  const first = await videos({ contentId: '1' });
  assert.equal(first.statusCode, 200);
  assert.deepEqual(first.body.videos, []);
  assert.equal(first.body.source, 'YOUTUBE_QUOTA_EXCEEDED');
  const second = await videos({ contentId: '2' });
  assert.equal(second.body.source, 'YOUTUBE_QUOTA_EXCEEDED');
  assert.equal(calls.youtube.length, 1);
});

test('other YouTube failures return an empty list with YOUTUBE_ERROR', async (t) => {
  const { videos } = setup(t, {
    rows: [{ content_id: 1, tmdb_id: 11, content_type: 'MOVIE', title: 'A' }],
    youtubeKey: FAKE_YOUTUBE_KEY,
    youtubeResponse: () => ({ ok: false, status: 500, json: async () => ({}) }),
  });
  const res = await videos({ contentId: '1' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.videos, []);
  assert.equal(res.body.source, 'YOUTUBE_ERROR');
});

test('detail page videos use the same YouTube fallback and item format', async (t) => {
  const pageDetail = {
    content: { contentId: 1234567, title: '범죄도시', contentType: 'MOVIE' },
    watchProviders: [], casts: [], videos: [], similarContents: [], source: 'TMDB',
  };
  const { calls, detail } = setup(t, {
    rows: [{ content_id: 285, tmdb_id: 1234567, content_type: 'MOVIE', title: '범죄도시' }],
    pageDetail,
    youtubeKey: FAKE_YOUTUBE_KEY,
    youtubeResponse: () => ({ ok: true, json: async () => youtubeSearchBody(['d1', 'd2']) }),
  });
  const res = await detail({ contentType: 'MOVIE', contentId: '285' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.videosSource, 'YOUTUBE');
  assert.equal(calls.youtube[0].searchParams.get('q'), '범죄도시 공식 예고편');
  assert.deepEqual(res.body.videos.map((v) => v.videoId), ['d1', 'd2']);
  assert.deepEqual(Object.keys(res.body.videos[0]).sort(), VIDEO_KEYS);
});

test('detail page keeps TMDB videos and reports videosSource TMDB', async (t) => {
  const { calls, detail } = setup(t, {
    rows: [{ content_id: 285, tmdb_id: 1234567, content_type: 'MOVIE', title: '범죄도시' }],
    pageDetail: { content: { contentId: 1234567, title: '범죄도시' }, videos: [tmdbVideo('t1')], source: 'TMDB' },
    youtubeKey: FAKE_YOUTUBE_KEY,
  });
  const res = await detail({ contentType: 'MOVIE', contentId: '285' });
  assert.equal(res.body.videosSource, 'TMDB');
  assert.deepEqual(res.body.videos.map((v) => v.videoId), ['t1']);
  assert.equal(calls.youtube.length, 0);
});
