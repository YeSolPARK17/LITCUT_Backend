const test = require('node:test');
const assert = require('node:assert/strict');
const { getHomeView } = require('../services/homeService');
const { createHomeOnboardingAdapter } = require('../services/homeOnboardingAdapter');
const { createInterestedSimilarContents } = require('../services/interestedSimilarContents');
const { createHomeRepository } = require('../repositories/homeRepository');

// Home tier INTERESTED_SIMILAR: TMDB /recommendations of the onboarding interested (liked) titles.
// In-memory content table + user_content_status; TMDB is replaced. No real DB or network.

const makeStore = ({ dbContents, statusContentIds = [] }) => {
  let nextId = 1000;
  const contents = dbContents.map((c) => ({ ...c }));
  const visible = (c, contentType, excludeIds) => c.content_type === contentType
    && !statusContentIds.includes(c.content_id) && !excludeIds.map(String).includes(String(c.content_id));
  const repository = {
    async getUserById() { return { user_id: '7', nickname: 'n' }; },
    async getRecentRecord() { return null; },
    async getNewContents() { return []; },
    async getPopularContents() { return []; },
    async getPopularCandidates() { return []; },
    async getOnboardingCandidates({ contentType, genreIds, excludeIds, limit }) {
      return contents.filter((c) => visible(c, contentType, excludeIds) && c.genre_ids?.some((g) => genreIds.includes(g)))
        .slice(0, limit).map((c) => ({ ...c, matched_genres: '드라마', ott_match: 0 }));
    },
    async getContentRefsByIds(ids) {
      return contents.filter((c) => ids.map(String).includes(String(c.content_id)))
        .map(({ content_id, tmdb_id, content_type, title }) => ({ content_id, tmdb_id, content_type, title }));
    },
    async upsertTmdbContents(items) {
      for (const item of items) {
        if (!contents.some((c) => c.tmdb_id === item.contentId && c.content_type === item.contentType)) {
          contents.push({ content_id: nextId++, tmdb_id: item.contentId, title: item.title, content_type: item.contentType });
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
  return { repository, contents, idOf: (tmdbId, type) => contents.find((c) => c.tmdb_id === tmdbId && c.content_type === type)?.content_id };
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

const rec = (tmdbId, contentType, originalLanguage = 'ko') => ({ contentId: tmdbId, title: `작품${tmdbId}`, contentType, originalLanguage });

// Liked titles: drama 사랑의 불시착 (internal 1, TMDB 94796), drama 미생 (2, 61578), movie 기생충 (3, 496243).
const liked = () => [
  { content_id: 1, tmdb_id: 94796, title: '사랑의 불시착', content_type: 'DRAMA' },
  { content_id: 2, tmdb_id: 61578, title: '미생', content_type: 'DRAMA' },
  { content_id: 3, tmdb_id: 496243, title: '기생충', content_type: 'MOVIE' },
  { content_id: 4, tmdb_id: 4000, title: '장르 드라마', content_type: 'DRAMA', genre_ids: ['3'] },
];

const tmdbRecs = {
  94796: [rec(101, 'DRAMA'), rec(102, 'DRAMA'), rec(901, 'DRAMA', 'th'), rec(103, 'DRAMA')],
  61578: [rec(201, 'DRAMA'), rec(102, 'DRAMA'), rec(902, 'DRAMA', 'ja')],
  496243: [rec(301, 'MOVIE'), rec(903, 'MOVIE', 'en'), rec(302, 'MOVIE')],
};

const setup = ({ store, fetchTmdb = async ({ tmdbId }) => tmdbRecs[tmdbId] || [] } = {}) => {
  const cache = makeCache();
  const calls = [];
  const interestedSimilar = createInterestedSimilarContents({
    fetchTmdb: async (args) => { calls.push(`${args.contentType}:${args.tmdbId}`); return fetchTmdb(args); },
    repository: store.repository,
    cache,
  });
  return { interestedSimilar, cache, calls };
};

const onboardingOf = (interestedContentIds, extra = {}) => createHomeOnboardingAdapter({ getOnboarding: async () => ({
  status: 'COMPLETED',
  preferences: { preferredContentType: 'BOTH', genreIds: ['3'], ottIds: [], interestedContentIds, moodCodes: ['HEALING'], ...extra },
}) });
const noKoreanPopular = { getContentIds: async () => [] };
const home = (store, interestedSimilar, interested) => getHomeView({
  userId: '7', repository: store.repository, onboardingAdapter: onboardingOf(interested), koreanPopular: noKoreanPopular, interestedSimilar,
});

test('liked titles come first, before onboarding genres, with a reason naming the liked title', async () => {
  const store = makeStore({ dbContents: liked() });
  const { interestedSimilar } = setup({ store });
  const view = await home(store, interestedSimilar, ['1', '2', '3']);

  const dramas = view.recommendedDramas;
  // Korean first, liked titles taking turns: 101 (불시착), 201 (미생), 102 (불시착), 103 (불시착), then non-Korean 901, 902.
  assert.deepEqual(dramas.slice(0, 6).map((d) => d.contentId), [101, 201, 102, 103, 901, 902].map((t) => store.idOf(t, 'DRAMA')));
  assert.equal(dramas[0].recommendationSource, 'INTERESTED_SIMILAR');
  assert.equal(dramas[0].reason, '좋아하신 사랑의 불시착과 비슷해요');
  assert.equal(dramas[1].reason, '좋아하신 미생과 비슷해요');
  assert.equal(dramas[2].reason, '좋아하신 사랑의 불시착과 비슷해요', '102 came from both; the first liked title wins');
  // Onboarding genre tier tops up after the liked titles.
  assert.equal(dramas[6].contentId, 4);
  assert.equal(dramas[6].recommendationSource, 'ONBOARDING_PREFERENCE');
  assert.deepEqual(view.recommendationSections.recommendedDramas.origins, ['INTERESTED_SIMILAR', 'ONBOARDING']);
  assert.deepEqual(view.recommendationSections.recommendedDramas.sources, ['INTERESTED_SIMILAR', 'ONBOARDING_PREFERENCE']);
  assert.equal(view.recommendationSources.recommendedDramas, 'INTERESTED_SIMILAR');

  // Movies use only the liked movie.
  assert.deepEqual(view.recommendedMovies.map((m) => m.contentId), [301, 302, 903].map((t) => store.idOf(t, 'MOVIE')));
  assert.equal(view.recommendedMovies[0].reason, '좋아하신 기생충과 비슷해요');
  // Internal IDs, never TMDB IDs.
  assert.ok(view.recommendedDramas.slice(0, 6).every((d) => d.contentId >= 1000));
});

test('existing exclusions still apply: liked titles themselves and titles with a status row', async () => {
  const store = makeStore({ dbContents: [...liked(), { content_id: 5, tmdb_id: 101, title: '이미 본 작품', content_type: 'DRAMA' }], statusContentIds: [5] });
  // TMDB recommends a liked title (94796) and an already-watched one (101).
  const { interestedSimilar } = setup({ store, fetchTmdb: async ({ tmdbId }) => (tmdbId === 61578 ? [rec(94796, 'DRAMA'), rec(101, 'DRAMA'), rec(201, 'DRAMA')] : []) });
  const view = await home(store, interestedSimilar, ['1', '2']);
  const ids = view.recommendedDramas.map((d) => d.contentId);
  assert.ok(!ids.includes(1), 'liked title is not recommended back');
  assert.ok(!ids.includes(5), 'title with a status row is excluded');
  assert.equal(ids[0], store.idOf(201, 'DRAMA'));
});

test('per-title results are cached for 24 hours and shared by all users', async () => {
  const store = makeStore({ dbContents: liked() });
  const { interestedSimilar, cache, calls } = setup({ store });
  await home(store, interestedSimilar, ['1']);
  await home(store, interestedSimilar, ['1', '2']); // another user: only 미생 is new
  assert.deepEqual(calls, ['DRAMA:94796', 'DRAMA:61578']);
  cache.advance(23 * 60 * 60 * 1000);
  await home(store, interestedSimilar, ['1']);
  assert.equal(calls.length, 2);
  cache.advance(2 * 60 * 60 * 1000);
  await home(store, interestedSimilar, ['1']);
  assert.equal(calls.length, 3);
});

test('a TMDB failure skips only that liked title; all failing skips just this tier', async () => {
  const store = makeStore({ dbContents: liked() });
  const failing = setup({ store, fetchTmdb: async ({ tmdbId }) => { if (tmdbId === 94796) throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }); return tmdbRecs[tmdbId]; } });
  const partial = await home(store, failing.interestedSimilar, ['1', '2']);
  assert.equal(partial.recommendedDramas[0].reason, '좋아하신 미생과 비슷해요');

  const allFail = setup({ store, fetchTmdb: async () => { throw new Error('down'); } });
  const view = await home(store, allFail.interestedSimilar, ['1', '2']);
  assert.equal(view.recommendedDramas[0].contentId, 4, 'onboarding tier still fills the row');
  assert.deepEqual(view.recommendationSections.recommendedDramas.origins, ['ONBOARDING']);
  // Failure cached for 5 minutes: no retry on the next request.
  await home(store, allFail.interestedSimilar, ['1', '2']);
  assert.equal(allFail.calls.length, 2);
  allFail.cache.advance(6 * 60 * 1000);
  await home(store, allFail.interestedSimilar, ['1', '2']);
  assert.equal(allFail.calls.length, 4);
});

test('no liked titles: the tier is not applied and nothing is fetched', async () => {
  const store = makeStore({ dbContents: liked() });
  const { interestedSimilar, calls } = setup({ store });
  const view = await home(store, interestedSimilar, []);
  assert.deepEqual(calls, []);
  assert.ok(!view.recommendationSections.recommendedDramas.origins.includes('INTERESTED_SIMILAR'));
});

test('at most 5 liked titles per content type are used, in the stored order', async () => {
  const many = Array.from({ length: 7 }, (_, i) => ({ content_id: 10 + i, tmdb_id: 7000 + i, title: `좋아한 ${i}`, content_type: 'DRAMA' }));
  const store = makeStore({ dbContents: many });
  const { interestedSimilar, calls } = setup({ store, fetchTmdb: async () => [] });
  await home(store, interestedSimilar, many.map((m) => String(m.content_id)).reverse());
  assert.deepEqual(calls, ['DRAMA:7006', 'DRAMA:7005', 'DRAMA:7004', 'DRAMA:7003', 'DRAMA:7002']);
});

test('reason particle: 과 after a final consonant (digits read in Korean), otherwise 와', async () => {
  const titles = { 1: '도깨비', 2: '응답하라 1988', 3: 'Parasite', 4: '스물다섯 스물하나 2' };
  const store = makeStore({ dbContents: Object.entries(titles).map(([id, title]) => ({ content_id: Number(id), tmdb_id: Number(id) * 10, title, content_type: 'DRAMA' })) });
  const { interestedSimilar } = setup({ store, fetchTmdb: async ({ tmdbId }) => [rec(tmdbId + 1, 'DRAMA')] });
  const view = await home(store, interestedSimilar, ['1', '2', '3', '4']);
  assert.deepEqual(view.recommendedDramas.map((d) => d.reason), [
    '좋아하신 도깨비와 비슷해요', '좋아하신 응답하라 1988과 비슷해요', '좋아하신 Parasite와 비슷해요', '좋아하신 스물다섯 스물하나 2와 비슷해요',
  ]);
});

test('getRecommendationsFromTmdb calls /recommendations and puts Korean originals first', async (t) => {
  const tmdbPath = require.resolve('../services/tmdbClient');
  delete require.cache[tmdbPath];
  const oldFetch = global.fetch;
  const oldKey = process.env.TMDB_API_KEY;
  process.env.TMDB_API_KEY = 'synthetic-test-key';
  const urls = [];
  global.fetch = async (input) => {
    urls.push(new URL(input));
    return { ok: true, json: async () => ({ results: [
      { id: 1, name: 'Thai', original_language: 'th' }, { id: 2, name: '한국', original_language: 'ko' }, { id: 0, name: 'bad' },
    ] }) };
  };
  t.after(() => {
    global.fetch = oldFetch;
    if (oldKey === undefined) delete process.env.TMDB_API_KEY; else process.env.TMDB_API_KEY = oldKey;
    delete require.cache[tmdbPath];
  });
  const { getRecommendationsFromTmdb } = require('../services/tmdbClient');
  const list = await getRecommendationsFromTmdb({ contentType: 'DRAMA', tmdbId: 94796 });
  assert.equal(urls[0].pathname, '/3/tv/94796/recommendations');
  assert.deepEqual(list.map((c) => [c.contentId, c.originalLanguage]), [[2, 'ko'], [1, 'th']]);
});

test('getContentRefsByIds reads TMDB identity and title of the liked titles', async () => {
  const calls = [];
  const repository = createHomeRepository({ query: async (sql, params) => { calls.push({ sql, params }); return [[]]; } });
  await repository.getContentRefsByIds(['3', '1']);
  assert.match(calls[0].sql, /SELECT content_id, tmdb_id, content_type, title\s+FROM content\s+WHERE deleted_at IS NULL\s+AND content_id IN \(\?, \?\)/);
  assert.deepEqual(calls[0].params, ['3', '1']);
  assert.deepEqual(await repository.getContentRefsByIds([]), []);
});
