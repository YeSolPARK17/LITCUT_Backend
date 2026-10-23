// Home tier "contents similar to the ones you liked" (onboarding interested contents).
// For each liked title: TMDB /recommendations -> upsert into content -> internal IDs. That per-title
// list does not depend on the user, so it is cached for everyone. Internal IDs are returned because
// the detail API resolves content_id first.
const memoryCache = require('./memoryCache');
const tmdbClient = require('./tmdbClient');
const homeRepository = require('../repositories/homeRepository');
const contentFacts = require('./contentFacts');
const { logWarning } = require('../utils/logger');
const { errorCode } = require('../utils/redact');

const CACHE_TTL_MS = 1000 * 60 * 60 * 24;
// After a failure, skip that title for a while instead of calling TMDB on every home request.
const FAILURE_CACHE_TTL_MS = 1000 * 60 * 5;
// At most this many liked titles per content type feed one section.
const MAX_SOURCES = 5;

const createInterestedSimilarContents = ({
  fetchTmdb = (args) => tmdbClient.getRecommendationsFromTmdb(args),
  repository = homeRepository,
  cache = memoryCache,
  maxSources = MAX_SOURCES,
  facts = contentFacts,
} = {}) => {
  const inFlight = new Map();

  const build = async ({ contentType, tmdbId }) => {
    const items = await fetchTmdb({ contentType, tmdbId });
    await repository.upsertTmdbContents(items);
    const rows = await repository.findContentIdsByTmdbIds({ contentType, tmdbIds: items.map((item) => item.contentId) });
    const idByTmdbId = new Map(rows.map((row) => [String(row.tmdb_id), String(row.content_id)]));
    return items
      .map((item) => {
        const contentId = idByTmdbId.get(String(item.contentId));
        if (contentId) facts.remember(contentId, item);
        return { contentId, korean: item.originalLanguage === 'ko' };
      })
      .filter((item) => item.contentId);
  };

  // One liked title's recommendations. Never throws: a failure is logged and becomes [].
  const forTitle = async ({ contentType, tmdbId }) => {
    const key = `home-interested-similar:v1:${contentType}:${tmdbId}`;
    const cached = cache.get(key);
    if (cached) return cached;
    if (inFlight.has(key)) return inFlight.get(key);

    const pending = build({ contentType, tmdbId })
      .then((items) => {
        cache.set(key, items, items.length ? CACHE_TTL_MS : FAILURE_CACHE_TTL_MS);
        return items;
      })
      .catch((error) => {
        logWarning('home_interested_similar_failed', { contentType, status: error?.status ?? null, code: errorCode(error), reason: error?.name || null });
        cache.set(key, [], FAILURE_CACHE_TTL_MS);
        return [];
      })
      .finally(() => inFlight.delete(key));
    inFlight.set(key, pending);
    return pending;
  };

  // Ranked candidates for one section: Korean titles first, then the rest; inside each group the
  // liked titles take turns so one title does not fill the whole row. The first liked title that
  // brought a candidate is its reason.
  const getCandidates = async ({ contentType, interestedContentIds }) => {
    const order = new Map(interestedContentIds.map((id, index) => [String(id), index]));
    const sources = (await repository.getContentRefsByIds(interestedContentIds))
      .filter((row) => row.content_type === contentType)
      .sort((a, b) => order.get(String(a.content_id)) - order.get(String(b.content_id)))
      .slice(0, maxSources);
    const lists = await Promise.all(sources.map((source) => forTitle({ contentType, tmdbId: source.tmdb_id })));

    const seen = new Set();
    const candidates = [];
    for (const korean of [true, false]) {
      const queues = lists.map((list) => list.filter((item) => item.korean === korean));
      for (let rank = 0; queues.some((queue) => rank < queue.length); rank += 1) {
        queues.forEach((queue, index) => {
          const item = queue[rank];
          if (!item || seen.has(item.contentId)) return;
          seen.add(item.contentId);
          candidates.push({ contentId: item.contentId, sourceTitle: sources[index].title });
        });
      }
    }
    return candidates;
  };

  return { getCandidates };
};

module.exports = { createInterestedSimilarContents, ...createInterestedSimilarContents() };
