// Read-only check of the TMDB keyword IDs for config/emotionMapping.json.
// TMDB GET only (/search/keyword, /discover). No DB, no file writes; the API key is never printed.
//   node scripts/check_emotion_keywords.js            -> keyword search results
//   node scripts/check_emotion_keywords.js --discover 9840,1234 --type DRAMA --genres 18,35
//        [--lang ko] [--providers 8,356]           -> discover sample with and without those keywords
require('../config/env').loadEnv();

const TMDB_BASE_URL = 'https://api.themoviedb.org/3';
const REQUEST_GAP_MS = 300;

const CANDIDATES = {
  1: ['romance', 'first love', 'love triangle', 'romantic comedy', 'office romance', 'love'],
  2: ['based on true story', 'biography', 'coming of age'],
  3: ['plot twist', 'investigation', 'conspiracy', 'time travel'],
  4: ['revenge', 'corruption', 'injustice'],
  5: ['tearjerker', 'grief', 'terminal illness', 'family relationships'],
};

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

const get = async (path, params = {}) => {
  if (!process.env.TMDB_API_KEY) throw new Error('TMDB_API_KEY is not configured.');
  const url = new URL(`${TMDB_BASE_URL}${path}`);
  url.searchParams.set('api_key', process.env.TMDB_API_KEY);
  for (const [key, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(key, value);
  const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
  await sleep(REQUEST_GAP_MS);
  if (!response.ok) throw new Error(`TMDB ${path} failed: ${response.status}`);
  return response.json();
};

const searchKeywords = async () => {
  const out = {};
  for (const [emotionId, names] of Object.entries(CANDIDATES)) {
    out[emotionId] = [];
    for (const name of names) {
      const data = await get('/search/keyword', { query: name, page: 1 });
      const results = data.results || [];
      const exact = results.find((item) => item.name.toLowerCase() === name.toLowerCase());
      out[emotionId].push({
        query: name,
        exact: exact ? { id: exact.id, name: exact.name } : null,
        top: results.slice(0, 3).map((item) => ({ id: item.id, name: item.name })),
      });
    }
  }
  return out;
};

const arg = (name) => {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
};

const discoverSample = async () => {
  const mediaPath = arg('--type') === 'MOVIE' ? 'movie' : 'tv';
  const base = {
    language: 'ko-KR', sort_by: 'popularity.desc', include_adult: false, watch_region: 'KR',
    with_genres: (arg('--genres') || '').split(',').join('|') || undefined,
    without_genres: mediaPath === 'tv' ? '16,10762,10763,10764,10767' : undefined,
    with_original_language: arg('--lang'),
    with_watch_providers: arg('--providers')?.split(',').join('|'),
    with_watch_monetization_types: arg('--providers') ? 'flatrate' : undefined,
  };
  const sample = async (params) => {
    const data = await get(`/discover/${mediaPath}`, params);
    return {
      totalResults: data.total_results,
      top: (data.results || []).slice(0, 10).map((item) => ({ id: item.id, title: item.title || item.name, lang: item.original_language })),
    };
  };
  return {
    withoutKeywords: await sample(base),
    withKeywords: await sample({ ...base, with_keywords: arg('--discover').split(',').join('|') }),
  };
};

(async () => {
  const result = process.argv.includes('--discover') ? await discoverSample() : await searchKeywords();
  console.log(JSON.stringify(result, null, 2));
})().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
