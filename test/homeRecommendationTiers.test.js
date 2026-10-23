const test = require('node:test');
const assert = require('node:assert/strict');
const { getHomeView, RECOMMENDATION_SOURCE } = require('../services/homeService');
const {
  createHomeOnboardingAdapter,
  loadDefaultGetOnboarding,
  normalizeOnboarding,
} = require('../services/homeOnboardingAdapter');
const { createHomeRepository } = require('../repositories/homeRepository');

const row = (id, contentType, extra = {}) => ({ content_id: id, title: `c${id}`, content_type: contentType, ...extra });
const range = (from, count, contentType, extra) => Array.from({ length: count }, (_, i) => row(from + i, contentType, extra));

const completed = (overrides = {}) => ({
  status: 'COMPLETED', preferredContentType: 'BOTH', genreIds: ['3'], ottIds: ['8'], interestedContentIds: [], ...overrides,
});
const adapterReturning = (onboarding) => ({ async getOnboardingPreferences() { return onboarding; } });

const makeRepository = ({ onboarding = () => [], popular = () => [] } = {}) => {
  const calls = { onboarding: [], popular: [] };
  return {
    calls,
    async getUserById() { return { user_id: 7, nickname: 'n' }; },
    async getRecentRecord() { return null; },
    async getNewContents() { return []; },
    async getRecommendedContents() { throw new Error('recommendation table must not be read'); },
    async getPopularContents() { return []; },
    async getOnboardingCandidates(args) { calls.onboarding.push(args); return onboarding(args); },
    async getPopularCandidates(args) { calls.popular.push(args); return popular(args); },
  };
};

// The TMDB Korean popular tier is covered in homeColdStart.test.js; here it yields nothing.
const noKoreanPopular = { getContentIds: async () => [] };
const noInterestedSimilar = { getCandidates: async () => [] };
const homeFor = (repository, onboarding) => getHomeView({ userId: 7, repository, onboardingAdapter: adapterReturning(onboarding), koreanPopular: noKoreanPopular, interestedSimilar: noInterestedSimilar });

test('source values are the documented contract', () => {
  assert.deepEqual(Object.values(RECOMMENDATION_SOURCE), ['ALGORITHM', 'ONBOARDING_PREFERENCE', 'POPULAR_FALLBACK', 'EMPTY', 'RECORD', 'INTERESTED_SIMILAR']);
});

test('onboarding fills first, popular tops up the rest, and duplicates are skipped', async () => {
  const repository = makeRepository({
    onboarding: ({ contentType }) => range(1, 4, contentType, { matched_genres: '로맨스, 코미디', ott_match: 1 }),
    popular: ({ contentType }) => [row(2, contentType), ...range(100, 10, contentType)],
  });
  const view = await homeFor(repository, completed());

  assert.equal(view.recommendedMovies.length, 10);
  assert.deepEqual(view.recommendedMovies.slice(0, 4).map((i) => i.recommendationSource), Array(4).fill('ONBOARDING_PREFERENCE'));
  assert.deepEqual(view.recommendedMovies.slice(4).map((i) => i.recommendationSource), Array(6).fill('POPULAR_FALLBACK'));
  assert.equal(new Set(view.recommendedMovies.map((i) => i.contentId)).size, 10);
  assert.equal(view.recommendedMovies[0].reason, '선호 장르: 로맨스, 코미디');
  assert.equal(view.recommendedMovies[4].reason, null);
  assert.deepEqual(view.recommendationSources, { recommendedMovies: 'ONBOARDING_PREFERENCE', recommendedDramas: 'ONBOARDING_PREFERENCE' });
  assert.equal(view.onboardingStatus, 'COMPLETED');

  const moviePopular = repository.calls.popular.find((c) => c.contentType === 'MOVIE');
  assert.equal(moviePopular.limit, 6);
  assert.deepEqual(moviePopular.excludeIds, ['1', '2', '3', '4']);
});

test('an OTT-only match explains itself and a full onboarding section skips popular', async () => {
  const repository = makeRepository({
    onboarding: ({ contentType }) => range(1, 10, contentType, { matched_genres: null, ott_match: 1 }),
  });
  const view = await homeFor(repository, completed({ genreIds: [] }));
  assert.equal(view.recommendedDramas[0].reason, '구독 중인 OTT에서 볼 수 있어요');
  assert.equal(repository.calls.popular.length, 0);
});

test('onboarding applies only to the preferred section; the other section is popular', async () => {
  const repository = makeRepository({
    onboarding: ({ contentType }) => [row(1, contentType, { matched_genres: 'Drama' })],
    popular: ({ contentType }) => [row(50, contentType)],
  });
  const view = await homeFor(repository, completed({ preferredContentType: 'DRAMA' }));
  assert.deepEqual(repository.calls.onboarding.map((c) => c.contentType), ['DRAMA']);
  assert.deepEqual(view.recommendationSources, { recommendedMovies: 'POPULAR_FALLBACK', recommendedDramas: 'ONBOARDING_PREFERENCE' });
});

test('interested onboarding contents are excluded from every tier', async () => {
  const repository = makeRepository({
    onboarding: ({ contentType }) => [row(5, contentType), row(6, contentType)],
    popular: ({ contentType }) => [row(5, contentType), row(7, contentType)],
  });
  const view = await homeFor(repository, completed({ interestedContentIds: ['5'] }));
  assert.deepEqual(view.recommendedMovies.map((i) => i.contentId), [6, 7]);
  assert.deepEqual(repository.calls.onboarding[0].excludeIds, ['5']);
  assert.deepEqual(repository.calls.popular[0].excludeIds, ['5', '6']);
});

test('non-completed onboarding states skip the onboarding tier and are reported', async (t) => {
  for (const status of ['REQUIRED', 'LEGACY_SKIPPED', 'UNAVAILABLE']) {
    await t.test(status, async () => {
      const repository = makeRepository({ popular: ({ contentType }) => [row(9, contentType)] });
      const view = await homeFor(repository, { ...completed(), status, genreIds: [], ottIds: [] });
      assert.equal(repository.calls.onboarding.length, 0);
      assert.equal(view.onboardingStatus, status);
      assert.equal(view.recommendationSources.recommendedMovies, 'POPULAR_FALLBACK');
    });
  }
});

test('completed onboarding with no genre or OTT picks goes straight to popular', async () => {
  const repository = makeRepository({ popular: ({ contentType }) => [row(9, contentType)] });
  await homeFor(repository, completed({ genreIds: [], ottIds: [] }));
  assert.equal(repository.calls.onboarding.length, 0);
});

test('missing onboarding-side tables skip the tier; other errors are isolated to that tier', async () => {
  const missing = makeRepository({
    onboarding: () => { throw Object.assign(new Error('no table'), { code: 'ER_NO_SUCH_TABLE' }); },
    popular: ({ contentType }) => [row(9, contentType)],
  });
  const view = await homeFor(missing, completed());
  assert.equal(view.recommendationSources.recommendedMovies, 'POPULAR_FALLBACK');

  // Home must stay 200: a broken onboarding query is skipped and popular fills the section.
  const broken = makeRepository({
    onboarding: () => { throw Object.assign(new Error('down'), { code: 'ECONNRESET' }); },
    popular: ({ contentType }) => [row(9, contentType)],
  });
  const brokenView = await homeFor(broken, completed());
  assert.deepEqual(brokenView.recommendedMovies.map((i) => [i.contentId, i.recommendationSource]), [[9, 'POPULAR_FALLBACK']]);
  assert.deepEqual(brokenView.recommendationSections.recommendedMovies.origins, ['DB_POPULAR']);
});

test('popular tier falls back to the legacy query on older content schemas', async () => {
  const repository = makeRepository({
    popular: () => { throw Object.assign(new Error('no column'), { code: 'ER_BAD_FIELD_ERROR' }); },
  });
  repository.getPopularContents = async ({ contentType }) => [row(5, contentType), row(6, contentType)];
  const view = await homeFor(repository, completed({ status: 'REQUIRED', interestedContentIds: ['5'] }));
  assert.deepEqual(view.recommendedMovies.map((i) => i.contentId), [6]);
  assert.equal(view.recommendedMovies[0].recommendationSource, 'POPULAR_FALLBACK');
});

test('an extra tier can be placed in front without changing the item contract', async () => {
  const algorithmTier = {
    source: 'ALGORITHM',
    appliesTo: () => true,
    fetch: async ({ contentType }) => [row(77, contentType)],
    reason: () => '취향 분석 결과',
  };
  const repository = makeRepository({ popular: ({ contentType }) => [row(78, contentType)] });
  const { DEFAULT_RECOMMENDATION_TIERS } = require('../services/homeService');
  const view = await getHomeView({
    userId: 7, repository, onboardingAdapter: adapterReturning(completed({ status: 'REQUIRED' })), koreanPopular: noKoreanPopular, interestedSimilar: noInterestedSimilar,
    tiers: [algorithmTier, ...DEFAULT_RECOMMENDATION_TIERS],
  });
  assert.deepEqual(view.recommendedMovies.map((i) => [i.contentId, i.recommendationSource]), [[77, 'ALGORITHM'], [78, 'POPULAR_FALLBACK']]);
  assert.equal(view.recommendationSources.recommendedMovies, 'ALGORITHM');
});

test('adapter normalizes the onboarding repository result', () => {
  assert.equal(normalizeOnboarding(null).status, 'REQUIRED');
  assert.equal(normalizeOnboarding({ status: 'LEGACY_SKIPPED', preferences: null }).status, 'LEGACY_SKIPPED');
  assert.equal(normalizeOnboarding({ status: 'SOMETHING_NEW' }).status, 'UNAVAILABLE');
  assert.deepEqual(normalizeOnboarding({
    status: 'COMPLETED',
    preferences: { preferredContentType: 'MOVIE', genreIds: ['3', 4, 'x', '0'], ottIds: ['8'], interestedContentIds: [12], moodCodes: ['CALM'] },
  }), { status: 'COMPLETED', preferredContentType: 'MOVIE', genreIds: ['3', '4'], ottIds: ['8'], interestedContentIds: ['12'] });
});

test('adapter maps schema errors to UNAVAILABLE and rethrows anything else', async () => {
  const noTable = createHomeOnboardingAdapter({ getOnboarding: async () => { throw Object.assign(new Error('x'), { code: 'ER_NO_SUCH_TABLE' }); } });
  assert.equal((await noTable.getOnboardingPreferences(1)).status, 'UNAVAILABLE');
  const down = createHomeOnboardingAdapter({ getOnboarding: async () => { throw Object.assign(new Error('x'), { code: 'ECONNRESET' }); } });
  await assert.rejects(down.getOnboardingPreferences(1), { code: 'ECONNRESET' });
  assert.equal((await createHomeOnboardingAdapter({ getOnboarding: null }).getOnboardingPreferences(1)).status, 'UNAVAILABLE');
});

test('adapter tolerates only a missing onboarding module', () => {
  const missingSelf = () => { throw Object.assign(new Error("Cannot find module '../repositories/onboardingRepository'\nRequire stack:"), { code: 'MODULE_NOT_FOUND' }); };
  assert.equal(loadDefaultGetOnboarding(missingSelf), null);
  const missingDependency = () => { throw Object.assign(new Error("Cannot find module 'some-dependency'"), { code: 'MODULE_NOT_FOUND' }); };
  assert.throws(() => loadDefaultGetOnboarding(missingDependency), { code: 'MODULE_NOT_FOUND' });

  let seenUser;
  const getter = loadDefaultGetOnboarding(() => ({
    createOnboardingRepository: () => ({ getOnboarding: async (userId) => { seenUser = userId; return null; } }),
  }));
  getter(7);
  assert.equal(seenUser, 7);
});

const recordingRepository = () => {
  const calls = [];
  const repository = createHomeRepository({ async query(sql, params) { if (String(sql?.sql ?? sql).includes('information_schema')) return [[]]; calls.push({ sql, params }); return [[]]; } });
  return { calls, repository };
};

test('onboarding candidate SQL scores genres x2 plus OTT and excludes owned and chosen contents', async () => {
  const { calls, repository } = recordingRepository();
  await repository.getOnboardingCandidates({ userId: 7, contentType: 'DRAMA', genreIds: ['3', '4'], ottIds: ['8'], excludeIds: ['5', '5', '6'], limit: 10 });
  const [{ sql, params }] = calls;
  assert.deepEqual(params, ['3', '4', '8', 'DRAMA', 7, '5', '6', 10]);
  assert.match(sql, /\(COALESCE\(gm\.genre_match_count, 0\) \* 2 \+ CASE WHEN om\.content_id IS NULL THEN 0 ELSE 1 END\) AS match_score/);
  assert.match(sql, /ORDER BY match_score DESC, c\.popularity DESC, c\.vote_average DESC, c\.content_id DESC/);
  assert.match(sql, /gm\.content_id IS NOT NULL OR om\.content_id IS NOT NULL/);
  assert.match(sql, /NOT EXISTS \([\s\S]*FROM user_content_status ucs[\s\S]*ucs\.deleted_at IS NULL/);
  assert.match(sql, /c\.content_id NOT IN \(\?, \?\)/);
  assert.match(sql, /DATE_FORMAT\(c\.release_date, '%Y-%m-%d'\) AS release_date/);
  assert.doesNotMatch(sql, /FROM recommendation/);
});

test('onboarding SQL drops the unused join and skips the query when nothing was chosen', async () => {
  const { calls, repository } = recordingRepository();
  await repository.getOnboardingCandidates({ userId: 7, contentType: 'MOVIE', genreIds: [], ottIds: ['8'], limit: 10 });
  assert.doesNotMatch(calls[0].sql, /content_genre cg\s+INNER JOIN genre g ON g\.genre_id = cg\.genre_id\s+WHERE cg\.genre_id IN/);
  assert.deepEqual(calls[0].params, ['8', 'MOVIE', 7, 10]);
  assert.deepEqual(await repository.getOnboardingCandidates({ userId: 7, contentType: 'MOVIE', limit: 10 }), []);
  assert.equal(calls.length, 1);
});

test('popular candidate SQL orders by TMDB popularity and applies the same exclusions', async () => {
  const { calls, repository } = recordingRepository();
  await repository.getPopularCandidates({ userId: 7, contentType: 'MOVIE', excludeIds: [], limit: 10 });
  const [{ sql, params }] = calls;
  assert.deepEqual(params, ['MOVIE', 7, 10]);
  assert.match(sql, /ORDER BY c\.popularity DESC, c\.vote_average DESC, c\.release_year DESC, c\.content_id DESC/);
  assert.match(sql, /NOT EXISTS/);
  assert.doesNotMatch(sql, /NOT IN/);
  assert.match(sql, /c\.tmdb_id[\s\S]*c\.overview[\s\S]*c\.popularity[\s\S]*c\.vote_average/);
});
