const test = require('node:test');
const assert = require('node:assert/strict');
const { hasFinalConsonant, particleFor, withParticle } = require('../utils/koreanParticle');
const copy = require('../services/recommendationCopy');
const { createRecommendationCopy } = require('../services/recommendationCopy');
const { createHomeRepository } = require('../repositories/homeRepository');

const minimalConfig = (overrides = {}) => ({
  candidateLimit: 10,
  displayLimit: 10,
  home: { POPULAR: { titles: [{ id: 'p.1', template: '인기' }] } },
  ...overrides,
});

test('particles follow the final consonant, digits read in Korean, Latin as no final', () => {
  assert.equal(withParticle('사랑의 불시착', '과와'), '사랑의 불시착과');
  assert.equal(withParticle('도깨비', '과와'), '도깨비와');
  assert.equal(withParticle('응답하라 1988', '과와'), '응답하라 1988과');
  assert.equal(withParticle('스물다섯 스물하나 2', '과와'), '스물다섯 스물하나 2와');
  assert.equal(withParticle('Parasite', '과와'), 'Parasite와');
  assert.equal(particleFor('무빙', '을를'), '을');
  assert.equal(particleFor('도깨비', '을를'), '를');
  assert.equal(particleFor('스릴러', '이가'), '가');
  assert.equal(particleFor('액션', '이가'), '이');
  assert.equal(particleFor('설렘', '을를'), '을');
  assert.equal(particleFor('통쾌함', '은는'), '은');
  assert.equal(hasFinalConsonant('기생충!'), true, 'trailing punctuation is skipped');
  assert.equal(hasFinalConsonant(''), false);
  assert.throws(() => particleFor('x', '로으로'), /Unknown particle pair/);
});

test('shipped copy renders every home row and explore section title', () => {
  const vars = { nickname: '예솔', genre: '스릴러', work: '무빙', person: '류승룡', emotion: '설렘', ottNames: '넷플릭스, 티빙' };
  // The first title of every key (rotation off); the random pick has its own test.
  const firstCopy = createRecommendationCopy(undefined, { rotation: false });
  assert.equal(firstCopy.title('home', 'POPULAR').title, '많이 찾는 콘텐츠를 모아봤어요');
  assert.equal(firstCopy.title('home', 'ONBOARDING_GENRE', vars).title, '예솔님이 좋아하는 스릴러 작품');
  assert.equal(firstCopy.title('home', 'INTERESTED_SIMILAR', { work: '사랑의 불시착' }).title, '〈사랑의 불시착〉을 좋아한다면, 이 작품도');
  assert.equal(firstCopy.title('home', 'INTERESTED_SIMILAR', { work: '도깨비' }).title, '〈도깨비〉를 좋아한다면, 이 작품도');
  assert.equal(firstCopy.title('explore', 'header', vars).title, '넷플릭스, 티빙에서 바로 볼 수 있는 작품만 골랐어요');
  assert.equal(firstCopy.title('explore', 'recordRequired', vars).title, '작품을 기록하면 예솔님만을 위한 추천이 열려요');
  assert.equal(firstCopy.title('explore', 'RECORD_PEOPLE', vars).title, '〈무빙〉 속 류승룡의 다른 작품');
  assert.equal(firstCopy.title('explore', 'RECORD_STORY', vars).title, '〈무빙〉과 이야기가 닮은 작품');
  assert.equal(firstCopy.title('explore', 'RECORD_GENRE', vars).title, '〈무빙〉처럼 스릴러가 끌린다면');
  assert.deepEqual(firstCopy.title('explore', 'RECORD_EMOTION', vars, { emotionId: 1 }), {
    title: '〈무빙〉에서 느낀 설렘을 다시', titleId: 'explore.recordEmotion.1',
  });
  assert.deepEqual(firstCopy.title('explore', 'RECORD_EMOTION', { ...vars, emotion: '통쾌함' }, { emotionId: 4 }), {
    title: '〈무빙〉처럼 속이 뻥 뚫리는 작품', titleId: 'explore.emotionCatharsis.1',
  });
  assert.deepEqual(firstCopy.title('explore', 'RECORD_EMOTION', { ...vars, emotion: '놀라움' }, { emotionId: 2 }), {
    title: '〈무빙〉처럼 반전에 놀라게 될 작품', titleId: 'explore.emotionSurprise.1',
  });
  assert.equal(copy.candidateLimit, 20);
  assert.equal(copy.selectItems([...Array(25).keys()]).length, copy.displayLimit);
});

test('missing values and unknown keys throw instead of rendering a broken title', () => {
  assert.throws(() => copy.title('home', 'ONBOARDING_GENRE', { nickname: '예솔' }), /missing value for \{genre\}/);
  assert.throws(() => copy.title('home', 'NOPE'), /no titles/);
});

test('broken config is rejected at load time', () => {
  assert.throws(() => createRecommendationCopy(minimalConfig({ home: { A: { titles: [] } } })), /needs titles/);
  assert.throws(() => createRecommendationCopy(minimalConfig({ home: { A: { titles: [{ id: 'a', template: '{who}' }] } } })), /unknown placeholder/);
  assert.throws(() => createRecommendationCopy(minimalConfig({ home: { A: { titles: [{ id: 'a', template: '{work|로으로}' }] } } })), /unknown placeholder/);
  assert.throws(() => createRecommendationCopy(minimalConfig({
    home: { A: { titles: [{ id: 'dup', template: 'a' }] }, B: { titles: [{ id: 'dup', template: 'b' }] } },
  })), /duplicate title id/);
  assert.throws(() => createRecommendationCopy(minimalConfig({ displayLimit: 11 })), /must not exceed/);
  assert.equal(createRecommendationCopy(minimalConfig()).title('home', 'POPULAR').titleId, 'p.1');
});

test('limits: home and explore both compute 20 and show 10 (2026-11-21); scopeLimits overrides one scope; bad ones are rejected', () => {
  assert.deepEqual([copy.candidateLimit, copy.displayLimit], [20, 10], 'home: the top-level limits');
  const explore = copy.forScope('explore');
  assert.deepEqual([explore.candidateLimit, explore.displayLimit], [20, 10]);
  assert.equal(explore.selectItems([...Array(20).keys()]).length, 10);
  assert.deepEqual(explore.selectItems([1, 2, 3]), [1, 2, 3], 'fewer than displayLimit: all of them');
  const request = explore.forRequest({ excludeTitleIds: [] });
  assert.equal(request.displayLimit, 10, 'per-request copy keeps the scope limits');
  assert.equal(request.selectItems([...Array(20).keys()]).length, 10);
  const home = copy.forScope('home');
  assert.deepEqual([home.candidateLimit, home.displayLimit], [20, 10], 'no scopeLimits.home: top-level values');
  assert.equal(createRecommendationCopy(minimalConfig()).forScope('explore').displayLimit, 10, 'no scopeLimits at all');
  const split = createRecommendationCopy(minimalConfig({ candidateLimit: 10, displayLimit: 5, scopeLimits: { explore: { candidateLimit: 20, displayLimit: 10 } } }));
  assert.deepEqual([split.forScope('home').displayLimit, split.forScope('explore').displayLimit], [5, 10], 'one scope overridden');

  assert.throws(() => createRecommendationCopy(minimalConfig({ scopeLimits: { explore: { candidateLimit: 5, displayLimit: 10 } } })), /scopeLimits\.explore\.displayLimit must not exceed/);
  assert.throws(() => createRecommendationCopy(minimalConfig({ scopeLimits: { explore: { candidateLimit: 20 } } })), /scopeLimits\.explore\.displayLimit must be a positive integer/);
  assert.throws(() => createRecommendationCopy(minimalConfig({ scopeLimits: { chat: { candidateLimit: 5, displayLimit: 5 } } })), /scopeLimits\.chat is not a scope/);
});

test('getRecordedContentIds unions status, overall review, episode and scene records', async () => {
  const calls = [];
  const repository = createHomeRepository({
    async query(sql, params) {
      calls.push({ sql, params });
      return [[{ content_id: 3 }, { content_id: '9' }]];
    },
  });
  assert.deepEqual(await repository.getRecordedContentIds('7'), ['3', '9']);
  for (const table of ['user_content_status', 'overall_review', 'episode_record', 'scene_record']) {
    assert.match(calls[0].sql, new RegExp(`FROM ${table} WHERE user_id = \\? AND deleted_at IS NULL`));
  }
  assert.deepEqual(calls[0].params, ['7', '7', '7', '7']);
});

// A random source cycling through the given values.
const sequence = (...values) => { let i = 0; return () => values[i++ % values.length]; };
const threeTitles = minimalConfig({
  displayLimit: 5,
  home: { POPULAR: { titles: [{ id: 'p.1', template: '하나' }, { id: 'p.2', template: '둘' }, { id: 'p.3', template: '셋' }] } },
});

test('title rotation: a random candidate per request, prevTitleIds left out while another is left', () => {
  const rotating = createRecommendationCopy(threeTitles, { random: sequence(0, 0.5, 0.99) });
  assert.deepEqual([1, 2, 3].map(() => rotating.title('home', 'POPULAR').titleId), ['p.1', 'p.2', 'p.3']);
  assert.equal(rotating.title('home', 'POPULAR').title, '하나', 'title matches titleId');

  const request = createRecommendationCopy(threeTitles, { random: () => 0 }).forRequest({ excludeTitleIds: ['p.1'] });
  assert.equal(request.title('home', 'POPULAR').titleId, 'p.2');
  const allShown = createRecommendationCopy(threeTitles, { random: () => 0 }).forRequest({ excludeTitleIds: ['p.1', 'p.2', 'p.3'] });
  assert.equal(allShown.title('home', 'POPULAR').titleId, 'p.1', 'every candidate excluded: pick among all');

  const single = createRecommendationCopy(minimalConfig(), { random: () => 0.7 }).forRequest({ excludeTitleIds: ['p.1'] });
  assert.equal(single.title('home', 'POPULAR').titleId, 'p.1', 'a single title is always used');
  assert.equal(createRecommendationCopy(threeTitles, { rotation: false, random: () => 0.99 }).title('home', 'POPULAR').titleId, 'p.1', 'rotation off: first');
  assert.equal(copy.title('explore', 'recordRequired', { nickname: '예솔' }).titleId, 'explore.recordRequired.1');
});

test('shown items: displayLimit picked at random from the candidates, original order kept', () => {
  const candidates = Array.from({ length: 10 }, (_, i) => i);
  const seen = new Set();
  const rotating = createRecommendationCopy(threeTitles);
  for (let run = 0; run < 50; run += 1) {
    const shown = rotating.selectItems(candidates);
    assert.equal(shown.length, 5);
    assert.equal(new Set(shown).size, 5);
    assert.deepEqual(shown, [...shown].sort((a, b) => a - b));
    seen.add(shown.join(','));
  }
  assert.ok(seen.size > 1, 'changes between requests');
  assert.deepEqual(rotating.selectItems([3, 1, 2]), [3, 1, 2], 'five or fewer: all, as given');
  assert.deepEqual(rotating.selectItems([0, 1, 2, 3, 4]), [0, 1, 2, 3, 4]);
  assert.deepEqual(createRecommendationCopy(threeTitles, { rotation: false }).selectItems(candidates), [0, 1, 2, 3, 4], 'rotation off: first five');
  assert.equal(copy.displayLimit, 10);
  assert.equal(copy.candidateLimit, 20);
  assert.throws(() => createRecommendationCopy(minimalConfig({ titleRotation: 'perUserDaily' })), /titleRotation/);
});

test('every shipped candidate renders with natural particles', () => {
  const config = require('../config/recommendationCopy.json');
  const vars = { nickname: '예솔', genre: '스릴러', work: '무빙', person: '류승룡', emotion: '설렘', ottNames: '넷플릭스, 티빙' };
  for (const scope of ['home', 'explore']) {
    for (const [key, entry] of Object.entries(config[scope])) {
      for (const candidates of [entry.titles, ...Object.values(entry.byEmotion || {}).map((o) => o.titles)]) {
        for (const { template } of candidates) {
          const text = copy.render ? copy.render(template, vars) : require('../services/recommendationCopy').render(template, vars);
          assert.doesNotMatch(text, /[{}]/, `${scope}.${key}: ${text}`);
        }
      }
    }
  }
  const { render } = require('../services/recommendationCopy');
  assert.equal(render('{person}{person|이가} 나온 다른 작품', { person: '류승룡' }), '류승룡이 나온 다른 작품');
  assert.equal(render('{genre}{genre|을를} 좋아하는 {nickname}님께', { genre: '스릴러', nickname: '예솔' }), '스릴러를 좋아하는 예솔님께');
});

test('a candidate may not use placeholders the first title of its key does not', () => {
  assert.throws(() => createRecommendationCopy(minimalConfig({
    home: { A: { titles: [{ id: 'a.1', template: '인기' }, { id: 'a.2', template: '{nickname}님 인기' }] } },
  })), /a\.2 uses \{nickname\}/);
});

test('team title list: every candidate renders with values with and without a final consonant', () => {
  const config = require('../config/recommendationCopy.json');
  const { render } = require('../services/recommendationCopy');
  const withFinal = { nickname: '예솔', genre: '액션', work: '무빙', person: '류승룡', emotion: '설렘', ottNames: '넷플릭스' };
  const withoutFinal = { nickname: '하나', genre: '스릴러', work: '도깨비', person: '배두나', emotion: '깊은 여운', ottNames: '티빙' };
  const texts = [];
  for (const scope of ['home', 'explore']) {
    for (const [key, entry] of Object.entries(config[scope])) {
      for (const candidates of [entry.titles, ...Object.values(entry.byEmotion || {}).map((o) => o.titles)]) {
        for (const { id, template } of candidates) {
          for (const vars of [withFinal, withoutFinal]) {
            const text = render(template, vars);
            assert.doesNotMatch(text, /[{}()|]/, `${id}: ${text}`);
            texts.push(text);
          }
        }
      }
    }
  }
  // Candidates per key (team list 2026-11-18): the original four (three for 놀라움/통쾌함) plus the
  // chosen new ones; one record-required message.
  const homeCounts = { POPULAR: 10, NOW_PLAYING: 10, ON_AIR: 9, ONBOARDING_GENRE: 10, INTERESTED_SIMILAR: 9 };
  for (const [key, count] of Object.entries(homeCounts)) assert.equal(config.home[key].titles.length, count, key);
  for (const key of ['ONBOARDING_GENRE', 'RECORD_PEOPLE', 'RECORD_STORY', 'RECORD_GENRE', 'RECORD_EMOTION']) assert.equal(config.explore[key].titles.length, 10, key);
  assert.equal(config.explore.recordRequired.titles.length, 1);
  const ids = (prefix, n) => Array.from({ length: n }, (_, i) => `${prefix}.${i + 1}`);
  assert.deepEqual(config.explore.RECORD_EMOTION.byEmotion['4'].titles.map((t) => t.id), ids('explore.emotionCatharsis', 9));
  assert.deepEqual(config.explore.RECORD_EMOTION.byEmotion['2'].titles.map((t) => t.id), ids('explore.emotionSurprise', 8));
  // IDs are unique (the app sends them back as prevTitleIds).
  const allIds = Object.values(config).filter((scope) => scope && typeof scope === 'object')
    .flatMap((scope) => Object.values(scope)).filter((entry) => entry?.titles)
    .flatMap((entry) => [entry.titles, ...Object.values(entry.byEmotion || {}).map((o) => o.titles)]).flat().map((t) => t.id);
  assert.equal(new Set(allIds).size, allIds.length);
  assert.deepEqual(Object.keys(require('../config/emotionMapping.json').emotions), ['1', '2', '4', '5'], '3 애매해요 has no mapping');
  for (const expected of [
    '액션이 당기는 날엔', '스릴러가 당기는 날엔',
    '〈무빙〉을 좋아한다면, 이 작품도', '〈도깨비〉를 좋아한다면, 이 작품도',
    '〈무빙〉과 닮은 작품을 찾아왔어요', '〈도깨비〉와 닮은 작품을 찾아왔어요',
    '〈무빙〉의 류승룡을 다시 만나보세요', '〈도깨비〉의 배두나를 다시 만나보세요',
    '〈무빙〉 속 액션이 좋았다면, 이 작품도', '〈도깨비〉 속 스릴러가 좋았다면, 이 작품도',
    '〈무빙〉과 같은 액션, 더 골라봤어요', '〈도깨비〉와 같은 스릴러, 더 골라봤어요',
    '〈무빙〉을 재밌게 보셨다면, 이 액션도', '〈도깨비〉를 재밌게 보셨다면, 이 스릴러도',
    '〈무빙〉의 설렘, 다시 느끼고 싶은 날엔', '설렘이 오래 남았던 〈무빙〉처럼', '깊은 여운이 오래 남았던 〈도깨비〉처럼',
    '〈무빙〉처럼 마음에 오래 남을 작품', '예솔님을 위한 액션 모음', '오늘 밤 스릴러 한 편 어때요?',
    '〈무빙〉 같은 이야기, 또 다른 재미', '〈무빙〉처럼 통쾌함이 필요한 날엔', '〈무빙〉처럼 예상 못 한 반전이 필요한 날엔',
    // New candidates (particles by the final consonant).
    '액션을 좋아하는 예솔님께', '스릴러를 좋아하는 하나님께', '오늘은 어떤 액션이 끌려요?', '오늘은 어떤 스릴러가 끌려요?',
    '류승룡이 계속 생각난다면', '배두나가 계속 생각난다면', '〈무빙〉과 결이 닮은 이야기', '〈도깨비〉와 결이 닮은 이야기',
    '〈무빙〉의 설렘이 아직 남아 있다면', '〈도깨비〉의 깊은 여운이 아직 남아 있다면', '〈무빙〉처럼 설렘을 주는 작품',
    '〈무빙〉처럼 액션 한 편 더', '이번 주엔 어떤 시리즈 볼까요?', '주말에 보기 좋은 상영작', '류승룡의 다른 작품들',
  ]) assert.ok(texts.includes(expected), expected);
});

test('record-based explore titles name the anchor: every RECORD_STORY/GENRE/EMOTION candidate uses {work}', () => {
  const config = require('../config/recommendationCopy.json');
  const missing = [];
  for (const key of ['RECORD_STORY', 'RECORD_GENRE', 'RECORD_EMOTION']) {
    const entry = config.explore[key];
    for (const candidates of [entry.titles, ...Object.values(entry.byEmotion || {}).map((o) => o.titles)]) {
      for (const { id, template } of candidates) if (!template.includes('{work}')) missing.push(id);
    }
  }
  assert.deepEqual(missing, []);
  // RECORD_PEOPLE names the anchor or the person.
  assert.deepEqual(config.explore.RECORD_PEOPLE.titles.filter((t) => !/\{work\}|\{person\}/.test(t.template)).map((t) => t.id), []);
});

test('particles by the last letter: 받침, no 받침, ㄹ 받침, Latin, digits, trailing punctuation', () => {
  const cases = [
    // [title, 을를, 이가, 은는, 과와, 으로로]
    ['힘쎈여자 도봉순', '을', '이', '은', '과', '으로'],
    ['군체', '를', '가', '는', '와', '로'],
    ['시그널', '을', '이', '은', '과', '로'],
    ['Squid Game', '를', '가', '는', '와', '로'],
    ['응답하라 1988', '을', '이', '은', '과', '로'],
    ['스물다섯 스물하나 2', '를', '가', '는', '와', '로'],
    ['타짜 3', '을', '이', '은', '과', '으로'],
    ['기생충!', '을', '이', '은', '과', '으로'],
  ];
  for (const [title, ...expected] of cases) {
    assert.deepEqual(['을를', '이가', '은는', '과와', '으로로'].map((pair) => particleFor(title, pair)), expected, title);
  }
  assert.equal(withParticle('서울', '으로로'), '서울로');
  assert.equal(withParticle('부산', '으로로'), '부산으로');
});

test('rendered titles: particle right after 〉, comma after ~다면, single spaces, no edge spaces', () => {
  const { render } = require('../services/recommendationCopy');
  const firstCopy = createRecommendationCopy(undefined, { rotation: false });
  assert.equal(firstCopy.title('home', 'INTERESTED_SIMILAR', { work: '힘쎈여자 도봉순' }).title, '〈힘쎈여자 도봉순〉을 좋아한다면, 이 작품도');
  assert.equal(render('〈{work}〉처럼', { work: '힘쎈여자 도봉순' }), '〈힘쎈여자 도봉순〉처럼');
  assert.equal(render('〈{work}〉 다음으로 볼 작품', { work: ' 군체 ' }), '〈군체〉 다음으로 볼 작품');
  assert.equal(render('  〈{work}〉   다음으로  볼 작품 ', { work: '힘쎈여자   도봉순' }), '〈힘쎈여자 도봉순〉 다음으로 볼 작품');
  assert.throws(() => createRecommendationCopy(minimalConfig({ home: { A: { titles: [{ id: 'a', template: '〈{work}〉 {work|을를} 좋아한다면' }] } } })), /space before a particle/);
  assert.throws(() => createRecommendationCopy(minimalConfig({ home: { A: { titles: [{ id: 'a', template: '{work} {work|을를} 좋아한다면' }] } } })), /space before a particle/);
});

test('every shipped title, rendered with real titles: no space between 〉 and a particle, commas after ~다면', () => {
  const config = require('../config/recommendationCopy.json');
  const { render } = require('../services/recommendationCopy');
  const works = ['힘쎈여자 도봉순', '군체', '시그널', 'Squid Game', '응답하라 1988', '기생충!'];
  const base = { nickname: '예솔', genre: '로맨스', person: '박보영', emotion: '설렘', ottNames: '넷플릭스, 티빙' };
  const particleAfterSpace = /〉\s+(을|를|이|가|은|는|과|와|으로|로|의|에서|처럼|만큼|도)(?=$|[\s,.!?])/;
  let checked = 0;
  for (const scope of ['home', 'explore']) {
    for (const entry of Object.values(config[scope])) {
      for (const candidates of [entry.titles, ...Object.values(entry.byEmotion || {}).map((o) => o.titles)]) {
        for (const { id, template } of candidates) {
          for (const work of works) {
            const text = render(template, { ...base, work });
            assert.doesNotMatch(text, particleAfterSpace, `${id}: ${text}`);
            assert.doesNotMatch(text, /\s{2,}|^\s|\s$/, `${id}: ${text}`);
            assert.doesNotMatch(text, /다면 \S/, `${id}: a clause in ~다면 that goes on takes a comma: ${text}`);
            checked += 1;
          }
        }
      }
    }
  }
  assert.ok(checked > 100);
});
