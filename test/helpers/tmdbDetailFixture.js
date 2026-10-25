// Synthetic TMDB for getContentPageDetailFromTmdb / getContentDetailsFromTmdb. No real network.
const tmdbPath = require.resolve('../../services/tmdbClient');
const cachePath = require.resolve('../../services/memoryCache');

const ok = (body) => ({ ok: true, json: async () => body });

const defaultParts = (mediaPath) => ({
  credits: { cast: [] },
  videos: { results: [] },
  recommendations: { results: [] },
  [mediaPath === 'movie' ? 'release_dates' : 'content_ratings']: { results: [] },
  'watch/providers': { results: {} },
});

// parts: sub-resource bodies keyed like TMDB's append_to_response keys; a value of undefined drops the key.
// enOverview: overview of the en-US request, or an Error to make that request fail.
// onFetch(url, options): optional hook; return a response to override the default.
// seasons: /tv/{id}/season/{n} bodies by season number, or an Error to make that request fail;
// a season not listed answers { episodes: [] }.
const withTmdbDetail = async (t, { detail = {}, parts = {}, enOverview = '', onFetch, seasons = {} } = {}, run) => {
  const oldFetch = global.fetch;
  const oldKey = process.env.TMDB_API_KEY;
  const oldNow = Date.now;
  delete require.cache[tmdbPath];
  delete require.cache[cachePath];
  process.env.TMDB_API_KEY = 'synthetic-test-key';

  const clock = { now: oldNow() };
  Date.now = () => clock.now;

  const calls = [];
  global.fetch = async (input, options) => {
    const url = new URL(input);
    calls.push(url);
    const hooked = onFetch && await onFetch(url, options);
    if (hooked) return hooked;

    const season = url.pathname.match(/^\/3\/tv\/\d+\/season\/(\d+)$/);
    if (season) {
      const body = seasons[Number(season[1])];
      if (body instanceof Error) throw body;
      return ok(body || { episodes: [] });
    }

    const match = url.pathname.match(/^\/3\/(movie|tv)\/(\d+)$/);
    if (!match) throw new Error(`Unexpected synthetic request: ${url.pathname}`);
    const [, mediaPath, id] = match;
    const base = {
      id: Number(id),
      ...(mediaPath === 'movie' ? { title: 'Synthetic Movie' } : { name: 'Synthetic Drama' }),
      overview: '한국어 줄거리',
      genres: [],
      ...detail,
    };

    if (url.searchParams.get('language') === 'en-US') {
      if (enOverview instanceof Error) throw enOverview;
      return ok({ ...base, overview: enOverview });
    }

    const body = { ...base };
    if (url.searchParams.get('append_to_response')) {
      for (const [key, value] of Object.entries({ ...defaultParts(mediaPath), ...parts })) {
        if (value !== undefined) body[key] = value;
      }
    }
    return ok(body);
  };

  t.after(() => {
    global.fetch = oldFetch;
    Date.now = oldNow;
    if (oldKey === undefined) delete process.env.TMDB_API_KEY;
    else process.env.TMDB_API_KEY = oldKey;
    delete require.cache[tmdbPath];
    delete require.cache[cachePath];
  });

  const advance = (ms) => { clock.now += ms; };
  await run(require('../../services/tmdbClient'), calls, { advance });
};

module.exports = { withTmdbDetail };
