const test = require('node:test');
const assert = require('node:assert/strict');
const { withTmdbDetail } = require('./helpers/tmdbDetailFixture');
const { pickDisplayTitle, isLatinTitle } = require('../utils/contentTitle');
const { createContentFacts } = require('../services/contentFacts');
const { createRecommendationFilter } = require('../services/recommendationFilter');
const { buildHomeRows } = require('../services/homeRows');
const { createExploreService } = require('../services/exploreService');
const { createHomeRepository } = require('../repositories/homeRepository');

// Card filter: Korean title, else English title, else dropped; animation dropped unless picked.

const makeCache = () => {
  const store = new Map();
  return { get: (key) => store.get(key) ?? null, set: (key, value) => store.set(key, value) };
};
const ok = (body) => ({ ok: true, json: async () => body });

test('display title: Korean, else English, else none', () => {
  assert.equal(pickDisplayTitle({ title: '오징어 게임' }), '오징어 게임');
  assert.equal(pickDisplayTitle({ title: '女子와 비' }), '女子와 비', 'any Hangul counts as Korean');
  assert.equal(pickDisplayTitle({ title: '進撃の巨人', englishTitle: 'Attack on Titan' }), 'Attack on Titan');
  assert.equal(pickDisplayTitle({ title: 'Judging Amy' }), 'Judging Amy', 'a Latin title is used as is');
  assert.equal(pickDisplayTitle({ title: '進撃の巨人', englishTitle: '進撃の巨人' }), null, 'TMDB en-US fell back to the original');
  assert.equal(pickDisplayTitle({ title: '甄嬛传' }), null);
  assert.equal(isLatinTitle('1917'), false, 'digits alone are not a title in a language');
  assert.equal(isLatinTitle('Malhação'), true);
});

test('TMDB lists carry genre IDs and an English title; en-US is asked only when needed', async (t) => {
  await withTmdbDetail(t, {
    onFetch: (url) => {
      const english = url.searchParams.get('language') === 'en-US';
      if (url.pathname === '/3/movie/now_playing') {
        return ok({ results: [
          { id: 1, title: english ? 'Your Name.' : '君の名は。', original_title: '君の名は。', original_language: 'ja', genre_ids: [16, 10749] },
          { id: 2, title: english ? 'Oppenheimer' : '오펜하이머', original_title: 'Oppenheimer', original_language: 'en', genre_ids: [18] },
          { id: 3, title: english ? 'Some Show' : 'Some Show', original_title: 'Some Show', original_language: 'en' },
        ] });
      }
      throw new Error(`Unexpected synthetic request: ${url.pathname}`);
    },
  }, async (client, calls) => {
    const contents = await client.getHomeRowFromTmdb({ row: 'NOW_PLAYING' });
    assert.deepEqual(contents.map((c) => [c.title, c.englishTitle, c.genreIds]), [
      ['君の名は。', 'Your Name.', [16, 10749]],
      ['오펜하이머', 'Oppenheimer', [18]],
      ['Some Show', 'Some Show', []],
    ]);
    assert.equal(calls.filter((url) => url.searchParams.get('language') === 'en-US').length, 1);
  });

  await withTmdbDetail(t, {
    onFetch: (url) => {
      if (url.searchParams.get('language') === 'en-US') throw new Error('should not ask');
      return ok({ results: [{ id: 9, title: '기생충', original_title: '기생충', original_language: 'ko' }] });
    },
  }, async (client) => {
    const contents = await client.discoverFromTmdb({ contentType: 'MOVIE', params: {} });
    assert.equal(contents[0].englishTitle, null, 'all Korean: no en-US request');
  });
});

const filterRepository = ({ animationIds = [], genreIdsByContent = {} } = {}) => ({
  async getAnimationGenreIds() { return ['5']; },
  async getContentIdsInGenres({ contentIds, genreIds }) {
    return contentIds.filter((id) => (genreIdsByContent[id] || []).some((g) => genreIds.includes(String(g))));
  },
  animationIds,
});

test('filter: titles replaced or dropped, animation from content_genre or TMDB facts unless picked', async () => {
  const facts = createContentFacts({ cache: makeCache() });
  facts.remember('2', { title: '進撃の巨人', englishTitle: 'Attack on Titan', genreIds: [16] });
  facts.remember('3', { title: '甄嬛传', englishTitle: null, genreIds: [18] });
  facts.remember('6', { title: '花样年华', englishTitle: 'In the Mood for Love', genreIds: [18, 10749] });
  const repository = filterRepository({ genreIdsByContent: { 4: [5, 3] } });
  const rows = [
    { content_id: 1, title: '무빙' },
    { content_id: 2, title: '進撃の巨人' },
    { content_id: 3, title: '甄嬛传' },
    { content_id: 4, title: '건담' },
    { content_id: 5, title: 'Judging Amy' },
    { content_id: 6, title: '花样年华' },
    { content_id: 7, title: 'ノルウェイの森' },
  ];

  const notPicked = await createRecommendationFilter({ repository, facts }).forUser({ genreIds: [3] });
  assert.equal(notPicked.excludeAnimation, true);
  assert.deepEqual((await notPicked.apply(rows)).map((r) => [r.content_id, r.title]), [
    [1, '무빙'], [5, 'Judging Amy'], [6, 'In the Mood for Love'],
  ]);
  assert.deepEqual((await notPicked.apply(rows, { animation: false })).map((r) => r.content_id), [1, 2, 4, 5, 6], 'titles only');

  const picked = await createRecommendationFilter({ repository, facts }).forUser({ genreIds: ['5'] });
  assert.equal(picked.excludeAnimation, false);
  assert.deepEqual((await picked.apply(rows)).map((r) => [r.content_id, r.title]), [
    [1, '무빙'], [2, 'Attack on Titan'], [4, '건담'], [5, 'Judging Amy'], [6, 'In the Mood for Love'],
  ]);
});

test('filter still drops TMDB-known animation when the genre lookup fails', async () => {
  const facts = createContentFacts({ cache: makeCache() });
  facts.remember('2', { title: '귀멸의 칼날', genreIds: [16] });
  const filter = await createRecommendationFilter({
    repository: { async getAnimationGenreIds() { throw new Error('db down'); } },
    facts,
  }).forUser({ genreIds: [] });
  assert.deepEqual((await filter.apply([{ content_id: 1, title: '무빙' }, { content_id: 2, title: '귀멸의 칼날' }])).map((r) => r.content_id), [1]);
});

test('home rows: animation out of rows 4-5 but kept in rows 1-3; picked animation keeps it', async () => {
  const card = (id, extra = {}) => ({ content_id: id, title: `작품${id}`, content_type: 'DRAMA', popularity: 100 - id, ...extra });
  // genre 3 = SF, genre 5 = animation
  const dbContents = [
    card(1, { genre_ids: [3, 5], genre_names: ['SF', '애니메이션'] }),
    ...[2, 3, 4].map((id) => card(id, { genre_ids: [3], genre_names: ['SF'] })),
    card(9, { genre_ids: [5] }),
  ];
  const genreIdsByContent = Object.fromEntries(dbContents.map((c) => [String(c.content_id), c.genre_ids]));
  const repository = {
    ...filterRepository({ genreIdsByContent }),
    async getRecordedContentIds() { return []; },
    async getOnboardingCandidates({ genreIds, excludeIds, limit }) {
      return dbContents.filter((c) => c.genre_ids.includes(genreIds[0]) && !excludeIds.includes(String(c.content_id)))
        .slice(0, limit).map((c) => ({ ...c, matched_genres: c.genre_names[c.genre_ids.indexOf(genreIds[0])] }));
    },
  };
  const run = (genreIds) => buildHomeRows({
    userId: '7',
    user: { nickname: '예솔' },
    onboarding: { status: 'COMPLETED', preferredContentType: 'DRAMA', genreIds, ottIds: [], interestedContentIds: [] },
    repository,
    commonRows: { async getRow(row) { return row === 'POPULAR' ? [card(9)] : []; } },
    interestedSimilar: { async getCandidates() { return []; } },
    cache: makeCache(),
    facts: createContentFacts({ cache: makeCache() }),
  });

  const rows = await run([3]);
  assert.deepEqual(rows[0].items.map((i) => i.contentId), [9], 'common rows keep animation');
  assert.deepEqual(rows[3].items.map((i) => i.contentId), [2, 3, 4], 'SF row without the SF+animation title');

  const pickedRows = await run([3, 5]);
  assert.deepEqual(pickedRows[3].items.map((i) => i.contentId), [1, 2, 3, 4]);
});

test('explore: animation dropped and movie discover leaves out genre 16 unless picked', async () => {
  const contents = [
    { content_id: 11, tmdb_id: 111, title: '애니', content_type: 'MOVIE', popularity: 9, genre_ids: [5] },
    ...[12, 13, 14].map((id) => ({ content_id: id, tmdb_id: id * 10 + 1, title: `작품${id}`, content_type: 'MOVIE', popularity: 20 - id, genre_ids: [3] })),
  ];
  const byId = new Map(contents.map((c) => [String(c.content_id), c]));
  const genreIdsByContent = Object.fromEntries(contents.map((c) => [String(c.content_id), c.genre_ids]));
  const discoverCalls = [];
  const service = (genreIds) => createExploreService({
    repository: {
      ...filterRepository({ genreIdsByContent }),
      async getUserById() { return { nickname: '예솔' }; },
      async getRecordedContentIds() { return []; },
      async getCardsByIds(ids) { return ids.map((id) => byId.get(String(id))).filter(Boolean); },
      async getOnboardingCandidates({ genreIds: [genreId], limit }) {
        return contents.filter((c) => c.genre_ids.includes(genreId) || genreId === 3).slice(0, limit);
      },
      async upsertTmdbContents() {},
      async findContentIdsByTmdbIds() { return []; },
    },
    explore: {
      async getGenres(ids) { return ids.map((id) => ({ genre_id: id, genre_name: { 3: 'SF', 5: '애니메이션' }[id] })); },
      async getTmdbGenreMapping() { return null; },
      async getEmotionRecords() { return []; },
    },
    onboardingAdapter: { async getOnboardingPreferences() { return { status: 'COMPLETED', preferredContentType: 'MOVIE', genreIds, ottIds: ['1'], interestedContentIds: [] }; } },
    ott: {
      async resolveUserOtts() { return { applied: true, ottIds: ['1'], names: ['넷플릭스'], tmdbProviderIds: [8], mapping: null }; },
      createBudget: () => ({ remaining: 10 }),
      async classify(cards) { return new Map(cards.map((c) => [String(c.content_id), { status: 'AVAILABLE', ottNames: ['넷플릭스'] }])); },
    },
    discover: async ({ contentType, params }) => { discoverCalls.push({ contentType, params }); return []; },
    getSimilarByGroup: async () => [],
    getHomeShownIds: () => [],
    cache: makeCache(),
    facts: createContentFacts({ cache: makeCache() }),
  });

  const view = await service([3]).getExploreView({ userId: '7' });
  assert.deepEqual(view.sections[0].items.map((i) => i.contentId), [12, 13, 14]);
  assert.equal(discoverCalls.at(-1).params.without_genres, '16');

  discoverCalls.length = 0;
  const picked = await service([3, 5]).getExploreView({ userId: '7' });
  assert.ok(picked.sections[0].items.some((i) => i.contentId === 11));
  assert.equal(discoverCalls[0].params.without_genres, undefined);
});

test('repository: animation genre IDs from the mapping table, or by name before it exists', async () => {
  const calls = [];
  const repository = createHomeRepository({
    async query(sql) {
      calls.push(sql);
      if (sql.includes('tmdb_genre_mapping')) throw Object.assign(new Error('no table'), { code: 'ER_NO_SUCH_TABLE' });
      return [[{ genre_id: 5 }]];
    },
  });
  assert.deepEqual(await repository.getAnimationGenreIds(), ['5']);
  assert.match(calls[1], /genre_name = '애니메이션'/);
  assert.deepEqual(await repository.getContentIdsInGenres({ contentIds: [], genreIds: ['5'] }), []);
});
