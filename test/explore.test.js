const test = require('node:test');
const assert = require('node:assert/strict');
const { createExploreService } = require('../services/exploreService');
const { createExploreOtt } = require('../services/exploreOtt');
const { createSimilarByGroup, getSimilarByGroup } = require('../services/similarByGroup');
const { createExploreRepository } = require('../repositories/exploreRepository');
const { canonicalProviderId } = require('../services/ottProviders');
const { createContentFacts } = require('../services/contentFacts');

// No rotation and all candidates shown, so these tests can compare exact titles and items
// (rotation: test/recommendationCopy.test.js).
const fixedCopy = require('../services/recommendationCopy').createRecommendationCopy({ ...require('../config/recommendationCopy.json'), displayLimit: 10 }, { rotation: false });

// Explore tab (GET /api/recommendations/explore). DB, TMDB, onboarding and the TF-IDF contract are
// synthetic; no network or real DB.

const makeCache = () => {
  const store = new Map();
  return { get: (key) => store.get(key) ?? null, set: (key, value) => store.set(key, value) };
};

const card = (id, type = 'DRAMA', extra = {}) => ({
  content_id: id, tmdb_id: 5000 + id, title: `C${id}`, content_type: type, popularity: 1000 - id, genres: '스릴러', ...extra,
});

const completed = (overrides = {}) => ({
  status: 'COMPLETED', preferredContentType: 'BOTH', genreIds: [6], ottIds: ['1'], interestedContentIds: [], ...overrides,
});

// content_ott rows: contentId -> [ottId]. Netflix is ott 1, TVING ott 2.
// genreNames: internal genre id -> name, for the RECORD_GENRE fallback (content.genre_ids are internal IDs there).
const makeWorld = ({ contents = [], recorded = [], contentOtt = {}, onboarding = completed(), emotionRecords = [], tmdbProviders = {}, recordAnchors = [], genreNames = {}, seedStatuses = [] } = {}) => {
  const calls = { emotionRecords: 0, recordAnchors: 0 };
  const byId = new Map(contents.map((c) => [String(c.content_id), c]));
  const inserted = [];
  const lookups = [];
  const repository = {
    async getUserById() { return { user_id: 7, nickname: '예솔' }; },
    async getRecordedContentIds() { return recorded.map(String); },
    async getCardsByIds(ids) { return ids.map((id) => byId.get(String(id))).filter(Boolean); },
    async getOnboardingCandidates({ contentType, genreIds, excludeIds, limit }) {
      return contents.filter((c) => c.content_type === contentType && c.genre_ids?.includes(genreIds[0])
        && !excludeIds.includes(String(c.content_id))).slice(0, limit);
    },
    async upsertTmdbContents() {},
    async findContentIdsByTmdbIds({ contentType, tmdbIds }) {
      return contents.filter((c) => c.content_type === contentType && tmdbIds.includes(c.tmdb_id));
    },
    // Internal genre 5 is animation.
    async getAnimationGenreIds() { return ['5']; },
    async getContentIdsInGenres({ contentIds, genreIds }) {
      return contents.filter((c) => contentIds.includes(String(c.content_id))
        && (c.genre_ids || []).some((g) => genreIds.includes(String(g)))).map((c) => String(c.content_id));
    },
  };
  const explore = {
    async getOttProviders() { return [{ ott_id: 1, ott_name: 'Netflix' }, { ott_id: 2, ott_name: 'TVING' }]; },
    async getTmdbOttMapping() { return null; },
    async getContentOttRows(ids) {
      return ids.flatMap((id) => (contentOtt[id] || []).map((ottId) => ({ content_id: Number(id), ott_id: ottId })));
    },
    async insertContentOtt(pairs) { inserted.push(...pairs); },
    async getGenres(ids) { return ids.map((id) => ({ genre_id: id, genre_name: { 6: '스릴러', 2: '로맨스' }[id] })); },
    async getTmdbGenreMapping() { return null; },
    async getEmotionRecords() { calls.emotionRecords += 1; return emotionRecords; },
    async getRecordAnchors() { calls.recordAnchors += 1; return recordAnchors; },
    // Watch states for the seed rules (services/seedEligibility.js); none by default.
    async getSeedStatuses() { return seedStatuses; },
    async getContentGenres(ids) {
      return ids.flatMap((id) => (byId.get(String(id))?.genre_ids || []).map((g) => ({ content_id: Number(id), genre_id: g, genre_name: genreNames[g] })));
    },
    async getSameGenreContentIds({ genreIds, excludeIds, limit }) {
      return contents
        .map((c) => ({ c, shared: (c.genre_ids || []).filter((g) => genreIds.includes(String(g))).length }))
        .filter(({ c, shared }) => shared > 0 && !excludeIds.includes(String(c.content_id)))
        .sort((a, b) => b.shared - a.shared || b.c.popularity - a.c.popularity)
        .slice(0, limit)
        .map(({ c, shared }) => ({ content_id: c.content_id, shared_genres: shared }));
    },
  };
  const ott = createExploreOtt({
    repository: explore,
    cache: makeCache(),
    fetchProviderIds: async ({ tmdbId }) => {
      lookups.push(tmdbId);
      const value = tmdbProviders[tmdbId];
      if (value instanceof Error) throw value;
      return value || [];
    },
  });
  return {
    repository, explore, ott, inserted, lookups, calls,
    onboardingAdapter: { async getOnboardingPreferences() { return onboarding; } },
  };
};

const service = (world, overrides = {}) => createExploreService({ copy: fixedCopy,
  repository: world.repository,
  explore: world.explore,
  onboardingAdapter: world.onboardingAdapter,
  ott: world.ott,
  cache: makeCache(),
  getHomeShownIds: () => [],
  discover: async () => [],
  getSimilarByGroup: async () => [],
  // As if TF-IDF were active: no RECORD_GENRE fallback unless a test turns it off.
  similarityActive: () => true,
  facts: createContentFacts({ cache: makeCache() }),
  ...overrides,
});

const sectionOf = (view, key) => view.sections.find((s) => s.key === key);

test('explore uses its own limits (scopeLimits.explore 20/10): up to 10 items per section, 20 computed', async () => {
  const contents = Array.from({ length: 30 }, (_, i) => card(301 + i, 'DRAMA', { genre_ids: [6] }));
  const world = makeWorld({ contents, onboarding: completed({ ottIds: [] }) });
  const shipped = require('../services/recommendationCopy').createRecommendationCopy(require('../config/recommendationCopy.json'), { rotation: false });
  const items = sectionOf(await service(world, { copy: shipped }).getExploreView({ userId: '7' }), 'ONBOARDING_GENRE').items;
  assert.deepEqual(items.map((i) => i.contentId), Array.from({ length: 10 }, (_, i) => 301 + i));

  const random = require('../services/recommendationCopy').createRecommendationCopy(require('../config/recommendationCopy.json'), { random: () => 0.999 });
  const picked = sectionOf(await service(world, { copy: random }).getExploreView({ userId: '7' }), 'ONBOARDING_GENRE').items.map((i) => i.contentId);
  assert.equal(picked.length, 10);
  assert.ok(picked.some((id) => id > 310), 'the 10 shown are drawn from the 20 computed');
  assert.ok(picked.every((id) => id <= 320), 'never beyond the 20 computed');
});

test('no records: header from onboarding OTTs, record sections RECORD_REQUIRED with the message', async () => {
  const contents = [21, 22, 23].map((id) => card(id, 'DRAMA', { genre_ids: [6] }));
  const world = makeWorld({ contents, contentOtt: { 21: ['1'], 22: ['1'], 23: ['1'] } });
  const view = await service(world).getExploreView({ userId: '7' });

  assert.deepEqual(view.header, {
    ottFilterApplied: true, ottNames: ['넷플릭스'], title: '넷플릭스에서 바로 볼 수 있는 작품만 골랐어요', titleId: 'explore.header.1',
  });
  assert.equal(view.recordStatus, 'RECORD_REQUIRED');
  assert.deepEqual(view.sections.map((s) => [s.key, s.status]), [
    ['ONBOARDING_GENRE', 'OK'], ['RECORD_PEOPLE', 'RECORD_REQUIRED'], ['RECORD_STORY', 'RECORD_REQUIRED'],
    ['RECORD_GENRE', 'RECORD_REQUIRED'], ['RECORD_EMOTION', 'RECORD_REQUIRED'],
  ]);
  const people = sectionOf(view, 'RECORD_PEOPLE');
  assert.deepEqual(people.items, []);
  assert.equal(people.emptyMessage, '작품을 기록하면 예솔님만을 위한 추천이 열려요');

  const genre = sectionOf(view, 'ONBOARDING_GENRE');
  assert.equal(genre.title, '예솔님 취향의 스릴러');
  assert.deepEqual(genre.items.map((i) => [i.contentId, i.ottStatus, i.ottNames]), [[21, 'AVAILABLE', ['넷플릭스']], [22, 'AVAILABLE', ['넷플릭스']], [23, 'AVAILABLE', ['넷플릭스']]]);
  assert.equal(genre.items[0].reason, '스릴러');
});

test('OTT filter: other-OTT titles never shown, unknown ones top up when short, TMDB result written back', async () => {
  const contents = [31, 32, 33, 34, 35].map((id) => card(id, 'DRAMA', { genre_ids: [6] }));
  const world = makeWorld({
    contents,
    // 31 on Netflix (user), 32 on TVING only, 33 looked up on TMDB: Netflix, 34 TMDB fails, 35 none.
    contentOtt: { 31: ['1'], 32: ['2'] },
    tmdbProviders: { 5033: [8], 5034: new Error('down'), 5035: [] },
  });
  const view = await service(world).getExploreView({ userId: '7' });
  const genre = sectionOf(view, 'ONBOARDING_GENRE');
  assert.deepEqual(genre.items.map((i) => [i.contentId, i.ottStatus]), [[31, 'AVAILABLE'], [33, 'AVAILABLE'], [34, 'UNKNOWN']]);
  assert.deepEqual(world.inserted, [{ contentId: 33, ottId: '1' }]);
  assert.deepEqual(world.lookups.sort(), [5033, 5034, 5035], 'only contents without content_ott rows are looked up');
  assert.equal(canonicalProviderId(1796), 8, 'Netflix with Ads counts as Netflix');
  assert.equal(canonicalProviderId(356), 356);
});

test('too few after the OTT filter: INSUFFICIENT; no OTT chosen: unfiltered with the no-OTT header', async () => {
  const contents = [41, 42, 43].map((id) => card(id, 'DRAMA', { genre_ids: [6] }));
  const world = makeWorld({ contents, contentOtt: { 41: ['1'], 42: ['2'], 43: ['2'] } });
  assert.equal(sectionOf(await service(world).getExploreView({ userId: '7' }), 'ONBOARDING_GENRE').status, 'INSUFFICIENT');

  const noOtt = makeWorld({ contents, onboarding: completed({ ottIds: [] }) });
  const view = await service(noOtt).getExploreView({ userId: '7' });
  assert.deepEqual(view.header, { ottFilterApplied: false, ottNames: [], title: '예솔님을 위해 골랐어요', titleId: 'explore.headerNoOtt.1' });
  assert.deepEqual(sectionOf(view, 'ONBOARDING_GENRE').items.map((i) => [i.contentId, i.ottStatus]), [[41, null], [42, null], [43, null]]);
});

test('onboarding not done: genre section ONBOARDING_REQUIRED; lookup failure: ERROR', async () => {
  for (const [onboarding, expected] of [
    [{ ...completed(), status: 'REQUIRED' }, 'ONBOARDING_REQUIRED'],
    [completed({ genreIds: [] }), 'ONBOARDING_REQUIRED'],
    [{ ...completed(), status: 'UNAVAILABLE' }, 'ERROR'],
  ]) {
    const view = await service(makeWorld({ onboarding })).getExploreView({ userId: '7' });
    assert.equal(sectionOf(view, 'ONBOARDING_GENRE').status, expected);
  }
});

test('record sections use getSimilarByGroup: one anchor per section, distinct anchors, reasons, no repeats', async () => {
  const contents = [card(1, 'DRAMA', { title: '무빙' }), card(2, 'MOVIE', { title: '기생충' }), ...[51, 52, 53, 54, 55, 56, 57, 58, 59].map((id) => card(id))];
  const contentOtt = Object.fromEntries([51, 52, 53, 54, 55, 56, 57, 58, 59].map((id) => [id, ['1']]));
  const world = makeWorld({ contents, recorded: [1, 2], contentOtt, onboarding: completed({ genreIds: [] }) });
  const calls = [];
  const fake = async (args) => {
    calls.push(args);
    if (args.contentType === 'MOVIE') return [];
    const anchor = args.excludeAnchorContentIds.includes('1') ? { anchorContentId: 2, anchorTitle: '기생충' } : { anchorContentId: 1, anchorTitle: '무빙' };
    const rows = {
      PEOPLE: [
        { contentId: 51, score: 0.9, ...anchor, reasonDetail: { personId: 9, personName: '류승룡' } },
        { contentId: 52, score: 0.8, ...anchor, reasonDetail: { personId: 9, personName: '류승룡' } },
        { contentId: 59, score: 0.85, ...anchor, reasonDetail: { personId: 3, personName: '한효주' } },
        { contentId: 53, score: 0.7, ...anchor, reasonDetail: { personId: 9, personName: '류승룡' } },
      ],
      STORY: [
        { contentId: 51, score: 0.9, ...anchor, reasonDetail: { keywords: ['초능력'] } },
        { contentId: 54, score: 0.8, ...anchor, reasonDetail: { keywords: ['초능력', '가족', '비밀', '첩보'] } },
        { contentId: 55, score: 0.7, ...anchor, reasonDetail: null },
        { contentId: 56, score: 0.6, ...anchor, reasonDetail: null },
      ],
      GENRE: [57, 58, 56, 59].map((contentId, i) => ({ contentId, score: 0.5 - i / 10, ...anchor, reasonDetail: { genreNames: ['스릴러', '액션'] } })),
    }[args.group];
    return rows.filter((row) => !args.excludeContentIds.includes(String(row.contentId)));
  };
  const view = await service(world, { getSimilarByGroup: createSimilarByGroup({ getSimilarByGroup: fake }) }).getExploreView({ userId: '7' });

  const people = sectionOf(view, 'RECORD_PEOPLE');
  assert.equal(people.title, '〈무빙〉 속 류승룡의 다른 작품');
  assert.deepEqual(people.anchor, { contentId: 1, title: '무빙' });
  assert.deepEqual(people.items.map((i) => [i.contentId, i.reason]), [[51, '류승룡 출연'], [52, '류승룡 출연'], [53, '류승룡 출연']], 'another person is left out');

  const story = sectionOf(view, 'RECORD_STORY');
  assert.equal(story.title, '〈기생충〉과 이야기가 닮은 작품', 'anchor 1 was used, so the next anchor is asked for');
  assert.deepEqual(story.items.map((i) => [i.contentId, i.reason]), [[54, '#초능력 #가족 #비밀'], [55, '비슷한 이야기'], [56, '비슷한 이야기']]);

  const genre = sectionOf(view, 'RECORD_GENRE');
  assert.equal(genre.title, '〈무빙〉처럼 스릴러가 끌린다면', 'both anchors used -> asked again without excluded anchors');
  assert.deepEqual(genre.items.map((i) => [i.contentId, i.reason]), [[57, '스릴러 · 액션'], [58, '스릴러 · 액션'], [59, '스릴러 · 액션']], '56 is already in STORY');
  assert.deepEqual(calls.filter((c) => c.group === 'GENRE' && c.contentType === 'DRAMA').map((c) => c.excludeAnchorContentIds), [['1', '2'], []]);

  const storyCall = calls.find((c) => c.group === 'STORY' && c.contentType === 'DRAMA');
  assert.deepEqual(storyCall.excludeAnchorContentIds, ['1']);
  assert.ok(['1', '2', '51', '52', '53'].every((id) => storyCall.excludeContentIds.includes(id)), 'recorded and shown contents are excluded');
  assert.equal(storyCall.limit, 100, 'RECORD_STORY: EXPLORE_STORY_SIMILAR_LIMIT, default 100');
});

test('stub getSimilarByGroup returns [] -> record sections EMPTY for users with records', async () => {
  const world = makeWorld({ recorded: [1], onboarding: completed({ genreIds: [] }) });
  const view = await service(world, { getSimilarByGroup }).getExploreView({ userId: '7' });
  assert.equal(view.recordStatus, 'HAS_RECORDS');
  assert.deepEqual(view.sections.slice(1, 4).map((s) => s.status), ['EMPTY', 'EMPTY', 'EMPTY']);
});

test('emotion section: newest mapped emotion, discover with the emotion genres on the user OTTs, emotion-specific title', async () => {
  const contents = [card(1, 'DRAMA', { title: '더 글로리' }), ...[61, 62, 63].map((id) => card(id, 'DRAMA')), card(64, 'MOVIE')];
  const discoverCalls = [];
  const world = makeWorld({
    contents,
    recorded: [1],
    onboarding: completed({ genreIds: [] }),
    emotionRecords: [{ content_id: 1, emotion_id: 4, title: '더 글로리', content_type: 'DRAMA' }],
    // 화나요 alone is an anchor only once finished (seed rules).
    seedStatuses: [{ content_id: 1, watch_status: 'WATCHED' }],
  });
  const view = await service(world, {
    discover: async ({ contentType, params }) => {
      discoverCalls.push({ contentType, params });
      return contentType === 'DRAMA'
        ? [61, 62, 63].map((id) => ({ contentId: 5000 + id, contentType, title: `C${id}`, genreIds: [80] }))
        : [{ contentId: 5064, contentType, title: 'C64', genreIds: [80] }];
    },
  }).getExploreView({ userId: '7' });

  const emotion = sectionOf(view, 'RECORD_EMOTION');
  assert.equal(emotion.title, '〈더 글로리〉처럼 속이 뻥 뚫리는 작품');
  assert.equal(emotion.titleId, 'explore.emotionCatharsis.1');
  assert.deepEqual(emotion.items.map((i) => [i.contentId, i.ottStatus]), [[64, 'AVAILABLE'], [61, 'AVAILABLE'], [62, 'AVAILABLE'], [63, 'AVAILABLE']]);
  const drama = discoverCalls.find((c) => c.contentType === 'DRAMA').params;
  assert.equal(drama.with_original_language, 'ko', 'Korean titles are asked for first');
  assert.equal(discoverCalls.filter((c) => c.contentType === 'DRAMA' && !c.params.with_original_language).length, 1, 'then any language');
  assert.equal(drama.with_keywords, '9748|417|163119');
  assert.equal(drama.with_genres, '80|10759');
  assert.equal(drama.with_watch_providers, '8');
  assert.equal(drama.watch_region, 'KR');
  assert.equal(drama.without_genres, '16,10762,10763,10764,10767');
  assert.equal(world.lookups.length, 0, 'provider-filtered discover results need no lookup');
  assert.deepEqual(emotion.items[0].ottNames, ['넷플릭스'], 'one user OTT: its name is known');
});

test('emotion section: 놀랐어요(2) uses the mystery/thriller/crime set and its own title', async () => {
  const contents = [card(1, 'DRAMA', { title: '시그널' }), ...[61, 62, 63].map((id) => card(id, 'DRAMA')), card(64, 'MOVIE')];
  const discoverCalls = [];
  const world = makeWorld({
    contents,
    recorded: [1],
    onboarding: completed({ genreIds: [] }),
    emotionRecords: [{ content_id: 1, emotion_id: 2, title: '시그널', content_type: 'DRAMA' }],
  });
  const view = await service(world, {
    discover: async ({ contentType, params }) => {
      discoverCalls.push({ contentType, params });
      return contentType === 'DRAMA'
        ? [61, 62, 63].map((id) => ({ contentId: 5000 + id, contentType, title: `C${id}`, genreIds: [9648] }))
        : [{ contentId: 5064, contentType, title: 'C64', genreIds: [53] }];
    },
  }).getExploreView({ userId: '7' });

  const emotion = sectionOf(view, 'RECORD_EMOTION');
  assert.equal(emotion.status, 'OK');
  assert.equal(emotion.title, '〈시그널〉처럼 반전에 놀라게 될 작품');
  assert.equal(emotion.titleId, 'explore.emotionSurprise.1');
  const drama = discoverCalls.find((c) => c.contentType === 'DRAMA').params;
  const movie = discoverCalls.find((c) => c.contentType === 'MOVIE').params;
  assert.equal(drama.with_genres, '9648|80');
  assert.equal(movie.with_genres, '9648|53|80');
  assert.equal(drama.with_keywords, '275311|10410|5340');
  assert.equal(drama['vote_average.gte'], undefined, 'the old 인상적이에요 rating floor is gone');
});

test('emotion section: 애매해요(3) is never the anchor', async () => {
  const contents = [card(1, 'DRAMA', { title: '애매한 작품' }), card(2, 'DRAMA', { title: '더 글로리' }), ...[61, 62, 63].map((id) => card(id, 'DRAMA'))];
  const discover = async ({ contentType }) => (contentType === 'DRAMA'
    ? [61, 62, 63].map((id) => ({ contentId: 5000 + id, contentType, title: `C${id}`, genreIds: [80] }))
    : []);

  const onlyAmbiguous = makeWorld({
    contents, recorded: [1], onboarding: completed({ genreIds: [] }),
    emotionRecords: [{ content_id: 1, emotion_id: 3, title: '애매한 작품', content_type: 'DRAMA' }],
  });
  const empty = await service(onlyAmbiguous, { discover }).getExploreView({ userId: '7' });
  assert.equal(sectionOf(empty, 'RECORD_EMOTION').status, 'EMPTY');

  // Newest record is 애매해요; the older 화나요 record becomes the anchor.
  const mixed = makeWorld({
    contents, recorded: [1, 2], onboarding: completed({ genreIds: [] }),
    emotionRecords: [
      { content_id: 1, emotion_id: 3, title: '애매한 작품', content_type: 'DRAMA' },
      { content_id: 2, emotion_id: 4, title: '더 글로리', content_type: 'DRAMA' },
    ],
    // 화나요 alone is an anchor only once finished (seed rules).
    seedStatuses: [{ content_id: 2, watch_status: 'WATCHED' }],
  });
  const view = await service(mixed, { discover }).getExploreView({ userId: '7' });
  const emotion = sectionOf(view, 'RECORD_EMOTION');
  assert.equal(emotion.status, 'OK');
  assert.deepEqual(emotion.anchor, { contentId: 2, title: '더 글로리' });
});

test('home items are skipped only when enough remain; a failing section does not fail the others', async () => {
  const contents = [71, 72, 73, 74].map((id) => card(id, 'DRAMA', { genre_ids: [6] }));
  const contentOtt = Object.fromEntries([71, 72, 73, 74].map((id) => [id, ['1']]));
  const world = makeWorld({ contents, contentOtt, recorded: [9] });
  const view = await service(world, {
    getHomeShownIds: () => ['71', '72'],
    getSimilarByGroup: async () => { throw new Error('model broken'); },
  }).getExploreView({ userId: '7' });
  assert.deepEqual(sectionOf(view, 'ONBOARDING_GENRE').items.map((i) => i.contentId), [71, 72, 73, 74], 'only 2 left without home items');
  assert.deepEqual(view.sections.slice(1, 4).map((s) => s.status), ['ERROR', 'ERROR', 'ERROR']);
  assert.equal(sectionOf(view, 'RECORD_EMOTION').status, 'EMPTY');
});

test('similarByGroup contract: argument checks, bad rows dropped, exclusions enforced, score order', async () => {
  const call = createSimilarByGroup({
    async getSimilarByGroup() {
      return [
        { contentId: 3, score: 0.2, anchorContentId: 1, anchorTitle: '무빙', reasonDetail: null },
        { contentId: 4, score: 0.9, anchorContentId: 1, anchorTitle: ' 무빙 ', reasonDetail: { keywords: [] } },
        { contentId: 5, score: 2, anchorContentId: 1, anchorTitle: '무빙' },
        { contentId: 6, score: 0.5, anchorContentId: 8, anchorTitle: '기생충' },
        { contentId: 7, score: 0.4, anchorContentId: 1, anchorTitle: '무빙' },
        { contentId: 1, score: 0.4, anchorContentId: 1, anchorTitle: '무빙' },
      ];
    },
  });
  const rows = await call({ userId: '7', contentType: 'DRAMA', group: 'STORY', limit: 10, excludeContentIds: ['7'], excludeAnchorContentIds: ['8'] });
  assert.deepEqual(rows.map((r) => [r.contentId, r.anchorContentId, r.anchorTitle]), [[4, 1, '무빙'], [3, 1, '무빙']], 'IDs come back as numbers');
  await assert.rejects(call({ userId: '7', contentType: 'DRAMA', group: 'CAST', limit: 10 }), /group must be/);
  await assert.rejects(call({ userId: '7', contentType: 'BOTH', group: 'STORY', limit: 10 }), /contentType/);
  await assert.rejects(call({ userId: '7', contentType: 'DRAMA', group: 'STORY', limit: 1.5 }), /limit must be an integer/);
  assert.deepEqual(await getSimilarByGroup({ userId: 7, contentType: 'MOVIE', group: 'PEOPLE', limit: 5 }), [], 'stub');
});

test('emotion records fall back to episode records when overall_review_emotion is missing', async () => {
  const calls = [];
  const repository = createExploreRepository({
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes('overall_review_emotion')) throw Object.assign(new Error('no table'), { code: 'ER_NO_SUCH_TABLE' });
      return [[{ content_id: 1, emotion_id: 2 }]];
    },
  });
  assert.deepEqual(await repository.getEmotionRecords('7'), [{ content_id: 1, emotion_id: 2 }]);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].params, ['7', 20]);
});

// OTT lookups: request budget, background queue, one lookup per content, 429 waits.
const ottWorld = ({ fetchProviderIds, sleep = async () => {} }) => {
  const inserted = [];
  const repository = {
    async getOttProviders() { return [{ ott_id: 1, ott_name: 'Netflix' }]; },
    async getTmdbOttMapping() { return null; },
    async getContentOttRows() { return []; },
    async insertContentOtt(pairs) { inserted.push(...pairs); },
  };
  const ott = createExploreOtt({ repository, cache: makeCache(), fetchProviderIds, sleep });
  return { ott, inserted };
};

test('only 10 TMDB lookups run inside a request; the rest are looked up in the background and stored', async () => {
  const fetched = [];
  const { ott, inserted } = ottWorld({ fetchProviderIds: async ({ tmdbId }) => { fetched.push(tmdbId); return [8]; } });
  const userOtt = await ott.resolveUserOtts(['1']);
  const cards = Array.from({ length: 15 }, (_, i) => card(100 + i));
  const statuses = await ott.classify(cards, userOtt, { budget: ott.createBudget() });

  const counts = [...statuses.values()].reduce((acc, s) => ({ ...acc, [s.status]: (acc[s.status] || 0) + 1 }), {});
  assert.deepEqual(counts, { AVAILABLE: 10, UNKNOWN: 5 });
  assert.equal(fetched.length, 10, 'response waits for 10 lookups only');

  await ott.drainBackground();
  assert.equal(fetched.length, 15);
  assert.equal(inserted.length, 15, 'background results are written to content_ott');
  const again = await ott.classify(cards, userOtt, { budget: ott.createBudget() });
  assert.ok([...again.values()].every((s) => s.status === 'AVAILABLE'), 'next request reads the cached results');
  assert.equal(fetched.length, 15, 'no new lookups');
});

test('the same content is looked up once even when requests overlap', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let fetches = 0;
  const { ott } = ottWorld({ fetchProviderIds: async () => { fetches += 1; await gate; return [8]; } });
  const userOtt = await ott.resolveUserOtts(['1']);
  const first = ott.classify([card(200)], userOtt, { budget: ott.createBudget() });
  const second = ott.classify([card(200)], userOtt, { budget: ott.createBudget() });
  await new Promise((resolve) => setImmediate(resolve));
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(fetches, 1);
  assert.equal(a.get('200').status, 'AVAILABLE');
  assert.equal(b.get('200').status, 'AVAILABLE');
});

test('TMDB 429: UNKNOWN in the request, then the background waits Retry-After and retries', async () => {
  const waits = [];
  let calls = 0;
  const { ott, inserted } = ottWorld({
    sleep: async (ms) => { waits.push(ms); },
    fetchProviderIds: async () => {
      calls += 1;
      if (calls <= 2) throw Object.assign(new Error('rate limited'), { status: 429, retryAfterMs: calls === 1 ? null : 3000 });
      return [8];
    },
  });
  const userOtt = await ott.resolveUserOtts(['1']);
  const statuses = await ott.classify([card(300)], userOtt, { budget: ott.createBudget() });
  assert.equal(statuses.get('300').status, 'UNKNOWN', 'the request does not wait');
  await ott.drainBackground();
  assert.deepEqual(waits, [3000], 'background waits Retry-After');
  assert.equal(calls, 3);
  assert.deepEqual(inserted, [{ contentId: 300, ottId: '1' }]);
});

test('background gives up after the retry limit and caches the failure briefly', async () => {
  let calls = 0;
  const waits = [];
  const { ott, inserted } = ottWorld({
    sleep: async (ms) => { waits.push(ms); },
    fetchProviderIds: async () => { calls += 1; throw Object.assign(new Error('rate limited'), { status: 429, retryAfterMs: 60000 }); },
  });
  const userOtt = await ott.resolveUserOtts(['1']);
  await ott.classify([card(400)], userOtt, { budget: ott.createBudget() });
  await ott.drainBackground();
  assert.equal(calls, 4, '1 in the request + 1 background try + 2 retries');
  assert.deepEqual(waits, [10000, 10000], 'Retry-After is capped');
  assert.deepEqual(inserted, []);
  const again = await ott.classify([card(400)], userOtt, { budget: ott.createBudget() });
  assert.equal(again.get('400').status, 'UNKNOWN');
  assert.equal(calls, 4, 'failure is cached, no immediate retry');
});

test('content_ott missing: lookups still work and nothing is stored', async () => {
  const repository = createExploreRepository({
    async query() { throw Object.assign(new Error('no table'), { code: 'ER_NO_SUCH_TABLE' }); },
  });
  assert.deepEqual(await repository.getContentOttRows(['1']), []);
  await assert.rejects(repository.insertContentOtt([{ contentId: 1, ottId: 1 }]), /no table/, 'the caller logs and continues');
});

test('production mapping: 1796 counts as Netflix without a mapping row; OTTs without TMDB providers are not filtered on', async () => {
  // Rows as in production tmdb_ott_provider_mapping (no 1796, no Laftel).
  const repository = {
    async getOttProviders() {
      return [[1, 'Netflix'], [2, 'TVING'], [3, 'Coupang Play'], [4, 'Disney+'], [5, 'WATCHA'], [6, 'Wavve'], [7, 'Laftel'], [8, 'Apple TV+'], [9, 'Amazon Prime Video']]
        .map(([ott_id, ott_name]) => ({ ott_id, ott_name }));
    },
    async getTmdbOttMapping() {
      return [[8, 1], [97, 5], [119, 9], [337, 4], [350, 8], [356, 6], [1881, 3], [1883, 2]]
        .map(([tmdb_provider_id, ott_id]) => ({ tmdb_provider_id, ott_id, display_name_ko: null }));
    },
    async getContentOttRows() { return []; },
    async insertContentOtt() {},
  };
  // fetchProviderIds stands for tmdbClient.getWatchProviderIdsFromTmdb, which folds 1796 into 8.
  const ott = createExploreOtt({ repository, cache: makeCache(), fetchProviderIds: async () => [canonicalProviderId(1796)] });

  const netflix = await ott.resolveUserOtts(['1']);
  const statuses = await ott.classify([card(500)], netflix, { budget: ott.createBudget() });
  assert.deepEqual(statuses.get('500'), { status: 'AVAILABLE', ottNames: ['넷플릭스'] }, 'Korean name when display_name_ko is empty');

  assert.equal((await ott.resolveUserOtts(['7'])).applied, false, 'Laftel only: unfiltered');
  const mixed = await ott.resolveUserOtts(['7', '1']);
  assert.deepEqual([mixed.applied, mixed.ottIds, mixed.tmdbProviderIds], [true, ['1'], [8]]);
});

// Provider behaviours of services/tasteScores.js (feat/tfidf-pipeline), reproduced with fakes:
// no model file / no valid records -> []; checksum mismatch / broken JSON / DB down -> throw.
const providerWorld = () => {
  const contents = [card(1, 'DRAMA', { title: '무빙' }), ...[81, 82, 83, 84].map((id) => card(id))];
  const contentOtt = Object.fromEntries([81, 82, 83, 84].map((id) => [id, ['1']]));
  return makeWorld({ contents, recorded: [1], contentOtt, onboarding: completed({ genreIds: [] }) });
};
const withProvider = (world, provider) => service(world, {
  getSimilarByGroup: createSimilarByGroup(provider, { warn: () => {} }),
});

test('provider [] (no model file, no valid records): record sections EMPTY; no records at all: RECORD_REQUIRED without a call', async () => {
  let calls = 0;
  const empty = { async getSimilarByGroup() { calls += 1; return []; } };
  const view = await withProvider(providerWorld(), empty).getExploreView({ userId: '7' });
  assert.deepEqual(view.sections.slice(1, 4).map((s) => s.status), ['EMPTY', 'EMPTY', 'EMPTY']);
  assert.ok(calls > 0);

  calls = 0;
  const noRecords = makeWorld({ recorded: [], onboarding: completed({ genreIds: [] }) });
  const fresh = await withProvider(noRecords, empty).getExploreView({ userId: '7' });
  assert.deepEqual(fresh.sections.slice(1, 4).map((s) => s.status), ['RECORD_REQUIRED', 'RECORD_REQUIRED', 'RECORD_REQUIRED']);
  assert.equal(calls, 0, 'the provider is not asked for a user without records');
});

test('provider throws (checksum mismatch, broken JSON, DB down): only that section is ERROR', async () => {
  for (const error of [new Error('TFIDF_MODEL_CHECKSUM_MISMATCH'), new SyntaxError('Unexpected end of JSON input'), Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })]) {
    const rows = [82, 83, 84].map((contentId, i) => ({ contentId: String(contentId), score: 0.9 - i / 10, anchorContentId: '1', anchorTitle: '무빙', reasonDetail: { keywords: ['초능력'] } }));
    const provider = {
      async getSimilarByGroup({ group }) {
        if (group === 'PEOPLE') throw error;
        return group === 'STORY' ? rows : [];
      },
    };
    const view = await withProvider(providerWorld(), provider).getExploreView({ userId: '7' });
    assert.deepEqual(view.sections.map((s) => [s.key, s.status]), [
      ['ONBOARDING_GENRE', 'ONBOARDING_REQUIRED'], ['RECORD_PEOPLE', 'ERROR'], ['RECORD_STORY', 'OK'], ['RECORD_GENRE', 'EMPTY'], ['RECORD_EMOTION', 'EMPTY'],
    ], error.message);
    assert.deepEqual(view.sections[2].items.map((i) => i.contentId), [82, 83, 84], 'string IDs from the provider match DB cards');
    assert.equal(view.sections[2].items[0].reason, '#초능력');
  }
});

// Follow-ups from the TF-IDF local trial (docs on test/explore-tfidf-local).
const recordWorld = () => {
  const contents = [card(1, 'DRAMA', { title: '사랑의 불시착' }), ...[91, 92, 93, 94].map((id) => card(id))];
  const contentOtt = Object.fromEntries([91, 92, 93, 94].map((id) => [id, ['1']]));
  return makeWorld({ contents, recorded: [1], contentOtt, onboarding: completed({ genreIds: [] }) });
};
const rowsFor = (detail) => [91, 92, 93].map((contentId, i) => ({ contentId: String(contentId), score: 0.9 - i / 10, anchorContentId: '1', anchorTitle: '사랑의 불시착', reasonDetail: detail(i) }));

test('GENRE title skips 휴먼·드라마/드라마 when another genre exists; STORY reasons show Korean keywords only', async () => {
  const provider = {
    async getSimilarByGroup({ group, contentType }) {
      if (contentType !== 'DRAMA') return [];
      if (group === 'GENRE') return rowsFor(() => ({ genreNames: ['드라마', '코미디'] }));
      if (group === 'STORY') return rowsFor((i) => ({ keywords: [['based on novel or book', '첫사랑'], ['remake'], []][i] }));
      return [];
    },
  };
  const view = await service(recordWorld(), { getSimilarByGroup: createSimilarByGroup(provider, { warn: () => {} }) }).getExploreView({ userId: '7' });
  const story = view.sections.find((s) => s.key === 'RECORD_STORY');
  assert.deepEqual(story.items.map((i) => i.reason), ['#첫사랑', '비슷한 이야기', '비슷한 이야기']);

  const genreProvider = { async getSimilarByGroup({ group, contentType }) { return group === 'GENRE' && contentType === 'DRAMA' ? rowsFor(() => ({ genreNames: ['드라마', '코미디'] })) : []; } };
  const genreView = await service(recordWorld(), { getSimilarByGroup: createSimilarByGroup(genreProvider, { warn: () => {} }) }).getExploreView({ userId: '7' });
  assert.equal(genreView.sections.find((s) => s.key === 'RECORD_GENRE').title, '〈사랑의 불시착〉처럼 코미디가 끌린다면');

  const onlyDrama = { async getSimilarByGroup({ group, contentType }) { return group === 'GENRE' && contentType === 'DRAMA' ? rowsFor(() => ({ genreNames: ['휴먼·드라마'] })) : []; } };
  const dramaView = await service(recordWorld(), { getSimilarByGroup: createSimilarByGroup(onlyDrama, { warn: () => {} }) }).getExploreView({ userId: '7' });
  assert.equal(dramaView.sections.find((s) => s.key === 'RECORD_GENRE').title, '〈사랑의 불시착〉처럼 휴먼·드라마가 끌린다면', 'the broad genre is used when it is the only one');
});

test('GENRE keeps only the works sharing the title genre with the anchor; fewer than three -> INSUFFICIENT', async () => {
  const genreRows = (lists) => lists.map((genreNames, i) => ({ contentId: String(91 + i), score: 0.9 - i / 10, anchorContentId: '1', anchorTitle: '사랑의 불시착', reasonDetail: { genreNames } }));
  const run = async (lists) => {
    const provider = { async getSimilarByGroup({ group, contentType }) { return group === 'GENRE' && contentType === 'DRAMA' ? genreRows(lists) : []; } };
    const view = await service(recordWorld(), { getSimilarByGroup: createSimilarByGroup(provider, { warn: () => {} }) }).getExploreView({ userId: '7' });
    return view.sections.find((s) => s.key === 'RECORD_GENRE');
  };
  // 92 shares only 드라마 with the anchor: it would sit under "이 미스터리도" without the rule.
  const kept = await run([['드라마', '미스터리'], ['드라마'], ['미스터리'], ['미스터리', '로맨스']]);
  assert.equal(kept.status, 'OK');
  assert.equal(kept.title, '〈사랑의 불시착〉처럼 미스터리가 끌린다면');
  assert.deepEqual(kept.items.map((i) => i.contentId), [91, 93, 94]);
  const short = await run([['미스터리'], ['드라마'], ['드라마'], ['미스터리']]);
  assert.equal(short.status, 'INSUFFICIENT');
});

test('age rule in the explore tab: a 19 work is dropped for a user without a birth date', async () => {
  const { createAgeRatingPolicy } = require('../services/ageRatingPolicy');
  const ages = createAgeRatingPolicy({ env: {}, origins: { get: async () => new Map([['DRAMA:5092', { ageRating: '19' }], ['DRAMA:5091', { ageRating: '15' }]]) }, cache: makeCache(), warn: () => {} });
  const rows = [91, 92, 93, 94].map((contentId, i) => ({ contentId: String(contentId), score: 0.9 - i / 10, anchorContentId: '1', anchorTitle: '사랑의 불시착', reasonDetail: { keywords: ['첫사랑'] } }));
  const provider = { async getSimilarByGroup({ group, contentType }) { return group === 'STORY' && contentType === 'DRAMA' ? rows : []; } };
  const view = await service(recordWorld(), { ages, getSimilarByGroup: createSimilarByGroup(provider, { warn: () => {} }) }).getExploreView({ userId: '7' });
  assert.deepEqual(view.sections.find((s) => s.key === 'RECORD_STORY').items.map((i) => i.contentId), [91, 93, 94]);
});

test('a provider slower than the section limit makes only that section ERROR', async () => {
  const provider = {
    async getSimilarByGroup({ group, contentType }) {
      if (group === 'PEOPLE') await new Promise((resolve) => { setTimeout(resolve, 200); });
      return group === 'STORY' && contentType === 'DRAMA' ? rowsFor(() => ({ keywords: ['첫사랑'] })) : [];
    },
  };
  const started = Date.now();
  const view = await service(recordWorld(), {
    getSimilarByGroup: createSimilarByGroup(provider, { warn: () => {} }),
    similarityTimeoutMs: 50,
  }).getExploreView({ userId: '7' });
  assert.deepEqual(view.sections.slice(1, 4).map((s) => s.status), ['ERROR', 'OK', 'EMPTY']);
  assert.ok(Date.now() - started < 1000);
});

test('prevTitleIds reach the titles: an excluded header title is replaced when another candidate exists', async () => {
  const config = require('../config/recommendationCopy.json');
  const twoHeaders = {
    ...config,
    explore: { ...config.explore, headerNoOtt: { titles: [{ id: 'explore.headerNoOtt.1', template: '{nickname}님을 위해 골랐어요' }, { id: 'explore.headerNoOtt.2', template: '{nickname}님께 추천' }] } },
  };
  const { createRecommendationCopy } = require('../services/recommendationCopy');
  const view = await service(makeWorld({ onboarding: completed({ ottIds: [] }) }), { copy: createRecommendationCopy(twoHeaders, { random: () => 0 }) })
    .getExploreView({ userId: '7', excludeTitleIds: ['explore.headerNoOtt.1'] });
  assert.equal(view.header.titleId, 'explore.headerNoOtt.2');
  assert.match(view.header.title, /님께 추천$/);
});

test('tfidf provider not ready, failed to initialize or not ready by status: record sections EMPTY (not ERROR), the rest unchanged', async () => {
  const { createSimilarityProvider } = require('../services/similarByGroup');
  const tfidf = (initialize) => ({
    initializeProvider: initialize,
    getSimilarByGroup: async () => { throw Object.assign(new Error('TFIDF_PROVIDER_NOT_READY'), { code: 'TFIDF_PROVIDER_NOT_READY' }); },
  });
  const quiet = { warn: () => {}, log: () => {} };
  const notReady = createSimilarityProvider({ env: { SIMILARITY_PROVIDER: 'tfidf' }, providers: { stub: () => ({ getSimilarByGroup: async () => [] }), tfidf: () => tfidf(async () => {}) }, ...quiet });
  const failed = createSimilarityProvider({ env: { SIMILARITY_PROVIDER: 'tfidf' }, providers: { stub: () => ({ getSimilarByGroup: async () => [] }), tfidf: () => tfidf(async () => { throw new Error('TFIDF_MODEL_POINTER_MISSING'); }) }, ...quiet });
  await failed.initialize();
  // Initialized, but getProviderStatus() says the model is missing.
  const modelMissing = createSimilarityProvider({ env: { SIMILARITY_PROVIDER: 'tfidf' }, providers: { stub: () => ({ getSimilarByGroup: async () => [] }), tfidf: () => ({ ...tfidf(async () => {}), getProviderStatus: () => ({ ready: false, code: 'MODEL_NOT_FOUND' }) }) }, ...quiet });
  await modelMissing.initialize();
  for (const provider of [notReady, failed, modelMissing]) {
    const world = makeWorld({ recorded: [1], onboarding: completed({ genreIds: [] }) });
    const view = await service(world, { getSimilarByGroup: createSimilarByGroup(null, { resolveProvider: provider.current, warn: () => {} }) }).getExploreView({ userId: '7' });
    assert.equal(view.recordStatus, 'HAS_RECORDS');
    assert.deepEqual(view.sections.slice(1, 4).map((s) => s.status), ['EMPTY', 'EMPTY', 'EMPTY']);
  }
});

// RECORD_PEOPLE: (anchor, person) groups. Anchors 1 and 2 are recorded; contents 101-112 on Netflix
// except those listed in tving.
const peopleWorld = (tving = []) => {
  const ids = Array.from({ length: 12 }, (_, i) => 101 + i);
  const contents = [card(1, 'DRAMA', { title: '무빙' }), card(2, 'DRAMA', { title: '시그널' }), ...ids.map((id) => card(id))];
  const contentOtt = Object.fromEntries(ids.map((id) => [id, [tving.includes(id) ? '2' : '1']]));
  return makeWorld({ contents, recorded: [1, 2], contentOtt, onboarding: completed({ genreIds: [] }) });
};
const person = (contentId, score, anchor, personId, personName) => ({
  contentId: String(contentId), score, anchorContentId: String(anchor), anchorTitle: anchor === 1 ? '무빙' : '시그널', reasonDetail: { personId, personName },
});
const peopleProvider = (rows, calls = []) => ({
  async getSimilarByGroup(args) {
    calls.push(args);
    return args.group === 'PEOPLE' && args.contentType === 'DRAMA' ? rows : [];
  },
});
const peopleSection = async (rows, { tving, calls } = {}) => {
  const view = await service(peopleWorld(tving), { getSimilarByGroup: createSimilarByGroup(peopleProvider(rows, calls), { warn: () => {} }) }).getExploreView({ userId: '7' });
  return view.sections.find((s) => s.key === 'RECORD_PEOPLE');
};

test('RECORD_PEOPLE: a group of 3+ below a smaller top group is used; PEOPLE asks for 50, GENRE 30, STORY 100', async () => {
  const calls = [];
  const people = await peopleSection([
    person(101, 0.9, 1, 'p1', '류승룡'), // top result, alone
    person(102, 0.6, 2, 'p2', '조진웅'), person(103, 0.5, 1, 'p3', '한효주'), person(104, 0.5, 2, 'p2', '조진웅'),
    person(105, 0.4, 2, 'p2', '조진웅'), person(106, 0.3, 1, 'p3', '한효주'),
  ], { calls });
  assert.equal(people.status, 'OK');
  assert.equal(people.title, '〈시그널〉 속 조진웅의 다른 작품');
  assert.deepEqual(people.anchor, { contentId: 2, title: '시그널' });
  assert.deepEqual(people.items.map((i) => [i.contentId, i.reason]), [[102, '조진웅 출연'], [104, '조진웅 출연'], [105, '조진웅 출연']]);
  assert.deepEqual([...new Set(calls.filter((c) => c.group === 'PEOPLE').map((c) => c.limit))], [50]);
  assert.deepEqual([...new Set(calls.filter((c) => c.group === 'GENRE').map((c) => c.limit))], [30]);
  assert.deepEqual([...new Set(calls.filter((c) => c.group === 'STORY').map((c) => c.limit))], [100]);
});

test('RECORD_PEOPLE: highest score sum wins (ties: the better first result); no group of 3 -> INSUFFICIENT', async () => {
  const bySum = await peopleSection([
    person(101, 0.9, 1, 'p1', '류승룡'), person(102, 0.2, 1, 'p1', '류승룡'), person(103, 0.1, 1, 'p1', '류승룡'), // sum 1.2
    person(104, 0.5, 2, 'p2', '조진웅'), person(105, 0.5, 2, 'p2', '조진웅'), person(106, 0.5, 2, 'p2', '조진웅'), // sum 1.5
  ]);
  assert.equal(bySum.title, '〈시그널〉 속 조진웅의 다른 작품');

  const tie = await peopleSection([
    person(101, 0.5, 2, 'p2', '조진웅'), person(102, 0.6, 1, 'p1', '류승룡'), person(103, 0.4, 1, 'p1', '류승룡'),
    person(104, 0.5, 2, 'p2', '조진웅'), person(105, 0.5, 1, 'p1', '류승룡'), person(106, 0.5, 2, 'p2', '조진웅'),
  ]);
  assert.equal(tie.title, '〈무빙〉 속 류승룡의 다른 작품', 'same sum 1.5: 류승룡 has the better first result (0.6)');

  const none = await peopleSection([
    person(101, 0.9, 1, 'p1', '류승룡'), person(102, 0.8, 1, 'p1', '류승룡'),
    person(103, 0.7, 2, 'p2', '조진웅'), person(104, 0.6, 2, 'p2', '조진웅'), person(105, 0.5, 1, 'p3', '한효주'),
  ]);
  assert.equal(none.status, 'INSUFFICIENT');
});

test('RECORD_PEOPLE: a group left short by the OTT filter gives way to the next group; its anchor is not reused', async () => {
  const people = await peopleSection([
    person(101, 0.9, 1, 'p1', '류승룡'), person(102, 0.9, 1, 'p1', '류승룡'), person(103, 0.9, 1, 'p1', '류승룡'),
    person(104, 0.5, 2, 'p2', '조진웅'), person(105, 0.5, 2, 'p2', '조진웅'), person(106, 0.5, 2, 'p2', '조진웅'),
  ], { tving: [101, 102] });
  assert.equal(people.status, 'OK');
  assert.equal(people.title, '〈시그널〉 속 조진웅의 다른 작품');

  // The other record sections leave out the PEOPLE anchor when they can.
  const calls = [];
  await service(peopleWorld(), { getSimilarByGroup: createSimilarByGroup(peopleProvider([
    person(104, 0.5, 2, 'p2', '조진웅'), person(105, 0.5, 2, 'p2', '조진웅'), person(106, 0.5, 2, 'p2', '조진웅'),
  ], calls), { warn: () => {} }) }).getExploreView({ userId: '7' });
  const story = calls.find((c) => c.group === 'STORY');
  assert.deepEqual(story.excludeAnchorContentIds, ['2']);
});

// Anchor allocation: PEOPLE takes anchor 1; STORY's and GENRE's best anchor is 1 too (top 1.0),
// their best other anchor (STORY 2, GENRE 3) tops at `otherTop`.
const anchorProvider = (otherTop) => ({
  async getSimilarByGroup({ group, contentType, excludeAnchorContentIds }) {
    if (contentType !== 'DRAMA') return [];
    if (group === 'PEOPLE') return [101, 102, 103].map((id) => person(id, 0.9, 1, 'p1', '류승룡'));
    const detail = group === 'STORY' ? { keywords: ['첫사랑'] } : { genreNames: ['로맨스'] };
    const rows = (ids, anchor, top) => ids.map((id, i) => ({ contentId: String(id), score: top - i / 100, anchorContentId: String(anchor), anchorTitle: ({ 1: '무빙', 2: '시그널', 3: '미생' })[anchor], reasonDetail: detail }));
    const usedOne = excludeAnchorContentIds.map(String).includes('1');
    if (group === 'STORY') return usedOne ? rows([107, 108, 109], 2, otherTop) : rows([104, 105, 106], 1, 1);
    return usedOne ? rows([110, 111, 112], 3, otherTop) : rows([104, 105, 106], 1, 1);
  },
});
const anchorRun = async (otherTop, options = {}) => {
  const warnings = [];
  const view = await service(peopleWorld(), {
    getSimilarByGroup: createSimilarByGroup(anchorProvider(otherTop), { warn: () => {} }),
    warn: (event, details) => warnings.push([event, details]),
    ...options,
  }).getExploreView({ userId: '7' });
  const anchorOf = (key) => view.sections.find((s) => s.key === key).anchor?.contentId;
  return { story: anchorOf('RECORD_STORY'), genre: anchorOf('RECORD_GENRE'), warnings };
};

test('anchors: reuse is off by default, so STORY and GENRE move to an unused anchor whatever its score', async () => {
  const previous = process.env.EXPLORE_ANCHOR_REUSE_RATIO;
  delete process.env.EXPLORE_ANCHOR_REUSE_RATIO;
  try {
    assert.deepEqual(await anchorRun(0.05), { story: 2, genre: 3, warnings: [] });
    assert.deepEqual(await anchorRun(0.05, { anchorReuseRatio: '' }), { story: 2, genre: 3, warnings: [] });
  } finally {
    if (previous !== undefined) process.env.EXPLORE_ANCHOR_REUSE_RATIO = previous;
  }
});

test('anchors: with a ratio, only RECORD_STORY reuses the earlier anchor below it; reuses logged as a count', async () => {
  assert.deepEqual(await anchorRun(0.7, { anchorReuseRatio: 0.7 }), { story: 2, genre: 3, warnings: [] }, 'exactly 70%: moves');
  const reused = await anchorRun(0.69, { anchorReuseRatio: 0.7 });
  assert.equal(reused.story, 1, 'STORY below 70%: same anchor as PEOPLE');
  assert.equal(reused.genre, 3, 'GENRE: the rule does not apply');
  assert.deepEqual(reused.warnings, [['explore_anchor_reused', { count: 1 }]]);
  assert.equal((await anchorRun(0.5, { anchorReuseRatio: '0.4' })).story, 2);
  assert.equal((await anchorRun(0.99, { anchorReuseRatio: 1 })).story, 1, '1: moves only on a tie');

  const previous = process.env.EXPLORE_ANCHOR_REUSE_RATIO;
  process.env.EXPLORE_ANCHOR_REUSE_RATIO = '0.6';
  try {
    assert.equal((await anchorRun(0.55)).story, 1, 'env 0.6');
  } finally {
    if (previous === undefined) delete process.env.EXPLORE_ANCHOR_REUSE_RATIO; else process.env.EXPLORE_ANCHOR_REUSE_RATIO = previous;
  }

  const invalid = await anchorRun(0.05, { anchorReuseRatio: 'abc' });
  assert.deepEqual([invalid.story, invalid.genre], [2, 3], 'invalid: off');
  assert.deepEqual(invalid.warnings, [['explore_anchor_reuse_ratio_invalid', { fallback: 'off' }]]);
});

// ── RECORD_GENRE fallback while TF-IDF is not active (stub / not ready) ──
// Internal genres: 2 로맨스, 6 스릴러, 10 휴먼·드라마, 5 애니메이션.
const fallbackGenres = { 2: '로맨스', 6: '스릴러', 10: '휴먼·드라마', 5: '애니메이션' };
const fallbackWorld = (overrides = {}) => {
  const contents = [
    card(1, 'DRAMA', { title: '기리고', genre_ids: [6, 10], genres: '스릴러, 휴먼·드라마' }),
    card(2, 'DRAMA', { title: '너말고다른연애', genre_ids: [10, 2], genres: '휴먼·드라마, 로맨스' }),
    // Romance candidates: 31-34; 35 is animation (dropped by the user's animation filter).
    ...[31, 32, 33, 34].map((id) => card(id, 'DRAMA', { genre_ids: [2, 10], genres: '로맨스, 휴먼·드라마' })),
    card(35, 'DRAMA', { genre_ids: [2, 5], genres: '애니메이션, 로맨스' }),
    // Thriller candidates (기리고's genre).
    ...[41, 42, 43].map((id) => card(id, 'DRAMA', { genre_ids: [6], genres: '스릴러' })),
    // Only 휴먼·드라마: must not count as a romance match.
    ...[51, 52, 53].map((id) => card(id, 'DRAMA', { genre_ids: [10], genres: '휴먼·드라마' })),
  ];
  const contentOtt = Object.fromEntries(contents.map((c) => [c.content_id, ['1']]));
  return makeWorld({
    contents,
    contentOtt,
    recorded: [1, 2],
    onboarding: completed({ genreIds: [] }),
    genreNames: fallbackGenres,
    // 기리고 is the most recent record and also the emotion anchor.
    recordAnchors: [{ content_id: 1, title: '기리고', content_type: 'DRAMA' }, { content_id: 2, title: '너말고다른연애', content_type: 'DRAMA' }],
    emotionRecords: [{ content_id: 1, emotion_id: 4, title: '기리고', content_type: 'DRAMA' }],
    // 화나요 alone is an anchor only once finished (seed rules).
    seedStatuses: [{ content_id: 1, watch_status: 'WATCHED' }],
    ...overrides,
  });
};

test('genre fallback (TF-IDF off): anchor avoids the emotion anchor, same-genre DB contents, GENRE title and reason', async () => {
  const world = fallbackWorld();
  const view = await service(world, { similarityActive: () => false }).getExploreView({ userId: '7' });
  const genre = sectionOf(view, 'RECORD_GENRE');
  assert.equal(genre.status, 'OK');
  assert.deepEqual(genre.anchor, { contentId: 2, title: '너말고다른연애' });
  assert.equal(genre.title, '〈너말고다른연애〉처럼 로맨스가 끌린다면');
  assert.equal(genre.titleId, 'explore.recordGenre.1');
  assert.deepEqual(genre.items.map((i) => i.contentId), [31, 32, 33, 34], 'animation 35, recorded 1/2 and 휴먼·드라마-only 51-53 are left out');
  assert.ok(genre.items.every((i) => i.reason === '로맨스'));
  assert.deepEqual(view.sections.slice(1, 3).map((s) => s.status), ['EMPTY', 'EMPTY'], 'PEOPLE and STORY stay hidden');
  assert.equal(world.calls.emotionRecords, 1, 'emotion records are read once per request');
});

test('genre fallback: with a single record it uses that one even if the emotion section uses it too', async () => {
  const world = fallbackWorld({
    recorded: [1],
    recordAnchors: [{ content_id: 1, title: '기리고', content_type: 'DRAMA' }],
  });
  const genre = sectionOf(await service(world, { similarityActive: () => false }).getExploreView({ userId: '7' }), 'RECORD_GENRE');
  assert.equal(genre.status, 'OK');
  assert.deepEqual(genre.anchor, { contentId: 1, title: '기리고' });
  assert.equal(genre.title, '〈기리고〉처럼 스릴러가 끌린다면');
  assert.deepEqual(genre.items.map((i) => i.contentId), [41, 42, 43]);
});

test('genre fallback: fewer than 3 usable contents is INSUFFICIENT; no record anchors is EMPTY', async () => {
  const short = fallbackWorld({
    recordAnchors: [{ content_id: 1, title: '기리고', content_type: 'DRAMA' }],
    contents: [card(1, 'DRAMA', { title: '기리고', genre_ids: [6] }), card(41, 'DRAMA', { genre_ids: [6] }), card(42, 'DRAMA', { genre_ids: [6] })],
    contentOtt: { 41: ['1'], 42: ['1'] },
  });
  assert.equal(sectionOf(await service(short, { similarityActive: () => false }).getExploreView({ userId: '7' }), 'RECORD_GENRE').status, 'INSUFFICIENT');

  const none = fallbackWorld({ recordAnchors: [] });
  assert.equal(sectionOf(await service(none, { similarityActive: () => false }).getExploreView({ userId: '7' }), 'RECORD_GENRE').status, 'EMPTY');
});

test('TF-IDF active: an empty GENRE result stays EMPTY and the fallback is never read', async () => {
  const world = fallbackWorld();
  const view = await service(world, { similarityActive: () => true }).getExploreView({ userId: '7' });
  assert.equal(sectionOf(view, 'RECORD_GENRE').status, 'EMPTY');
  assert.equal(world.calls.recordAnchors, 0);
});

test('default similarityActive follows the provider health: stub (disabled) turns the fallback on', async () => {
  const { similarityProviderHealth } = require('../services/similarByGroup');
  assert.equal(similarityProviderHealth(), 'disabled', 'tests run on the stub');
  // undefined -> the service default (provider health), not the helper's "TF-IDF active".
  const view = await service(fallbackWorld(), { similarityActive: undefined }).getExploreView({ userId: '7' });
  assert.equal(sectionOf(view, 'RECORD_GENRE').status, 'OK');
});

// Seed rules (services/seedEligibility.js) in the explore sections.
const emotionDiscover = async ({ contentType }) => (contentType === 'DRAMA'
  ? [61, 62, 63].map((id) => ({ contentId: 5000 + id, contentType, title: `C${id}`, genreIds: [80] }))
  : []);

test('seed rules, emotion section: a dropped newest record is skipped, the next allowed content is the anchor', async () => {
  const contents = [card(1, 'DRAMA', { title: '하차작' }), card(2, 'DRAMA', { title: '시그널' }), ...[61, 62, 63].map((id) => card(id, 'DRAMA'))];
  const world = makeWorld({
    contents, recorded: [1, 2], onboarding: completed({ genreIds: [] }),
    emotionRecords: [
      { content_id: 1, emotion_id: 1, title: '하차작', content_type: 'DRAMA', source: 'EPISODE', record_id: 11, episode_number: 1 },
      { content_id: 2, emotion_id: 2, title: '시그널', content_type: 'DRAMA', source: 'EPISODE', record_id: 21, episode_number: 1 },
    ],
    seedStatuses: [{ content_id: 1, watch_status: 'DROPPED', completed_at: null, has_overall_review: 0 }],
  });
  const emotion = sectionOf(await service(world, { discover: emotionDiscover }).getExploreView({ userId: '7' }), 'RECORD_EMOTION');
  assert.equal(emotion.status, 'OK');
  assert.deepEqual(emotion.anchor, { contentId: 2, title: '시그널' });
  assert.equal(emotion.titleId, 'explore.emotionSurprise.1');
});

test('seed rules, emotion section: 설레요 + 화나요 in one record uses the 설렘 titles; only unfinished 화나요 left -> EMPTY', async () => {
  const contents = [card(1, 'DRAMA', { title: '무빙' }), ...[61, 62, 63].map((id) => card(id, 'DRAMA'))];
  const both = makeWorld({
    contents, recorded: [1], onboarding: completed({ genreIds: [] }),
    emotionRecords: [
      { content_id: 1, emotion_id: 4, title: '무빙', content_type: 'DRAMA', source: 'EPISODE', record_id: 11, episode_number: 1 },
      { content_id: 1, emotion_id: 1, title: '무빙', content_type: 'DRAMA', source: 'EPISODE', record_id: 11, episode_number: 1 },
    ],
  });
  const emotion = sectionOf(await service(both, { discover: emotionDiscover }).getExploreView({ userId: '7' }), 'RECORD_EMOTION');
  assert.equal(emotion.title, '〈무빙〉에서 느낀 설렘을 다시');

  const unfinished = makeWorld({
    contents, recorded: [1], onboarding: completed({ genreIds: [] }),
    emotionRecords: [{ content_id: 1, emotion_id: 4, title: '무빙', content_type: 'DRAMA', source: 'EPISODE', record_id: 11, episode_number: 1 }],
    seedStatuses: [{ content_id: 1, watch_status: 'WATCHING', completed_at: null, has_overall_review: 0 }],
  });
  assert.equal(sectionOf(await service(unfinished, { discover: emotionDiscover }).getExploreView({ userId: '7' }), 'RECORD_EMOTION').status, 'EMPTY');
});

test('seed rules, TF-IDF sections: ruled-out anchors are always excluded, also on the retry without used anchors', async () => {
  const contents = [card(1, 'DRAMA', { title: '무빙' }), ...[51, 52, 53, 54, 55, 56, 57, 58, 59].map((id) => card(id))];
  const contentOtt = Object.fromEntries([51, 52, 53, 54, 55, 56, 57, 58, 59].map((id) => [id, ['1']]));
  const world = makeWorld({
    contents, recorded: [1, 3, 4], contentOtt, onboarding: completed({ genreIds: [] }),
    // 3: newest episode 애매해요 -> undecided. 4: dropped (status only).
    emotionRecords: [{ content_id: 3, emotion_id: 3, title: '애매작', content_type: 'DRAMA', source: 'EPISODE', record_id: 31, episode_number: 1 }],
    seedStatuses: [{ content_id: 4, watch_status: 'DROPPED', completed_at: null, has_overall_review: 0 }],
  });
  const calls = [];
  const fake = async (args) => {
    calls.push(args);
    if (args.contentType === 'MOVIE' || args.excludeAnchorContentIds.includes('1')) return [];
    const anchor = { anchorContentId: 1, anchorTitle: '무빙' };
    const ids = { PEOPLE: [51, 52, 53], STORY: [54, 55, 56], GENRE: [57, 58, 59] }[args.group];
    return ids.map((contentId, i) => ({
      contentId, score: 0.9 - i / 10, ...anchor,
      reasonDetail: { PEOPLE: { personId: 9, personName: '류승룡' }, STORY: { keywords: ['초능력'] }, GENRE: { genreNames: ['스릴러'] } }[args.group],
    }));
  };
  const view = await service(world, { getSimilarByGroup: createSimilarByGroup({ getSimilarByGroup: fake }) }).getExploreView({ userId: '7' });

  assert.ok(calls.every((c) => c.excludeAnchorContentIds.includes('3') && c.excludeAnchorContentIds.includes('4')), 'every call');
  assert.deepEqual(calls.filter((c) => c.group === 'STORY' && c.contentType === 'DRAMA').map((c) => c.excludeAnchorContentIds),
    [['1', '3', '4'], ['3', '4']], 'the retry drops the used anchor 1 only');
  assert.deepEqual(sectionOf(view, 'RECORD_STORY').anchor, { contentId: 1, title: '무빙' });
});

test('seed rules, genre fallback: ruled-out recorded contents are never the anchor; none left -> EMPTY', async () => {
  // 너말고다른연애 (2) is dropped: the fallback takes 기리고 (1, 화나요 + WATCHED) although the emotion section uses it.
  const dropped = fallbackWorld({
    seedStatuses: [{ content_id: 1, watch_status: 'WATCHED' }, { content_id: 2, watch_status: 'DROPPED' }],
  });
  const genre = sectionOf(await service(dropped, { similarityActive: () => false }).getExploreView({ userId: '7' }), 'RECORD_GENRE');
  assert.deepEqual(genre.anchor, { contentId: 1, title: '기리고' });

  // 기리고 unfinished (화나요, no status) and 너말고다른연애 dropped: no anchor left.
  const none = fallbackWorld({ seedStatuses: [{ content_id: 2, watch_status: 'NOT_INTERESTED' }] });
  const view = await service(none, { similarityActive: () => false }).getExploreView({ userId: '7' });
  assert.equal(sectionOf(view, 'RECORD_GENRE').status, 'EMPTY');
  assert.equal(sectionOf(view, 'RECORD_EMOTION').status, 'EMPTY');
});

test('seed statuses query: watch status, completed_at and overall review per content, read only', async () => {
  const calls = [];
  const repository = createExploreRepository({ async query(sql, params) { calls.push({ sql, params }); return [[{ content_id: 1, watch_status: 'WATCHED' }]]; } });
  assert.deepEqual(await repository.getSeedStatuses('7'), [{ content_id: 1, watch_status: 'WATCHED' }]);
  assert.deepEqual(calls[0].params, ['7', '7']);
  assert.match(calls[0].sql, /^\s*SELECT/);
  assert.match(calls[0].sql, /user_content_status/);
  assert.match(calls[0].sql, /overall_review/);
});

test('seed rules, read limit: the rules read up to 2000 emotion rows (the repository default stays 20)', async () => {
  const contents = [card(1, 'DRAMA', { title: '시그널' }), ...[61, 62, 63].map((id) => card(id, 'DRAMA'))];
  const world = makeWorld({ contents, recorded: [1], onboarding: completed({ genreIds: [] }) });
  const limits = [];
  world.explore.getEmotionRecords = async (userId, limit) => {
    limits.push(limit);
    return [{ content_id: 1, emotion_id: 2, title: '시그널', content_type: 'DRAMA', source: 'EPISODE', record_id: 11, episode_number: 1 }];
  };
  await service(world, { discover: emotionDiscover }).getExploreView({ userId: '7' });
  assert.deepEqual(limits, [2000], 'read once per request with the seed cap');
});

test('seed rules unavailable: TF-IDF sections run as before the rules (no extra exclusions), one warning', async () => {
  const contents = [card(1, 'DRAMA', { title: '무빙' }), ...[51, 52, 53, 54, 55, 56, 57, 58, 59].map((id) => card(id))];
  const contentOtt = Object.fromEntries([51, 52, 53, 54, 55, 56, 57, 58, 59].map((id) => [id, ['1']]));
  const world = makeWorld({ contents, recorded: [1, 4], contentOtt, onboarding: completed({ genreIds: [] }) });
  world.explore.getSeedStatuses = async () => { throw Object.assign(new Error('db down'), { code: 'ECONNRESET' }); };
  const warnings = [];
  const calls = [];
  const fake = async (args) => {
    calls.push(args);
    if (args.contentType === 'MOVIE' || args.excludeAnchorContentIds.includes('1')) return [];
    const ids = { PEOPLE: [51, 52, 53], STORY: [54, 55, 56], GENRE: [57, 58, 59] }[args.group];
    return ids.map((contentId, i) => ({
      contentId, score: 0.9 - i / 10, anchorContentId: 1, anchorTitle: '무빙',
      reasonDetail: { PEOPLE: { personId: 9, personName: '류승룡' }, STORY: { keywords: ['초능력'] }, GENRE: { genreNames: ['스릴러'] } }[args.group],
    }));
  };
  const view = await service(world, {
    getSimilarByGroup: createSimilarByGroup({ getSimilarByGroup: fake }),
    discover: emotionDiscover,
    warn: (event, details) => warnings.push([event, details]),
  }).getExploreView({ userId: '7' });

  assert.deepEqual(['RECORD_PEOPLE', 'RECORD_STORY', 'RECORD_GENRE'].map((key) => sectionOf(view, key).status), ['OK', 'OK', 'OK']);
  assert.deepEqual(calls.filter((c) => c.group === 'STORY' && c.contentType === 'DRAMA').map((c) => c.excludeAnchorContentIds),
    [['1'], []], 'the same calls as before the rules');
  assert.equal(sectionOf(view, 'RECORD_EMOTION').status, 'EMPTY', 'no emotion anchor without the rules');
  // (explore_anchor_reused is the existing anchor-reuse count of the retries above.)
  assert.deepEqual(warnings.filter(([event]) => event === 'explore_seed_rules_unavailable'),
    [['explore_seed_rules_unavailable', { code: 'ECONNRESET', reason: 'Error' }]], 'one warning per request, no message text');
});

test('seed rules unavailable: the genre fallback uses every recorded content as before; the emotion section is EMPTY, not ERROR', async () => {
  // 너말고다른연애 (2) is dropped, which the rules would rule out; without them it is used as before.
  const world = fallbackWorld({ seedStatuses: [{ content_id: 2, watch_status: 'DROPPED' }] });
  world.explore.getEmotionRecords = async () => { throw new Error('emotion read failed'); };
  const warnings = [];
  const view = await service(world, { similarityActive: () => false, warn: (event) => warnings.push(event) }).getExploreView({ userId: '7' });

  const genre = sectionOf(view, 'RECORD_GENRE');
  assert.equal(genre.status, 'OK');
  assert.deepEqual(genre.anchor, { contentId: 1, title: '기리고' }, 'newest record first, as before the rules (no emotion anchor to avoid)');
  assert.equal(sectionOf(view, 'RECORD_EMOTION').status, 'EMPTY');
  assert.deepEqual(warnings, ['explore_seed_rules_unavailable']);
});

// 2026-11-21: home works leave before the pool cut, so the pool fills with other works.
test('home exclusion before the pool cut: 17 of the top 20 on home still leaves a full section; reads grow by the home count', async () => {
  const contents = Array.from({ length: 40 }, (_, i) => card(401 + i, 'DRAMA', { genre_ids: [6] }));
  const world = makeWorld({ contents, onboarding: completed({ ottIds: [], preferredContentType: 'DRAMA' }) });
  const limits = [];
  const getOnboardingCandidates = world.repository.getOnboardingCandidates;
  world.repository.getOnboardingCandidates = async (args) => { limits.push(args.limit); return getOnboardingCandidates(args); };
  const shipped = require('../services/recommendationCopy').createRecommendationCopy(require('../config/recommendationCopy.json'), { rotation: false });
  const onHome = Array.from({ length: 17 }, (_, i) => String(401 + i));
  const items = sectionOf(await service(world, { copy: shipped, getHomeShownIds: () => onHome }).getExploreView({ userId: '7' }), 'ONBOARDING_GENRE').items;
  assert.deepEqual(items.map((i) => i.contentId), Array.from({ length: 10 }, (_, i) => 418 + i), 'not 3: the pool is filled after the home works left');
  assert.deepEqual(limits, [37], 'one query, 20 + 17 rows');
});

test('home exclusion: when fewer than 3 are left without the home works, the home works still fill the section', async () => {
  const contents = Array.from({ length: 6 }, (_, i) => card(501 + i, 'DRAMA', { genre_ids: [6] }));
  const world = makeWorld({ contents, onboarding: completed({ ottIds: [], preferredContentType: 'DRAMA' }) });
  const items = sectionOf(await service(world, { getHomeShownIds: () => ['501', '502', '503', '504', '505'] }).getExploreView({ userId: '7' }), 'ONBOARDING_GENRE').items;
  assert.deepEqual(items.map((i) => i.contentId), [501, 502, 503, 504, 505, 506]);
});

test('reads grow with the home count up to the caps: GENRE 30 -> at most 50, STORY stays at its 100, DB at most 100', async () => {
  const calls = [];
  const world = makeWorld({ recorded: [1], onboarding: completed({ genreIds: [6], ottIds: [], preferredContentType: 'DRAMA' }) });
  const limits = [];
  const getOnboardingCandidates = world.repository.getOnboardingCandidates;
  world.repository.getOnboardingCandidates = async (args) => { limits.push(args.limit); return getOnboardingCandidates(args); };
  const onHome = Array.from({ length: 120 }, (_, i) => String(9000 + i));
  await service(world, { getHomeShownIds: () => onHome, getSimilarByGroup: async (args) => { calls.push(args); return []; } }).getExploreView({ userId: '7' });
  assert.deepEqual(limits, [100]);
  assert.deepEqual([...new Set(calls.filter((c) => c.group === 'GENRE').map((c) => c.limit))], [50]);
  assert.deepEqual([...new Set(calls.filter((c) => c.group === 'STORY').map((c) => c.limit))], [100]);
  assert.deepEqual([...new Set(calls.filter((c) => c.group === 'PEOPLE').map((c) => c.limit))], [50]);
});

test('EXPLORE_STORY_SIMILAR_LIMIT: 1..100 is used for RECORD_STORY (grown by the home count); anything else falls back to 100 with a warning', async () => {
  const run = async (value, homeShown = []) => {
    const calls = [];
    const warnings = [];
    const world = makeWorld({ recorded: [1], onboarding: completed({ genreIds: [] }) });
    await service(world, { storySimilarLimit: value, warn: (event) => warnings.push(event), getHomeShownIds: () => homeShown,
      getSimilarByGroup: async (args) => { calls.push(args); return []; } }).getExploreView({ userId: '7' });
    return { limits: [...new Set(calls.filter((c) => c.group === 'STORY').map((c) => c.limit))], warnings };
  };
  assert.deepEqual((await run('30')).limits, [30]);
  assert.deepEqual((await run(undefined)).limits, [100]);
  assert.deepEqual((await run('30', Array.from({ length: 25 }, (_, i) => String(9000 + i)))).limits, [45], '20 + 25 home works');
  for (const bad of ['0', '101', '1.5', 'abc']) {
    const { limits, warnings } = await run(bad);
    assert.deepEqual(limits, [100], bad);
    assert.ok(warnings.includes('explore_story_similar_limit_invalid'), bad);
  }
});

// 2026-11-21: RECORD_STORY compares the anchors of the best results after every filter.
const storyWorld = ({ anchors, recorded = [] }) => {
  // anchors: [{ id, works: [contentId...], score }] in the provider's score order.
  const contents = anchors.flatMap((a) => [card(a.id, 'DRAMA', { title: `기준${a.id}` }), ...a.works.map((id) => card(id, 'DRAMA', { genre_ids: [6] }))]);
  const world = makeWorld({ contents, recorded: [...anchors.map((a) => a.id), ...recorded], onboarding: completed({ genreIds: [], ottIds: [] }) });
  const rows = anchors.flatMap((a) => a.works.map((id, i) => ({ contentId: String(id), score: a.score - i / 1000, anchorContentId: String(a.id), anchorTitle: `기준${a.id}`, reasonDetail: { keywords: ['복수'] } })));
  const calls = { cards: 0 };
  const getCardsByIds = world.repository.getCardsByIds;
  world.repository.getCardsByIds = async (ids) => { calls.cards += 1; return getCardsByIds(ids); };
  const provider = { async getSimilarByGroup(args) { return args.group === 'STORY' && args.contentType === 'DRAMA' ? rows.filter((r) => !args.excludeContentIds.map(String).includes(r.contentId)) : []; } };
  return { world, calls, provider };
};
const storyOf = async ({ world, provider }, overrides = {}) => {
  const traces = [];
  const shipped = require('../services/recommendationCopy').createRecommendationCopy(require('../config/recommendationCopy.json'), { rotation: false });
  const view = await service(world, { copy: shipped, getSimilarByGroup: createSimilarByGroup(provider, { warn: () => {} }), trace: (event, details) => traces.push({ event, ...details }), ...overrides }).getExploreView({ userId: '7' });
  return { section: sectionOf(view, 'RECORD_STORY'), trace: traces.find((t) => t.event === 'story_anchors') };
};
const range = (from, n) => Array.from({ length: n }, (_, i) => from + i);

test('RECORD_STORY: the top anchor leaves 4 after the filters, the next one fills 10 -> the next one, its title', async () => {
  const w = storyWorld({ anchors: [{ id: 1, works: range(100, 8), score: 0.9 }, { id: 2, works: range(200, 15), score: 0.8 }], recorded: range(100, 4) });
  const { section, trace } = await storyOf(w);
  assert.equal(section.status, 'OK');
  assert.deepEqual(section.anchor, { contentId: 2, title: '기준2' });
  assert.equal(section.items.length, 10);
  assert.ok(section.items.every((i) => i.contentId >= 200));
  assert.deepEqual(trace.anchors.map((a) => a.left), [4, 15]);
  assert.equal(trace.chosenIndex, 1);
  assert.equal(w.calls.cards, 1, 'one card query for every anchor');
});

test('RECORD_STORY: several anchors fill the section -> one of them at random; none fills -> the most left (ties: better score)', async () => {
  const anchors = [{ id: 1, works: range(100, 12), score: 0.9 }, { id: 2, works: range(200, 12), score: 0.8 }, { id: 3, works: range(300, 5), score: 0.7 }];
  assert.equal((await storyOf(storyWorld({ anchors }), { random: () => 0 })).section.anchor.contentId, 1);
  assert.equal((await storyOf(storyWorld({ anchors }), { random: () => 0.99 })).section.anchor.contentId, 2);

  const short = [{ id: 1, works: range(100, 4), score: 0.9 }, { id: 2, works: range(200, 7), score: 0.8 }, { id: 3, works: range(300, 7), score: 0.7 }];
  const { section } = await storyOf(storyWorld({ anchors: short }), { random: () => 0.99 });
  assert.deepEqual([section.anchor.contentId, section.items.length], [2, 7], '7 left beats 4; tie 7/7 keeps the better score');
});

test('RECORD_STORY: only the anchors of the best results (5) are compared; none with 3 left -> INSUFFICIENT', async () => {
  const anchors = [1, 2, 3, 4, 5].map((id) => ({ id, works: range(id * 100, 2), score: 1 - id / 10 }));
  anchors.push({ id: 6, works: range(600, 15), score: 0.1 });
  const { section, trace } = await storyOf(storyWorld({ anchors }));
  assert.equal(section.status, 'INSUFFICIENT');
  assert.equal(trace.anchors.length, 5);
  assert.equal(trace.chosenIndex, null);
});

// ── Review text sentiment (services/reviewSentiment.js) in the seed rules ──
const sentimentWorld = () => {
  const contents = [card(1, 'DRAMA', { title: '무빙' }), ...[51, 52, 53, 54, 55, 56, 57, 58, 59].map((id) => card(id))];
  const contentOtt = Object.fromEntries([51, 52, 53, 54, 55, 56, 57, 58, 59].map((id) => [id, ['1']]));
  return makeWorld({ contents, recorded: [1], contentOtt, onboarding: completed({ genreIds: [] }) });
};
const anchorCalls = () => {
  const calls = [];
  const fake = async (args) => {
    calls.push(args);
    if (args.contentType === 'MOVIE' || args.excludeAnchorContentIds.includes('1')) return [];
    const ids = { PEOPLE: [51, 52, 53], STORY: [54, 55, 56], GENRE: [57, 58, 59] }[args.group];
    return ids.map((contentId, i) => ({
      contentId, score: 0.9 - i / 10, anchorContentId: 1, anchorTitle: '무빙',
      reasonDetail: { PEOPLE: { personId: 9, personName: '류승룡' }, STORY: { keywords: ['초능력'] }, GENRE: { genreNames: ['스릴러'] } }[args.group],
    }));
  };
  return { calls, getSimilarByGroup: createSimilarByGroup({ getSimilarByGroup: fake }) };
};
const textRow = (label, confidence) => ({ content_id: 1, label, confidence, source: 'EPISODE', record_id: 11, episode_number: 1, title: '무빙', content_type: 'DRAMA', tmdb_id: 5001 });

test('review sentiment flag off: no extra read, the seed rules get exactly the icon inputs, the view is unchanged', async () => {
  const world = sentimentWorld();
  let textReads = 0;
  world.explore.getTextSentimentRecords = async () => { textReads += 1; return [textRow('NEG', 0.99)]; };
  const policyArgs = [];
  const seeds = { ...require('../services/seedEligibility'), buildSeedPolicy: (args) => { policyArgs.push(Object.keys(args)); return require('../services/seedEligibility').buildSeedPolicy(args); } };
  const off = anchorCalls();
  const view = await service(world, { seeds, getSimilarByGroup: off.getSimilarByGroup, discover: emotionDiscover, reviewSentimentConfig: () => ({ useInReco: false, minConfidence: 0.7 }) }).getExploreView({ userId: '7' });
  assert.equal(textReads, 0);
  assert.deepEqual(policyArgs, [['emotionRows', 'statusRows']]);

  const without = sentimentWorld();
  const plain = anchorCalls();
  const before = await service(without, { getSimilarByGroup: plain.getSimilarByGroup, discover: emotionDiscover, reviewSentimentConfig: () => ({ useInReco: false, minConfidence: 0.7 }) }).getExploreView({ userId: '7' });
  assert.deepEqual(view, before);
  assert.deepEqual(off.calls, plain.calls);
});

test('review sentiment flag on: a text-only NEG record excludes its content as an anchor, POS or low confidence does not; a failed read changes nothing', async () => {
  const run = async (rows, { fail = false, useInReco = true } = {}) => {
    const world = sentimentWorld();
    world.explore.getTextSentimentRecords = async (userId, limit) => {
      assert.equal(limit, 2000);
      if (fail) throw Object.assign(new Error('no table'), { code: 'ECONNRESET' });
      return rows;
    };
    const warnings = [];
    const calls = anchorCalls();
    const view = await service(world, {
      getSimilarByGroup: calls.getSimilarByGroup, discover: emotionDiscover, warn: (event) => warnings.push(event),
      reviewSentimentConfig: () => ({ useInReco, minConfidence: 0.7 }),
    }).getExploreView({ userId: '7' });
    // Every record-section call: which anchors were excluded (the first STORY call already avoids the
    // PEOPLE anchor by the anchor-reuse rule, so compare whole call lists with the flag-off baseline).
    const excluded = calls.calls.map((c) => [c.group, c.contentType, c.excludeAnchorContentIds]);
    return { view, excluded, warnings };
  };
  const baseline = await run([textRow('NEG', 0.9)], { useInReco: false });
  const neg = await run([textRow('NEG', 0.9)]);
  assert.notDeepEqual(neg.excluded, baseline.excluded);
  assert.ok(neg.excluded.every(([, , ids]) => ids.includes('1')), 'content 1 is never an anchor');
  assert.equal(sectionOf(neg.view, 'RECORD_STORY').status === 'OK', false);
  const pos = await run([textRow('POS', 0.9)]);
  assert.deepEqual(pos.excluded, baseline.excluded);
  assert.deepEqual(pos.view, baseline.view);
  const low = await run([textRow('NEG', 0.5)]);
  assert.deepEqual(low.excluded, baseline.excluded, 'below REVIEW_SENTIMENT_MIN_CONFIDENCE counts as NONE');
  const failed = await run([], { fail: true });
  assert.deepEqual(failed.excluded, baseline.excluded);
  assert.deepEqual(failed.warnings.filter((e) => e.startsWith('explore_review')), ['explore_review_sentiment_unavailable']);
  assert.equal(sectionOf(failed.view, 'RECORD_STORY').status, 'OK');
});

test('icon override flag: a POS icon record of the anchor with a confident NEG text excludes it; below the threshold or flag off changes nothing', async () => {
  const run = async ({ overrideIcon, useInReco = false, rows }) => {
    const world = sentimentWorld();
    world.explore.getEmotionRecords = async () => [{ content_id: 1, emotion_id: 1, title: '무빙', content_type: 'DRAMA', tmdb_id: 5001, source: 'OVERALL', record_id: 11 }];
    const reads = [];
    world.explore.getTextSentimentRecords = async (userId, limit, options) => { reads.push(options ?? null); return rows; };
    const calls = anchorCalls();
    const view = await service(world, {
      getSimilarByGroup: calls.getSimilarByGroup, discover: emotionDiscover,
      reviewSentimentConfig: () => ({ useInReco, minConfidence: 0.7, overrideIcon, overrideMinConfidence: 0.85 }),
    }).getExploreView({ userId: '7' });
    return { view, reads, excluded: calls.calls.map((c) => [c.group, c.contentType, c.excludeAnchorContentIds]) };
  };
  const iconRow = (confidence) => ({ content_id: 1, label: 'NEG', confidence, source: 'OVERALL', record_id: 11, has_icon: 1 });
  const off = await run({ overrideIcon: false, rows: [iconRow(0.99)] });
  assert.deepEqual(off.reads, [], 'both flags off: no read');
  const on = await run({ overrideIcon: true, rows: [iconRow(0.9)] });
  assert.deepEqual(on.reads, [{ includeIconRecords: true }]);
  assert.notDeepEqual(on.excluded, off.excluded);
  assert.ok(on.excluded.every(([, , ids]) => ids.includes('1')), 'content 1 is never an anchor');
  assert.equal(sectionOf(on.view, 'RECORD_EMOTION').status, 'EMPTY', 'no 설렘 anchor from the overridden review');
  assert.notEqual(sectionOf(off.view, 'RECORD_EMOTION').status, 'EMPTY', 'without the override the review is the 설렘 anchor');
  const low = await run({ overrideIcon: true, rows: [iconRow(0.8)] });
  assert.deepEqual(low.excluded, off.excluded);
  assert.deepEqual(low.view, off.view);
  // Override on, USE_IN_RECO off: an icon-less NEG row is not used.
  const textOnly = await run({ overrideIcon: true, rows: [{ content_id: 1, label: 'NEG', confidence: 0.99, source: 'EPISODE', record_id: 12, has_icon: 0 }] });
  assert.deepEqual(textOnly.excluded, off.excluded);
});
