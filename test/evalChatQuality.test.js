const test = require('node:test');
const assert = require('node:assert/strict');
const { QUESTIONS, estimateCalls, flagsFor, selectQuestions, sameItems } = require('../scripts/eval_chat_quality.cjs');

test('paid call estimate: intent + explanation, retry at most once, none without AI', () => {
  assert.deepEqual(estimateCalls(7), { min: 7, expected: 14, max: 21 });
  assert.deepEqual(estimateCalls(7, { reuseIntents: true }), { min: 0, expected: 7, max: 14 });
  assert.deepEqual(estimateCalls(7, { noAi: true }), { min: 0, expected: 0, max: 0 });
});

test('fixed question list and --only selection', () => {
  assert.equal(QUESTIONS.length, 7);
  assert.deepEqual(selectQuestions('3,4').map(q => q.text), ['우울해', '강아지별에 간 내 강아지가 보고싶어']);
  assert.throws(() => selectQuestions('8'), /INVALID_ONLY/);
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
