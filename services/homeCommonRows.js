// Home rows shared by every user: POPULAR, NOW_PLAYING, ON_AIR. Each row is built once and cached:
// TMDB list -> upsert into content -> internal IDs -> card rows. Internal IDs (not TMDB IDs) are
// returned because the detail API resolves content_id first.
const memoryCache = require('./memoryCache');
const tmdbClient = require('./tmdbClient');
const homeRepository = require('../repositories/homeRepository');
const recommendationCopy = require('./recommendationCopy');
const contentFacts = require('./contentFacts');
const { logWarning } = require('../utils/logger');
const { errorCode } = require('../utils/redact');

const COMMON_ROWS = Object.freeze(['POPULAR', 'NOW_PLAYING', 'ON_AIR']);
const CACHE_TTL_MS = 1000 * 60 * 60 * 6;
// After a failure, serve an empty row for a while instead of calling TMDB on every home request.
const FAILURE_CACHE_TTL_MS = 1000 * 60 * 5;

const createHomeCommonRows = ({
  fetchTmdb = (args) => tmdbClient.getHomeRowFromTmdb(args),
  repository = homeRepository,
  cache = memoryCache,
  limit = recommendationCopy.candidateLimit,
  facts = contentFacts,
} = {}) => {
  const inFlight = new Map();

  const build = async (row) => {
    const contents = (await fetchTmdb({ row })).slice(0, limit);
    await repository.upsertTmdbContents(contents);
    const idByKey = new Map();
    for (const contentType of ['MOVIE', 'DRAMA']) {
      const tmdbIds = contents.filter((content) => content.contentType === contentType).map((content) => content.contentId);
      for (const found of await repository.findContentIdsByTmdbIds({ contentType, tmdbIds })) {
        idByKey.set(`${contentType}:${found.tmdb_id}`, String(found.content_id));
      }
    }
    // Keep the TMDB order.
    const ids = contents.map((content) => {
      const id = idByKey.get(`${content.contentType}:${content.contentId}`);
      if (id) facts.remember(id, content);
      return id;
    }).filter(Boolean);
    return repository.getCardsByIds(ids);
  };

  // Card rows for one common row. Throws when TMDB or the DB failed (the failure is cached briefly
  // as an error so the caller can report the row as ERROR without retrying on every request).
  const getRow = async (row) => {
    if (!COMMON_ROWS.includes(row)) throw new Error(`Unknown common home row: ${row}`);
    const key = `home-common-row:v1:${row}`;
    const cached = cache.get(key);
    if (cached) {
      if (cached.failed) throw Object.assign(new Error('Home row recently failed'), { code: 'HOME_ROW_RECENTLY_FAILED' });
      return cached.rows;
    }
    if (inFlight.has(key)) return inFlight.get(key);

    const pending = build(row)
      .then((rows) => {
        cache.set(key, { rows }, rows.length ? CACHE_TTL_MS : FAILURE_CACHE_TTL_MS);
        return rows;
      })
      .catch((error) => {
        logWarning('home_common_row_failed', { row, status: error?.status ?? null, code: errorCode(error), reason: error?.name || null });
        cache.set(key, { failed: true }, FAILURE_CACHE_TTL_MS);
        throw error;
      })
      .finally(() => inFlight.delete(key));
    inFlight.set(key, pending);
    return pending;
  };

  return { getRow };
};

module.exports = { COMMON_ROWS, createHomeCommonRows, ...createHomeCommonRows() };
