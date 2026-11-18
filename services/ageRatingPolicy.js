// Age rule for the home rows and the explore tab (services/recommendationFilter.js), the same rule
// as the chatbot (services/ageRule.js):
//   EXCLUDE_19 (under 19 or no birth date): 19 works dropped; works without a known rating after
//              the rated ones (kept, not dropped);
//   DEMOTE_19  (adults): 19 works after the rest.
// Ratings (services/ageRating.js codes ALL/12/15/19, KR first then US):
//   1. the chat origins file (CHAT_TMDB_ORIGINS_PATH, scripts/prepare-chat-origins.js);
//   2. else a rating looked up from TMDB earlier (memory cache, 7 days);
//   3. else unknown for this request, and a TMDB lookup is queued in the background (never awaited
//      by a request) so a later request knows it. Only while the origins file is configured: without
//      it (local runs, tests) every rating is unknown and nothing is looked up.
// Any failure (file, DB, TMDB) leaves the rows as unknown; it never fails a row or section.
const memoryCache = require('./memoryCache');
const { createChatOrigins } = require('./chatOrigins');
const { seoulToday, fullAge, ageRuleFor } = require('./ageRule');
const { logWarning } = require('../utils/logger');
const { errorCode } = require('../utils/redact');

const RATINGS = new Set(['ALL', '12', '15', '19']);
const CACHE_TTL_MS = 1000 * 60 * 60 * 24 * 7;
// A failed lookup is not retried for this long.
const FAILURE_TTL_MS = 1000 * 60 * 60;
const LOOKUP_TIMEOUT_MS = 1000 * 10;
const LOOKUP_CONCURRENCY = 2;
// Lookups waiting beyond this are dropped (a later request queues them again).
const MAX_QUEUE = 500;
const cacheKey = (ref) => `age-rating:v1:${ref}`;

const createAgeRatingPolicy = ({
  env = process.env,
  origins = createChatOrigins({ env }),
  cache = memoryCache,
  lookup = async ({ tmdbId, contentType }) => {
    const { getContentOriginFromTmdb } = require('./tmdbClient');
    const result = await getContentOriginFromTmdb({ contentId: tmdbId, contentType, timeoutMs: LOOKUP_TIMEOUT_MS });
    return result?.content?.ageRating ?? null;
  },
  clock = Date.now,
  warn = logWarning,
} = {}) => {
  const queue = [];
  const queued = new Set();
  let running = 0;
  let originsWarned = false;

  const pump = () => {
    while (running < LOOKUP_CONCURRENCY && queue.length) {
      const job = queue.shift();
      running += 1;
      Promise.resolve()
        .then(() => lookup(job))
        .then((rating) => cache.set(cacheKey(job.ref), { rating: RATINGS.has(rating) ? rating : null }, CACHE_TTL_MS))
        .catch((error) => {
          cache.set(cacheKey(job.ref), { failed: true }, FAILURE_TTL_MS);
          warn('age_rating_lookup_failed', { code: errorCode(error), reason: error?.name || null });
        })
        .finally(() => {
          running -= 1;
          queued.delete(job.ref);
          pump();
        });
    }
  };
  const enqueue = (job) => {
    if (queued.has(job.ref) || queue.length >= MAX_QUEUE) return;
    queued.add(job.ref);
    queue.push(job);
    pump();
  };

  const originMap = async () => {
    try {
      return await origins.get();
    } catch (error) {
      if (!originsWarned) {
        originsWarned = true;
        warn('age_rating_origins_unavailable', { code: errorCode(error), reason: error?.name || null });
      }
      return new Map();
    }
  };

  // repository: getUserBirthDate(userId) (missing or failing -> no birth date -> EXCLUDE_19).
  const ruleFor = async ({ repository, userId }) => {
    let birthDate = null;
    if (userId !== undefined && userId !== null && typeof repository?.getUserBirthDate === 'function') {
      try {
        birthDate = await repository.getUserBirthDate(userId);
      } catch (error) {
        warn('age_rule_birth_date_failed', { code: errorCode(error), reason: error?.name || null });
      }
    }
    return ageRuleFor(fullAge(birthDate, seoulToday(clock())), false);
  };

  // Rating per content_id: 'ALL' | '12' | '15' | '19' | null (unknown). Rows carry content_type and
  // tmdb_id when the query selects them; the others are read with repository.getContentRefsByIds.
  const ratingsOf = async (rows, repository) => {
    const refs = new Map();
    const missing = [];
    for (const row of rows) {
      const id = String(row.content_id);
      if (row.content_type && row.tmdb_id) refs.set(id, { contentType: row.content_type, tmdbId: String(row.tmdb_id) });
      else missing.push(id);
    }
    if (missing.length && typeof repository?.getContentRefsByIds === 'function') {
      try {
        for (const ref of await repository.getContentRefsByIds([...new Set(missing)])) {
          if (ref?.content_type && ref?.tmdb_id) refs.set(String(ref.content_id), { contentType: ref.content_type, tmdbId: String(ref.tmdb_id) });
        }
      } catch (error) {
        warn('age_rating_refs_failed', { code: errorCode(error), reason: error?.name || null });
      }
    }
    const file = await originMap();
    const ratings = new Map();
    for (const [id, { contentType, tmdbId }] of refs) {
      const ref = `${contentType}:${tmdbId}`;
      const fromFile = file.get(ref);
      if (fromFile && RATINGS.has(fromFile.ageRating)) {
        ratings.set(id, fromFile.ageRating);
        continue;
      }
      const cached = cache.get(cacheKey(ref));
      if (cached && 'rating' in cached) {
        ratings.set(id, cached.rating);
        continue;
      }
      // Not in the file, or in it without a rating: look it up once (a failure waits FAILURE_TTL_MS).
      if (!cached && env.CHAT_TMDB_ORIGINS_PATH && ['MOVIE', 'DRAMA'].includes(contentType)) enqueue({ ref, contentType, tmdbId });
    }
    return ratings;
  };

  // Rows in rank order -> rows after the rule (stable inside each group).
  const order = async (rows, rule, repository) => {
    if (!rows.length || (rule !== 'EXCLUDE_19' && rule !== 'DEMOTE_19')) return rows;
    const ratings = await ratingsOf(rows, repository);
    const ratingOf = (row) => ratings.get(String(row.content_id)) ?? null;
    if (rule === 'DEMOTE_19') {
      return [...rows.filter((row) => ratingOf(row) !== '19'), ...rows.filter((row) => ratingOf(row) === '19')];
    }
    const allowed = rows.filter((row) => ratingOf(row) !== '19');
    return [...allowed.filter((row) => ratingOf(row) !== null), ...allowed.filter((row) => ratingOf(row) === null)];
  };

  // Waits for the queued lookups (tests and scripts only).
  const idle = async () => {
    while (running || queue.length) await new Promise((resolve) => setTimeout(resolve, 5));
  };

  return { ruleFor, order, ratingsOf, idle };
};

module.exports = { createAgeRatingPolicy, ...createAgeRatingPolicy() };
