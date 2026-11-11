// Team test feedback 2026-11-11 (scripts/eval_chat_quality.cjs baseline): drama format word, mood genres,
// excluded genres, fits=false, OTT intent with server-written facts, foreign-script wording.
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeIntent } = require('../services/chatIntent');
const { createChatRecommendationService } = require('../services/chatRecommendationService');
const { createChatService } = require('../services/chatService');
const { mentionedOtts, ottKeyOf } = require('../services/chatOtt');

const user = '26';
const raw = (extra = {}) => ({ contentType: 'ANY', genres: [], keywords: [], mood: 'NONE', excludeGenres: [], ott: 'NONE', ...extra });
const row = (id, title, genres, type = 'MOVIE') => ({ content_id: String(id), title, content_type: type, genres, overview: `${title} 줄거리` });

test('"드라마" is the format, not the Drama genre; Drama is dropped next to a stronger genre', () => {
  assert.deepEqual(normalizeIntent(raw({ contentType: 'DRAMA', genres: ['휴먼·드라마'] }), '드라마 추천해 줘').genres, []);
  const light = normalizeIntent(raw({ contentType: 'DRAMA', genres: ['코미디', '휴먼·드라마'] }), '가볍게 웃을 수 있는 드라마');
  assert.deepEqual(light.genres, ['코미디']);
  assert.deepEqual(light.excludeGenres, ['공포', '스릴러', '범죄', '전쟁']);
  assert.deepEqual(normalizeIntent(raw({ genres: ['휴먼·드라마'] }), '감동적인 휴먼 드라마').genres, ['휴먼·드라마']);
});

test('mood requests search mood genres (emotionMapping reused) and avoid dark genres; explicit genres win', () => {
  const missing = normalizeIntent(raw({ genres: ['휴먼·드라마'], mood: 'MISSING' }), '강아지별에 간 내 강아지가 보고싶어');
  assert.deepEqual(missing.genres, ['가족', '휴먼·드라마']);
  assert.ok(missing.excludeGenres.includes('공포') && missing.excludeGenres.includes('범죄'));
  const down = normalizeIntent(raw({ mood: 'DOWN' }), '우울해');
  assert.deepEqual(down.genres, ['코미디', '가족', '음악']);
  assert.notDeepEqual(down.genres, missing.genres);
  assert.deepEqual(normalizeIntent(raw({ genres: ['스릴러'], mood: 'DOWN' }), '우울한데 스릴러 볼래').genres, ['스릴러']);
  assert.ok(!normalizeIntent(raw({ genres: ['스릴러'], mood: 'DOWN' }), '우울한데 스릴러 볼래').excludeGenres.includes('스릴러'));
  assert.deepEqual(normalizeIntent(raw({ contentType: 'MOVIE', genres: ['공포'] }), '웃긴 공포영화').excludeGenres, []);
  assert.equal(normalizeIntent(raw({ mood: 'HAPPY' }), 'x'), null);
  assert.equal(normalizeIntent(raw({ ott: 'NETFLIXX' }), 'x'), null);
});

function recommender({ genreRows = [], popular = [], links = new Map(), onGenre = () => {} } = {}) {
  return createChatRecommendationService({birthDateFor:async()=>'1990-01-01', readRows: async () => [], env: {}, excludedIds: async () => [],
    genreCandidates: async (type, genres, limit, options = {}) => { onGenre({ type, genres, options }); return genreRows.filter(r => r.content_type === type && (!options.ottNames || links.get(r.content_id)?.length)); },
    overviewsFor: async () => new Map(), ottFor: async ids => new Map(ids.filter(id => links.has(id)).map(id => [id, links.get(id)])),
    onboarding: { getOnboardingPreferences: async () => ({ genreIds: [] }) }, genreRepository: { getAnimationGenreIds: async () => [] },
    originPolicy: { order: async (items, { limit }) => items.slice(0, limit) },
    repository: { getRecommendedContents: async () => [], getPopularContents: async ({ contentType }) => popular.filter(r => r.content_type === contentType) } });
}

test('excluded genres never come back through any source, and Drama alone does not satisfy a stronger genre', async () => {
  const intent = normalizeIntent(raw({ contentType: 'DRAMA', genres: ['코미디'] }), '가볍게 웃을 수 있는 드라마');
  const repo = recommender({
    genreRows: [row(1, '몽크', '코미디, 스릴러, 휴먼·드라마', 'DRAMA'), row(2, '오피스', '코미디', 'DRAMA')],
    popular: [row(3, '그레이 아나토미', '휴먼·드라마', 'DRAMA'), row(4, '크리미널 마인드', '범죄, 휴먼·드라마', 'DRAMA')] });
  assert.deepEqual((await repo.recommend({ userId: user, intent, limit: 5 })).map(i => i.title), ['오피스']);
});

test('requested OTT filters cards; with no match, works on another OTT come first', async () => {
  const links = new Map([['1', [{ name: 'Netflix', logoUrl: null, watchUrl: null }]], ['2', [{ name: 'Wavve', logoUrl: null, watchUrl: null }]]]);
  const genreRows = [row(3, '로맨스 C', '로맨스'), row(2, '로맨스 B', '로맨스'), row(1, '로맨스 A', '로맨스')];
  const calls = [];
  const intent = normalizeIntent(raw({ contentType: 'MOVIE', genres: ['로맨스'], ott: 'NETFLIX' }), '넷플릭스에서 볼 로맨스');
  const out = await recommender({ genreRows, links, onGenre: c => calls.push(c) }).recommend({ userId: user, intent, limit: 5 });
  assert.deepEqual(out.map(i => i.contentId), ['1']);
  assert.deepEqual(calls[0].options.ottNames, ['netflix', '넷플릭스', 'netflixstandardwithads']);
  const none = await recommender({ genreRows, links: new Map([['2', links.get('2')]]) }).recommend({ userId: user, intent, limit: 5 });
  assert.deepEqual(none.map(i => i.contentId), ['2', '3', '1']);
});

test('genre candidate SQL ranks strong genre matches first and binds parameters in clause order', async () => {
  const queries = [];
  const db = { query: async (options, params) => { queries.push({ sql: options.sql, params }); return [[]]; } };
  const schema = { get: async () => ({ hasColumn: (t, c) => c === 'genre_name', hasTable: () => false }) };
  const repo = createChatRecommendationService({birthDateFor:async()=>'1990-01-01', db, schema, readRows: async () => [], env: {}, excludedIds: async () => [],
    overviewsFor: async () => new Map(), ottFor: async () => new Map(), onboarding: { getOnboardingPreferences: async () => ({ genreIds: [] }) },
    genreRepository: { getAnimationGenreIds: async () => [] }, originPolicy: { order: async items => items },
    repository: { getRecommendedContents: async () => [], getPopularContents: async () => [] } });
  await repo.recommend({ userId: user, intent: { contentType: 'MOVIE', genres: ['로맨스'], keywords: [], ott: 'NETFLIX', excludeGenres: [] }, limit: 5 });
  const [withOtt, plain] = queries.filter(q => q.sql.includes('FROM content c'));
  assert.match(withOtt.sql, /EXISTS \(SELECT 1 FROM content_ott/);
  assert.match(withOtt.sql, /ORDER BY SUM\(g\.genre_name IN \(\?\)\) DESC,COUNT\(DISTINCT g\.genre_id\) DESC,c\.popularity DESC/);
  // WHERE type, genre names, OTT names; then ORDER BY strong genres; then LIMIT.
  assert.deepEqual(withOtt.params, ['MOVIE', '로맨스', 'netflix', '넷플릭스', 'netflixstandardwithads', '로맨스', 100]);
  assert.doesNotMatch(plain.sql, /content_ott/);
  assert.deepEqual(plain.params, ['MOVIE', '로맨스', '로맨스', 100]);
});

const card = (id, title, providers = []) => ({ contentId: String(id), title, contentType: 'MOVIE', genres: '로맨스', overview: '줄거리',
  detailPath: `/api/contents/MOVIE/${id}/detail`, source: 'GENRE_MATCH', algorithmReason: null, ottProviders: providers });
function chat({ understand = raw(), cards, explain }) {
  const asked = [];
  const service = createChatService({ env: {}, ai: { configured() {}, understand: async () => structuredClone(understand),
    explain: async (...args) => { asked.push(args); return explain(...args); } },
    recommendations: { recommend: async ({ limit }) => { asked.limit = limit; return cards.slice(0, limit); } } });
  return { service, asked };
}
const reasonsFor = (items, extra = () => ({})) => items.map(i => ({ contentId: i.contentId, reason: '잔잔한 이야기예요.', fits: true, ...extra(i) }));

test('fits=false works are dropped and spare candidates fill the limit; public intent keeps its contract', async () => {
  const cards = [1, 2, 3, 4, 5, 6, 7, 8].map(n => card(n, `작품${n}`));
  const { service, asked } = chat({ understand: raw({ mood: 'DOWN' }), cards,
    explain: async (_m, intent, items) => ({ reply: '힘든 날엔 편한 작품이 좋아요.', reasons: reasonsFor(items, i => ({ fits: i.contentId !== '2' })) }) });
  const out = await service.chat(user, { message: '우울해', limit: 5 });
  assert.equal(asked.limit, 8);
  assert.deepEqual(out.recommendations.map(i => i.contentId), ['1', '3', '4', '5', '6']);
  assert.deepEqual(Object.keys(out.intent), ['contentType', 'genres', 'keywords']);
  assert.equal(asked[0][1].mood, 'DOWN');
});

test('foreign script is retried once with the reason, titles are exempt, and a second failure is 502', async () => {
  const cards = [card(1, 'No dejes a los niños solos'), card(2, 'アニメ')];
  let n = 0;
  const { service, asked } = chat({ cards, explain: async (_m, _i, items) => ({ reply: '골라 봤어요.',
    reasons: reasonsFor(items, i => ({ reason: n++ === 0 && i.contentId === '1' ? '공포가 मुख्य 장르예요.' : `'${i.title}'는 잔잔해요.` })) }) });
  const out = await service.chat(user, { message: '추천', limit: 2 });
  assert.equal(asked.length, 2);
  assert.deepEqual(asked[1].slice(3), [true, ['SCRIPT']]);
  assert.equal(out.recommendations.length, 2);
  const bad = chat({ cards, explain: async (_m, _i, items) => ({ reply: '좋아요 😊', reasons: reasonsFor(items) }) });
  await assert.rejects(() => bad.service.chat(user, { message: '추천', limit: 2 }), e => e.code === 'OPENAI_INVALID_RESPONSE');
  assert.equal(bad.asked.length, 2);
});

test('OTT facts are written by the server from the final cards, never by the model', async () => {
  const netflix = [{ name: 'Netflix', logoUrl: null, watchUrl: null }];
  const wavve = [{ name: 'Wavve', logoUrl: null, watchUrl: null }];
  const understand = raw({ genres: ['로맨스'], ott: 'NETFLIX' });
  const claim = async (_m, _i, items, retry) => ({ reply: retry ? '설레는 이야기들이에요.' : '넷플릭스에서 볼 수 있는 로맨스예요.', reasons: reasonsFor(items) });
  const found = chat({ understand, cards: [card(1, '로맨스 A', netflix)], explain: claim });
  const out = await found.service.chat(user, { message: '넷플릭스에서 볼 로맨스', limit: 1 });
  assert.equal(out.reply, '넷플릭스에 등록된 작품으로 골랐어요. 설레는 이야기들이에요.');
  assert.deepEqual(found.asked[1].slice(3), [true, ['OTT']]);
  const missing = chat({ understand, cards: [card(2, '로맨스 B', wavve), card(3, '로맨스 C')],
    explain: async (_m, _i, items) => ({ reply: '넷플릭스 작품이에요.', reasons: reasonsFor(items) }) });
  const fallback = await missing.service.chat(user, { message: '넷플릭스에서 볼 로맨스', limit: 2 });
  assert.equal(fallback.reply, '넷플릭스에서는 찾지 못했어요. 대신 다른 OTT에 등록된 작품을 추천해요.');
  assert.equal(fallback.recommendations.length, 2);
});

test('OTT names are recognized in DB and Korean spellings', () => {
  assert.equal(ottKeyOf('Disney+'), 'DISNEY_PLUS');
  assert.equal(ottKeyOf('Coupang Play'), 'COUPANG_PLAY');
  assert.equal(ottKeyOf('Netflix Standard with Ads'), 'NETFLIX');
  assert.deepEqual(mentionedOtts('티빙이나 왓챠에서 봐요'), ['TVING', 'WATCHA']);
  assert.deepEqual(mentionedOtts('가족 이야기예요'), []);
});

// P0 follow-up (after_p0 run): 강아지별 was used as a title filter and ended empty; the OTT notice repeated the model.
test('mood keywords become rank-only themes; a mood request never ends empty', async () => {
  const intent = normalizeIntent(raw({ keywords: ['강아지별'], mood: 'MISSING' }), '강아지별에 간 내 강아지가 보고싶어');
  assert.deepEqual([intent.keywords, intent.themes], [[], ['강아지별']]);
  const searched = [];
  const service = createChatService({ env: {}, ai: { configured() {}, understand: async () => raw({ keywords: ['강아지별'], mood: 'MISSING' }),
    explain: async (_m, _i, items) => ({ reply: '보고 싶은 마음이 크겠어요.', reasons: reasonsFor(items) }) },
  recommendations: { recommend: async ({ intent: used }) => { searched.push(used.genres); return used.genres.length ? [] : [card(9, '가족 이야기')]; } } });
  const out = await service.chat(user, { message: '강아지별에 간 내 강아지가 보고싶어', limit: 5 });
  assert.deepEqual(searched, [['가족', '휴먼·드라마'], []]);
  assert.deepEqual(out.recommendations.map(i => i.contentId), ['9']);
  assert.deepEqual(out.intent, { contentType: 'ANY', genres: [], keywords: [] });
});

test('a title keyword that finds nothing is retried as a theme; the empty reply is 해요체', async () => {
  const searched = [];
  const make = rows => createChatService({ env: {}, ai: { configured() {}, understand: async () => raw({ genres: ['코미디'], keywords: ['없는제목'] }),
    explain: async (_m, _i, items) => ({ reply: '골라 봤어요.', reasons: reasonsFor(items) }) },
  recommendations: { recommend: async ({ intent: used }) => { searched.push([used.keywords, used.themes]); return used.keywords.length ? [] : rows; } } });
  assert.equal((await make([card(1, '코미디')]).chat(user, { message: '없는제목 코미디' })).recommendations.length, 1);
  assert.deepEqual(searched, [[['없는제목'], []], [[], ['없는제목']]]);
  const empty = await make([]).chat(user, { message: '없는제목 코미디' });
  assert.equal(empty.reply, '조건에 맞는 작품을 찾지 못했어요. 조건을 조금 바꿔 주세요.');
});

test('themes reorder candidates by title/overview mentions without filtering', async () => {
  const intent = { ...normalizeIntent(raw({ mood: 'MISSING' }), '보고싶어'), themes: ['반려견'] };
  const repo = recommender({ genreRows: [row(1, '가족 A', '가족'), { ...row(2, '가족 B', '가족'), overview: '떠난 반려견을 그리워하는 이야기' }] });
  assert.deepEqual((await repo.recommend({ userId: user, intent, limit: 5 })).map(i => i.contentId), ['2', '1']);
});

test('the server OTT notice replaces a model sentence that only announces the selection', () => {
  const { joinReply } = require('../services/chatService');
  assert.equal(joinReply('넷플릭스에 등록된 작품으로 골랐어요.', '로맨스 작품들로 골라봤어요.'), '넷플릭스에 등록된 작품으로 골랐어요.');
  assert.equal(joinReply('넷플릭스에 등록된 작품으로 골랐어요.', '로맨스 작품들로 골라봤어요. 설레는 이야기가 많아요.'),
    '넷플릭스에 등록된 작품으로 골랐어요. 설레는 이야기가 많아요.');
  assert.equal(joinReply('넷플릭스에 등록된 작품으로 골랐어요.', '설레는 이야기가 많아요.'), '넷플릭스에 등록된 작품으로 골랐어요. 설레는 이야기가 많아요.');
  assert.equal(joinReply('', '로맨스 작품들로 골라봤어요.'), '로맨스 작품들로 골라봤어요.');
});
