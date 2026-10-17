const YOUTUBE_FAILURE_SOURCES = new Set(['YOUTUBE_NOT_CONFIGURED', 'YOUTUBE_QUOTA_EXCEEDED', 'YOUTUBE_ERROR']);

const buildFallbackQuery = (title) => (title ? `${String(title).trim()} 공식 예고편` : null);

/**
 * TMDB videos first. When there are none, search YouTube for `query` or "<title> 공식 예고편".
 * Never throws for YouTube problems: returns an empty list and says why in `source`.
 * source: TMDB | YOUTUBE | NONE | YOUTUBE_NOT_CONFIGURED | YOUTUBE_QUOTA_EXCEEDED | YOUTUBE_ERROR
 * searchVideos is youtubeClient.searchVideos, passed in by the caller.
 */
const withYoutubeFallback = async ({ tmdbVideos = [], title = null, query = null, maxResults, searchVideos }) => {
  if (tmdbVideos.length > 0) {
    return { videos: tmdbVideos.slice(0, maxResults), source: 'TMDB' };
  }

  const searchQuery = (query && query.trim()) || buildFallbackQuery(title);
  if (!searchQuery) {
    return { videos: [], source: 'NONE' };
  }

  try {
    const { videos } = await searchVideos({ query: searchQuery, maxResults });
    return { videos, source: 'YOUTUBE' };
  } catch (error) {
    return { videos: [], source: YOUTUBE_FAILURE_SOURCES.has(error.code) ? error.code : 'YOUTUBE_ERROR' };
  }
};

module.exports = {
  buildFallbackQuery,
  withYoutubeFallback,
};
