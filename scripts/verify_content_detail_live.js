// Read-only live check of the content detail mapping against real TMDB (no DB, no server).
// Usage: node scripts/verify_content_detail_live.js   (needs TMDB_API_KEY in .env)
// Named cases are found by title search; the other cases are found by scanning TMDB discover lists.
require('../config/env').loadEnv();

const { getContentPageDetailFromTmdb } = require('../services/tmdbClient');

const MAX_SCANNED_DETAILS = 80;

const tmdb = async (path, params = {}) => {
  const url = new URL(`https://api.themoviedb.org/3${path}`);
  url.searchParams.set('api_key', process.env.TMDB_API_KEY || '');
  url.searchParams.set('language', 'ko-KR');
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  // Same network retry count as services/tmdbClient.js (transient "fetch failed" seen locally).
  for (let attempt = 0; ; attempt += 1) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error(`TMDB ${path} failed: ${response.status}`);
      return response.json();
    } catch (error) {
      if (attempt >= 2 || error.message.startsWith('TMDB ')) throw error;
    }
  }
};

const summarize = (label, contentType, tmdbId, detail) => ({
  label,
  contentType,
  tmdbId,
  title: detail.content.title,
  overviewLanguage: detail.content.overviewLanguage,
  overview: detail.content.overview ? `${detail.content.overview.slice(0, 40)}…` : null,
  ageRating: detail.content.ageRating,
  watchGrade: detail.content.watchGrade,
  numberOfSeasons: detail.content.numberOfSeasons,
  numberOfEpisodes: detail.content.numberOfEpisodes,
  totalEpisodes: detail.content.totalEpisodes,
  seasons: detail.content.seasons.map((s) => `${s.seasonNumber}:${s.name}:${s.episodeCount}`),
  videos: detail.videos.map((v) => `${v.language}/${v.type}/${v.key}/${(v.publishedAt || '').slice(0, 10)}`),
  ottProvidersStatus: detail.ottProvidersStatus,
  ottProviders: detail.ottProviders.map((p) => `${p.providerId} ${p.name} -> ${p.linkUrl}`),
});

const searchFirst = async (contentType, query) => {
  const mediaPath = contentType === 'MOVIE' ? 'movie' : 'tv';
  const { results = [] } = await tmdb(`/search/${mediaPath}`, { query });
  if (!results[0]) throw new Error(`No search result for ${query}`);
  return results[0].id;
};

const conditionCases = [
  { label: '한국어 줄거리가 없는 외국 작품', test: (d) => d.content.overviewLanguage !== 'ko' },
  // No KR rating but a US one, so the KR -> US fallback is visible.
  { label: 'KR 등급이 없는 해외 영화', movieOnly: true, test: (d) => d.content.ageRating?.source === 'US' },
  { label: '공식 영상이 없는 작품', test: (d) => d.videos.length === 0 },
  { label: 'KR OTT 정보가 없는 작품', test: (d) => d.ottProvidersStatus === 'EMPTY' },
];

const discoverCandidates = async () => {
  const lists = [];
  for (const [mediaPath, contentType] of [['movie', 'MOVIE'], ['tv', 'DRAMA']]) {
    for (const language of ['fr', 'es', 'de', 'it']) {
      // Less popular pages are more likely to miss Korean data.
      const { results = [] } = await tmdb(`/discover/${mediaPath}`, { with_original_language: language, sort_by: 'vote_count.desc', page: 6 });
      lists.push(...results.slice(0, 5).map((item) => ({ contentType, tmdbId: item.id })));
    }
  }
  return lists;
};

const main = async () => {
  if (!process.env.TMDB_API_KEY) throw new Error('TMDB_API_KEY is not configured.');
  const report = [];

  for (const [label, contentType, query] of [
    ['한국 드라마', 'DRAMA', '사랑의 불시착'],
    ['시즌이 여러 개인 미드', 'DRAMA', 'Breaking Bad'],
  ]) {
    const tmdbId = await searchFirst(contentType, query);
    report.push(summarize(label, contentType, tmdbId, await getContentPageDetailFromTmdb({ contentId: tmdbId, contentType })));
  }

  const pending = [...conditionCases];
  let scanned = 0;
  for (const candidate of await discoverCandidates()) {
    if (!pending.length || scanned >= MAX_SCANNED_DETAILS) break;
    scanned += 1;
    const detail = await getContentPageDetailFromTmdb({ contentId: candidate.tmdbId, contentType: candidate.contentType });
    // One work per case, so each case is shown by a different title.
    const item = pending.find((entry) => (!entry.movieOnly || candidate.contentType === 'MOVIE') && entry.test(detail));
    if (!item) continue;
    report.push(summarize(item.label, candidate.contentType, candidate.tmdbId, detail));
    pending.splice(pending.indexOf(item), 1);
  }

  console.log(JSON.stringify({ scanned, notFound: pending.map((item) => item.label), report }, null, 2));
};

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
