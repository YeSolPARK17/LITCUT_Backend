const test = require('node:test');
const assert = require('node:assert/strict');
const { getHomeView } = require('../services/homeService');

const recentRow = (record_type, record_id) => ({
  record_id,
  record_type,
  created_at: '2026-10-15T10:00:00.000Z',
  updated_at: '2026-10-16T12:00:00.000Z',
  recent_record_at: '2026-10-16T12:00:00.000Z',
  content_id: 42,
  title: 'A title',
  poster_url: null,
  release_year: 2024,
  episode_number: null,
  description: 'A review',
  content_type: 'MOVIE',
});

const makeRepository = (overrides = {}) => ({
  async getUserById() { return { user_id: '7', nickname: 'reader' }; },
  async getRecentRecord() { return null; },
  async getRecommendedContents() { throw new Error('home must not read the recommendation table'); },
  async getOnboardingCandidates() { return []; },
  async getPopularCandidates() { return []; },
  async getPopularContents() { return []; },
  async getNewContents() { return []; },
  ...overrides,
});

const unavailableOnboarding = {
  async getOnboardingPreferences() {
    return { status: 'UNAVAILABLE', preferredContentType: null, genreIds: [], ottIds: [], interestedContentIds: [] };
  },
};

const noKoreanPopular = { getContentIds: async () => [] };
const view = (repository, onboardingAdapter = unavailableOnboarding) => getHomeView({ userId: '7', repository, onboardingAdapter, koreanPopular: noKoreanPopular, interestedSimilar: { getCandidates: async () => [] } });

test('recent record maps record IDs as strings and preserves all legacy fields and dates', async (t) => {
  for (const [type, id] of [['OVERALL', '11'], ['SCENE', '22'], ['EPISODE', '33']]) {
    await t.test(type, async () => {
      const result = await view(makeRepository({ async getRecentRecord() { return recentRow(type, BigInt(id)); } }));
      assert.deepEqual(result.recentRecord, {
        recordId: id,
        recordType: type,
        createdAt: '2026-10-15T10:00:00.000Z',
        updatedAt: '2026-10-16T12:00:00.000Z',
        recentRecordAt: '2026-10-16T12:00:00.000Z',
        contentId: 42,
        title: 'A title',
        posterUrl: null,
        releaseYear: 2024,
        episodeNumber: null,
        contentType: 'MOVIE',
        description: 'A review',
        detailPath: '/api/contents/MOVIE/42/detail',
      });
    });
  }
});

test('missing recent record remains null and empty recommendations are explicit', async () => {
  const result = await view(makeRepository());
  assert.equal(result.recentRecord, null);
  assert.deepEqual(result.recommendedMovies, []);
  assert.deepEqual(result.recommendedDramas, []);
  assert.deepEqual(result.recommendationSources, {
    recommendedMovies: 'EMPTY',
    recommendedDramas: 'EMPTY',
  });
  assert.equal(result.onboardingStatus, 'UNAVAILABLE');
  assert.deepEqual(result.newContents, []);
  assert.deepEqual(result.user, { userId: '7', nickname: 'reader' });
});

test('popular items carry the ContentSummary fields, source and a null reason', async () => {
  const drama = {
    content_id: '202', tmdb_id: '93405', title: 'Popular Drama', poster_url: '/poster.png', content_type: 'DRAMA',
    release_year: 2021, release_date: '2021-09-17', overview: 'x'.repeat(100), genres: 'Drama',
    popularity: '87.500', vote_average: '8.10',
  };
  const result = await view(makeRepository({
    async getPopularCandidates({ contentType }) { return contentType === 'DRAMA' ? [drama] : []; },
  }));

  assert.deepEqual(result.recommendedDramas, [{
    contentId: '202', title: 'Popular Drama', posterUrl: '/poster.png', contentType: 'DRAMA', releaseYear: 2021,
    genre: 'Drama', genres: 'Drama', detailPath: '/api/contents/DRAMA/202/detail',
    tmdbId: 93405, releaseDate: '2021-09-17', overview: `${'x'.repeat(80)}...`, popularity: 87.5, voteAverage: 8.1,
    recommendationSource: 'POPULAR_FALLBACK', reason: null,
  }]);
  assert.deepEqual(result.recommendationSources, { recommendedMovies: 'EMPTY', recommendedDramas: 'POPULAR_FALLBACK' });
});

test('home recommendations no longer depend on the recommendation table', async () => {
  const result = await view(makeRepository({
    async getPopularCandidates({ contentType }) {
      return [{ content_id: contentType === 'MOVIE' ? 1 : 2, title: 't', content_type: contentType }];
    },
  }));
  assert.equal(result.recommendedMovies.length, 1);
  assert.equal(result.recommendedDramas.length, 1);
});

test('unexpected recommendation failures are isolated: empty sections with source EMPTY, no throw', async () => {
  const repository = makeRepository({
    async getPopularCandidates() { throw Object.assign(new Error('unavailable'), { code: 'ECONNRESET' }); },
  });
  const result = await view(repository);
  assert.deepEqual(result.recommendedMovies, []);
  assert.deepEqual(result.recommendationSources, { recommendedMovies: 'EMPTY', recommendedDramas: 'EMPTY' });
  assert.deepEqual(result.recommendationSections.recommendedMovies, { source: 'EMPTY', sources: [], origins: [], count: 0, limit: 10 });
});
