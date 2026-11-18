const test = require('node:test');
const assert = require('node:assert/strict');
const { QUESTIONS, estimateCalls, flagsFor, selectQuestions, sameItems } = require('../scripts/eval_chat_quality.cjs');

test('paid call estimate: intent + explanation, retry at most once, none without AI', () => {
  assert.deepEqual(estimateCalls(7), { min: 7, expected: 14, max: 21 });
  assert.deepEqual(estimateCalls(7, { reuseIntents: true }), { min: 0, expected: 7, max: 14 });
  assert.deepEqual(estimateCalls(7, { noAi: true }), { min: 0, expected: 0, max: 0 });
});

test('fixed question list and --only selection', () => {
  assert.equal(QUESTIONS.length, 9);
  assert.deepEqual(selectQuestions('3,4').map(q => q.text), ['우울해', '강아지별에 간 내 강아지가 보고싶어']);
  assert.throws(() => selectQuestions('10'), /INVALID_ONLY/);
});

test('flags catch the reported problems', () => {
  const emotion = QUESTIONS[2];
  const flags = flagsFor(emotion, { title: 'Criminal Minds', contentType: 'DRAMA', genres: '범죄, 휴먼·드라마', overview: '',
    ottProviders: [{ name: 'Netflix', logoUrl: null }], reason: '우울한 기분과는 맞지 않아요.' });
  assert.deepEqual(flags, ['장르:crime', '줄거리없음', '영문제목', '로고없음', '부적합설명']);
  assert.deepEqual(flagsFor(QUESTIONS[0], { title: '그레이 아나토미', contentType: 'DRAMA', genres: '휴먼·드라마', overview: '병원',
    ottProviders: [], reason: '' }), ['드라마만', 'OTT없음']);
  assert.ok(flagsFor(QUESTIONS[5], { title: '로맨스', contentType: 'MOVIE', genres: '로맨스', overview: 'x',
    ottProviders: [{ name: 'Wavve', logoUrl: 'https://x' }] }).includes('netflix아님'));
});

test('overlap reports identical order', () => {
  const a = [{ contentId: '1' }, { contentId: '2' }];
  assert.deepEqual(sameItems(a, [...a]), { shared: 2, of: 2, sameOrder: true });
  assert.deepEqual(sameItems(a, [{ contentId: '2' }]), { shared: 1, of: 2, sameOrder: false });
});

test('A: reply OTT claims are checked against the cards; B: foreign script outside titles is flagged', () => {
  const { replyFlags } = require('../scripts/eval_chat_quality.cjs');
  const netflixQuestion = QUESTIONS[5];
  assert.deepEqual(replyFlags(netflixQuestion, '넷플릭스에서 볼 수 있는 로맨스 작품들로 골라봤어요.', [{ title: 'A', ottProviders: [] }]),
    ['OTT주장:NETFLIX', 'OTT없음안내누락']);
  assert.deepEqual(replyFlags(netflixQuestion, '넷플릭스에서는 찾지 못했어요. 대신 다른 OTT에 등록된 작품을 추천해요.',
    [{ title: 'A', ottProviders: [{ name: 'Wavve' }] }]), []);
  assert.deepEqual(replyFlags(QUESTIONS[4], '골라 봤어요 😊', [{ title: 'アニメ', ottProviders: [] }]), ['reply외국문자']);
  assert.deepEqual(replyFlags(QUESTIONS[4], "'アニメ'를 골랐어요.", [{ title: 'アニメ', ottProviders: [] }]), []);
  assert.ok(flagsFor(QUESTIONS[4], { title: '버디', contentType: 'MOVIE', genres: '공포', overview: 'x', ottProviders: [],
    reason: '공포가 मुख्य 장르예요.' }).includes('외국문자'));
});

test('animation is flagged only for an account that did not pick animation in onboarding', () => {
  const card = { title: '토이 스토리 5', contentType: 'MOVIE', genres: '가족, 애니메이션, 코미디', overview: 'x', ottProviders: [] };
  assert.ok(flagsFor(QUESTIONS[2], card, { animationAllowed: false }).includes('애니메이션'));
  assert.ok(!flagsFor(QUESTIONS[2], card, { animationAllowed: true }).includes('애니메이션'));
  assert.ok(!flagsFor(QUESTIONS[2], card).includes('애니메이션'));
});

test('19-rated cards are flagged from the origins ratings', () => {
  const card = { contentId: '9', title: '아가씨', contentType: 'MOVIE', genres: '로맨스', overview: 'x', ottProviders: [{ name: 'Netflix', logoUrl: 'https://x' }] };
  assert.ok(flagsFor(QUESTIONS[5], card, { ratings: new Map([['9', '19']]) }).includes('19등급'));
  assert.ok(!flagsFor(QUESTIONS[5], card, { ratings: new Map([['9', '15']]) }).includes('19등급'));
  assert.ok(!flagsFor(QUESTIONS[5], card).includes('19등급'));
});

test('genre skew is flagged when one genre (not drama, not the asked genre) is on more than half of the cards', () => {
  const { genreSkew } = require('../scripts/eval_chat_quality.cjs');
  const cards = ['애니메이션, 가족', '애니메이션, 코미디', '애니메이션', '로맨스', '휴먼·드라마'].map(genres => ({ genres }));
  assert.deepEqual(genreSkew(QUESTIONS[7], cards), ['장르쏠림:animation×3']);
  assert.deepEqual(genreSkew(QUESTIONS[7], cards.slice(1)), []);
});

test('genre skew uses the server exemptions: the genres the search used are not counted', () => {
  const { genreSkew } = require('../scripts/eval_chat_quality.cjs');
  const cards = ['코미디, 모험', '코미디', '코미디, 가족', '모험', '애니메이션'].map(genres => ({ genres }));
  assert.deepEqual(genreSkew(QUESTIONS[8], cards), ['장르쏠림:comedy×3']);
  assert.deepEqual(genreSkew(QUESTIONS[8], cards, ['코미디', '모험']), []);
  assert.deepEqual(genreSkew(QUESTIONS[8], ['애니메이션, 코미디', '애니메이션', '애니메이션', '코미디', '모험'].map(genres => ({ genres })), ['코미디', '모험']),
    ['장르쏠림:animation×3']);
});

test('conversation scenarios: 2-3 steps, fixtures say how each step continues, checks flag type/genre/repeats', () => {
  const { CONVERSATIONS, selectConversations, conversationFlags } = require('../scripts/eval_chat_quality.cjs');
  assert.deepEqual(CONVERSATIONS.map((c) => c.steps.map((s) => s.text)), [
    ['무서운 영화', '더 무서운 걸로'], ['로맨스 추천해줘', '드라마로는?'], ['코미디 추천', '다른 거', '영화로'],
  ]);
  for (const c of CONVERSATIONS) {
    assert.equal(c.steps[0].fixture.followUp, undefined, 'the first step has no history');
    for (const step of c.steps.slice(1)) assert.ok(['REFINE', 'ANOTHER'].includes(step.fixture.followUp));
  }
  assert.deepEqual(selectConversations('2').map((c) => c.no), [2]);
  assert.throws(() => selectConversations('9'), /INVALID_CONVERSATIONS/);
  const step = CONVERSATIONS[1].steps[1];
  const out = (contentType, genres, ids) => ({ intent: { contentType, genres, keywords: [] }, recommendations: ids.map((id) => ({ contentId: id })) });
  assert.deepEqual(conversationFlags(step, out('DRAMA', ['로맨스'], ['3', '4']), ['1', '2']), []);
  assert.deepEqual(conversationFlags(step, out('ANY', ['코미디'], ['1', '4']), ['1', '2']), ['유형:ANY', 'romance유지실패', '이전작품중복×1']);
});
