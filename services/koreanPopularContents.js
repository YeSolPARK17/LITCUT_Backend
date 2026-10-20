// Korean popular contents for the home cold start. The list does not depend on the user, so it is
// built once per content type and cached: TMDB discover -> upsert into content -> internal IDs.
// Internal IDs (not TMDB IDs) are returned because the detail API resolves content_id first.
const memoryCache = require('./memoryCache');
const tmdbClient = require('./tmdbClient');
const homeRepository = require('../repositories/homeRepository');
const { logWarning } = require('../utils/logger');
const { errorCode } = require('../utils/redact');

const CACHE_TTL_MS = 1000 * 60 * 60 * 24;
// After a failure, serve an empty list for a while instead of calling TMDB on every home request.
const FAILURE_CACHE_TTL_MS = 1000 * 60 * 5;

const createKoreanPopularContents = ({
  fetchTmdb = (args) => tmdbClient.getKoreanPopularFromTmdb(args),
  repository = homeRepository,
  cache = memoryCache,
} = {}) => {
  const inFlight = new Map();

  const build = async (contentType) => {
    const contents = await fetchTmdb({ contentType });
    await repository.upsertTmdbContents(contents);
    const rows = await repository.findContentIdsByTmdbIds({ contentType, tmdbIds: contents.map((content) => content.contentId) });
    const idByTmdbId = new Map(rows.map((row) => [String(row.tmdb_id), String(row.content_id)]));
    // Keep the TMDB popularity order.
    return contents.map((content) => idByTmdbId.get(String(content.contentId))).filter(Boolean);
  };

  // Never throws: a failure is logged and becomes an empty list.
  const getContentIds = async (contentType) => {
    const key = `home-kr-popular:v1:${contentType}`;
    const cached = cache.get(key);
    if (cached) return cached;
    if (inFlight.has(key)) return inFlight.get(key);

    const pending = build(contentType)
      .then((ids) => {
        cache.set(key, ids, ids.length ? CACHE_TTL_MS : FAILURE_CACHE_TTL_MS);
        return ids;
      })
      .catch((error) => {
        logWarning('home_kr_popular_failed', { contentType, status: error?.status ?? null, code: errorCode(error), reason: error?.name || null });
        cache.set(key, [], FAILURE_CACHE_TTL_MS);
        return [];
      })
      .finally(() => inFlight.delete(key));
    inFlight.set(key, pending);
    return pending;
  };

  return { getContentIds };
};

module.exports = { createKoreanPopularContents, ...createKoreanPopularContents() };
