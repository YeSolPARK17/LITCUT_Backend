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
  async getRecommendedContents() { return []; },
  async getPopularContents() { return []; },
  async getNewContents() { return []; },
  ...overrides,
});

test('recent record maps record IDs as strings and preserves all legacy fields and dates', async (t) => {
  for (const [type, id] of [['OVERALL', '11'], ['SCENE', '22'], ['EPISODE', '33']]) {
    await t.test(type, async () => {
      const view = await getHomeView({
        userId: '7',
        repository: makeRepository({ async getRecentRecord() { return recentRow(type, BigInt(id)); } }),
      });
      assert.deepEqual(view.recentRecord, {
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
  const view = await getHomeView({ userId: '7', repository: makeRepository() });
  assert.equal(view.recentRecord, null);
  assert.deepEqual(view.recommendedMovies, []);
  assert.deepEqual(view.recommendedDramas, []);
  assert.deepEqual(view.recommendationSources, {
    recommendedMovies: 'EMPTY',
    recommendedDramas: 'EMPTY',
  });
  assert.deepEqual(view.newContents, []);
  assert.deepEqual(view.user, { userId: '7', nickname: 'reader' });
});

test('movie and drama recommendations independently choose stored, popular or empty results', async () => {
  const movie = { content_id: '101', title: 'Stored Movie', poster_url: null, content_type: 'MOVIE', release_year: 2020 };
  const drama = { content_id: '202', title: 'Popular Drama', poster_url: '/poster.png', content_type: 'DRAMA', release_year: 2021 };
  const calls = [];
  const repository = makeRepository({
    async getRecommendedContents({ contentType }) {
      calls.push(`stored:${contentType}`);
      if (contentType === 'MOVIE') return [movie];
      return [];
    },
    async getPopularContents({ contentType }) {
      calls.push(`popular:${contentType}`);
      return contentType === 'DRAMA' ? [drama] : [];
    },
  });

  const view = await getHomeView({ userId: '7', repository });
  assert.deepEqual(view.recommendedMovies, [{
    contentId: '101', title: 'Stored Movie', posterUrl: null, contentType: 'MOVIE', releaseYear: 2020,
    genre: null, genres: null, detailPath: '/api/contents/MOVIE/101/detail',
  }]);
  assert.deepEqual(view.recommendedDramas, [{
    contentId: '202', title: 'Popular Drama', posterUrl: '/poster.png', contentType: 'DRAMA', releaseYear: 2021,
    genre: null, genres: null, detailPath: '/api/contents/DRAMA/202/detail',
  }]);
  assert.deepEqual(view.recommendationSources, {
    recommendedMovies: 'STORED_RECOMMENDATION',
    recommendedDramas: 'POPULAR_FALLBACK',
  });
  assert.deepEqual(calls.sort(), ['popular:DRAMA', 'stored:DRAMA', 'stored:MOVIE']);
});

test('missing recommendation table still falls back and reports empty if popular has no rows', async () => {
  const repository = makeRepository({
    async getRecommendedContents() { throw Object.assign(new Error('missing table'), { code: 'ER_NO_SUCH_TABLE' }); },
    async getPopularContents() { return []; },
  });
  const view = await getHomeView({ userId: '7', repository });
  assert.equal(view.recommendationSources.recommendedMovies, 'EMPTY');
  assert.equal(view.recommendationSources.recommendedDramas, 'EMPTY');
});

test('unexpected recommendation failures still surface', async () => {
  const repository = makeRepository({
    async getRecommendedContents() { throw Object.assign(new Error('unavailable'), { code: 'ECONNRESET' }); },
  });
  await assert.rejects(getHomeView({ userId: '7', repository }), { code: 'ECONNRESET' });
});
