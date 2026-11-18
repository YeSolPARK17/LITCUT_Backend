// Age rule for the home rows and the explore tab (services/ageRatingPolicy.js), shared with the chatbot.
const test = require('node:test');
const assert = require('node:assert/strict');
const ageRule = require('../services/ageRule');
const chat = require('../services/chatRecommendationService');
const { createAgeRatingPolicy } = require('../services/ageRatingPolicy');
const { createRecommendationFilter } = require('../services/recommendationFilter');
const { createContentFacts } = require('../services/contentFacts');

const makeCache = () => {
  const store = new Map();
  return { get: (key) => store.get(key) ?? null, set: (key, value) => store.set(key, value), store };
};
const NOW = Date.parse('2026-11-18T03:00:00Z');
const row = (id, extra = {}) => ({ content_id: id, content_type: 'MOVIE', tmdb_id: 900 + id, title: `작품 ${id}`, ...extra });
// Origins file: 1 -> 15, 2 -> 19, 3 -> no rating; 4, 5 not in the file.
const originsFile = new Map([
  ['MOVIE:901', { ageRating: '15' }],
  ['MOVIE:902', { ageRating: '19' }],
  ['MOVIE:903', { ageRating: null }],
]);
const policy = ({ birthDate = null, env = {}, lookup = async () => null, origins = { get: async () => originsFile }, warnings = [] } = {}) => {
  const cache = makeCache();
  const ages = createAgeRatingPolicy({ env, origins, cache, lookup, clock: () => NOW, warn: (event) => warnings.push(event) });
  const repository = { getUserBirthDate: async () => birthDate };
  return { ages, cache, repository, warnings };
};
const ids = (rows) => rows.map((r) => r.content_id);

test('the chatbot and the home/explore rule share one age function', () => {
  assert.equal(chat.fullAge, ageRule.fullAge);
  assert.equal(chat.ageRuleFor, ageRule.ageRuleFor);
  assert.equal(ageRule.seoulToday(NOW), '2026-11-18');
});

test('rule by birth date: under 19, no or broken birth date -> EXCLUDE_19; adult -> DEMOTE_19', async () => {
  const cases = [['2008-11-19', 'EXCLUDE_19'], ['2007-11-18', 'DEMOTE_19'], [null, 'EXCLUDE_19'], ['bad', 'EXCLUDE_19']];
  for (const [birthDate, expected] of cases) {
    const { ages, repository } = policy({ birthDate });
    assert.equal(await ages.ruleFor({ repository, userId: '7' }), expected, String(birthDate));
  }
  const { ages, warnings } = policy();
  assert.equal(await ages.ruleFor({ repository: { getUserBirthDate: async () => { throw new Error('db'); } }, userId: '7' }), 'EXCLUDE_19');
  assert.deepEqual(warnings, ['age_rule_birth_date_failed']);
  assert.equal(await ages.ruleFor({ repository: {}, userId: '7' }), 'EXCLUDE_19', 'no lookup available -> treated as no birth date');
});

test('EXCLUDE_19: 19 dropped, unknown (no rating or not in the file) after the rated works, order kept', async () => {
  const { ages, repository } = policy();
  const rows = [row(4), row(2), row(3), row(1), row(5)];
  assert.deepEqual(ids(await ages.order(rows, 'EXCLUDE_19', repository)), [1, 4, 3, 5]);
});

test('DEMOTE_19: 19 last; unknown stays where it was', async () => {
  const { ages, repository } = policy();
  const rows = [row(2), row(4), row(1), row(3)];
  assert.deepEqual(ids(await ages.order(rows, 'DEMOTE_19', repository)), [4, 1, 3, 2]);
});

test('rows without content_type/tmdb_id are resolved with getContentRefsByIds', async () => {
  const { ages } = policy();
  const repository = { getContentRefsByIds: async (list) => list.map((id) => ({ content_id: id, content_type: 'MOVIE', tmdb_id: 900 + Number(id) })) };
  const rows = [{ content_id: 2 }, { content_id: 1 }];
  assert.deepEqual(ids(await ages.order(rows, 'EXCLUDE_19', repository)), [1]);
});

test('unknown ratings are looked up in the background (deduplicated) and used from the next request', async () => {
  const looked = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { ages, repository, cache } = policy({
    env: { CHAT_TMDB_ORIGINS_PATH: '/x.json' },
    lookup: async ({ tmdbId, contentType }) => { looked.push(`${contentType}:${tmdbId}`); await gate; return tmdbId === '904' ? '19' : '12'; },
  });
  const rows = [row(4), row(5), row(1)];
  // The request does not wait for TMDB: 4 and 5 are unknown now.
  assert.deepEqual(ids(await ages.order(rows, 'EXCLUDE_19', repository)), [1, 4, 5]);
  await ages.order(rows, 'EXCLUDE_19', repository);
  release();
  await ages.idle();
  assert.deepEqual(looked.sort(), ['MOVIE:904', 'MOVIE:905'], 'one lookup per work; 1 is in the file');
  assert.deepEqual(ids(await ages.order(rows, 'EXCLUDE_19', repository)), [5, 1]);
  assert.ok(cache.store.has('age-rating:v1:MOVIE:904'));
});

test('a work in the file without a rating is looked up too; a failed lookup is not retried at once', async () => {
  let calls = 0;
  const { ages, repository, warnings } = policy({ env: { CHAT_TMDB_ORIGINS_PATH: '/x.json' }, lookup: async () => { calls += 1; throw Object.assign(new Error('x'), { status: 500 }); } });
  await ages.order([row(3)], 'EXCLUDE_19', repository);
  await ages.idle();
  await ages.order([row(3)], 'EXCLUDE_19', repository);
  await ages.idle();
  assert.equal(calls, 1);
  assert.deepEqual(warnings, ['age_rating_lookup_failed']);
});

test('without the origins file nothing is looked up and every rating is unknown (order unchanged)', async () => {
  let calls = 0;
  const { ages, repository } = policy({ origins: { get: async () => new Map() }, lookup: async () => { calls += 1; return '19'; } });
  const rows = [row(4), row(2), row(5)];
  assert.deepEqual(ids(await ages.order(rows, 'EXCLUDE_19', repository)), [4, 2, 5]);
  await ages.idle();
  assert.equal(calls, 0);
});

test('a broken origins file: warned once, rows kept as unknown', async () => {
  const { ages, repository, warnings } = policy({ origins: { get: async () => { throw Object.assign(new Error('x'), { code: 'CHAT_ORIGINS_INVALID' }); } } });
  assert.deepEqual(ids(await ages.order([row(2), row(1)], 'EXCLUDE_19', repository)), [2, 1]);
  await ages.order([row(2)], 'EXCLUDE_19', repository);
  assert.deepEqual(warnings, ['age_rating_origins_unavailable']);
});

test('card filter: the age rule runs after the title/animation filter for every row it is given', async () => {
  const { ages } = policy({ birthDate: '2012-01-01' });
  const repository = {
    getUserBirthDate: async () => '2012-01-01',
    getAnimationGenreIds: async () => [],
    getContentIdsInGenres: async () => [],
  };
  const filter = createRecommendationFilter({ repository, facts: createContentFacts({ cache: makeCache() }), ages });
  const minor = await filter.forUser({ genreIds: [] }, { userId: '7' });
  assert.equal(minor.ageRule, 'EXCLUDE_19');
  assert.deepEqual(ids(await minor.apply([row(2), row(4), row(1)])), [1, 4]);
  assert.deepEqual(ids(await minor.apply([row(2), row(1)], { animation: false })), [1], 'common rows too');

  const adultFilter = createRecommendationFilter({ repository: { ...repository, getUserBirthDate: async () => '1990-01-01' }, facts: createContentFacts({ cache: makeCache() }), ages });
  const adult = await adultFilter.forUser({ genreIds: [] }, { userId: '7' });
  assert.deepEqual(ids(await adult.apply([row(2), row(4), row(1)])), [4, 1, 2]);
});
