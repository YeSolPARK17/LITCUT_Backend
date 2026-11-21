const test = require('node:test');
const assert = require('node:assert/strict');
const { withTmdbDetail } = require('./helpers/tmdbDetailFixture');
const { createHomeCommonRows } = require('../services/homeCommonRows');
const { buildHomeRows, getRecentlyShownContentIds } = require('../services/homeRows');
const { getHomeView } = require('../services/homeService');

// No rotation and all candidates shown, so these tests can compare exact titles and items
// (rotation: test/recommendationCopy.test.js).
const fixedCopy = require('../services/recommendationCopy').createRecommendationCopy({ ...require('../config/recommendationCopy.json'), displayLimit: 10 }, { rotation: false });

// Home rows (GET /home?layout=rows). TMDB, DB and cache are synthetic; no network or real DB.

const ok = (body) => ({ ok: true, json: async () => body });
const movie = (id, extra = {}) => ({ id, title: `M${id}`, ...extra });
const tv = (id, extra = {}) => ({ id, name: `T${id}`, ...extra });

const makeCache = () => {
  const store = new Map();
  return { get: (key) => store.get(key) ?? null, set: (key, value) => store.set(key, value), store };
};

const listResponder = (bodies) => (url) => {
  const key = `${url.pathname.replace('/3', '')}${url.searchParams.get('with_original_language') ? '?ko' : ''}`;
  if (!(key in bodies)) throw new Error(`Unexpected synthetic request: ${key}`);
  if (bodies[key] instanceof Error) throw bodies[key];
  return ok({ results: bodies[key] });
};

test('POPULAR row: Korean titles first, movie/TV alternate, variety TV and duplicates dropped', async (t) => {
  await withTmdbDetail(t, {
    onFetch: listResponder({
      '/discover/movie?ko': [movie(1), movie(2)],
      '/discover/tv?ko': [tv(10)],
      '/movie/popular': [movie(3), movie(1)],
      '/tv/popular': [tv(11, { genre_ids: [10767] }), tv(12, { genre_ids: [18] })],
    }),
  }, async (client, calls) => {
    const contents = await client.getHomeRowFromTmdb({ row: 'POPULAR' });
    assert.deepEqual(contents.map((c) => `${c.contentType}:${c.contentId}`), [
      'MOVIE:1', 'DRAMA:10', 'MOVIE:2', 'MOVIE:3', 'DRAMA:12',
    ]);
    const koTv = calls.find((url) => url.pathname === '/3/discover/tv');
    assert.equal(koTv.searchParams.get('without_genres'), '16,10762,10763,10764,10767');
  });
});

test('ON_AIR row: Korean discover window in KST first, then /tv/on_the_air; one failed stream is skipped', async (t) => {
  await withTmdbDetail(t, {
    onFetch: listResponder({
      '/discover/tv?ko': [tv(20)],
      '/tv/on_the_air': new Error('down'),
    }),
  }, async (client, calls) => {
    // 2026-10-23 16:00 UTC is 2026-10-24 01:00 in Korea.
    const contents = await client.getHomeRowFromTmdb({ row: 'ON_AIR', now: Date.UTC(2026, 9, 23, 16) });
    assert.deepEqual(contents.map((c) => c.contentId), [20]);
    const discover = calls.find((url) => url.pathname === '/3/discover/tv');
    assert.equal(discover.searchParams.get('air_date.lte'), '2026-10-24');
    assert.equal(discover.searchParams.get('air_date.gte'), '2026-10-17');
  });
});

test('home row throws only when every stream failed', async (t) => {
  await withTmdbDetail(t, { onFetch: listResponder({ '/movie/now_playing': new Error('down') }) }, async (client, calls) => {
    await assert.rejects(client.getHomeRowFromTmdb({ row: 'NOW_PLAYING' }), /down/);
    assert.equal(calls[0].searchParams.get('region'), 'KR');
  });
});

const makeCommonRepository = () => {
  const contents = [{ content_id: 5, tmdb_id: 1, content_type: 'MOVIE', title: 'M1' }];
  let nextId = 100;
  const calls = { upserts: 0 };
  return {
    contents,
    calls,
    async upsertTmdbContents(items) {
      calls.upserts += 1;
      for (const item of items) {
        if (!contents.some((c) => c.tmdb_id === item.contentId && c.content_type === item.contentType)) {
          contents.push({ content_id: nextId++, tmdb_id: item.contentId, content_type: item.contentType, title: item.title });
        }
      }
    },
    async findContentIdsByTmdbIds({ contentType, tmdbIds }) {
      return contents.filter((c) => c.content_type === contentType && tmdbIds.includes(c.tmdb_id));
    },
    async getCardsByIds(ids) {
      return ids.map((id) => contents.find((c) => String(c.content_id) === id)).filter(Boolean);
    },
  };
};

test('common row: TMDB order kept with internal IDs, MOVIE/DRAMA with the same TMDB number kept apart, cached', async () => {
  const repository = makeCommonRepository();
  const cache = makeCache();
  const fetchTmdb = async () => [
    { contentId: 1, contentType: 'DRAMA', title: 'T1' },
    { contentId: 1, contentType: 'MOVIE', title: 'M1' },
  ];
  const commonRows = createHomeCommonRows({ fetchTmdb, repository, cache, limit: 10 });
  const rows = await commonRows.getRow('POPULAR');
  assert.deepEqual(rows.map((r) => `${r.content_type}:${r.content_id}`), ['DRAMA:100', 'MOVIE:5']);
  await commonRows.getRow('POPULAR');
  assert.equal(repository.calls.upserts, 1, 'second call is served from the cache');
});

test('common row failure is cached briefly and reported as an error', async () => {
  let fetches = 0;
  const commonRows = createHomeCommonRows({
    fetchTmdb: async () => { fetches += 1; throw new Error('down'); },
    repository: makeCommonRepository(),
    cache: makeCache(),
  });
  await assert.rejects(commonRows.getRow('ON_AIR'), /down/);
  await assert.rejects(commonRows.getRow('ON_AIR'), /recently failed/);
  assert.equal(fetches, 1);
});

// Personal rows: in-memory content table; getOnboardingCandidates matches content.genre_ids.
const card = (id, type, extra = {}) => ({ content_id: id, title: `C${id}`, content_type: type, popularity: 100 - id, ...extra });
const makePersonalRepository = ({ dbContents, recorded = [] }) => ({
  async getRecordedContentIds() { return recorded.map(String); },
  async getOnboardingCandidates({ contentType, genreIds, excludeIds, limit }) {
    return dbContents.filter((c) => c.content_type === contentType && c.genre_ids?.includes(genreIds[0])
      && !excludeIds.includes(String(c.content_id)))
      .slice(0, limit).map((c) => ({ ...c, matched_genres: c.genre_names[c.genre_ids.indexOf(genreIds[0])] }));
  },
  async getContentRefsByIds(ids) {
    return dbContents.filter((c) => ids.map(String).includes(String(c.content_id)));
  },
  async getContentsByIds({ contentType, ids, excludeIds, limit }) {
    return ids.map((id) => dbContents.find((c) => String(c.content_id) === String(id)))
      .filter((c) => c && c.content_type === contentType && !excludeIds.includes(String(c.content_id))).slice(0, limit);
  },
});

const completed = (overrides = {}) => ({
  status: 'COMPLETED', preferredContentType: 'BOTH', genreIds: [], ottIds: [], interestedContentIds: [], ...overrides,
});

const fixedCommonRows = (byRow) => ({
  async getRow(row) {
    if (byRow[row] instanceof Error) throw byRow[row];
    return byRow[row] || [];
  },
});

test('home rows: five rows in order, titles from the copy config, personal rows avoid common/recorded/liked titles', async () => {
  const thrillers = [21, 22, 23, 24, 25, 26].map((id) => card(id, id % 2 ? 'MOVIE' : 'DRAMA', { genre_ids: [6], genre_names: ['스릴러'] }));
  const dbContents = [
    card(1, 'MOVIE', { genre_ids: [1], genre_names: ['액션'] }),
    ...thrillers,
    card(30, 'DRAMA', { title: '사랑의 불시착' }),
    card(31, 'DRAMA'), card(32, 'DRAMA'), card(33, 'DRAMA'), card(34, 'DRAMA'),
  ];
  const cache = makeCache();
  const rows = await buildHomeRows({ copy: fixedCopy,
    userId: '7',
    user: { nickname: '예솔' },
    onboarding: completed({ genreIds: [1, 6], interestedContentIds: ['30'] }),
    repository: makePersonalRepository({ dbContents, recorded: [24] }),
    commonRows: fixedCommonRows({ POPULAR: [card(21, 'MOVIE')], NOW_PLAYING: [], ON_AIR: new Error('down') }),
    interestedSimilar: {
      async getCandidates({ interestedContentIds }) {
        assert.deepEqual(interestedContentIds.map(String), ['30']);
        return [31, 32, 22, 33, 34].map((id) => ({ contentId: String(id), sourceTitle: '사랑의 불시착' }));
      },
    },
    cache,
  });

  assert.deepEqual(rows.map((r) => [r.key, r.status]), [
    ['POPULAR', 'OK'], ['NOW_PLAYING', 'EMPTY'], ['ON_AIR', 'ERROR'], ['ONBOARDING_GENRE', 'OK'], ['INTERESTED_SIMILAR', 'OK'],
  ]);
  assert.equal(rows[0].title, '많이 찾는 콘텐츠를 모아봤어요');
  assert.equal(rows[2].title, '지금 방영 중인 시리즈', 'a failed common row keeps its title; the app hides it by status');

  const genreRow = rows[3];
  assert.equal(genreRow.title, '예솔님이 좋아하는 스릴러 작품', '액션 has 1 candidate, 스릴러 has more');
  assert.equal(genreRow.titleId, 'home.onboardingGenre.1');
  assert.deepEqual(genreRow.items.map((i) => i.contentId), [22, 23, 25, 26], 'popularity order; 21 is on POPULAR, 24 is recorded');

  const likedRow = rows[4];
  assert.equal(likedRow.title, '〈사랑의 불시착〉을 좋아한다면, 이 작품도');
  assert.deepEqual(likedRow.anchor, { contentId: 30, title: '사랑의 불시착' });
  assert.deepEqual(likedRow.items.map((i) => i.contentId), [31, 32, 33, 34], '22 is already in the genre row');
  assert.equal(likedRow.items[0].detailPath, '/api/contents/DRAMA/31/detail');
  assert.equal(likedRow.items[0].reason, null);

  assert.deepEqual(getRecentlyShownContentIds('7', cache), ['21', '22', '23', '25', '26', '31', '32', '33', '34']);
});

test('genre row needs at least three candidates; otherwise EMPTY', async () => {
  const dbContents = [card(1, 'MOVIE', { genre_ids: [1], genre_names: ['액션'] }), card(2, 'MOVIE', { genre_ids: [1], genre_names: ['액션'] })];
  const rows = await buildHomeRows({ copy: fixedCopy,
    userId: '7', user: null, onboarding: completed({ genreIds: [1] }),
    repository: makePersonalRepository({ dbContents }), commonRows: fixedCommonRows({}), cache: makeCache(),
    interestedSimilar: { async getCandidates() { return []; } },
  });
  assert.equal(rows[3].status, 'EMPTY');
  assert.equal(rows[3].title, null);
  assert.equal(rows[4].status, 'EMPTY', 'no liked titles');
});

test('liked-title row falls through to the next liked title when the first has too few candidates', async () => {
  const dbContents = [
    card(30, 'MOVIE', { title: '기생충' }), card(40, 'DRAMA', { title: '도깨비' }),
    card(31, 'MOVIE'), card(41, 'DRAMA'), card(42, 'DRAMA'), card(43, 'DRAMA'),
  ];
  const rows = await buildHomeRows({ copy: fixedCopy,
    userId: '7', user: { nickname: ' ' }, onboarding: completed({ interestedContentIds: ['30', '40'] }),
    repository: makePersonalRepository({ dbContents }), commonRows: fixedCommonRows({}), cache: makeCache(),
    interestedSimilar: {
      async getCandidates({ contentType, interestedContentIds: [id] }) {
        if (id === 30) { assert.equal(contentType, 'MOVIE'); return [{ contentId: '31', sourceTitle: '기생충' }]; }
        return ['41', '42', '43'].map((contentId) => ({ contentId, sourceTitle: '도깨비' }));
      },
    },
  });
  assert.equal(rows[4].title, '〈도깨비〉를 좋아한다면, 이 작품도');
  assert.deepEqual(rows[4].items.map((i) => i.contentId), [41, 42, 43]);
});

test('personal rows report ONBOARDING_REQUIRED or ERROR (lookup failure), never touching the repository', async () => {
  for (const [status, expected] of [['REQUIRED', 'ONBOARDING_REQUIRED'], ['LEGACY_SKIPPED', 'ONBOARDING_REQUIRED'], ['UNAVAILABLE', 'ERROR']]) {
    const rows = await buildHomeRows({ copy: fixedCopy,
      userId: '7', user: null, onboarding: { ...completed(), status },
      repository: { async getRecordedContentIds() { return []; } },
      commonRows: fixedCommonRows({}), cache: makeCache(), interestedSimilar: {},
    });
    assert.deepEqual(rows.slice(3).map((r) => r.status), [expected, expected], status);
  }
});

test('GET /home keeps the old response unless layout=rows is asked for', async () => {
  const repository = {
    async getUserById() { return { user_id: '7', nickname: 'n' }; },
    async getRecentRecord() { return null; },
    async getNewContents() { return []; },
    async getPopularCandidates() { return []; },
    async getRecordedContentIds() { return []; },
  };
  const options = {
    userId: '7',
    repository,
    onboardingAdapter: { async getOnboardingPreferences() { return completed(); } },
    koreanPopular: { async getContentIds() { return []; } },
    interestedSimilar: { async getCandidates() { return []; } },
    commonRows: fixedCommonRows({}),
  };
  const legacy = await getHomeView(options);
  assert.equal('rows' in legacy, false);
  const withRows = await getHomeView({ ...options, layout: 'rows' });
  assert.deepEqual(withRows.rows.map((r) => r.key), ['POPULAR', 'NOW_PLAYING', 'ON_AIR', 'ONBOARDING_GENRE', 'INTERESTED_SIMILAR']);
  assert.deepEqual(Object.keys(withRows).filter((key) => key !== 'rows'), Object.keys(legacy));
});

test('TMDB 429 errors carry Retry-After in milliseconds; watch providers fold Netflix with Ads into Netflix', async (t) => {
  await withTmdbDetail(t, {
    onFetch: (url) => {
      if (url.pathname === '/3/tv/1/watch/providers') {
        return { ok: false, status: 429, headers: { get: (name) => (name === 'retry-after' ? '4' : null) }, text: async () => '' };
      }
      return ok({ results: { KR: { flatrate: [
        { provider_id: 1796, provider_name: 'Netflix Standard with Ads' }, { provider_id: 356, provider_name: 'wavve' },
      ] } } });
    },
  }, async (client) => {
    await assert.rejects(client.getWatchProviderIdsFromTmdb({ contentType: 'DRAMA', tmdbId: 1 }), (error) => error.status === 429 && error.retryAfterMs === 4000);
    assert.deepEqual(await client.getWatchProviderIdsFromTmdb({ contentType: 'MOVIE', tmdbId: 2 }), [8, 356]);
  });
});

test('age rule on the home rows: 19 works leave every row for a user under 19 or without a birth date', async () => {
  const { createAgeRatingPolicy } = require('../services/ageRatingPolicy');
  const ages = createAgeRatingPolicy({ env: {}, origins: { get: async () => new Map([['MOVIE:9022', { ageRating: '19' }], ['MOVIE:9021', { ageRating: '15' }]]) }, cache: makeCache(), warn: () => {} });
  const popular = [card(22, 'MOVIE', { tmdb_id: 9022 }), card(21, 'MOVIE', { tmdb_id: 9021 }), card(23, 'MOVIE', { tmdb_id: 9023 })];
  const build = (birthDate) => buildHomeRows({ copy: fixedCopy,
    userId: '7', user: null, onboarding: completed({ genreIds: [] }),
    repository: { ...makePersonalRepository({ dbContents: [] }), getUserBirthDate: async () => birthDate },
    commonRows: fixedCommonRows({ POPULAR: popular }), cache: makeCache(), ages,
    interestedSimilar: { async getCandidates() { return []; } },
  });
  assert.deepEqual((await build(null))[0].items.map((i) => i.contentId), [21, 23], 'no birth date: 19 out, unknown 23 after rated 21');
  assert.deepEqual((await build('2010-05-05'))[0].items.map((i) => i.contentId), [21, 23]);
  assert.deepEqual((await build('1990-05-05'))[0].items.map((i) => i.contentId), [21, 23, 22], 'adult: 19 last');
});

test('shipped limits (2026-11-21): a home row computes up to 20 and shows 10 of them', async () => {
  const shipped = require('../services/recommendationCopy').createRecommendationCopy(require('../config/recommendationCopy.json'), { rotation: false });
  const thrillers = Array.from({ length: 30 }, (_, i) => card(101 + i, i % 2 ? 'MOVIE' : 'DRAMA', { genre_ids: [6], genre_names: ['스릴러'] }));
  const asked = [];
  const repository = makePersonalRepository({ dbContents: thrillers });
  const getOnboardingCandidates = repository.getOnboardingCandidates;
  repository.getOnboardingCandidates = async (args) => { asked.push(args.limit); return getOnboardingCandidates(args); };
  const popular = Array.from({ length: 25 }, (_, i) => card(201 + i, 'MOVIE'));
  const rows = await buildHomeRows({ copy: shipped,
    userId: '7',
    user: { nickname: '예솔' },
    onboarding: completed({ genreIds: [6] }),
    repository,
    commonRows: fixedCommonRows({ POPULAR: popular }),
    interestedSimilar: { async getCandidates() { return []; } },
    cache: makeCache(),
  });
  assert.equal(rows[0].items.length, 10, 'common row: 10 shown');
  assert.equal(rows[3].items.length, 10, 'genre row: 10 shown');
  assert.deepEqual(rows[3].items.map((i) => i.contentId), Array.from({ length: 10 }, (_, i) => 101 + i), 'rotation off: the first 10 of 20');
  assert.ok(asked.every((limit) => limit === 40), 'genre candidates are read 20 x OVERFETCH 2 per type');
});
