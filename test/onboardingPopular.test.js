const test = require('node:test');
const assert = require('node:assert/strict');
const { createOnboardingPopularContents, mixGenres } = require('../services/onboardingPopularContents');
const { createOnboardingService } = require('../services/onboardingService');
const { createOnboardingRepository } = require('../repositories/onboardingRepository');

// Onboarding liked-title list without a query: TMDB Korean popular, genres mixed, movies/dramas
// alternating, internal IDs, cached for everyone. Synthetic TMDB/DB.

const makeCache = () => {
  const store = new Map();
  return { get: (key) => store.get(key) ?? null, set: (key, value) => store.set(key, value) };
};
const item = (id, genre, contentType) => ({ contentId: id, title: `T${id}`, contentType, genreIds: genre === null ? [] : [genre] });

test('mixGenres takes one title per primary genre in turn, keeping popularity order inside each', () => {
  const list = [item(1, 18), item(2, 18), item(3, 18), item(4, 35), item(5, 18), item(6, 80), item(7, null)];
  assert.deepEqual(mixGenres(list, 5).map((i) => i.contentId), [1, 4, 6, 7, 2]);
  assert.deepEqual(mixGenres(list, 10).map((i) => i.contentId), [1, 4, 6, 7, 2, 3, 5]);
});

const makeRepository = () => {
  const ids = new Map();
  let next = 500;
  const upserts = [];
  return {
    upserts,
    async upsertTmdbContents(contents) {
      upserts.push(contents.map((c) => c.contentId));
      for (const c of contents) if (!ids.has(`${c.contentType}:${c.contentId}`)) ids.set(`${c.contentType}:${c.contentId}`, next++);
    },
    async findContentIdsByTmdbIds({ contentType, tmdbIds }) {
      return tmdbIds.filter((id) => ids.has(`${contentType}:${id}`)).map((id) => ({ tmdb_id: id, content_id: ids.get(`${contentType}:${id}`) }));
    },
  };
};

test('curated list: top of the popular list only, genres mixed, movies/dramas alternating, internal IDs, cached', async () => {
  const repository = makeRepository();
  let fetches = 0;
  const popular = createOnboardingPopularContents({
    repository,
    cache: makeCache(),
    perType: 3,
    poolPerType: 4,
    fetchTmdb: async ({ contentType }) => {
      fetches += 1;
      return contentType === 'MOVIE'
        ? [item(1, 18, 'MOVIE'), item(2, 18, 'MOVIE'), item(3, 18, 'MOVIE'), item(4, 28, 'MOVIE'), item(5, 35, 'MOVIE')]
        : [item(1, 18, 'DRAMA'), item(2, 10765, 'DRAMA')];
    },
  });
  const list = await popular.getCandidates();
  assert.deepEqual(list, [
    { contentId: '500', contentType: 'MOVIE' }, { contentId: '503', contentType: 'DRAMA' },
    { contentId: '501', contentType: 'MOVIE' }, { contentId: '504', contentType: 'DRAMA' },
    { contentId: '502', contentType: 'MOVIE' },
  ]);
  assert.deepEqual(repository.upserts, [[1, 4, 2], [1, 2]], 'movie 5 is outside the top 4; drama genres alternate');
  await popular.getCandidates();
  assert.equal(fetches, 2, 'second call from the cache');
});

test('one content type failing still serves the other; both failing gives [] (DB fallback), cached briefly', async () => {
  const repository = makeRepository();
  const half = createOnboardingPopularContents({
    repository, cache: makeCache(),
    fetchTmdb: async ({ contentType }) => { if (contentType === 'MOVIE') throw new Error('down'); return [item(9, 18, 'DRAMA')]; },
  });
  assert.deepEqual(await half.getCandidates(), [{ contentId: '500', contentType: 'DRAMA' }]);

  let calls = 0;
  const none = createOnboardingPopularContents({ repository, cache: makeCache(), fetchTmdb: async () => { calls += 1; throw new Error('down'); } });
  assert.deepEqual(await none.getCandidates(), []);
  assert.deepEqual(await none.getCandidates(), []);
  assert.equal(calls, 2, 'one build (two content types), then the cached failure');
});

const optionsRepository = (calls) => createOnboardingRepository({
  async execute(options, values) {
    calls.push({ sql: options.sql ?? options, values });
    const sql = options.sql ?? options;
    if (sql.includes('content_id IN')) return [[{ content_id: '502', title: '도깨비', content_type: 'DRAMA', release_year: 2016, poster_url: null }], []];
    if (sql.includes('SELECT content_id, title')) return [[{ content_id: '1', title: 'DB', content_type: 'MOVIE', release_year: 2020, poster_url: null }], []];
    if (sql.includes('COUNT(*)')) return [[{ totalElements: 1 }], []];
    return [[], []];
  },
});

test('options: no query -> curated IDs paged in order with the same response fields; query -> DB search as before', async () => {
  const calls = [];
  const curated = [
    { contentId: '500', contentType: 'MOVIE' }, { contentId: '502', contentType: 'DRAMA' },
    { contentId: '501', contentType: 'MOVIE' }, { contentId: '503', contentType: 'DRAMA' },
  ];
  const service = createOnboardingService({ repository: optionsRepository(calls), popularContents: { async getCandidates() { return curated; } } });

  const dramas = await service.options('7', { contentType: 'DRAMA', size: '1', page: '0' });
  assert.deepEqual(dramas.interestedContents, {
    contents: [{ contentId: '502', title: '도깨비', contentType: 'DRAMA', releaseYear: 2016, posterUrl: null }],
    page: 0, size: 1, totalElements: 2, totalPages: 2, hasNext: true,
  });
  const listCall = calls.find((c) => c.sql.includes('content_id IN'));
  assert.deepEqual(listCall.values, ['502', '502'], 'only the DRAMA page, in curated order');
  assert.ok(!calls.some((c) => c.sql.includes('COUNT(*)')), 'no DB count for the curated list');

  calls.length = 0;
  const searched = await service.options('7', { contentQuery: '도깨' });
  assert.equal(searched.interestedContents.contents[0].title, 'DB');
  assert.ok(calls.some((c) => c.sql.includes('title LIKE ?')));
  assert.ok(!calls.some((c) => c.sql.includes('content_id IN')));
});

test('options: curated list unavailable -> DB popularity order as before', async () => {
  const calls = [];
  const service = createOnboardingService({ repository: optionsRepository(calls), popularContents: { async getCandidates() { return []; } } });
  const options = await service.options('7');
  assert.equal(options.interestedContents.contents[0].title, 'DB');
  assert.ok(calls.some((c) => c.sql.includes('ORDER BY popularity DESC')));
});
