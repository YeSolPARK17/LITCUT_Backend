const test = require('node:test');
const assert = require('node:assert/strict');
const { getHomeView, HOME_RECOMMENDATION_LIMIT } = require('../services/homeService');
const { createHomeOnboardingAdapter } = require('../services/homeOnboardingAdapter');
const { createKoreanPopularContents } = require('../services/koreanPopularContents');
const { createHomeRepository } = require('../repositories/homeRepository');

// Home cold start with a sparse DB (the real failure case): the content table has only a few
// titles, so the sections must be filled from the TMDB Korean popular list. No real DB/TMDB.

const tmdbItem = (tmdbId, contentType) => ({
  contentId: tmdbId, title: `${contentType}-${tmdbId}`, contentType, releaseYear: 2025, releaseDate: '2025-01-01',
  overview: '줄거리', posterUrl: null, popularity: 10, voteAverage: 7,
});

// In-memory content table + user_content_status, implementing the repository contract.
const makeStore = ({ dbContents = [], statusContentIds = [], recentRecord = null, failures = {} } = {}) => {
  let nextId = 1000;
  const contents = dbContents.map((c) => ({ ...c }));
  const calls = { upserts: 0 };
  const fail = (name) => { if (failures[name]) throw Object.assign(new Error(name), { code: failures[name] }); };
  const visible = (c, contentType, excludeIds) => c.content_type === contentType
    && !statusContentIds.includes(c.content_id) && !excludeIds.map(String).includes(String(c.content_id));
  const repository = {
    async getUserById() { fail('user'); return { user_id: '7', nickname: 'new' }; },
    async getRecentRecord() { fail('recent'); return recentRecord; },
    async getNewContents() { return []; },
    async getPopularContents() { return []; },
    async getOnboardingCandidates({ contentType, genreIds, excludeIds, limit }) {
      fail('onboarding');
      return contents.filter((c) => visible(c, contentType, excludeIds) && c.genre_ids?.some((g) => genreIds.includes(g)))
        .slice(0, limit).map((c) => ({ ...c, matched_genres: '드라마', ott_match: 0 }));
    },
    async getPopularCandidates({ contentType, excludeIds, limit }) {
      fail('popular');
      return contents.filter((c) => visible(c, contentType, excludeIds) && !c.from_tmdb).slice(0, limit);
    },
    async upsertTmdbContents(items) {
      fail('upsert');
      calls.upserts += 1;
      for (const item of items) {
        if (!contents.some((c) => c.tmdb_id === item.contentId && c.content_type === item.contentType)) {
          contents.push({ content_id: nextId++, tmdb_id: item.contentId, title: item.title, content_type: item.contentType, from_tmdb: true });
        }
      }
    },
    async findContentIdsByTmdbIds({ contentType, tmdbIds }) {
      return contents.filter((c) => c.content_type === contentType && tmdbIds.includes(c.tmdb_id))
        .map((c) => ({ content_id: c.content_id, tmdb_id: c.tmdb_id }));
    },
    async getContentsByIds({ contentType, ids, excludeIds, limit }) {
      return ids.map((id) => contents.find((c) => String(c.content_id) === String(id)))
        .filter((c) => c && visible(c, contentType, excludeIds)).slice(0, limit);
    },
  };
  return { repository, contents, calls };
};

const makeCache = () => {
  const store = new Map();
  let now = 0;
  return {
    get: (key) => { const e = store.get(key); return e && e.expiresAt > now ? e.value : null; },
    set: (key, value, ttl) => store.set(key, { value, expiresAt: now + ttl }),
    advance: (ms) => { now += ms; },
  };
};

const tmdbLists = { MOVIE: Array.from({ length: 30 }, (_, i) => tmdbItem(500 + i, 'MOVIE')), DRAMA: Array.from({ length: 30 }, (_, i) => tmdbItem(800 + i, 'DRAMA')) };

const setup = ({ store, fetchTmdb = async ({ contentType }) => tmdbLists[contentType] } = {}) => {
  const cache = makeCache();
  const tmdbCalls = [];
  const koreanPopular = createKoreanPopularContents({
    fetchTmdb: async (args) => { tmdbCalls.push(args.contentType); return fetchTmdb(args); },
    repository: store.repository,
    cache,
  });
  return { koreanPopular, cache, tmdbCalls };
};

const onboardingOf = (result) => createHomeOnboardingAdapter({ getOnboarding: async () => result });
const completed = (preferences = {}) => ({
  status: 'COMPLETED',
  preferences: { preferredContentType: 'BOTH', genreIds: ['3'], ottIds: ['8'], interestedContentIds: [], moodCodes: ['HEALING'], ...preferences },
});

// Sparse DB: two movies (one matching the onboarding genre) and no dramas.
const sparseDb = () => [
  { content_id: 1, tmdb_id: 11, title: '장르 영화', content_type: 'MOVIE', genre_ids: ['3'] },
  { content_id: 2, tmdb_id: 12, title: '다른 영화', content_type: 'MOVIE', genre_ids: ['9'] },
];

const assertFull = (view) => {
  for (const key of ['recommendedMovies', 'recommendedDramas']) {
    assert.equal(view[key].length, HOME_RECOMMENDATION_LIMIT, `${key} is full`);
    assert.equal(new Set(view[key].map((i) => i.contentId)).size, HOME_RECOMMENDATION_LIMIT, `${key} has no duplicates`);
    assert.equal(view.recommendationSections[key].count, HOME_RECOMMENDATION_LIMIT);
    assert.equal(view.recommendationSections[key].limit, HOME_RECOMMENDATION_LIMIT);
  }
};

test('state 1: no records + onboarding completed -> onboarding match first, Korean popular fills the rest', async () => {
  const store = makeStore({ dbContents: sparseDb() });
  const { koreanPopular } = setup({ store });
  const view = await getHomeView({ userId: '7', repository: store.repository, onboardingAdapter: onboardingOf(completed()), koreanPopular });

  assertFull(view);
  assert.equal(view.recentRecord, null);
  assert.equal(view.onboardingStatus, 'COMPLETED');
  assert.equal(view.recommendedMovies[0].contentId, 1);
  assert.equal(view.recommendedMovies[0].recommendationSource, 'ONBOARDING_PREFERENCE');
  assert.deepEqual(view.recommendationSections.recommendedMovies, {
    source: 'ONBOARDING_PREFERENCE', sources: ['ONBOARDING_PREFERENCE', 'POPULAR_FALLBACK'], origins: ['ONBOARDING', 'TMDB_KR_POPULAR'], count: 10, limit: 10,
  });
  assert.deepEqual(view.recommendationSections.recommendedDramas.origins, ['TMDB_KR_POPULAR']);
  assert.deepEqual(view.recommendationSources, { recommendedMovies: 'ONBOARDING_PREFERENCE', recommendedDramas: 'POPULAR_FALLBACK' });
  // Popular items carry internal content IDs (saved to the DB), never TMDB IDs.
  assert.ok(view.recommendedDramas.every((i) => i.contentId >= 1000));
});

test('state 2: no records + partial onboarding (no OTT, movies only) -> dramas are all Korean popular', async () => {
  const store = makeStore({ dbContents: sparseDb() });
  const { koreanPopular } = setup({ store });
  const view = await getHomeView({
    userId: '7', repository: store.repository, koreanPopular,
    onboardingAdapter: onboardingOf(completed({ preferredContentType: 'MOVIE', ottIds: [] })),
  });

  assertFull(view);
  assert.deepEqual(view.recommendationSections.recommendedMovies.origins, ['ONBOARDING', 'TMDB_KR_POPULAR']);
  assert.deepEqual(view.recommendationSections.recommendedDramas, {
    source: 'POPULAR_FALLBACK', sources: ['POPULAR_FALLBACK'], origins: ['TMDB_KR_POPULAR'], count: 10, limit: 10,
  });
});

test('state 3: no records + no onboarding data -> REQUIRED, both sections Korean popular', async () => {
  const store = makeStore({ dbContents: sparseDb() });
  const { koreanPopular } = setup({ store });
  const view = await getHomeView({ userId: '7', repository: store.repository, onboardingAdapter: onboardingOf(null), koreanPopular });

  assertFull(view);
  assert.equal(view.onboardingStatus, 'REQUIRED');
  assert.deepEqual(view.recommendationSources, { recommendedMovies: 'POPULAR_FALLBACK', recommendedDramas: 'POPULAR_FALLBACK' });
  assert.deepEqual(view.recommendationSections.recommendedMovies.origins, ['TMDB_KR_POPULAR']);
});

test('state 4: user with records -> recent record shown, recorded titles excluded, sections still full', async () => {
  const statusContentIds = [1];
  const store = makeStore({
    dbContents: sparseDb(),
    statusContentIds,
    recentRecord: { record_id: 9, record_type: 'OVERALL', content_id: 1, title: '장르 영화', content_type: 'MOVIE', description: '좋았다' },
  });
  const { koreanPopular } = setup({ store });
  // The first Korean popular movie gets a status row too (recorded/favorited) after the upsert.
  await koreanPopular.getContentIds('MOVIE');
  const firstPopular = store.contents.find((c) => c.tmdb_id === 500).content_id;
  statusContentIds.push(firstPopular);
  const view = await getHomeView({ userId: '7', repository: store.repository, onboardingAdapter: onboardingOf(completed()), koreanPopular });

  assertFull(view);
  assert.equal(view.recentRecord.recordId, '9');
  const movieIds = view.recommendedMovies.map((i) => i.contentId);
  assert.ok(!movieIds.includes(1), 'recorded title excluded');
  assert.ok(!movieIds.includes(firstPopular), 'title with a status row excluded');
  // RECORD tier is a placeholder for now: users with records fall through to onboarding/popular.
  assert.ok(!view.recommendationSections.recommendedMovies.origins.includes('RECORD'));
});

test('TMDB failure: DB popular tops up, response is still 200-shaped, source shows the fallback', async () => {
  const store = makeStore({ dbContents: sparseDb() });
  const { koreanPopular, tmdbCalls } = setup({ store, fetchTmdb: async () => { throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }); } });
  const view = await getHomeView({ userId: '7', repository: store.repository, onboardingAdapter: onboardingOf(null), koreanPopular });

  assert.deepEqual(view.recommendedMovies.map((i) => i.contentId), [1, 2]);
  assert.deepEqual(view.recommendationSections.recommendedMovies, {
    source: 'POPULAR_FALLBACK', sources: ['POPULAR_FALLBACK'], origins: ['DB_POPULAR'], count: 2, limit: 10,
  });
  // Nothing anywhere: empty list, but the source still says so.
  assert.deepEqual(view.recommendedDramas, []);
  assert.deepEqual(view.recommendationSections.recommendedDramas, { source: 'EMPTY', sources: [], origins: [], count: 0, limit: 10 });

  // The failure is cached briefly: the next home request does not call TMDB again.
  await getHomeView({ userId: '7', repository: store.repository, onboardingAdapter: onboardingOf(null), koreanPopular });
  assert.deepEqual(tmdbCalls.sort(), ['DRAMA', 'MOVIE']);
});

test('DB failures in every part still produce a home view (no 500)', async () => {
  const store = makeStore({ dbContents: sparseDb(), failures: { user: 'ECONNRESET', recent: 'ECONNRESET', onboarding: 'ECONNRESET', popular: 'ECONNRESET', upsert: 'ECONNRESET' } });
  const { koreanPopular } = setup({ store });
  const brokenOnboarding = createHomeOnboardingAdapter({ getOnboarding: async () => { throw Object.assign(new Error('down'), { code: 'ECONNRESET' }); } });
  const view = await getHomeView({ userId: '7', repository: store.repository, onboardingAdapter: brokenOnboarding, koreanPopular });

  assert.deepEqual(view.user, { userId: '7', nickname: null });
  assert.equal(view.recentRecord, null);
  assert.equal(view.onboardingStatus, 'UNAVAILABLE', 'a lookup failure must not redirect to onboarding');
  assert.deepEqual(view.recommendationSources, { recommendedMovies: 'EMPTY', recommendedDramas: 'EMPTY' });
});

test('Korean popular list: one TMDB build per content type for all users, cached 24h', async () => {
  const store = makeStore();
  const { koreanPopular, cache, tmdbCalls } = setup({ store });
  const [a, b] = await Promise.all([koreanPopular.getContentIds('MOVIE'), koreanPopular.getContentIds('MOVIE')]);
  assert.deepEqual(a, b);
  assert.equal(a.length, 30);
  assert.deepEqual(tmdbCalls, ['MOVIE'], 'concurrent requests share one build');
  assert.equal(store.calls.upserts, 1);

  cache.advance(23 * 60 * 60 * 1000);
  await koreanPopular.getContentIds('MOVIE');
  assert.equal(tmdbCalls.length, 1);
  cache.advance(2 * 60 * 60 * 1000);
  await koreanPopular.getContentIds('MOVIE');
  assert.equal(tmdbCalls.length, 2);
});

test('getKoreanPopularFromTmdb asks discover for Korean originals first, then any language, watch_region=KR', async (t) => {
  const tmdbPath = require.resolve('../services/tmdbClient');
  delete require.cache[tmdbPath];
  const oldFetch = global.fetch;
  const oldKey = process.env.TMDB_API_KEY;
  process.env.TMDB_API_KEY = 'synthetic-test-key';
  const urls = [];
  global.fetch = async (input) => {
    const url = new URL(input);
    urls.push(url);
    const lang = url.searchParams.get('with_original_language');
    const page = Number(url.searchParams.get('page'));
    if (!lang && page === 2) return { ok: false, status: 503, text: async () => 'down' };
    const base = lang ? 100 * page : 1000 * page;
    // Page 1 of "any language" repeats a Korean title, which must be deduplicated.
    const results = [{ id: base + 1, name: `t${base + 1}` }, { id: lang ? base + 2 : 101, name: 'dup' }];
    return { ok: true, json: async () => ({ results }) };
  };
  t.after(() => {
    global.fetch = oldFetch;
    if (oldKey === undefined) delete process.env.TMDB_API_KEY; else process.env.TMDB_API_KEY = oldKey;
    delete require.cache[tmdbPath];
  });

  const { getKoreanPopularFromTmdb } = require('../services/tmdbClient');
  const list = await getKoreanPopularFromTmdb({ contentType: 'DRAMA' });
  assert.equal(urls.length, 5);
  for (const url of urls) {
    assert.equal(url.pathname, '/3/discover/tv');
    assert.equal(url.searchParams.get('watch_region'), 'KR');
    assert.equal(url.searchParams.get('sort_by'), 'popularity.desc');
    assert.equal(url.searchParams.get('without_genres'), '16,10762,10763,10764,10767', 'no animation/kids/news/reality/talk in the drama row');
  }
  assert.deepEqual(urls.slice(0, 3).map((u) => u.searchParams.get('with_original_language')), ['ko', 'ko', 'ko']);
  assert.deepEqual(list.map((c) => c.contentId), [101, 102, 201, 202, 301, 302, 1001]);
  assert.ok(list.every((c) => c.contentType === 'DRAMA'));
});

test('getContentsByIds keeps the ranked order and applies the user/status exclusions', async () => {
  const calls = [];
  const repository = createHomeRepository({ query: async (sql, params) => { if (String(sql?.sql ?? sql).includes('information_schema')) return [[]]; calls.push({ sql, params }); return [[]]; } });
  await repository.getContentsByIds({ userId: '7', contentType: 'DRAMA', ids: ['30', '10'], excludeIds: ['10'], limit: 5 });
  const [{ sql, params }] = calls;
  assert.match(sql, /c\.content_id IN \(\?, \?\)/);
  assert.match(sql, /NOT EXISTS \(\s*SELECT 1\s*FROM user_content_status ucs\s*WHERE ucs\.user_id = \?/);
  assert.match(sql, /ORDER BY FIELD\(c\.content_id, \?, \?\)/);
  assert.deepEqual(params, ['DRAMA', '30', '10', '7', '10', '30', '10', 5]);
  assert.deepEqual(await repository.getContentsByIds({ userId: '7', contentType: 'DRAMA', ids: [], limit: 5 }), []);
});
