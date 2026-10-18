const test = require('node:test');
const assert = require('node:assert/strict');
const { createHybridRecommender, combineScores, scoreConditions } = require('../services/hybridRecommendationService');
const { embedTexts } = require('../services/openAiEmbeddingService');
const { recommendForUser } = require('../services/existingRecommendationService');
const { withTmdbDetails } = require('../services/recommendationMetadata');
const intent = () => ({ contentType: 'MOVIE', situationSummary: '따뜻한 저녁', mustHave: [], mustAvoid: [],
  clarificationQuestion: null, conditions: { requiredGenreIds: [], preferredGenreIds: [], excludedGenreIds: [], countryCodes: [], maxRuntimeMinutes: null } });
const content = (id) => ({ contentId: `900${id}`, tmdbId: String(id), contentType: 'MOVIE', title: `작품 ${id}`, overview: `설명 ${id}`,
  tmdbMetadata: { source: 'TMDB', tmdbId: String(id), contentType: 'MOVIE', genreIds: [35], countryCodes: ['KR'], runtimeMinutes: 95 } });
const row = (id, score) => ({ user_id: 'u1', recommended_tmdb_id: String(id), recommended_type: 'MOVIE', personalized_score: score, recommendation_reason: '기존 모델 근거' });
const input = () => ({ userId: 'u1', message: '퇴근 후 영화 추천', interactions: [], catalog: [content(1), content(2)] });

test('50/30/20 contributions are calculated, never interpreted as probabilities', () => {
  const result = combineScores(80, 60, 100);
  assert.deepEqual(result.contributions, { preference: 40, situation: 18, conditions: 20 });
  assert.equal(result.finalScore, 78);
  for (const value of [null, undefined, NaN, -1, 101]) assert.throws(() => combineScores(value, 60, 100));
});

test('hard exclusions, unknown metadata, mismatched TMDB namespace and runtime cannot pass', () => {
  const i = intent(); i.conditions.excludedGenreIds = [27]; i.conditions.maxRuntimeMinutes = 100;
  assert.equal(scoreConditions(content(1), i).eligible, true);
  for (const change of [{ genreIds: [27] }, { genreIds: null }, { runtimeMinutes: 101 }, { runtimeMinutes: null }, { contentType: 'DRAMA' }, { source: 'CSV' }]) {
    const c = content(1); Object.assign(c.tmdbMetadata, change);
    assert.equal(scoreConditions(c, i).eligible, false);
  }
});

test('preferred conditions contribute partial match rather than hard exclusion', () => {
  const i = intent(); i.conditions.preferredGenreIds = [35, 18];
  const result = scoreConditions(content(1), i);
  assert.equal(result.eligible, true);
  assert.equal(result.score, 200 / 3);
});

test('pipeline joins DB by type+TMDB, reranks before LLM, retains evidence, caches public vectors only', async () => {
  let calls = 0; let grounded;
  const run = createHybridRecommender({ extract: async () => intent(), recommend: async () => [row(1, .8), row(2, .6), row(3, 1)],
    embed: async (texts) => { calls++; return texts.map((t) => t.includes('설명 1') ? [0, 1] : [1, 0]); },
    reply: async (args) => { grounded = args; return 'LLM 답변'; } });
  const result = await run(input());
  assert.equal(result.type, 'RECOMMENDATION');
  assert.deepEqual(result.recommendations.map((c) => c.contentId), ['9002', '9001']);
  assert.equal(result.recommendations[0].scoreBreakdown.finalScore, 80);
  assert.equal(grounded.recommendations[0].reason, '기존 모델 근거');
  await run(input());
  assert.equal(calls, 3); // query twice, catalog once
});

test('cold start and unsupported requirements never invent personal scores', async () => {
  for (const unsupported of [false, true]) {
    const i = intent(); if (unsupported) i.mustHave = ['Netflix'];
    const run = createHybridRecommender({ extract: async () => i, recommend: async () => [],
      embed: async () => { throw new Error('must not embed'); }, reply: async () => { throw new Error('must not generate'); } });
    const result = await run(input());
    assert.equal(result.type, 'CLARIFICATION');
    assert.equal(result.recommendations.length, 0);
  }
});

test('all watch statuses excluded, same TMDB id in another type is distinct', async () => {
  const run = createHybridRecommender({ extract: async () => intent(), recommend: async () => [row(1, .8), row(2, .6)],
    embed: async (texts) => texts.map(() => [1, 0]), reply: async () => '답변' });
  const args = input(); args.interactions = [
    { user_id: 'u1', tmdb_id: '1', content_type: 'MOVIE', interaction_status: 'NOT_INTERESTED' },
    { user_id: 'u1', tmdb_id: '2', content_type: 'DRAMA', interaction_status: 'WATCHED' },
  ];
  assert.deepEqual((await run(args)).recommendations.map((c) => c.tmdbId), ['2']);
});

test('mixed-user records rejected before model/OpenAI work', async () => {
  const args = input(); args.interactions = [{ user_id: 'other' }];
  await assert.rejects(createHybridRecommender()(args), /Invalid/);
  assert.throws(() => recommendForUser(args), /authenticated/);
});

test('upstream errors propagate; never replace failed model calls with fake answers', async () => {
  const run = createHybridRecommender({ extract: async () => intent(), recommend: async () => [row(1, .8)],
    embed: async () => { throw new Error('upstream unavailable'); }, reply: async () => 'must not happen' });
  await assert.rejects(run(input()), /upstream unavailable/);
});

test('embedding response indices are restored, duplicates and dimensions rejected', async () => {
  const options = { env: { OPENAI_API_KEY: 'test' }, fetchImpl: async () => ({ ok: true, json: async () => ({ data: [
    { index: 1, embedding: [0, 1] }, { index: 0, embedding: [1, 0] },
  ] }) }) };
  assert.deepEqual(await embedTexts(['a', 'b'], options), [[1, 0], [0, 1]]);
  options.fetchImpl = async () => ({ ok: true, json: async () => ({ data: [{ index: 0, embedding: [1] }, { index: 0, embedding: [1, 0] }] }) });
  await assert.rejects(embedTexts(['a', 'b'], options), /valid vectors/);
});

test('TMDB adapter preserves DB ID and uses conservative per-episode runtime', () => {
  const db = { ...content(1), contentType: 'DRAMA' };
  const details = { source: 'TMDB_CACHE', content: { contentId: 1, contentType: 'DRAMA',
    genres: [{ id: 35 }], productionCountries: [{ iso_3166_1: 'KR' }], episodeRunTime: [45, 60] } };
  const result = withTmdbDetails(db, details);
  assert.equal(result.contentId, '9001');
  assert.equal(result.tmdbMetadata.runtimeMinutes, 60);
  assert.deepEqual(result.tmdbMetadata.genreIds, [35]);
  assert.throws(() => withTmdbDetails({ ...db, tmdbId: '2' }, details), /match/);
});
