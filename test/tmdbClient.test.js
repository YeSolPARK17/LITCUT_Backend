const assert = require('node:assert/strict');
const test = require('node:test');
const { withTmdbDetail } = require('./helpers/tmdbDetailFixture');

const HOUR = 1000 * 60 * 60;
const MINUTE = 1000 * 60;

const dramaDetail = {
  name: '사랑의 드라마',
  original_name: 'Original Drama',
  original_language: 'ko',
  first_air_date: '2024-01-01',
  poster_path: '/poster.jpg',
  vote_count: 123,
  number_of_seasons: 2,
  number_of_episodes: 24,
  seasons: [
    { id: 100, season_number: 0, name: '스페셜', episode_count: 3 },
    { id: 102, season_number: 2, name: '시즌 2', overview: '', episode_count: 8, air_date: '2025-01-01' },
    { id: 101, season_number: 1, name: '시즌 1', overview: '시즌 줄거리', episode_count: 16, air_date: '2024-01-01' },
  ],
  tagline: '',
};

test('page detail uses one TMDB detail request with append_to_response and maps drama fields', async (t) => {
  await withTmdbDetail(t, {
    detail: dramaDetail,
    parts: {
      content_ratings: { results: [{ iso_3166_1: 'US', rating: 'TV-MA' }, { iso_3166_1: 'KR', rating: '15' }] },
      credits: { cast: [{ name: 'Actor', character: 'Lead', profile_path: '/actor.jpg' }] },
      recommendations: { results: [
        { id: 33, name: 'Foreign', overview: 'x', original_language: 'th' },
        { id: 22, name: 'Similar', overview: '', first_air_date: '2023-01-01', original_language: 'ko' },
      ] },
    },
  }, async (client, calls) => {
    const result = await client.getContentPageDetailFromTmdb({ contentId: 11, contentType: 'DRAMA', similarLimit: 5 });

    // One detail request with every sub-resource, plus one season request per regular season (runtimes).
    assert.deepEqual(calls.map((c) => c.pathname).sort(), ['/3/tv/11', '/3/tv/11/season/1', '/3/tv/11/season/2']);
    assert.equal(calls[0].pathname, '/3/tv/11');
    assert.equal(calls[0].searchParams.get('language'), 'ko-KR');
    assert.deepEqual(calls[0].searchParams.get('append_to_response').split(',').sort(),
      ['content_ratings', 'credits', 'recommendations', 'videos', 'watch/providers']);
    assert.equal(calls[0].searchParams.get('include_video_language'), 'ko,en');

    const { content } = result;
    assert.equal(content.title, '사랑의 드라마');
    assert.equal(content.overview, '한국어 줄거리');
    assert.equal(content.overviewLanguage, 'ko');
    assert.equal(content.originalTitle, 'Original Drama');
    assert.equal(content.numberOfSeasons, 2);
    assert.equal(content.numberOfEpisodes, 24);
    assert.deepEqual(content.seasons.map((s) => [s.seasonNumber, s.name, s.episodeCount]), [[1, '시즌 1', 16], [2, '시즌 2', 8]]);
    assert.equal(content.seasons[0].seasonId, 101);
    assert.equal(content.seasons[1].overview, null);
    assert.equal(content.totalEpisodes, 24);
    assert.deepEqual(content.ageRating, { code: '15', source: 'KR', raw: '15' });
    assert.equal(content.watchGrade, '15');
    assert.equal(content.tagline, null);
    assert.equal(result.casts[0].actorName, 'Actor');
    assert.deepEqual(result.similarContents.map((s) => s.contentId), [22, 33], 'Korean titles first');
    assert.equal(result.similarContents[0].contentType, 'DRAMA');
    assert.equal(result.similarContents[0].overview, null);
    assert.deepEqual(result.videos, []);
    assert.equal(result.source, 'TMDB');
  });
});

test('movie detail has no seasons and null totalEpisodes; uses release_dates', async (t) => {
  await withTmdbDetail(t, {
    parts: { release_dates: { results: [{ iso_3166_1: 'KR', release_dates: [{ certification: '' }, { certification: '12' }] }] } },
  }, async (client, calls) => {
    const result = await client.getContentPageDetailFromTmdb({ contentId: 7, contentType: 'MOVIE' });
    assert.equal(calls[0].pathname, '/3/movie/7');
    assert.ok(calls[0].searchParams.get('append_to_response').includes('release_dates'));
    assert.deepEqual(result.content.seasons, []);
    assert.equal(result.content.totalEpisodes, null);
    assert.deepEqual(result.content.episodes, [], 'movies: no episodes, runtime is content.runtime');
    assert.equal(calls.length, 1, 'no season request for a movie');
    assert.deepEqual(result.content.ageRating, { code: '12', source: 'KR', raw: '12' });
  });
});

test('drama without seasons[] falls back to number_of_episodes; zero episodes is null', async (t) => {
  await withTmdbDetail(t, { detail: { number_of_episodes: 10 } }, async (client) => {
    assert.equal((await client.getContentPageDetailFromTmdb({ contentId: 1, contentType: 'DRAMA' })).content.totalEpisodes, 10);
  });
  await withTmdbDetail(t, { detail: { number_of_episodes: 0, seasons: [{ season_number: 0, episode_count: 2 }] } }, async (client) => {
    const { content } = await client.getContentPageDetailFromTmdb({ contentId: 2, contentType: 'DRAMA' });
    assert.deepEqual(content.seasons, []);
    assert.equal(content.totalEpisodes, null);
  });
});

test('empty Korean overview is replaced by English with overviewLanguage en', async (t) => {
  await withTmdbDetail(t, { detail: { overview: '' }, enOverview: 'English overview' }, async (client, calls) => {
    const { content } = await client.getContentPageDetailFromTmdb({ contentId: 5, contentType: 'MOVIE' });
    assert.equal(content.overview, 'English overview');
    assert.equal(content.overviewLanguage, 'en');
    assert.equal(calls.length, 2);
    assert.equal(calls[1].searchParams.get('language'), 'en-US');
    assert.equal(calls[1].searchParams.get('append_to_response'), null);
  });
});

test('no overview in either language is null/null; Korean overview makes no extra request', async (t) => {
  await withTmdbDetail(t, { detail: { overview: '  ' }, enOverview: '' }, async (client) => {
    const { content } = await client.getContentPageDetailFromTmdb({ contentId: 5, contentType: 'DRAMA' });
    assert.equal(content.overview, null);
    assert.equal(content.overviewLanguage, null);
  });
  await withTmdbDetail(t, {}, async (client, calls) => {
    await client.getContentPageDetailFromTmdb({ contentId: 6, contentType: 'DRAMA' });
    assert.equal(calls.length, 1);
  });
});

test('getContentDetailsFromTmdb applies the same overview fallback and season rules', async (t) => {
  await withTmdbDetail(t, { detail: { ...dramaDetail, overview: '' }, enOverview: 'English' }, async (client, calls) => {
    const { content } = await client.getContentDetailsFromTmdb({ contentId: 11, contentType: 'DRAMA' });
    assert.equal(calls[0].searchParams.get('append_to_response'), null);
    assert.equal(content.overview, 'English');
    assert.equal(content.overviewLanguage, 'en');
    assert.deepEqual(content.seasons.map((s) => s.seasonNumber), [1, 2]);
    assert.equal(content.totalEpisodes, 24);
    assert.equal((await client.getContentDetailsFromTmdb({ contentId: 11, contentType: 'DRAMA' })).source, 'TMDB_CACHE');
  });
});

const partialCases = {
  'malformed ratings': { parts: { content_ratings: { results: 'bad' } }, check: (r) => assert.equal(r.content.ageRating, null) },
  'missing videos': { parts: { videos: undefined }, check: (r) => assert.deepEqual(r.videos, []) },
  'malformed providers': { parts: { 'watch/providers': { results: { KR: { flatrate: [null] } } } }, check: (r) => {
    assert.equal(r.ottProvidersStatus, 'ERROR');
    assert.deepEqual(r.ottProviders, []);
    assert.deepEqual(r.watchProviders, []);
  } },
  'missing credits': { parts: { credits: undefined }, check: (r) => assert.deepEqual(r.casts, []) },
  'missing recommendations': { parts: { recommendations: undefined }, check: (r) => assert.deepEqual(r.similarContents, []) },
  'English overview request failure': { detail: { overview: '' }, enOverview: new Error('en down'), check: (r) => {
    assert.equal(r.content.overview, null);
    assert.equal(r.content.overviewLanguage, null);
  } },
};

for (const [name, { check, ...options }] of Object.entries(partialCases)) {
  test(`${name}: only that field is emptied and the result is cached for 5 minutes`, async (t) => {
    await withTmdbDetail(t, options, async (client, calls, { advance }) => {
      const args = { contentId: 9, contentType: 'DRAMA' };
      const first = await client.getContentPageDetailFromTmdb(args);
      assert.equal(first.content.title, 'Synthetic Drama');
      assert.equal(first.source, 'TMDB');
      check(first);

      const callCount = calls.length;
      advance(4 * MINUTE);
      assert.equal((await client.getContentPageDetailFromTmdb(args)).source, 'TMDB_CACHE');
      assert.equal(calls.length, callCount);

      advance(2 * MINUTE);
      assert.equal((await client.getContentPageDetailFromTmdb(args)).source, 'TMDB');
      assert.ok(calls.length > callCount);
    });
  });
}

test('a complete result is cached for 12 hours', async (t) => {
  await withTmdbDetail(t, {}, async (client, calls, { advance }) => {
    const args = { contentId: 9, contentType: 'MOVIE' };
    await client.getContentPageDetailFromTmdb(args);
    advance(11 * HOUR);
    assert.equal((await client.getContentPageDetailFromTmdb(args)).source, 'TMDB_CACHE');
    advance(2 * HOUR);
    assert.equal((await client.getContentPageDetailFromTmdb(args)).source, 'TMDB');
    assert.equal(calls.length, 2);
  });
});

test('primary detail failure still rejects and is not cached', async (t) => {
  let fail = true;
  await withTmdbDetail(t, {
    onFetch: () => (fail ? { ok: false, status: 503, text: async () => 'synthetic unavailable' } : null),
  }, async (client) => {
    const args = { contentId: 101, contentType: 'MOVIE' };
    await assert.rejects(client.getContentPageDetailFromTmdb(args), /TMDB request failed: 503/);
    fail = false;
    assert.equal((await client.getContentPageDetailFromTmdb(args)).source, 'TMDB');
  });
});

const timeoutError = () => Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });

test('detail request has a 10 second deadline; a timeout rejects without retry and is not cached', async (t) => {
  const deadlines = [];
  const realTimeout = AbortSignal.timeout;
  AbortSignal.timeout = (ms) => { deadlines.push(ms); return realTimeout.call(AbortSignal, ms); };
  t.after(() => { AbortSignal.timeout = realTimeout; });

  let timeout = true;
  await withTmdbDetail(t, {
    onFetch: (url, options) => {
      assert.ok(options?.signal instanceof AbortSignal, 'detail request carries an AbortSignal');
      if (!timeout) return null;
      // What fetch does when the deadline passes; requestTmdb must not retry an aborted signal.
      Object.defineProperty(options.signal, 'aborted', { value: true });
      throw timeoutError();
    },
  }, async (client, calls) => {
    const args = { contentId: 3, contentType: 'DRAMA' };
    await assert.rejects(client.getContentPageDetailFromTmdb(args), { name: 'TimeoutError' });
    assert.equal(calls.length, 1);
    assert.deepEqual(deadlines, [10000]);
    timeout = false;
    assert.equal((await client.getContentPageDetailFromTmdb(args)).source, 'TMDB');
  });
});

test('English overview timeout only empties the overview (partial), the page still succeeds', async (t) => {
  await withTmdbDetail(t, {
    detail: { overview: '' },
    onFetch: (url, options) => {
      if (url.searchParams.get('language') !== 'en-US') return null;
      assert.ok(options?.signal instanceof AbortSignal);
      Object.defineProperty(options.signal, 'aborted', { value: true });
      throw timeoutError();
    },
  }, async (client, calls, { advance }) => {
    const args = { contentId: 4, contentType: 'MOVIE' };
    const result = await client.getContentPageDetailFromTmdb(args);
    assert.equal(result.content.overview, null);
    assert.equal(result.content.overviewLanguage, null);
    advance(6 * MINUTE);
    assert.equal((await client.getContentPageDetailFromTmdb(args)).source, 'TMDB', 'partial result expires after 5 minutes');
  });
});

const seasonBody = (runtimes) => ({ episodes: runtimes.map((runtime, i) => ({ episode_number: i + 1, runtime })) });

test('drama episodes: running number <-> (season, episode) with per-episode runtime from the season details', async (t) => {
  await withTmdbDetail(t, {
    detail: { ...dramaDetail, seasons: [
      { id: 100, season_number: 0, episode_count: 1 },
      { id: 101, season_number: 1, episode_count: 3 },
      { id: 102, season_number: 2, episode_count: 2 },
    ] },
    seasons: { 0: seasonBody([99]), 1: seasonBody([62, 58, null]), 2: { episodes: [{ episode_number: 2, runtime: 70 }, { episode_number: 1, runtime: 0 }] } },
  }, async (client, calls) => {
    const { content } = await client.getContentPageDetailFromTmdb({ contentId: 11, contentType: 'DRAMA' });
    assert.deepEqual(content.episodes, [
      { absoluteNumber: 1, seasonNumber: 1, episodeNumber: 1, runtime: 62 },
      { absoluteNumber: 2, seasonNumber: 1, episodeNumber: 2, runtime: 58 },
      { absoluteNumber: 3, seasonNumber: 1, episodeNumber: 3, runtime: null },
      { absoluteNumber: 4, seasonNumber: 2, episodeNumber: 1, runtime: null },
      { absoluteNumber: 5, seasonNumber: 2, episodeNumber: 2, runtime: 70 },
    ]);
    assert.equal(content.episodes.length, content.totalEpisodes);
    assert.ok(!calls.some((c) => c.pathname.endsWith('/season/0')), 'specials are not looked up');
    // Existing fields unchanged.
    assert.deepEqual(content.seasons.map((s) => [s.seasonNumber, s.episodeCount]), [[1, 3], [2, 2]]);
  });
});

test('a failed season keeps its runtimes null, the page still succeeds and is cached briefly; seasons are cached', async (t) => {
  let failSeason2 = true;
  await withTmdbDetail(t, {
    detail: { ...dramaDetail, seasons: [{ id: 101, season_number: 1, episode_count: 2 }, { id: 102, season_number: 2, episode_count: 1 }] },
    onFetch: (url) => {
      if (url.pathname.endsWith('/season/2') && failSeason2) throw new Error('synthetic season failure');
      if (url.pathname.endsWith('/season/2')) return { ok: true, json: async () => seasonBody([45]) };
      return null;
    },
    seasons: { 1: seasonBody([60, 61]) },
  }, async (client, calls, { advance }) => {
    const first = await client.getContentPageDetailFromTmdb({ contentId: 11, contentType: 'DRAMA' });
    assert.deepEqual(first.content.episodes.map((e) => e.runtime), [60, 61, null]);

    calls.length = 0;
    await client.getContentPageDetailFromTmdb({ contentId: 11, contentType: 'DRAMA' });
    assert.equal(calls.length, 0, 'within the partial cache time: no request');

    failSeason2 = false;
    advance(6 * MINUTE);
    calls.length = 0;
    const again = await client.getContentPageDetailFromTmdb({ contentId: 11, contentType: 'DRAMA' });
    assert.deepEqual(again.content.episodes.map((e) => e.runtime), [60, 61, 45]);
    assert.deepEqual(calls.map((c) => c.pathname).filter((p) => p.includes('/season/')), ['/3/tv/11/season/2'], 'season 1 from its own cache (12h)');

    advance(13 * HOUR);
    calls.length = 0;
    await client.getContentPageDetailFromTmdb({ contentId: 11, contentType: 'DRAMA' });
    assert.equal(calls.filter((c) => c.pathname.includes('/season/')).length, 2, 'season cache expires with the detail TTL');
  });
});

test('season lookups are capped at 30 seasons, 4 at a time', async (t) => {
  let active = 0;
  let peak = 0;
  await withTmdbDetail(t, {
    detail: { seasons: Array.from({ length: 32 }, (_, i) => ({ id: 200 + i, season_number: i + 1, episode_count: 1 })) },
    onFetch: async (url) => {
      if (!url.pathname.includes('/season/')) return null;
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => { setImmediate(resolve); });
      active -= 1;
      return { ok: true, json: async () => seasonBody([50]) };
    },
  }, async (client, calls) => {
    const { content } = await client.getContentPageDetailFromTmdb({ contentId: 5, contentType: 'DRAMA' });
    assert.equal(calls.filter((c) => c.pathname.includes('/season/')).length, 30);
    assert.ok(peak <= 4, `peak ${peak}`);
    assert.equal(content.episodes.length, 32);
    assert.deepEqual(content.episodes.slice(29).map((e) => e.runtime), [50, null, null]);
  });
});
