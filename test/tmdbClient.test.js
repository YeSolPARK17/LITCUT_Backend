const assert = require('node:assert/strict');
const test = require('node:test');

const tmdbPath = require.resolve('../services/tmdbClient');

const response = (body) => ({
  ok: true,
  json: async () => body,
});

test('getContentPageDetailFromTmdb returns enriched drama detail fields', async () => {
  delete require.cache[tmdbPath];
  process.env.TMDB_API_KEY = 'test-key';

  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url) => {
    const parsedUrl = new URL(url);
    calls.push(parsedUrl.pathname);

    if (parsedUrl.pathname.endsWith('/content_ratings')) {
      return response({ results: [{ iso_3166_1: 'KR', rating: '15' }] });
    }

    if (parsedUrl.pathname.endsWith('/watch/providers')) {
      return response({ results: { KR: { flatrate: [{ provider_id: 8, provider_name: 'Netflix', logo_path: '/netflix.png' }] } } });
    }

    if (parsedUrl.pathname.endsWith('/credits')) {
      return response({ cast: [{ name: 'Actor', character: 'Lead', profile_path: '/actor.jpg' }] });
    }

    if (parsedUrl.pathname.endsWith('/videos')) {
      return response({ results: [{ key: 'abc123', name: 'Trailer', site: 'YouTube', type: 'Trailer', official: true }] });
    }

    if (parsedUrl.pathname.endsWith('/similar')) {
      return response({
        results: [
          {
            id: 22,
            name: 'Similar Drama',
            first_air_date: '2023-01-01',
            overview: 'similar overview',
            poster_path: '/similar.jpg',
          },
        ],
      });
    }

    return response({
      id: 11,
      name: 'Drama',
      original_name: 'Original Drama',
      original_language: 'ko',
      first_air_date: '2024-01-01',
      overview: 'overview',
      poster_path: '/poster.jpg',
      backdrop_path: '/backdrop.jpg',
      vote_count: 123,
      vote_average: 8.3,
      production_countries: [{ iso_3166_1: 'KR', name: 'South Korea' }],
      number_of_seasons: 2,
      number_of_episodes: 16,
      seasons: [
        {
          id: 101,
          season_number: 1,
          name: 'Season 1',
          overview: 'season overview',
          air_date: '2024-01-01',
          episode_count: 8,
          poster_path: '/season.jpg',
        },
      ],
      genres: [{ id: 18, name: 'Drama' }],
      episode_run_time: [60],
      status: 'Ended',
      tagline: 'tagline',
    });
  };

  try {
    const { getContentPageDetailFromTmdb } = require('../services/tmdbClient');
    const result = await getContentPageDetailFromTmdb({
      contentId: 11,
      contentType: 'DRAMA',
      similarLimit: 5,
    });

    assert.equal(result.content.originalTitle, 'Original Drama');
    assert.equal(result.content.originalLanguage, 'ko');
    assert.equal(result.content.voteCount, 123);
    assert.equal(result.content.numberOfSeasons, 2);
    assert.equal(result.content.numberOfEpisodes, 16);
    assert.equal(result.content.seasons[0].seasonId, 101);
    assert.equal(result.content.seasons[0].episodeCount, 8);
    assert.equal(result.watchProviders[0].providerName, 'Netflix');
    assert.equal(result.similarContents[0].contentId, 22);
    assert.equal(result.similarContents[0].contentType, 'DRAMA');
    assert.ok(calls.some((pathname) => pathname.endsWith('/similar')));
  } finally {
    global.fetch = originalFetch;
  }
});
