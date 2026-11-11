// P1 (team test feedback): unfamiliar cards, domestic OTT rank, popular fallback order, OTT logos, off-topic messages.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createChatRecommendationService, isPresentable } = require('../services/chatRecommendationService');
const { createChatService } = require('../services/chatService');
const { normalizeIntent } = require('../services/chatIntent');

const user = '26';
const intent = { contentType: 'MOVIE', genres: [], keywords: [], excludeGenres: [], ott: 'NONE' };
const row = (id, title, overview = `${title} 줄거리`) => ({ content_id: String(id), title, content_type: 'MOVIE', genres: '코미디', overview });
const base = { readRows: async () => [], env: {}, excludedIds: async () => [], genreCandidates: async () => [],
  overviewsFor: async () => new Map(), onboarding: { getOnboardingPreferences: async () => ({ genreIds: [] }) },
  genreRepository: { getAnimationGenreIds: async () => [] }, originPolicy: { order: async (items, { limit }) => items.slice(0, limit) } };

test('cards without an overview or without Korean in the title never appear, from any source', async () => {
  assert.equal(isPresentable({ title: 'Girlfriends', overview: '줄거리' }), false);
  assert.equal(isPresentable({ title: '말콤네 좀 말려줘', overview: '  ' }), false);
  assert.equal(isPresentable({ title: '오피스', overview: '사무실 이야기' }), true);
  const repo = createChatRecommendationService({ ...base, ottFor: async () => new Map(),
    repository: { getRecommendedContents: async () => [row(1, 'Resident Dead')], getPopularContents: async () => [row(2, '빈 줄거리', ''), row(3, '오피스')] } });
  assert.deepEqual((await repo.recommend({ userId: user, intent, limit: 5 })).map(i => i.contentId), ['3']);
});

test('works on a domestic OTT rank first inside their source; OTT never filters unless asked', async () => {
  const links = new Map([['3', [{ name: 'TVING', logoUrl: null, watchUrl: null }]]]);
  const repo = createChatRecommendationService({ ...base,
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
  const repo = createChatRecommendationService({ ...base, db, schema, ottFor: async () => new Map() });
  await repo.recommend({ userId: user, intent, limit: 5 });
  const stored = queries.find(q => q.sql.includes('FROM recommendation r'));
  const popular = queries.find(q => q.sql.includes("c.overview<>''"));
  assert.match(stored.sql, /c\.overview/);
  assert.match(popular.sql, /ORDER BY \(COALESCE\(c\.vote_count,0\)>=20\) DESC,c\.popularity DESC,c\.vote_average DESC/);
  assert.deepEqual(popular.params, ['MOVIE', 60]);
});

test('empty ott_icon_url falls back to the provider config logo; unknown names stay null', async () => {
  const db = { query: async () => [[
    { content_id: '1', name: 'Disney+', logoUrl: null, watchUrl: null },
    { content_id: '1', name: 'Apple TV+', logoUrl: null, watchUrl: null },
    { content_id: '1', name: 'Wavve', logoUrl: 'https://db.example/wavve.png', watchUrl: null }]] };
  const repo = createChatRecommendationService({ ...base, db, schema: { get: async () => ({ hasColumn: () => false, hasTable: () => false }) },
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
  const repo = createChatRecommendationService({ ...base, ottFor: async () => new Map(),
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
  const repo = createChatRecommendationService({ ...base, originPolicy, ottFor: async () => new Map(),
    repository: { getRecommendedContents: async () => [], getPopularContents: async () => rows } });
  const out = await repo.recommend({ userId: user, intent: { ...intent, themes: ['강아지', '반려견'] }, limit: 4 });
  // Theme tier first (Korean 3 before Mexican 2), then the rest Korean-first (1 before 4).
  assert.deepEqual(out.map(i => i.contentId), ['3', '2', '1', '4']);
  const plain = await repo.recommend({ userId: user, intent, limit: 4 });
  assert.deepEqual(plain.map(i => i.contentId), ['1', '3', '2', '4']);
});
