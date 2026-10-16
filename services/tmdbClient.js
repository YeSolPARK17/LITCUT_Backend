const TMDB_BASE_URL = 'https://api.themoviedb.org/3';
const TMDB_IMAGE_BASE_URL = 'https://image.tmdb.org/t/p/w500';
const TMDB_PROFILE_BASE_URL = 'https://image.tmdb.org/t/p/w185';
const cache = require('./memoryCache');
const { toOttProviders, validateProviderResponse } = require('./ottProviders');

const CACHE_TTL_MS = 1000 * 60 * 60 * 12;
const NETWORK_RETRY_COUNT = 2;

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
    throw new Error(`TMDB request failed: ${response.status} ${details}`);
  }

  return response.json();
};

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
    overview: item.overview || '',
    popularity: item.popularity ?? null,
    voteAverage: item.vote_average ?? null,
  };
};

const toSeason = (item) => ({
  seasonId: item.id,
  seasonNumber: item.season_number,
  name: item.name,
  overview: item.overview || '',
  airDate: item.air_date || null,
  episodeCount: item.episode_count ?? 0,
  posterUrl: item.poster_path ? `${TMDB_IMAGE_BASE_URL}${item.poster_path}` : null,
});

const mediaPathByContentType = {
  MOVIE: 'movie',
  DRAMA: 'tv',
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
    contents: filteredResults.slice(0, size).map(toContent),
    page,
    size,
    totalElements: data.total_results ?? filteredResults.length,
    totalPages: data.total_pages ?? 1,
  };
};

const getContentDetailsFromTmdb = async ({ contentId, contentType }) => {
  const mediaPath = mediaPathByContentType[contentType];

  if (!mediaPath) {
    throw new Error('contentType must be MOVIE or DRAMA.');
  }

  const cacheKey = `tmdb-detail:${contentType}:${contentId}`;
  const cached = cache.get(cacheKey);

  if (cached) {
    return {
      content: cached,
      source: 'TMDB_CACHE',
    };
  }

  const data = await requestTmdb(`/${mediaPath}/${contentId}`);
  const content = {
    ...toContent({
      ...data,
      media_type: mediaPath,
    }),
    originalTitle: data.original_title || data.original_name || null,
    originalLanguage: data.original_language || null,
    productionCountries: data.production_countries || [],
    voteCount: data.vote_count ?? null,
    numberOfSeasons: data.number_of_seasons ?? null,
    numberOfEpisodes: data.number_of_episodes ?? null,
    seasons: (data.seasons || []).map(toSeason),
    genres: data.genres || [],
    homepage: data.homepage || null,
    runtime: data.runtime ?? null,
    episodeRunTime: data.episode_run_time || [],
    status: data.status || null,
    tagline: data.tagline || '',
  };

  cache.set(cacheKey, content, CACHE_TTL_MS);

  return {
    content,
    source: 'TMDB',
  };
};

const toVideo = (item) => ({
  videoId: item.key,
  title: item.name,
  site: item.site,
  type: item.type,
  official: Boolean(item.official),
  publishedAt: item.published_at || null,
  thumbnailUrl: item.key ? `https://i.ytimg.com/vi/${item.key}/hqdefault.jpg` : null,
  url: item.key ? `https://www.youtube.com/watch?v=${item.key}` : null,
  embedUrl: item.key ? `https://www.youtube.com/embed/${item.key}` : null,
});

const sortPreferredVideos = (a, b) => {
  const typePriority = {
    Trailer: 0,
    Teaser: 1,
    'Behind the Scenes': 2,
    Featurette: 3,
    Clip: 4,
  };

  const officialDiff = Number(b.official) - Number(a.official);

  if (officialDiff !== 0) {
    return officialDiff;
  }

  const hasOfficialTitle = (video) => /공식|official/i.test(video.title || '');
  const officialTitleDiff = Number(hasOfficialTitle(b)) - Number(hasOfficialTitle(a));

  if (officialTitleDiff !== 0) {
    return officialTitleDiff;
  }

  return (typePriority[a.type] ?? 99) - (typePriority[b.type] ?? 99);
};

const extractWatchGrade = ({ contentType, data }) => {
  if (contentType === 'MOVIE') {
    const countries = data.results || [];
    const country = countries.find((item) => item.iso_3166_1 === 'KR')
      || countries.find((item) => item.iso_3166_1 === 'US');
    const certification = (country?.release_dates || [])
      .map((item) => item.certification)
      .find(Boolean);

    return certification || null;
  }

  const countries = data.results || [];
  const country = countries.find((item) => item.iso_3166_1 === 'KR')
    || countries.find((item) => item.iso_3166_1 === 'US');

  return country?.rating || null;
};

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

  const cacheKey = `tmdb-page-detail:v2:${contentType}:${contentId}:${castLimit}:${videoLimit}:${similarLimit}:${watchRegion}`;
  const cached = cache.get(cacheKey);

  if (cached) {
    return {
      ...cached,
      source: 'TMDB_CACHE',
    };
  }

  const ratingPath = contentType === 'MOVIE' ? 'release_dates' : 'content_ratings';
  const [detail, ratings, providerResult, credits, videosData, similarData] = await Promise.all([
    requestTmdb(`/${mediaPath}/${contentId}`),
    requestTmdb(`/${mediaPath}/${contentId}/${ratingPath}`),
    requestTmdb(`/${mediaPath}/${contentId}/watch/providers`, {}, { timeoutMs: 5000 })
      .then(validateProviderResponse)
      .then((data) => ({ data, failed: false }))
      .catch(() => ({ data: { results: {} }, failed: true })),
    requestTmdb(`/${mediaPath}/${contentId}/credits`),
    requestTmdb(`/${mediaPath}/${contentId}/videos`),
    requestTmdb(`/${mediaPath}/${contentId}/similar`, { page: 1 }),
  ]);

  const content = {
    ...toContent({
      ...detail,
      media_type: mediaPath,
    }),
    originalTitle: detail.original_title || detail.original_name || null,
    originalLanguage: detail.original_language || null,
    productionCountries: detail.production_countries || [],
    voteCount: detail.vote_count ?? null,
    numberOfSeasons: detail.number_of_seasons ?? null,
    numberOfEpisodes: detail.number_of_episodes ?? null,
    seasons: (detail.seasons || []).map(toSeason),
    watchGrade: extractWatchGrade({ contentType, data: ratings }),
    genres: detail.genres || [],
    homepage: detail.homepage || null,
    runtime: detail.runtime ?? null,
    episodeRunTime: detail.episode_run_time || [],
    status: detail.status || null,
    tagline: detail.tagline || '',
  };

  const ottProviders = toOttProviders(providerResult.data, { contentId, contentType });
  const result = {
    content,
    watchProviders: toWatchProviders(providerResult.data, watchRegion),
    ottProviders,
    ottProvidersStatus: providerResult.failed ? 'ERROR' : (ottProviders.length ? 'AVAILABLE' : 'EMPTY'),
    casts: (credits.cast || []).slice(0, castLimit).map(toCast),
    videos: (videosData.results || [])
      .filter((item) => item.site === 'YouTube' && item.key)
      .map(toVideo)
      .sort(sortPreferredVideos)
      .slice(0, videoLimit),
    similarContents: (similarData.results || [])
      .slice(0, similarLimit)
      .map((item) => toContent({
        ...item,
        media_type: mediaPath,
      })),
    source: 'TMDB',
  };

  // Do not cache a transient provider failure as a normal empty result.
  if (!providerResult.failed) cache.set(cacheKey, result, CACHE_TTL_MS);

  return result;
};

const getVideosFromTmdb = async ({ contentId, contentType, maxResults = 3 }) => {
  const mediaPath = mediaPathByContentType[contentType];

  if (!mediaPath) {
    throw new Error('contentType must be MOVIE or DRAMA.');
  }

  const cacheKey = `tmdb-videos:${contentType}:${contentId}:${maxResults}`;
  const cached = cache.get(cacheKey);

  if (cached) {
    return {
      videos: cached,
      source: 'TMDB_CACHE',
    };
  }

  const data = await requestTmdb(`/${mediaPath}/${contentId}/videos`);
  const videos = (data.results || [])
    .filter((item) => item.site === 'YouTube' && item.key)
    .map(toVideo)
    .sort(sortPreferredVideos)
    .slice(0, maxResults);

  cache.set(cacheKey, videos, CACHE_TTL_MS);

  return {
    videos,
    source: 'TMDB',
  };
};

module.exports = {
  getContentDetailsFromTmdb,
  getContentPageDetailFromTmdb,
  getContentsFromTmdb,
  getVideosFromTmdb,
};
