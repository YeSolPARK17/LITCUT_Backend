const YOUTUBE_BASE_URL = 'https://www.googleapis.com/youtube/v3';
const cache = require('./memoryCache');
const { toVideoItem, dedupeByVideoId } = require('./videoFormat');

const CACHE_TTL_MS = 1000 * 60 * 60 * 24;
// After a quota error, stop calling YouTube for a while instead of failing every request.
const QUOTA_COOLDOWN_MS = 1000 * 60 * 30;
const QUOTA_COOLDOWN_KEY = 'youtube-quota-exceeded';
const REQUEST_TIMEOUT_MS = 5000;
// One search costs the same quota for 1 or 10 results, so always fetch the maximum and slice.
const SEARCH_RESULT_COUNT = 10;
const QUOTA_REASONS = new Set(['quotaExceeded', 'dailyLimitExceeded', 'rateLimitExceeded', 'userRateLimitExceeded']);

const youtubeError = (code) => Object.assign(new Error(code), { code });

const readErrorReason = async (response) => {
  try {
    const body = await response.json();
    return body?.error?.errors?.[0]?.reason || null;
  } catch {
    return null;
  }
};

const toYoutubeVideo = (item) => toVideoItem({
  videoId: item.id.videoId,
  title: item.snippet?.title,
  publishedAt: item.snippet?.publishedAt,
  thumbnailUrl:
    item.snippet?.thumbnails?.high?.url ||
    item.snippet?.thumbnails?.medium?.url ||
    item.snippet?.thumbnails?.default?.url ||
    null,
  channelTitle: item.snippet?.channelTitle || null,
  source: 'YOUTUBE',
});

// Throws an error whose code is YOUTUBE_NOT_CONFIGURED, YOUTUBE_QUOTA_EXCEEDED or YOUTUBE_ERROR.
const searchVideos = async ({ query, maxResults = 5 }) => {
  const normalizedQuery = query.trim().toLowerCase();
  const cacheKey = `youtube-search:v2:${normalizedQuery}`;
  const cached = cache.get(cacheKey);

  if (cached) {
    return { videos: cached.slice(0, maxResults), cached: true };
  }

  if (!process.env.YOUTUBE_API_KEY) throw youtubeError('YOUTUBE_NOT_CONFIGURED');
  if (cache.get(QUOTA_COOLDOWN_KEY)) throw youtubeError('YOUTUBE_QUOTA_EXCEEDED');

  const url = new URL(`${YOUTUBE_BASE_URL}/search`);
  url.searchParams.set('key', process.env.YOUTUBE_API_KEY);
  url.searchParams.set('part', 'snippet');
  url.searchParams.set('type', 'video');
  url.searchParams.set('videoEmbeddable', 'true');
  url.searchParams.set('regionCode', 'KR');
  url.searchParams.set('relevanceLanguage', 'ko');
  url.searchParams.set('q', query.trim());
  url.searchParams.set('maxResults', SEARCH_RESULT_COUNT);

  let response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch {
    throw youtubeError('YOUTUBE_ERROR');
  }

  if (!response.ok) {
    const reason = await readErrorReason(response);
    if (QUOTA_REASONS.has(reason)) {
      cache.set(QUOTA_COOLDOWN_KEY, true, QUOTA_COOLDOWN_MS);
      throw youtubeError('YOUTUBE_QUOTA_EXCEEDED');
    }
    throw youtubeError('YOUTUBE_ERROR');
  }

  let data;
  try {
    data = await response.json();
  } catch {
    throw youtubeError('YOUTUBE_ERROR');
  }

  const videos = dedupeByVideoId((data.items || [])
    .filter((item) => item.id?.videoId)
    .map(toYoutubeVideo));

  cache.set(cacheKey, videos, CACHE_TTL_MS);

  return { videos: videos.slice(0, maxResults), cached: false };
};

module.exports = {
  searchVideos,
};
