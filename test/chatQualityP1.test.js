// P1 (team test feedback): unfamiliar cards, domestic OTT rank, popular fallback order, OTT logos, off-topic messages.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createChatRecommendationService, isPresentable } = require('../services/chatRecommendationService');
const { createChatService } = require('../services/chatService');
const { normalizeIntent } = require('../services/chatIntent');

const user = '26';
const intent = { contentType: 'MOVIE', genres: [], keywords: [], excludeGenres: [], ott: 'NONE' };
const row = (id, title, overview = `${title} 줄거리`) => ({ content_id: String(id), title, content_type: 'MOVIE', genres: '코미디', overview });
const base = { birthDateFor: async () => '1990-01-01', readRows: async () => [], env: {}, excludedIds: async () => [], genreCandidates: async () => [],
  overviewsFor: async () => new Map(), onboarding: { getOnboardingPreferences: async () => ({ genreIds: [] }) },
  genreRepository: { getAnimationGenreIds: async () => [] }, originPolicy: { order: async (items, { limit }) => items.slice(0, limit) } };

test('cards without an overview or without Korean in the title never appear, from any source', async () => {
  assert.equal(isPresentable({ title: 'Girlfriends', overview: '줄거리' }), false);
  assert.equal(isPresentable({ title: '말콤네 좀 말려줘', overview: '  ' }), false);
  assert.equal(isPresentable({ title: '오피스', overview: '사무실 이야기' }), true);
  const repo = createChatRecommendationService({birthDateFor:async()=>'1990-01-01', ...base, ottFor: async () => new Map(),
    repository: { getRecommendedContents: async () => [row(1, 'Resident Dead')], getPopularContents: async () => [row(2, '빈 줄거리', ''), row(3, '오피스')] } });
  assert.deepEqual((await repo.recommend({ userId: user, intent, limit: 5 })).map(i => i.contentId), ['3']);
});

test('works on a domestic OTT rank first inside their source; OTT never filters unless asked', async () => {
  const links = new Map([['3', [{ name: 'TVING', logoUrl: null, watchUrl: null }]]]);
  const repo = createChatRecommendationService({birthDateFor:async()=>'1990-01-01', ...base,
    ottFor: async ids => new Map(ids.filter(id => links.has(id)).map(id => [id, links.get(id)])),
    repository: { getRecommendedContents: async () => [row(1, '저장 추천')],
      getPopularContents: async () => [row(2, '인기 A'), row(3, '인기 B (티빙)'), row(4, '인기 C')] } });
  const out = await repo.recommend({ userId: user, intent, limit: 5 });
  assert.deepEqual(out.map(i => i.contentId), ['1', '3', '2', '4']);
});

test('chat stored/popular queries read overview; popular ranks by TMDB votes then popularity', async () => {
  const queries = [];
  const db = { query: async (options, params) => { queries.push({ sql: options.sql, params }); return [[]]; } };
  const schema = { get: async () => ({ hasColumn: (t, c) => c === 'genre_name' || (t === 'content' && c === 'vote_count'), hasTable: () => false }) };
  const repo = createChatRecommendationService({birthDateFor:async()=>'1990-01-01', ...base, db, schema, ottFor: async () => new Map() });
  await repo.recommend({ userId: user, intent, limit: 5 });
  const stored = queries.find(q => q.sql.includes('FROM recommendation r'));
  const popular = queries.find(q => q.sql.includes("c.overview<>''"));
  assert.match(stored.sql, /c\.overview/);
  assert.match(popular.sql, /ORDER BY \(COALESCE\(c\.vote_count,0\)>=20\) DESC,c\.popularity DESC,c\.vote_average DESC/);
  assert.deepEqual(popular.params, ['MOVIE', 200]);
});

test('empty ott_icon_url falls back to the provider config logo; unknown names stay null', async () => {
  const db = { query: async () => [[
    { content_id: '1', name: 'Disney+', logoUrl: null, watchUrl: null },
    { content_id: '1', name: 'Apple TV+', logoUrl: null, watchUrl: null },
    { content_id: '1', name: 'Wavve', logoUrl: 'https://db.example/wavve.png', watchUrl: null }]] };
  const repo = createChatRecommendationService({birthDateFor:async()=>'1990-01-01', ...base, db, schema: { get: async () => ({ hasColumn: () => false, hasTable: () => false }) },
    repository: { getRecommendedContents: async () => [row(1, '작품')], getPopularContents: async () => [] } });
  const [card] = await repo.recommend({ userId: user, intent, limit: 1 });
  assert.deepEqual(card.ottProviders.map(p => p.logoUrl), [
    'https://image.tmdb.org/t/p/w92/5eZ872CghnHFLB1j8grszbrx0dx.png', null, 'https://db.example/wavve.png']);
});

test('off-topic messages get a guide reply with one OpenAI call and no search; feelings are never off-topic', async () => {
  const calls = { explain: 0, recommend: 0 };
  const make = understood => createChatService({ env: {}, ai: { configured() {}, understand: async () => understood,
    explain: async (_m, _i, items) => { calls.explain++; return { reply: '골라 봤어요.', reasons: items.map(i => ({ contentId: i.contentId, reason: '밝아요.', fits: true })) }; } },
  recommendations: { recommend: async () => { calls.recommend++; return [{ contentId: '1', title: '작품', contentType: 'MOVIE', genres: '코미디', overview: 'x', ottProviders: [] }]; } } });
  const raw = extra => ({ contentType: 'ANY', genres: [], keywords: [], mood: 'NONE', excludeGenres: [], ott: 'NONE', offTopic: false, ...extra });
  const out = await make(raw({ offTopic: true })).chat(user, { message: '오늘 날씨 어때?' });
  assert.deepEqual(out.recommendations, []);
  assert.match(out.reply, /영화·드라마 추천을 도와드려요/);
  assert.deepEqual(calls, { explain: 0, recommend: 0 });
  assert.equal(normalizeIntent(raw({ offTopic: true, mood: 'BORED' }), '심심해').offTopic, false);
  assert.equal((await make(raw({ offTopic: true, mood: 'BORED' })).chat(user, { message: '심심해' })).recommendations.length, 1);
  assert.equal(normalizeIntent(raw({ offTopic: 'yes' }), 'x'), null);
});

test('feeling themes from the intent model widen ranking; MISSING never adds romance unless asked', async () => {
  const raw = extra => ({ contentType: 'ANY', genres: [], keywords: [], mood: 'NONE', excludeGenres: [], ott: 'NONE', offTopic: false, themes: [], ...extra });
  const missing = normalizeIntent(raw({ mood: 'MISSING', keywords: ['강아지별'], themes: ['강아지', '개', '반려견', '반려동물'] }), '강아지별에 간 내 강아지가 보고싶어');
  assert.deepEqual(missing.themes, ['강아지별', '강아지', '개', '반려견', '반려동물']);
  assert.deepEqual(missing.genres, ['가족', '휴먼·드라마']);
  assert.deepEqual(normalizeIntent(raw({ mood: 'MISSING', genres: ['로맨스'] }), '헤어진 사람이 그리워, 로맨스 볼래').genres, ['로맨스']);
  assert.equal(normalizeIntent(raw({ themes: [1] }), 'x'), null);
  const rows = [row(1, '가족 A', '할머니와 손녀의 여름'), row(2, '가족 B', '개봉 30주년 기념작'), row(3, '가족 C', '떠난 반려견을 기다리는 소년')];
  const repo = createChatRecommendationService({birthDateFor:async()=>'1990-01-01', ...base, ottFor: async () => new Map(),
    repository: { getRecommendedContents: async () => [], getPopularContents: async () => rows } });
  const out = await repo.recommend({ userId: user, intent: { ...intent, themes: missing.themes }, limit: 5 });
  assert.deepEqual(out.map(i => i.contentId), ['3', '1', '2']);
});

test('plot-theme matches outrank Korean-first; Korean-first still applies inside each theme tier', async () => {
  const { createChatOriginPolicy } = require('../services/chatOrigins');
  const origin = new Map([['MOVIE:1', { originalLanguage: 'ko', countryCodes: ['KR'] }], ['MOVIE:2', { originalLanguage: 'es', countryCodes: ['MX'] }],
    ['MOVIE:3', { originalLanguage: 'ko', countryCodes: ['KR'] }], ['MOVIE:4', { originalLanguage: 'en', countryCodes: ['US'] }]]);
  const originPolicy = createChatOriginPolicy({ origins: { get: async () => origin },
    repository: { getContentRefsByIds: async ids => ids.map(id => ({ content_id: id, content_type: 'MOVIE', tmdb_id: id })) } });
  const rows = [row(1, '한국 가족 드라마', '가족이 다시 모이는 이야기'), row(2, '치와와 대소동', '사라진 강아지를 찾아 떠나는 모험'),
    row(3, '한국 반려견 영화', '떠난 반려견을 그리워하는 소년'), row(4, '미국 가족 영화', '가족 이야기')];
  const repo = createChatRecommendationService({birthDateFor:async()=>'1990-01-01', ...base, originPolicy, ottFor: async () => new Map(),
    repository: { getRecommendedContents: async () => [], getPopularContents: async () => rows } });
  const out = await repo.recommend({ userId: user, intent: { ...intent, themes: ['강아지', '반려견'] }, limit: 4 });
  // Theme tier first (Korean 3 before Mexican 2), then the rest Korean-first (1 before 4).
  assert.deepEqual(out.map(i => i.contentId), ['3', '2', '1', '4']);
  const plain = await repo.recommend({ userId: user, intent, limit: 4 });
  assert.deepEqual(plain.map(i => i.contentId), ['1', '3', '2', '4']);
});

test('19-rated works: excluded under 19 or without a birth date, last for adults, kept in order when asked for', async () => {
  const { createChatOriginPolicy, validateOrigins } = require('../services/chatOrigins');
  const { fullAge } = require('../services/chatRecommendationService');
  const v2 = validateOrigins({ version: 'chat-origins-v2', generatedAt: '2026-11-11T00:00:00Z', contents: [
    { contentType: 'MOVIE', tmdbId: '1', originalLanguage: 'ko', countryCodes: ['KR'], ageRating: '19' },
    { contentType: 'MOVIE', tmdbId: '2', originalLanguage: 'ko', countryCodes: ['KR'], ageRating: '15' },
    { contentType: 'MOVIE', tmdbId: '3', originalLanguage: 'ko', countryCodes: ['KR'], ageRating: null }] });
  const originPolicy = createChatOriginPolicy({ origins: { get: async () => v2 },
    repository: { getContentRefsByIds: async ids => ids.map(id => ({ content_id: id, content_type: 'MOVIE', tmdb_id: id })) } });
  const rows = [row(1, '아가씨'), row(2, '로맨스 2'), row(3, '로맨스 3')];
  const make = (birthDate, now = Date.parse('2026-11-11T00:30:00+09:00')) => createChatRecommendationService({ ...base, originPolicy,
    birthDateFor: async () => birthDate, clock: () => now, ottFor: async () => new Map(),
    repository: { getRecommendedContents: async () => [], getPopularContents: async () => rows } });
  const ids = async (birthDate, extra = {}, now) => (await make(birthDate, now).recommend({ userId: user, intent: { ...intent, ...extra }, limit: 5 })).map(i => i.contentId);
  assert.deepEqual(await ids('1990-05-01'), ['2', '3', '1']);
  assert.deepEqual(await ids('1990-05-01', { adultRequested: true }), ['1', '2', '3']);
  assert.deepEqual(await ids(null, { adultRequested: true }), ['2', '3']);
  assert.deepEqual(await ids('2010-01-01', { adultRequested: true }), ['2', '3']);
  // Seoul date decides the birthday: 00:30 KST on 11-11 is still 11-10 in UTC.
  assert.deepEqual(await ids('2007-11-11'), ['2', '3', '1']);
  assert.deepEqual(await ids('2007-11-12'), ['2', '3']);
  assert.equal(fullAge('2008-02-29', '2027-02-28'), 18);
  assert.equal(fullAge('2099-01-01', '2026-11-11'), null);
});

test('a v1 origins file (no ageRating) still loads and never hides works', async () => {
  const { validateOrigins } = require('../services/chatOrigins');
  const v1 = validateOrigins({ version: 'chat-origins-v1', generatedAt: '2026-11-10T00:00:00Z',
    contents: [{ contentType: 'MOVIE', tmdbId: '1', originalLanguage: 'ko', countryCodes: ['KR'] }] });
  assert.equal(v1.get('MOVIE:1').ageRating, null);
  assert.throws(() => validateOrigins({ version: 'chat-origins-v2', generatedAt: '2026-11-10T00:00:00Z',
    contents: [{ contentType: 'MOVIE', tmdbId: '1', originalLanguage: 'ko', countryCodes: ['KR'], ageRating: 'R' }] }), e => e.code === 'CHAT_ORIGINS_INVALID');
});

test('explicit adult requests are detected by the server, not the model', () => {
  const raw = { contentType: 'ANY', genres: ['로맨스'], keywords: [] };
  for (const message of ['청불 로맨스', '청소년 관람불가 영화', '19금 드라마', '성인 로맨스']) assert.equal(normalizeIntent(raw, message).adultRequested, true, message);
  assert.equal(normalizeIntent(raw, '넷플릭스에서 볼 로맨스').adultRequested, false);
});

test('viewing situations map to genres, plot themes and exclusions from config; they are never off-topic', () => {
  const raw = extra => ({ contentType: 'MOVIE', genres: [], keywords: [], mood: 'NONE', excludeGenres: [], ott: 'NONE', offTopic: false, themes: [], situations: [], ...extra });
  const rainy = normalizeIntent(raw({ situations: ['RAINY'] }), '비 오는 날 볼 영화');
  assert.deepEqual(rainy.genres, ['로맨스', '휴먼·드라마']);
  assert.ok(rainy.themes.includes('잔잔'));
  const trip = normalizeIntent(raw({ situations: ['FRIENDS', 'TRAVEL'], offTopic: true }), '친구랑 여행 중에 볼 영화');
  assert.deepEqual(trip.genres, ['코미디', '모험']);
  assert.ok(trip.themes.includes('여행') && trip.themes.includes('우정'));
  assert.deepEqual(trip.excludeGenres, ['공포']);
  assert.equal(trip.offTopic, false);
  // An explicit genre wins over the situation genres.
  assert.deepEqual(normalizeIntent(raw({ situations: ['RAINY'], genres: ['공포'] }), '비 오는 날 공포영화').genres, ['공포']);
  // Mood and situation genres combine.
  assert.deepEqual(normalizeIntent(raw({ mood: 'DOWN', situations: ['RAINY'] }), '비 오는데 우울해').genres, ['코미디', '가족', '음악', '로맨스', '휴먼·드라마']);
  assert.equal(normalizeIntent(raw({ situations: ['BEACH'] }), 'x'), null);
  const { relaxedIntents } = require('../services/chatIntent');
  assert.deepEqual(relaxedIntents(rainy).map(i => i.genres), [[]]);
});

test('popular fallback cards go through Korean-first ordering', async () => {
  const { createChatOriginPolicy } = require('../services/chatOrigins');
  const origin = new Map([['MOVIE:1', { originalLanguage: 'en', countryCodes: ['US'] }], ['MOVIE:2', { originalLanguage: 'ja', countryCodes: ['JP'] }],
    ['MOVIE:3', { originalLanguage: 'ko', countryCodes: ['KR'] }]]);
  const originPolicy = createChatOriginPolicy({ origins: { get: async () => origin },
    repository: { getContentRefsByIds: async ids => ids.map(id => ({ content_id: id, content_type: 'MOVIE', tmdb_id: id })) } });
  let asked;
  const repo = createChatRecommendationService({ ...base, originPolicy, ottFor: async () => new Map(),
    repository: { getRecommendedContents: async () => [], getPopularContents: async input => { asked = input; return [row(1, '미국 영화'), row(2, '일본 영화'), row(3, '한국 영화')]; } } });
  const out = await repo.recommend({ userId: user, intent, limit: 2 });
  assert.deepEqual(out.map(i => [i.contentId, i.source]), [['3', 'POPULAR_FALLBACK'], ['1', 'POPULAR_FALLBACK']]);
  assert.equal(asked.limit, 200);
});

test('RAINY/ALONE situation genres let drama-only works match; themes then Korean-first ordering stays', async () => {
  const raw = extra => ({ contentType: 'MOVIE', genres: [], keywords: [], mood: 'NONE', excludeGenres: [], ott: 'NONE', offTopic: false, themes: [], situations: [], ...extra });
  const rainy = normalizeIntent(raw({ situations: ['RAINY'] }), '비 오는 날 볼 영화');
  assert.equal(rainy.dramaMatches, true);
  assert.equal(normalizeIntent(raw({ situations: ['FRIENDS'] }), '친구랑 볼 영화').dramaMatches, false);
  // An explicit genre keeps the strong-genre rule.
  assert.equal(normalizeIntent(raw({ situations: ['RAINY'], genres: ['코미디'] }), '비 오는 날 코미디').dramaMatches, false);
  const { createChatOriginPolicy } = require('../services/chatOrigins');
  const origin = new Map([['MOVIE:1', { originalLanguage: 'en', countryCodes: ['US'] }], ['MOVIE:2', { originalLanguage: 'ko', countryCodes: ['KR'] }],
    ['MOVIE:3', { originalLanguage: 'en', countryCodes: ['US'] }], ['MOVIE:4', { originalLanguage: 'ko', countryCodes: ['KR'] }]]);
  const originPolicy = createChatOriginPolicy({ origins: { get: async () => origin },
    repository: { getContentRefsByIds: async ids => ids.map(id => ({ content_id: id, content_type: 'MOVIE', tmdb_id: id })) } });
  const rows = [{ ...row(1, '외국 로맨스', '사랑 이야기'), genres: '로맨스' }, { ...row(2, '한국 드라마 영화', '가족 이야기'), genres: '휴먼·드라마' },
    { ...row(3, '외국 잔잔한 영화', '잔잔한 하루'), genres: '휴먼·드라마' }, { ...row(4, '한국 스릴러', '추적'), genres: '스릴러' }];
  const repo = createChatRecommendationService({ ...base, originPolicy, ottFor: async () => new Map(),
    repository: { getRecommendedContents: async () => [], getPopularContents: async () => rows } });
  const out = await repo.recommend({ userId: user, intent: rainy, limit: 5 });
  // 3 matches the theme 잔잔 first; then Korean 2; then foreign 1. The thriller never matches.
  assert.deepEqual(out.map(i => i.contentId), ['3', '2', '1']);
  const strict = await repo.recommend({ userId: user, intent: { ...rainy, dramaMatches: false }, limit: 5 });
  assert.deepEqual(strict.map(i => i.contentId), ['1']);
});

test('no single genre fills more than half of the cards unless the search asked for it; short lists refill', async () => {
  const { diversify } = require('../services/chatService');
  const card = (id, genres) => ({ contentId: String(id), title: `작품${id}`, contentType: 'MOVIE', genres, overview: 'x', ottProviders: [] });
  const cards = [card(1, '애니메이션, 가족'), card(2, '애니메이션'), card(3, '애니메이션, 코미디'), card(4, '애니메이션'),
    card(5, '로맨스'), card(6, '액션'), card(7, '애니메이션'), card(8, '휴먼·드라마')];
  assert.deepEqual(diversify(cards, 5).map(i => i.contentId), ['1', '2', '5', '6', '8']);
  assert.deepEqual(diversify(cards, 5, ['애니메이션']).map(i => i.contentId), ['1', '2', '3', '4', '5']);
  // Drama is never counted.
  assert.equal(diversify([1, 2, 3, 4, 5].map(n => card(n, '휴먼·드라마')), 5).length, 5);
  // Not enough other works: skipped ones come back in their original order.
  assert.deepEqual(diversify(cards.slice(0, 5), 5).map(i => i.contentId), ['1', '2', '3', '4', '5']);
  assert.deepEqual(diversify(cards, 1).map(i => i.contentId), ['1']);
  // Through the service: the 8 explained candidates are cut to 5 with the cap.
  const service = createChatService({ env: {}, ai: { configured() {},
    understand: async () => ({ contentType: 'MOVIE', genres: [], keywords: [], mood: 'BORED', excludeGenres: [], ott: 'NONE', offTopic: false, themes: [], situations: [] }),
    explain: async (_m, _i, items) => ({ reply: '심심할 땐 이런 작품이 좋아요.', reasons: items.map(i => ({ contentId: i.contentId, reason: '재미있어요.', fits: true })) }) },
  recommendations: { recommend: async ({ limit }) => cards.slice(0, limit) } });
  const out = await service.chat(user, { message: '심심해', limit: 5 });
  assert.deepEqual(out.recommendations.map(i => i.contentId), ['1', '2', '5', '6', '8']);
});

test('theme match is two tiers: any theme vs none; Korean-first inside each tier; 강아지별 keeps the Chihuahua film first', async () => {
  const { createChatOriginPolicy } = require('../services/chatOrigins');
  const policyFor = origin => createChatOriginPolicy({ origins: { get: async () => origin },
    repository: { getContentRefsByIds: async ids => ids.map(id => ({ content_id: id, content_type: 'MOVIE', tmdb_id: id })) } });
  const make = (rows, origin) => createChatRecommendationService({ ...base, originPolicy: policyFor(origin), ottFor: async () => new Map(),
    repository: { getRecommendedContents: async () => [], getPopularContents: async () => rows } });
  // 친구랑 여행: a foreign work mentioning two themes no longer beats a Korean work mentioning one.
  const trip = [row(1, '외국 로드무비', '친구들과 떠나는 여행'), row(2, '한국 우정 영화', '오랜 친구의 이야기'), row(3, '한국 가족 영화', '집에서 생긴 일')];
  const tripOrigin = new Map([['MOVIE:1', { originalLanguage: 'en', countryCodes: ['US'] }], ['MOVIE:2', { originalLanguage: 'ko', countryCodes: ['KR'] }],
    ['MOVIE:3', { originalLanguage: 'ko', countryCodes: ['KR'] }]]);
  const tripOut = await make(trip, tripOrigin).recommend({ userId: user, intent: { ...intent, themes: ['친구', '우정', '여행', '떠나'] }, limit: 3 });
  assert.deepEqual(tripOut.map(i => i.contentId), ['2', '1', '3']);
  // 강아지별: the foreign Chihuahua film (mentions 강아지) stays ahead of Korean family dramas that mention no theme.
  const dog = [row(10, '한국 가족 드라마', '가족 사이의 상처와 그리움'), row(11, '치와와 대소동', '사라진 강아지를 찾아 떠나는 모험'),
    row(12, '하이킥 가족', '가족이 함께 버티는 이야기')];
  const dogOrigin = new Map([['MOVIE:10', { originalLanguage: 'ko', countryCodes: ['KR'] }], ['MOVIE:11', { originalLanguage: 'en', countryCodes: ['US'] }],
    ['MOVIE:12', { originalLanguage: 'ko', countryCodes: ['KR'] }]]);
  const dogOut = await make(dog, dogOrigin).recommend({ userId: user, intent: { ...intent, themes: ['강아지별', '강아지', '개', '반려견', '반려동물'] }, limit: 3 });
  assert.deepEqual(dogOut.map(i => i.contentId), ['11', '10', '12']);
});
