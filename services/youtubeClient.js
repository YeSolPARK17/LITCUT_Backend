const YOUTUBE_BASE_URL = 'https://www.googleapis.com/youtube/v3';
const cache = require('./memoryCache');

const CACHE_TTL_MS = 1000 * 60 * 60 * 24;

const getApiKey = () => {
  if (!process.env.YOUTUBE_API_KEY) {
    throw new Error('YOUTUBE_API_KEY is not configured.');
  }

  return process.env.YOUTUBE_API_KEY;
};

const searchVideos = async ({ query, maxResults = 5 }) => {
  const normalizedQuery = query.trim().toLowerCase();
  const cacheKey = `youtube-search:${normalizedQuery}:${maxResults}`;
  const cached = cache.get(cacheKey);

  if (cached) {
    return {
      videos: cached,
      source: 'YOUTUBE_CACHE',
    };
  }

  const url = new URL(`${YOUTUBE_BASE_URL}/search`);
  url.searchParams.set('key', getApiKey());
  url.searchParams.set('part', 'snippet');
  url.searchParams.set('type', 'video');
  url.searchParams.set('q', query);
  url.searchParams.set('maxResults', maxResults);

  const response = await fetch(url);

  if (!response.ok) {
    const details = await response.text();
    throw new Error(`YouTube request failed: ${response.status} ${details}`);
  }

  const data = await response.json();

  const videos = (data.items || []).map((item) => ({
    videoId: item.id.videoId,
    title: item.snippet.title,
    channelTitle: item.snippet.channelTitle,
    publishedAt: item.snippet.publishedAt,
    thumbnailUrl:
      item.snippet.thumbnails?.high?.url ||
      item.snippet.thumbnails?.medium?.url ||
      item.snippet.thumbnails?.default?.url ||
      null,
    url: `https://www.youtube.com/watch?v=${item.id.videoId}`,
    embedUrl: `https://www.youtube.com/embed/${item.id.videoId}`,
  }));

  cache.set(cacheKey, videos, CACHE_TTL_MS);

  return {
    videos,
    source: 'YOUTUBE_SEARCH',
  };
};

module.exports = {
  searchVideos,
};
