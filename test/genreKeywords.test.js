const test = require('node:test');
const assert = require('node:assert/strict');
const { dramaKeywordDiscovers, DRAMA_KEYWORDS_BY_GENRE } = require('../services/genreKeywords');
const emotionMapping = require('../config/emotionMapping.json');
const { buildHomeRows } = require('../services/homeRows');
const { createExploreService } = require('../services/exploreService');
const { createContentFacts } = require('../services/contentFacts');

// No rotation and all candidates shown, so these tests can compare exact titles and items
// (rotation: test/recommendationCopy.test.js).
const fixedCopy = require('../services/recommendationCopy').createRecommendationCopy({ ...require('../config/recommendationCopy.json'), displayLimit: 10 }, { rotation: false });

// Romance dramas: TMDB TV has no Romance genre, so the onboarding-genre row/section finds them by
// the 설렘 keyword IDs. Synthetic DB and TMDB; no network.

const makeCache = () => {
  const store = new Map();
  return { get: (key) => store.get(key) ?? null, set: (key, value) => store.set(key, value) };
};
const ROMANCE_KEYWORDS = '9840|157303|128|386551|182325';

test('romance reuses the checked 설렘 drama keyword IDs; Korean first, then any language; other genres none', () => {
  assert.deepEqual(DRAMA_KEYWORDS_BY_GENRE.로맨스, emotionMapping.emotions['1'].keywordIds.DRAMA);
  assert.deepEqual(dramaKeywordDiscovers('로맨스'), [
    { with_keywords: ROMANCE_KEYWORDS, without_genres: '16,10762,10763,10764,10767', with_original_language: 'ko' },
    { with_keywords: ROMANCE_KEYWORDS, without_genres: '16,10762,10763,10764,10767' },
  ]);
  assert.deepEqual(dramaKeywordDiscovers('스릴러'), []);
  assert.deepEqual(dramaKeywordDiscovers(undefined), []);
});

// genre 2 = 로맨스 (movies only in content_genre, as in production), genre 6 = 스릴러.
const world = () => {
  const contents = new Map();
  const add = (row) => contents.set(String(row.content_id), row);
  [1, 2, 3].forEach((id) => add({ content_id: id, tmdb_id: 900 + id, title: `로맨스영화${id}`, content_type: 'MOVIE', popularity: 50 - id, genre_ids: [2], genre_names: ['로맨스'] }));
  [4, 5, 6].forEach((id) => add({ content_id: id, tmdb_id: 900 + id, title: `스릴러${id}`, content_type: 'DRAMA', popularity: 50 - id, genre_ids: [6], genre_names: ['스릴러'] }));
  let nextId = 100;
  const discoverCalls = [];
  const repository = {
    async getRecordedContentIds() { return ['103']; },
    async getGenreNames(ids) { return ids.map((id) => ({ genre_id: id, genre_name: { 2: '로맨스', 6: '스릴러' }[id] })); },
    async getAnimationGenreIds() { return ['5']; },
    async getContentIdsInGenres() { return []; },
    async getOnboardingCandidates({ contentType, genreIds: [genreId], excludeIds, limit }) {
      return [...contents.values()].filter((c) => c.content_type === contentType && c.genre_ids?.includes(Number(genreId))
        && !excludeIds.includes(String(c.content_id))).slice(0, limit)
        .map((c) => ({ ...c, matched_genres: c.genre_names[c.genre_ids.indexOf(Number(genreId))] }));
    },
    async upsertTmdbContents(items) {
      for (const item of items) {
        if (![...contents.values()].some((c) => c.tmdb_id === item.contentId && c.content_type === item.contentType)) {
          add({ content_id: nextId++, tmdb_id: item.contentId, title: item.title, content_type: item.contentType, popularity: 1 });
        }
      }
    },
    async findContentIdsByTmdbIds({ contentType, tmdbIds }) {
      return [...contents.values()].filter((c) => c.content_type === contentType && tmdbIds.includes(c.tmdb_id));
    },
    async getCardsByIds(ids) { return ids.map((id) => contents.get(String(id))).filter(Boolean); },
    async getUserById() { return { nickname: '예솔' }; },
  };
  // Korean request -> 5001..5003 (100..102 after upsert), any language -> 5004 (103, recorded) and 5005.
  const discover = async ({ contentType, params }) => {
    discoverCalls.push({ contentType, params });
    if (contentType === 'DRAMA' && params.with_keywords) {
      const ids = params.with_original_language === 'ko' ? [5001, 5002, 5003] : [5003, 5004, 5005];
      return ids.map((id) => ({ contentId: id, contentType, title: `로맨스드라마${id}`, genreIds: [18] }));
    }
    return [];
  };
  return { repository, discover, discoverCalls, contents };
};

const onboarding = (overrides = {}) => ({
  status: 'COMPLETED', preferredContentType: 'BOTH', genreIds: [2], ottIds: [], interestedContentIds: [], ...overrides,
});

test('home row 4: romance dramas come from the keyword discover, alternating with romance movies', async () => {
  const w = world();
  const rows = await buildHomeRows({ copy: fixedCopy,
    userId: '7',
    user: { nickname: '예솔' },
    onboarding: onboarding(),
    repository: w.repository,
    commonRows: { async getRow() { return []; } },
    interestedSimilar: { async getCandidates() { return []; } },
    cache: makeCache(),
    facts: createContentFacts({ cache: makeCache() }),
    discover: w.discover,
  });
  const row = rows.find((r) => r.key === 'ONBOARDING_GENRE');
  assert.equal(row.title, '예솔님이 좋아하는 로맨스 작품');
  assert.deepEqual(row.items.map((i) => [i.contentId, i.contentType]), [
    [1, 'MOVIE'], [100, 'DRAMA'], [2, 'MOVIE'], [101, 'DRAMA'], [3, 'MOVIE'], [102, 'DRAMA'], [104, 'DRAMA'],
  ], 'Korean dramas first, recorded 103 left out, duplicate 5003 once');
  assert.deepEqual(w.discoverCalls.map((c) => [c.contentType, c.params.with_keywords, c.params.with_original_language]), [
    ['DRAMA', ROMANCE_KEYWORDS, 'ko'], ['DRAMA', ROMANCE_KEYWORDS, undefined],
  ]);
});

test('home row 4: no keyword discover for genres TMDB TV has, or when the user wants movies only', async () => {
  for (const [overrides, label] of [[{ genreIds: [6] }, 'thriller'], [{ preferredContentType: 'MOVIE' }, 'movies only']]) {
    const w = world();
    await buildHomeRows({ copy: fixedCopy,
      userId: '7', user: null, onboarding: onboarding(overrides), repository: w.repository,
      commonRows: { async getRow() { return []; } }, interestedSimilar: { async getCandidates() { return []; } },
      cache: makeCache(), facts: createContentFacts({ cache: makeCache() }), discover: w.discover,
    });
    assert.deepEqual(w.discoverCalls, [], label);
  }
});

const exploreFor = (w, { ottIds }) => createExploreService({ copy: fixedCopy,
  repository: w.repository,
  explore: {
    async getGenres(ids) { return ids.map((id) => ({ genre_id: id, genre_name: { 2: '로맨스', 6: '스릴러' }[id] })); },
    // Production rows for 로맨스: MOVIE only.
    async getTmdbGenreMapping() { return [{ content_type: 'MOVIE', tmdb_genre_id: 10749, genre_id: 2 }]; },
    async getEmotionRecords() { return []; },
  },
  onboardingAdapter: { async getOnboardingPreferences() { return onboarding({ ottIds }); } },
  ott: {
    async resolveUserOtts(ids) {
      return ids.length
        ? { applied: true, ottIds: ['1'], names: ['넷플릭스'], tmdbProviderIds: [8], mapping: null }
        : { applied: false, ottIds: [], names: [], tmdbProviderIds: [], mapping: null };
    },
    createBudget: () => ({ remaining: 10 }),
    async classify(cards) { return new Map(cards.map((c) => [String(c.content_id), { status: 'AVAILABLE', ottNames: ['넷플릭스'] }])); },
  },
  discover: w.discover,
  getSimilarByGroup: async () => [],
  getHomeShownIds: () => [],
  cache: makeCache(),
  facts: createContentFacts({ cache: makeCache() }),
});

test('explore section 1: romance dramas by keywords on the user OTTs, reason names the genre', async () => {
  const w = world();
  const view = await exploreFor(w, { ottIds: ['1'] }).getExploreView({ userId: '7' });
  const section = view.sections[0];
  assert.equal(section.title, '예솔님 취향의 로맨스');
  assert.ok(section.items.some((i) => i.contentType === 'DRAMA'), 'dramas are in the section');
  const drama = section.items.find((i) => i.contentId === 100);
  assert.equal(drama.reason, '로맨스');
  assert.equal(section.items.find((i) => i.contentId === 1).reason, null, 'DB movie without genres text');

  const movieCall = w.discoverCalls.find((c) => c.contentType === 'MOVIE');
  assert.equal(movieCall.params.with_genres, '10749');
  const dramaCalls = w.discoverCalls.filter((c) => c.contentType === 'DRAMA');
  assert.deepEqual(dramaCalls.map((c) => [c.params.with_keywords, c.params.with_original_language, c.params.with_watch_providers]), [
    [ROMANCE_KEYWORDS, 'ko', '8'], [ROMANCE_KEYWORDS, undefined, '8'],
  ]);
  assert.ok(dramaCalls.every((c) => !c.params.with_genres));
});

test('explore section 1: without an OTT filter the romance keyword discover still runs (movies stay DB-only)', async () => {
  const w = world();
  const view = await exploreFor(w, { ottIds: [] }).getExploreView({ userId: '7' });
  assert.ok(view.sections[0].items.some((i) => i.contentType === 'DRAMA'));
  assert.deepEqual(w.discoverCalls.map((c) => [c.contentType, c.params.with_watch_providers]), [['DRAMA', undefined], ['DRAMA', undefined]]);
});

test('explore section 1: a conditional mapping (Adventure -> 액션) gets its own discover without Family/Animation', async () => {
  const w = world();
  const service = createExploreService({ copy: fixedCopy,
    repository: w.repository,
    explore: {
      async getGenres(ids) { return ids.map((id) => ({ genre_id: id, genre_name: '액션' })); },
      async getTmdbGenreMapping() {
        return [
          { content_type: 'MOVIE', tmdb_genre_id: 28, genre_id: 1, skip_if_tmdb_genre_ids: null },
          { content_type: 'MOVIE', tmdb_genre_id: 12, genre_id: 1, skip_if_tmdb_genre_ids: '10751,16' },
          { content_type: 'DRAMA', tmdb_genre_id: 10759, genre_id: 1, skip_if_tmdb_genre_ids: null },
        ];
      },
      async getEmotionRecords() { return []; },
    },
    onboardingAdapter: { async getOnboardingPreferences() { return onboarding({ genreIds: [1], ottIds: ['1'] }); } },
    ott: {
      async resolveUserOtts() { return { applied: true, ottIds: ['1'], names: ['넷플릭스'], tmdbProviderIds: [8], mapping: null }; },
      createBudget: () => ({ remaining: 10 }),
      async classify(cards) { return new Map(cards.map((c) => [String(c.content_id), { status: 'AVAILABLE', ottNames: [] }])); },
    },
    discover: w.discover,
    getSimilarByGroup: async () => [],
    getHomeShownIds: () => [],
    cache: makeCache(),
    facts: createContentFacts({ cache: makeCache() }),
  });
  await service.getExploreView({ userId: '7' });
  assert.deepEqual(w.discoverCalls.map((c) => [c.contentType, c.params.with_genres, c.params.without_genres]), [
    ['MOVIE', '28', '16'],
    ['MOVIE', '12', '16,10751'],
    ['DRAMA', '10759', '16,10762,10763,10764,10767'],
  ]);
});
