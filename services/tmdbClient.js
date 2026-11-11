const TMDB_BASE_URL = 'https://api.themoviedb.org/3';
const TMDB_IMAGE_BASE_URL = 'https://image.tmdb.org/t/p/w500';
const TMDB_PROFILE_BASE_URL = 'https://image.tmdb.org/t/p/w185';
const cache = require('./memoryCache');
const { canonicalProviderId, toOttProviders, validateProviderResponse } = require('./ottProviders');
const { pickTmdbVideos } = require('./videoFormat');
const { extractAgeRating } = require('./ageRating');
const { logWarning } = require('../utils/logger');
const { errorCode } = require('../utils/redact');
const { hasHangul } = require('../utils/contentTitle');
const { idsOf } = require('./contentGenreLinks');

const CACHE_TTL_MS = 1000 * 60 * 60 * 12;
// A result with a failed optional part is kept briefly so a TMDB outage is not hit on every request.
const PARTIAL_CACHE_TTL_MS = 1000 * 60 * 5;
const NETWORK_RETRY_COUNT = 2;
// Deadline for the detail page requests, shared by retries and body reads. A timeout surfaces as 502.
const DETAIL_TIMEOUT_MS = 1000 * 10;

const getApiKey = () => {
  if (!process.env.TMDB_API_KEY) {
    throw new Error('TMDB_API_KEY is not configured.');
  }

  return process.env.TMDB_API_KEY;
};

const requestTmdb = async (path, params = {}, { timeoutMs } = {}) => {
  const url = new URL(`${TMDB_BASE_URL}${path}`);
  url.searchParams.set('api_key', getApiKey());
  url.searchParams.set('language', params.language || 'ko-KR');

  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && key !== 'language') {
      url.searchParams.set(key, value);
    }
  }

  // One deadline shared by all retries and response-body reads.
  const signal = timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined;
  let response;
  let lastError;

  for (let attempt = 0; attempt <= NETWORK_RETRY_COUNT; attempt += 1) {
    try {
      signal?.throwIfAborted();
      response = await fetch(url, signal ? { signal } : undefined);
      break;
    } catch (error) {
      lastError = error;
      if (signal?.aborted) throw error;
    }
  }

  if (!response) {
    throw lastError;
  }

  if (!response.ok) {
    const details = await response.text();
    // Retry-After in seconds (429), for callers that wait and retry.
    const retryAfterSeconds = Number(response.headers?.get?.('retry-after'));
    throw Object.assign(new Error(`TMDB request failed: ${response.status} ${details}`), {
      status: response.status,
      retryAfterMs: Number.isFinite(retryAfterSeconds) && retryAfterSeconds >= 0 ? retryAfterSeconds * 1000 : null,
    });
  }

  return response.json();
};

const textOrNull = (value) => (typeof value === 'string' && value.trim() ? value : null);

const toContent = (item) => {
  const mediaType = item.media_type || (item.title ? 'movie' : 'tv');
  const releaseDate = item.release_date || item.first_air_date || null;

  return {
    contentId: item.id,
    title: item.title || item.name,
    contentType: mediaType === 'movie' ? 'MOVIE' : 'DRAMA',
    releaseDate,
    releaseYear: Number((releaseDate || '').slice(0, 4)) || null,
    posterUrl: item.poster_path ? `${TMDB_IMAGE_BASE_URL}${item.poster_path}` : null,
    backdropUrl: item.backdrop_path ? `${TMDB_IMAGE_BASE_URL}${item.backdrop_path}` : null,
    overview: textOrNull(item.overview),
    popularity: item.popularity ?? null,
    voteAverage: item.vote_average ?? null,
    voteCount: Number.isSafeInteger(item.vote_count) ? item.vote_count : null,
  };
};

const toSeason = (item) => ({
  seasonId: item.id,
  seasonNumber: item.season_number,
  name: item.name || null,
  overview: textOrNull(item.overview),
  airDate: item.air_date || null,
  episodeCount: item.episode_count ?? 0,
  posterUrl: item.poster_path ? `${TMDB_IMAGE_BASE_URL}${item.poster_path}` : null,
});

// season_number 0 is "Specials" and is not part of the episode numbering.
const toRegularSeasons = (detail) => (Array.isArray(detail.seasons) ? detail.seasons : [])
  .filter((item) => Number.isInteger(item?.season_number) && item.season_number > 0)
  .sort((a, b) => a.season_number - b.season_number)
  .map(toSeason);

// Episodes are recorded with one running number (1..totalEpisodes) across seasons.
const toTotalEpisodes = ({ mediaPath, detail, seasons }) => {
  if (mediaPath !== 'tv') return null;
  const total = seasons.length
    ? seasons.reduce((sum, season) => sum + season.episodeCount, 0)
    : (detail.number_of_episodes ?? 0);
  return total > 0 ? total : null;
};

const mediaPathByContentType = {
  MOVIE: 'movie',
  DRAMA: 'tv',
};

// Episode runtimes (minutes) come from /tv/{id}/season/{n}, one request per regular season, cached
// like the detail. At most this many seasons are looked up (later seasons keep runtime null), this
// many at a time.
const MAX_RUNTIME_SEASONS = 30;
const SEASON_CONCURRENCY = 4;

const positiveMinutes = (value) => (Number.isInteger(value) && value > 0 ? value : null);

// Map episode_number -> runtime for one season, or null when the request failed (not cached).
const getSeasonRuntimes = async ({ tvId, seasonNumber }) => {
  const cacheKey = `tmdb-season-runtimes:v1:${tvId}:${seasonNumber}`;
  const cached = cache.get(cacheKey);
  if (cached) return new Map(cached);
  const season = await requestTmdb(`/tv/${tvId}/season/${seasonNumber}`, {}, { timeoutMs: DETAIL_TIMEOUT_MS });
  const episodes = requireArray(season?.episodes, 'season_episodes');
  const entries = episodes
    .filter((episode) => Number.isInteger(episode?.episode_number) && episode.episode_number > 0)
    .map((episode) => [episode.episode_number, positiveMinutes(episode.runtime)]);
  cache.set(cacheKey, entries, CACHE_TTL_MS);
  return new Map(entries);
};

// content.episodes: every episode in the running numbering (1..totalEpisodes) with its season,
// episode number within the season and runtime. Built from seasons[].episodeCount, the same
// source as totalEpisodes; a season whose lookup failed keeps runtime null (partial = true).
const toEpisodes = async ({ tvId, seasons, contentType }) => {
  const looked = seasons.slice(0, MAX_RUNTIME_SEASONS);
  const runtimes = new Map();
  let partial = false;
  for (let i = 0; i < looked.length; i += SEASON_CONCURRENCY) {
    await Promise.all(looked.slice(i, i + SEASON_CONCURRENCY).map(async ({ seasonNumber }) => {
      try {
        runtimes.set(seasonNumber, await getSeasonRuntimes({ tvId, seasonNumber }));
      } catch (error) {
        partial = true;
        logPartFailure({ part: `season_${seasonNumber}`, contentType, contentId: tvId, error });
      }
    }));
  }
  const episodes = [];
  for (const { seasonNumber, episodeCount } of seasons) {
    for (let episodeNumber = 1; episodeNumber <= episodeCount; episodeNumber += 1) {
      episodes.push({
        absoluteNumber: episodes.length + 1,
        seasonNumber,
        episodeNumber,
        runtime: runtimes.get(seasonNumber)?.get(episodeNumber) ?? null,
      });
    }
  }
  return { episodes, partial };
};

const getContentsFromTmdb = async ({ query, contentType, page, size }) => {
  const tmdbPage = page + 1;

  let path;
  const params = { page: tmdbPage, include_adult: false };

  if (query) {
    const mediaPath = contentType ? mediaPathByContentType[contentType] : 'multi';
    path = `/search/${mediaPath}`;
    params.query = query;
  } else if (contentType) {
    path = `/${mediaPathByContentType[contentType]}/popular`;
  } else {
    path = '/trending/all/week';
  }

  const data = await requestTmdb(path, params);
  const rawResults = data.results || [];
  const filteredResults = rawResults.filter((item) => {
    const mediaType = item.media_type || (item.title ? 'movie' : 'tv');
    return mediaType === 'movie' || mediaType === 'tv';
  });

  return {
    // genreIds: kept for the genre links of newly saved contents (services/contentGenreLinker.js);
    // the search response is read back from the DB, so it does not carry them.
    contents: filteredResults.slice(0, size).map((item) => ({ ...toContent(item), genreIds: idsOf(item.genre_ids) })),
    page,
    size,
    totalElements: data.total_results ?? filteredResults.length,
    totalPages: data.total_pages ?? 1,
  };
};

const logPartFailure = ({ part, contentType, contentId, error }) => {
  logWarning('tmdb_detail_part_failed', {
    part,
    contentType,
    contentId,
    status: error?.status ?? null,
    code: errorCode(error),
    reason: error?.name || null,
  });
};

// ko-KR overview first; an extra en-US request is made only when it is empty.
const resolveOverview = async ({ mediaPath, contentId, contentType, detail }) => {
  const korean = textOrNull(detail.overview);
  if (korean) return { overview: korean, overviewLanguage: 'ko', failed: false };

  try {
    const english = textOrNull((await requestTmdb(`/${mediaPath}/${contentId}`, { language: 'en-US' }, { timeoutMs: DETAIL_TIMEOUT_MS })).overview);
    return { overview: english, overviewLanguage: english ? 'en' : null, failed: false };
  } catch (error) {
    logPartFailure({ part: 'overview_en', contentType, contentId, error });
    return { overview: null, overviewLanguage: null, failed: true };
  }
};

const toDetailContent = ({ mediaPath, detail, overview }) => {
  const seasons = toRegularSeasons(detail);

  return {
    ...toContent({
      ...detail,
      media_type: mediaPath,
    }),
    overview: overview.overview,
    overviewLanguage: overview.overviewLanguage,
    originalTitle: detail.original_title || detail.original_name || null,
    originalLanguage: detail.original_language || null,
    productionCountries: detail.production_countries || [],
    voteCount: detail.vote_count ?? null,
    numberOfSeasons: detail.number_of_seasons ?? null,
    numberOfEpisodes: detail.number_of_episodes ?? null,
    seasons,
    totalEpisodes: toTotalEpisodes({ mediaPath, detail, seasons }),
    genres: detail.genres || [],
    homepage: detail.homepage || null,
    runtime: detail.runtime ?? null,
    episodeRunTime: detail.episode_run_time || [],
    status: detail.status || null,
    tagline: textOrNull(detail.tagline),
  };
};

// timeoutMs (optional, batch scripts): one deadline for the detail request. App callers pass none.
const getContentDetailsFromTmdb = async ({ contentId, contentType, timeoutMs }) => {
  const mediaPath = mediaPathByContentType[contentType];

  if (!mediaPath) {
    throw new Error('contentType must be MOVIE or DRAMA.');
  }

  const cacheKey = `tmdb-detail:v2:${contentType}:${contentId}`;
  const cached = cache.get(cacheKey);

  if (cached) {
    return {
      content: cached,
      source: 'TMDB_CACHE',
    };
  }

  const detail = await requestTmdb(`/${mediaPath}/${contentId}`, {}, { timeoutMs });
  const overview = await resolveOverview({ mediaPath, contentId, contentType, detail });
  const content = toDetailContent({ mediaPath, detail, overview });

  cache.set(cacheKey, content, overview.failed ? PARTIAL_CACHE_TTL_MS : CACHE_TTL_MS);

  return {
    content,
    source: 'TMDB',
  };
};

// Chat origins batch (scripts/prepare-chat-origins.js): language, production countries and age rating
// in one request (rating appended), no overview fallback and no cache. Same shape checks as the detail.
const getContentOriginFromTmdb = async ({ contentId, contentType, timeoutMs }) => {
  const mediaPath = mediaPathByContentType[contentType];
  if (!mediaPath) throw new Error('contentType must be MOVIE or DRAMA.');
  const ratingPath = contentType === 'MOVIE' ? 'release_dates' : 'content_ratings';
  const detail = await requestTmdb(`/${mediaPath}/${contentId}`, { append_to_response: ratingPath }, { timeoutMs });
  const rating = Array.isArray(detail?.[ratingPath]?.results) ? extractAgeRating({ contentType, data: detail[ratingPath] }) : null;
  return {
    source: 'TMDB',
    content: {
      contentId: detail.id,
      contentType,
      originalLanguage: detail.original_language || null,
      productionCountries: detail.production_countries || [],
      ageRating: rating && rating.code !== 'UNKNOWN' ? rating.code : null,
    },
  };
};

const VIDEO_LANGUAGE_PARAMS = { include_video_language: 'ko,en' };

const toWatchProviders = (data, countryCode = 'KR') => {
  const countryProviders = data.results?.[countryCode] || {};
  const providerTypes = ['flatrate', 'rent', 'buy'];

  return providerTypes.flatMap((type) => (countryProviders[type] || []).map((provider) => ({
    providerId: provider.provider_id,
    providerName: provider.provider_name,
    logoUrl: provider.logo_path ? `${TMDB_IMAGE_BASE_URL}${provider.logo_path}` : null,
    type,
  })));
};

const toCast = (item) => ({
  actorName: item.name,
  characterName: item.character || '',
  profileUrl: item.profile_path ? `${TMDB_PROFILE_BASE_URL}${item.profile_path}` : null,
});

// TMDB /recommendations ("people who liked this also liked") with Korean originals first,
// keeping TMDB's order inside each group. Used for detail similarContents and the home
// interested-content tier. /similar was dropped: for Korean titles it mostly returned unrelated
// foreign titles (2026-10-21 check: 2/20 Korean for 사랑의 불시착 vs 18/20 with /recommendations).
const koreanFirst = (items) => [
  ...items.filter((item) => item?.original_language === 'ko'),
  ...items.filter((item) => item?.original_language !== 'ko'),
];

const requireArray = (value, label) => {
  if (!Array.isArray(value)) throw new Error(`Invalid ${label}`);
  return value;
};

const getContentPageDetailFromTmdb = async ({
  contentId,
  contentType,
  castLimit = 12,
  videoLimit = 8,
  similarLimit = 12,
  watchRegion = 'KR',
}) => {
  const mediaPath = mediaPathByContentType[contentType];

  if (!mediaPath) {
    throw new Error('contentType must be MOVIE or DRAMA.');
  }

  const cacheKey = `tmdb-page-detail:v6:${contentType}:${contentId}:${castLimit}:${videoLimit}:${similarLimit}:${watchRegion}`;
  const cached = cache.get(cacheKey);

  if (cached) {
    return {
      ...cached,
      source: 'TMDB_CACHE',
    };
  }

  const ratingPath = contentType === 'MOVIE' ? 'release_dates' : 'content_ratings';
  // One request for the detail and every sub-resource the page needs.
  const detail = await requestTmdb(`/${mediaPath}/${contentId}`, {
    append_to_response: ['credits', 'videos', 'recommendations', ratingPath, 'watch/providers'].join(','),
    ...VIDEO_LANGUAGE_PARAMS,
  }, { timeoutMs: DETAIL_TIMEOUT_MS });

  // A broken optional part becomes null/[] and is logged; the page itself still succeeds.
  let partial = false;
  const optionalPart = (part, read, fallback) => {
    try {
      return read();
    } catch (error) {
      partial = true;
      logPartFailure({ part, contentType, contentId, error });
      return fallback;
    }
  };

  const overview = await resolveOverview({ mediaPath, contentId, contentType, detail });
  if (overview.failed) partial = true;

  const ageRating = optionalPart('age_rating', () => {
    requireArray(detail[ratingPath]?.results, ratingPath);
    return extractAgeRating({ contentType, data: detail[ratingPath] });
  }, null);

  const providerData = optionalPart('watch_providers', () => validateProviderResponse(detail['watch/providers']), null);

  const detailContent = toDetailContent({ mediaPath, detail, overview });
  // Dramas only; movies use content.runtime.
  const runtimeResult = mediaPath === 'tv' && detailContent.seasons.length
    ? await toEpisodes({ tvId: contentId, seasons: detailContent.seasons, contentType })
    : { episodes: [], partial: false };
  if (runtimeResult.partial) partial = true;

  const content = {
    ...detailContent,
    // Same field as before; now the raw value of ageRating (KR first, then US).
    watchGrade: ageRating?.raw ?? null,
    ageRating,
    episodes: runtimeResult.episodes,
  };

  const ottProviders = providerData ? toOttProviders(providerData, { title: content.title }) : [];
  const result = {
    content,
    watchProviders: providerData ? toWatchProviders(providerData, watchRegion) : [],
    ottProviders,
    ottProvidersStatus: providerData ? (ottProviders.length ? 'AVAILABLE' : 'EMPTY') : 'ERROR',
    casts: optionalPart('credits', () => requireArray(detail.credits?.cast, 'credits')
      .slice(0, castLimit).map(toCast), []),
    videos: optionalPart('videos', () => pickTmdbVideos(requireArray(detail.videos?.results, 'videos'), videoLimit), []),
    similarContents: optionalPart('recommendations', () => koreanFirst(requireArray(detail.recommendations?.results, 'recommendations'))
      .slice(0, similarLimit)
      .map((item) => toContent({
        ...item,
        media_type: mediaPath,
      })), []),
    source: 'TMDB',
  };

  cache.set(cacheKey, result, partial ? PARTIAL_CACHE_TTL_MS : CACHE_TTL_MS);

  return result;
};

const getVideosFromTmdb = async ({ contentId, contentType, maxResults = 3 }) => {
  const mediaPath = mediaPathByContentType[contentType];

  if (!mediaPath) {
    throw new Error('contentType must be MOVIE or DRAMA.');
  }

  const cacheKey = `tmdb-videos:v3:${contentType}:${contentId}:${maxResults}`;
  const cached = cache.get(cacheKey);

  if (cached) {
    return {
      videos: cached,
      source: 'TMDB_CACHE',
    };
  }

  const data = await requestTmdb(`/${mediaPath}/${contentId}/videos`, VIDEO_LANGUAGE_PARAMS);
  const videos = pickTmdbVideos(data.results, maxResults);

  cache.set(cacheKey, videos, CACHE_TTL_MS);

  return {
    videos,
    source: 'TMDB',
  };
};

// Home cold-start list: Korean-language titles first, then any language, all with watch_region=KR.
// Pages that fail are skipped; it throws only when every page failed. Callers cache the result.
// TMDB "tv" also holds variety, kids and animation; the drama row leaves out
// Animation (16), Kids (10762), News (10763), Reality (10764) and Talk (10767).
const NON_DRAMA_TV_GENRES = '16,10762,10763,10764,10767';
const KOREAN_POPULAR_PAGES = [
  { with_original_language: 'ko', page: 1 },
  { with_original_language: 'ko', page: 2 },
  { with_original_language: 'ko', page: 3 },
  { page: 1 },
  { page: 2 },
];

const getKoreanPopularFromTmdb = async ({ contentType }) => {
  const mediaPath = mediaPathByContentType[contentType];

  if (!mediaPath) {
    throw new Error('contentType must be MOVIE or DRAMA.');
  }

  const settled = await Promise.allSettled(KOREAN_POPULAR_PAGES.map((pageParams) => requestTmdb(
    `/discover/${mediaPath}`,
    {
      watch_region: 'KR',
      sort_by: 'popularity.desc',
      include_adult: false,
      without_genres: mediaPath === 'tv' ? NON_DRAMA_TV_GENRES : undefined,
      ...pageParams,
    },
    { timeoutMs: DETAIL_TIMEOUT_MS },
  )));

  if (settled.every((result) => result.status === 'rejected')) {
    throw settled[0].reason;
  }

  const seen = new Set();
  return settled
    .flatMap((result) => (result.status === 'fulfilled' && Array.isArray(result.value?.results) ? result.value.results : []))
    .filter((item) => Number.isSafeInteger(item?.id) && item.id > 0 && (item.title || item.name) && !seen.has(item.id) && seen.add(item.id))
    .map((item) => ({
      ...toContent({ ...item, media_type: mediaPath }),
      genreIds: Array.isArray(item.genre_ids) ? item.genre_ids.filter(Number.isSafeInteger) : [],
    }));
};

// Home rows shared by every user (POPULAR, NOW_PLAYING, ON_AIR). Korean-language titles come
// first and the other streams only top up. Movie and TV lists alternate inside each group.
// Streams that fail are skipped; it throws only when every stream failed. Callers cache the result.
const HOME_ROW_DAY_MS = 1000 * 60 * 60 * 24;
const ON_AIR_WINDOW_DAYS = 7;

// Calendar date in Korea (UTC+9, no DST) for air_date filters.
const toKstDate = (time) => new Date(time + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);

const hasNonDramaGenre = (item) => Array.isArray(item?.genre_ids)
  && item.genre_ids.some((id) => NON_DRAMA_TV_GENRES.split(',').includes(String(id)));

const HOME_ROW_STREAMS = {
  POPULAR: () => [
    [
      ['/discover/movie', { with_original_language: 'ko', sort_by: 'popularity.desc', include_adult: false }],
      ['/discover/tv', { with_original_language: 'ko', sort_by: 'popularity.desc', include_adult: false, without_genres: NON_DRAMA_TV_GENRES }],
    ],
    [
      ['/movie/popular', {}],
      ['/tv/popular', {}],
    ],
  ],
  NOW_PLAYING: () => [
    [['/movie/now_playing', { region: 'KR' }]],
  ],
  ON_AIR: (now) => [
    [[
      '/discover/tv',
      {
        with_original_language: 'ko',
        'air_date.gte': toKstDate(now - ON_AIR_WINDOW_DAYS * HOME_ROW_DAY_MS),
        'air_date.lte': toKstDate(now),
        sort_by: 'popularity.desc',
        include_adult: false,
        without_genres: NON_DRAMA_TV_GENRES,
      },
    ]],
    [['/tv/on_the_air', {}]],
  ],
};

const interleave = (lists) => {
  const merged = [];
  for (let index = 0; lists.some((list) => index < list.length); index += 1) {
    for (const list of lists) if (index < list.length) merged.push(list[index]);
  }
  return merged;
};

// List items for the recommendation rows: card fields plus genreIds (animation filter) and
// englishTitle (display title when there is no Korean title). The en-US list is requested only
// when an item has neither a Korean title nor an English original; a failure leaves it null.
const toRecommendationContents = async ({ path, params, items, mediaPath }) => {
  const needsEnglish = items.some((item) => !hasHangul(item.title || item.name) && item.original_language !== 'en');
  let englishById = new Map();
  if (needsEnglish) {
    try {
      const english = await requestTmdb(path, { ...params, language: 'en-US' }, { timeoutMs: DETAIL_TIMEOUT_MS });
      englishById = new Map((Array.isArray(english?.results) ? english.results : []).map((item) => [item.id, item.title || item.name]));
    } catch (error) {
      logWarning('tmdb_english_titles_failed', { status: error?.status ?? null, code: errorCode(error), reason: error?.name || null });
    }
  }
  return items.map((item) => ({
    ...toContent({ ...item, media_type: mediaPath }),
    originalLanguage: item.original_language || null,
    genreIds: Array.isArray(item.genre_ids) ? item.genre_ids.filter(Number.isSafeInteger) : [],
    englishTitle: item.original_language === 'en'
      ? (item.original_title || item.original_name || null)
      : (englishById.get(item.id) || null),
  }));
};

const getHomeRowFromTmdb = async ({ row, now = Date.now() }) => {
  const streams = HOME_ROW_STREAMS[row];
  if (!streams) throw new Error(`Unknown home row: ${row}`);

  const groups = streams(now);
  const requests = groups.flat();
  const settled = await Promise.allSettled(requests.map(([path, params]) => requestTmdb(path, { page: 1, ...params }, { timeoutMs: DETAIL_TIMEOUT_MS })));
  if (settled.every((result) => result.status === 'rejected')) throw settled[0].reason;

  const lists = await Promise.all(settled.map((result, index) => {
    const [path, params] = requests[index];
    const mediaPath = path.includes('movie') ? 'movie' : 'tv';
    const results = result.status === 'fulfilled' && Array.isArray(result.value?.results) ? result.value.results : [];
    const items = results
      .filter((item) => Number.isSafeInteger(item?.id) && item.id > 0 && (item.title || item.name) && !item.adult)
      // /tv/popular and /tv/on_the_air cannot exclude genres in the request.
      .filter((item) => mediaPath === 'movie' || !hasNonDramaGenre(item));
    return toRecommendationContents({ path, params: { page: 1, ...params }, items, mediaPath });
  }));

  const seen = new Set();
  let offset = 0;
  return groups.flatMap((group) => {
    const merged = interleave(lists.slice(offset, offset + group.length));
    offset += group.length;
    return merged;
  }).filter((content) => {
    const key = `${content.contentType}:${content.contentId}`;
    return !seen.has(key) && seen.add(key);
  });
};

// KR subscription (flatrate) providers of one title as TMDB provider IDs, other plans of the same
// OTT folded into the main one (1796 -> 8). [] means TMDB lists none. Throws on failure.
const WATCH_PROVIDER_TIMEOUT_MS = 1000 * 3;

const getWatchProviderIdsFromTmdb = async ({ contentType, tmdbId }) => {
  const mediaPath = mediaPathByContentType[contentType];
  if (!mediaPath) throw new Error('contentType must be MOVIE or DRAMA.');
  const data = validateProviderResponse(await requestTmdb(`/${mediaPath}/${tmdbId}/watch/providers`, {}, { timeoutMs: WATCH_PROVIDER_TIMEOUT_MS }));
  return [...new Set((data.results.KR?.flatrate || []).map((provider) => canonicalProviderId(provider.provider_id)))];
};

// One discover page for the explore tab. The caller builds the filters.
const discoverFromTmdb = async ({ contentType, params }) => {
  const mediaPath = mediaPathByContentType[contentType];
  if (!mediaPath) throw new Error('contentType must be MOVIE or DRAMA.');
  const path = `/discover/${mediaPath}`;
  const query = { page: 1, include_adult: false, sort_by: 'popularity.desc', ...params };
  const data = await requestTmdb(path, query, { timeoutMs: DETAIL_TIMEOUT_MS });
  const items = (Array.isArray(data?.results) ? data.results : [])
    .filter((item) => Number.isSafeInteger(item?.id) && item.id > 0 && (item.title || item.name) && !item.adult);
  return toRecommendationContents({ path, params: query, items, mediaPath });
};

// Recommendations for one title, for the home interested-content tier. Throws on failure;
// the caller caches per title. Each item keeps originalLanguage for Korean-first merging.
const getRecommendationsFromTmdb = async ({ contentType, tmdbId }) => {
  const mediaPath = mediaPathByContentType[contentType];

  if (!mediaPath) {
    throw new Error('contentType must be MOVIE or DRAMA.');
  }

  const path = `/${mediaPath}/${tmdbId}/recommendations`;
  const data = await requestTmdb(path, { page: 1 }, { timeoutMs: DETAIL_TIMEOUT_MS });
  const items = koreanFirst(requireArray(data?.results, 'recommendations'))
    .filter((item) => Number.isSafeInteger(item?.id) && item.id > 0 && (item.title || item.name));
  return toRecommendationContents({ path, params: { page: 1 }, items, mediaPath });
};

// Genre and keyword IDs of one title, for linking a newly saved content to its genres
// (services/contentGenreLinker.js; same TMDB fields as scripts/backfill_tmdb_content_relations.cjs).
const getGenreAndKeywordIdsFromTmdb = async ({ contentType, tmdbId }) => {
  const mediaPath = mediaPathByContentType[contentType];
  if (!mediaPath) throw new Error('contentType must be MOVIE or DRAMA.');
  const detail = await requestTmdb(`/${mediaPath}/${tmdbId}`, { append_to_response: 'keywords' }, { timeoutMs: DETAIL_TIMEOUT_MS });
  return {
    genreIds: idsOf(detail?.genres),
    // Movies: keywords.keywords, TV: keywords.results.
    keywordIds: idsOf(detail?.keywords?.keywords || detail?.keywords?.results),
  };
};

module.exports = {
  NON_DRAMA_TV_GENRES,
  getGenreAndKeywordIdsFromTmdb,
  discoverFromTmdb,
  getHomeRowFromTmdb,
  getWatchProviderIdsFromTmdb,
  getKoreanPopularFromTmdb,
  getRecommendationsFromTmdb,
  getContentDetailsFromTmdb,
  getContentOriginFromTmdb,
  getContentPageDetailFromTmdb,
  getContentsFromTmdb,
  getVideosFromTmdb,
};
