// Onboarding "titles you like" list without a search query: Korean popular titles from TMDB
// (watch_region=KR, Korean originals first), genres mixed so one genre does not fill the list,
// movies and dramas alternating. Shared by every user and cached 24 hours:
// TMDB -> upsert into content -> internal IDs (the onboarding save validates internal IDs).
const memoryCache = require('./memoryCache');
const tmdbClient = require('./tmdbClient');
const homeRepository = require('../repositories/homeRepository');
const { logWarning } = require('../utils/logger');
const { errorCode } = require('../utils/redact');

const CACHE_KEY = 'onboarding-popular:v1';
const CACHE_TTL_MS = 1000 * 60 * 60 * 24;
const FAILURE_CACHE_TTL_MS = 1000 * 60 * 5;
// Titles taken per content type, from the top of the popularity list ("상위권").
const PER_TYPE = 30;
const POOL_PER_TYPE = 60;

// Round robin over primary-genre buckets (first TMDB genre; none = its own bucket), each bucket in
// popularity order, buckets in order of their first title.
const mixGenres = (items, limit) => {
  const buckets = new Map();
  for (const item of items) {
    const genre = String(item.genreIds?.[0] ?? 'none');
    if (!buckets.has(genre)) buckets.set(genre, []);
    buckets.get(genre).push(item);
  }
  const queues = [...buckets.values()];
  const picked = [];
  for (let round = 0; picked.length < limit && queues.some((queue) => round < queue.length); round += 1) {
    for (const queue of queues) {
      if (round < queue.length && picked.length < limit) picked.push(queue[round]);
    }
  }
  return picked;
};

const interleave = (lists) => {
  const merged = [];
  for (let index = 0; lists.some((list) => index < list.length); index += 1) {
    for (const list of lists) if (index < list.length) merged.push(list[index]);
  }
  return merged;
};

const createOnboardingPopularContents = ({
  fetchTmdb = (args) => tmdbClient.getKoreanPopularFromTmdb(args),
  repository = homeRepository,
  cache = memoryCache,
  perType = PER_TYPE,
  poolPerType = POOL_PER_TYPE,
} = {}) => {
  let inFlight = null;

  const build = async () => {
    const settled = await Promise.allSettled(['MOVIE', 'DRAMA'].map((contentType) => fetchTmdb({ contentType })));
    if (settled.every((result) => result.status === 'rejected')) throw settled[0].reason;

    const lists = [];
    for (const [index, contentType] of ['MOVIE', 'DRAMA'].entries()) {
      const contents = settled[index].status === 'fulfilled' ? settled[index].value : [];
      const picked = mixGenres(contents.slice(0, poolPerType), perType);
      await repository.upsertTmdbContents(picked);
      const found = await repository.findContentIdsByTmdbIds({ contentType, tmdbIds: picked.map((content) => content.contentId) });
      const idByTmdbId = new Map(found.map((row) => [String(row.tmdb_id), String(row.content_id)]));
      lists.push(picked
        .map((content) => ({ contentId: idByTmdbId.get(String(content.contentId)), contentType }))
        .filter((item) => item.contentId));
    }
    return interleave(lists);
  };

  // [{ contentId, contentType }] in display order; [] when TMDB is unavailable. Never throws.
  const getCandidates = async () => {
    const cached = cache.get(CACHE_KEY);
    if (cached) return cached;
    if (inFlight) return inFlight;
    inFlight = build()
      .then((items) => {
        cache.set(CACHE_KEY, items, items.length ? CACHE_TTL_MS : FAILURE_CACHE_TTL_MS);
        return items;
      })
      .catch((error) => {
        logWarning('onboarding_popular_failed', { status: error?.status ?? null, code: errorCode(error), reason: error?.name || null });
        cache.set(CACHE_KEY, [], FAILURE_CACHE_TTL_MS);
        return [];
      })
      .finally(() => { inFlight = null; });
    return inFlight;
  };

  return { getCandidates };
};

module.exports = { createOnboardingPopularContents, mixGenres, ...createOnboardingPopularContents() };
