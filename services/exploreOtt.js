// OTT filter of the explore tab. A content's KR subscription OTTs come from content_ott; contents
// without rows are looked up on TMDB watch/providers at request time (bounded per request) and
// the result is written back to content_ott, so later requests read it from the DB.
const memoryCache = require('./memoryCache');
const tmdbClient = require('./tmdbClient');
const exploreRepository = require('../repositories/exploreRepository');
const { logWarning } = require('../utils/logger');
const { errorCode } = require('../utils/redact');

const OTT_STATUS = Object.freeze({
  AVAILABLE: 'AVAILABLE',
  NOT_ON_USER_OTT: 'NOT_ON_USER_OTT',
  UNKNOWN: 'UNKNOWN',
});

// Same rows as scripts/migrations/proposed_apply_onboarding_tmdb_ott_mappings.sql. Used only while
// tmdb_ott_provider_mapping does not exist; ott_provider.ott_name is matched case-insensitively.
const FALLBACK_TMDB_OTT = Object.freeze([
  { tmdbProviderId: 8, ottName: 'Netflix', displayNameKo: '넷플릭스' },
  { tmdbProviderId: 1883, ottName: 'TVING', displayNameKo: '티빙' },
  { tmdbProviderId: 1881, ottName: 'Coupang Play', displayNameKo: '쿠팡플레이' },
  { tmdbProviderId: 337, ottName: 'Disney+', displayNameKo: '디즈니+' },
  { tmdbProviderId: 97, ottName: 'WATCHA', displayNameKo: '왓챠' },
  { tmdbProviderId: 356, ottName: 'Wavve', displayNameKo: '웨이브' },
  { tmdbProviderId: 350, ottName: 'Apple TV+', displayNameKo: 'Apple TV' },
  { tmdbProviderId: 119, ottName: 'Amazon Prime Video', displayNameKo: '아마존 프라임' },
]);

const CACHE_TTL_MS = 1000 * 60 * 60 * 12;
const FAILURE_CACHE_TTL_MS = 1000 * 60 * 5;
// TMDB lookups inside one explore request, shared by all sections, and how many run at once.
// Contents over the budget are UNKNOWN in that response and looked up in the background.
const LOOKUP_BUDGET = 10;
const LOOKUP_CONCURRENCY = 4;
const BACKGROUND_CONCURRENCY = 2;
const MAX_BACKGROUND_QUEUE = 500;
// Background lookups wait on TMDB 429 (Retry-After, else the default) and retry.
const RATE_LIMIT_RETRIES = 2;
const DEFAULT_RETRY_AFTER_MS = 1000 * 2;
const MAX_RETRY_AFTER_MS = 1000 * 10;

const defaultSleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref?.(); });

const normalizeName = (name) => String(name || '').trim().toLowerCase();

const createExploreOtt = ({
  repository = exploreRepository,
  fetchProviderIds = (args) => tmdbClient.getWatchProviderIdsFromTmdb(args),
  cache = memoryCache,
  concurrency = LOOKUP_CONCURRENCY,
  backgroundConcurrency = BACKGROUND_CONCURRENCY,
  sleep = defaultSleep,
} = {}) => {
  // { byTmdbProvider: Map(tmdbProviderId -> ottId), byOtt: Map(ottId -> { name, tmdbProviderIds }) }
  const loadMapping = async () => {
    const providers = await repository.getOttProviders();
    const nameById = new Map(providers.map((row) => [String(row.ott_id), row.ott_name]));
    let rows = await repository.getTmdbOttMapping();
    if (!rows) {
      const idByName = new Map(providers.map((row) => [normalizeName(row.ott_name), String(row.ott_id)]));
      rows = FALLBACK_TMDB_OTT
        .filter((entry) => idByName.has(normalizeName(entry.ottName)))
        .map((entry) => ({ tmdb_provider_id: entry.tmdbProviderId, ott_id: idByName.get(normalizeName(entry.ottName)), display_name_ko: entry.displayNameKo }));
    }
    const byTmdbProvider = new Map();
    const byOtt = new Map();
    for (const row of rows) {
      const ottId = String(row.ott_id);
      byTmdbProvider.set(Number(row.tmdb_provider_id), ottId);
      // Korean name: the mapping's display_name_ko, else the known Korean name of that TMDB provider.
      const koreanName = row.display_name_ko
        || FALLBACK_TMDB_OTT.find((known) => known.tmdbProviderId === Number(row.tmdb_provider_id))?.displayNameKo;
      const entry = byOtt.get(ottId) || { name: koreanName || nameById.get(ottId) || null, tmdbProviderIds: [] };
      entry.tmdbProviderIds.push(Number(row.tmdb_provider_id));
      byOtt.set(ottId, entry);
    }
    for (const [ottId, name] of nameById) if (!byOtt.has(ottId)) byOtt.set(ottId, { name, tmdbProviderIds: [] });
    return { byTmdbProvider, byOtt };
  };

  // The user's onboarding OTTs in onboarding order, with display names and TMDB provider IDs.
  // OTTs without a TMDB provider (e.g. Laftel, not in TMDB's KR list) cannot be checked, so they
  // are left out of the filter; with none left the tab is served unfiltered.
  const resolveUserOtts = async (ottIds) => {
    if (!ottIds.length) return { applied: false, ottIds: [], names: [], tmdbProviderIds: [], mapping: null };
    const mapping = await loadMapping();
    const known = ottIds.map(String).filter((id) => mapping.byOtt.get(id)?.tmdbProviderIds.length);
    return {
      applied: known.length > 0,
      ottIds: known,
      names: known.map((id) => mapping.byOtt.get(id).name).filter(Boolean),
      tmdbProviderIds: known.flatMap((id) => mapping.byOtt.get(id).tmdbProviderIds),
      mapping,
    };
  };

  const createBudget = (size = LOOKUP_BUDGET) => ({ remaining: size });

  const cacheKey = (contentId) => `explore-ott:v1:${contentId}`;
  // One TMDB lookup per content at a time, shared by requests and the background queue.
  const inFlight = new Map();

  const fetchOnce = async (card, mapping, { waitOnRateLimit }) => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        const providerIds = await fetchProviderIds({ contentType: card.content_type, tmdbId: card.tmdb_id });
        return [...new Set(providerIds.map((id) => mapping.byTmdbProvider.get(id)).filter(Boolean))];
      } catch (error) {
        if (error?.status !== 429 || !waitOnRateLimit || attempt >= RATE_LIMIT_RETRIES) throw error;
        await sleep(Math.min(error.retryAfterMs ?? DEFAULT_RETRY_AFTER_MS, MAX_RETRY_AFTER_MS));
      }
    }
  };

  // TMDB lookup for one content; returns ottIds, or null when it failed. Never throws.
  // A 429 inside a request is not cached as a failure, so the background lookup can retry it.
  const lookup = (card, mapping, { waitOnRateLimit = false } = {}) => {
    const id = String(card.content_id);
    if (inFlight.has(id)) return inFlight.get(id);
    const pending = fetchOnce(card, mapping, { waitOnRateLimit })
      .then(async (ottIds) => {
        cache.set(cacheKey(id), { ottIds }, CACHE_TTL_MS);
        if (ottIds.length) {
          await repository.insertContentOtt(ottIds.map((ottId) => ({ contentId: card.content_id, ottId })))
            .catch((error) => logWarning('explore_ott_write_failed', { code: errorCode(error), reason: error?.name || null }));
        }
        return ottIds;
      })
      .catch((error) => {
        logWarning('explore_ott_lookup_failed', { status: error?.status ?? null, code: errorCode(error), reason: error?.name || null });
        if (error?.status === 429 && !waitOnRateLimit) return { rateLimited: true };
        cache.set(cacheKey(id), { failed: true }, FAILURE_CACHE_TTL_MS);
        return null;
      })
      .finally(() => inFlight.delete(id));
    inFlight.set(id, pending);
    return pending.then((value) => (value?.rateLimited ? null : value));
  };

  // Background queue: lookups that did not fit a request's budget. Bounded; duplicates skipped.
  const backgroundQueue = [];
  const queued = new Set();
  let running = 0;
  let idleWaiters = [];

  const runBackground = async () => {
    running += 1;
    try {
      while (backgroundQueue.length) {
        const { card, mapping } = backgroundQueue.shift();
        await lookup(card, mapping, { waitOnRateLimit: true });
        queued.delete(String(card.content_id));
      }
    } finally {
      running -= 1;
      if (!running) {
        idleWaiters.forEach((resolve) => resolve());
        idleWaiters = [];
      }
    }
  };

  const enqueueBackground = (card, mapping) => {
    const id = String(card.content_id);
    if (!card.tmdb_id || queued.has(id) || inFlight.has(id) || cache.get(cacheKey(id))
      || backgroundQueue.length >= MAX_BACKGROUND_QUEUE) return;
    queued.add(id);
    backgroundQueue.push({ card, mapping });
    // Started after the current request finishes its own work.
    setImmediate(() => {
      if (backgroundQueue.length && running < backgroundConcurrency) runBackground();
    });
  };

  // Resolves when the background queue is empty (tests and graceful shutdown).
  const drainBackground = () => new Promise((resolve) => {
    setImmediate(() => {
      if (!running && !backgroundQueue.length) resolve();
      else idleWaiters.push(resolve);
    });
  });

  // Map(contentId -> { status, ottNames }) for card rows (need content_id, content_type, tmdb_id).
  // knownAvailable: IDs already confirmed on the user's OTTs (e.g. from a provider-filtered discover).
  const classify = async (cards, userOtt, { budget, knownAvailable = new Set() } = {}) => {
    const result = new Map();
    const userOttIds = new Set(userOtt.ottIds);
    const namesOf = (ottIds) => ottIds.filter((id) => userOttIds.has(id)).map((id) => userOtt.mapping.byOtt.get(id)?.name).filter(Boolean);
    const decide = (contentId, ottIds) => {
      const mine = namesOf(ottIds);
      result.set(contentId, mine.length
        ? { status: OTT_STATUS.AVAILABLE, ottNames: mine }
        : { status: OTT_STATUS.NOT_ON_USER_OTT, ottNames: [] });
    };

    const ids = cards.map((card) => String(card.content_id));
    const stored = new Map();
    for (const row of await repository.getContentOttRows(ids)) {
      const id = String(row.content_id);
      stored.set(id, [...(stored.get(id) || []), String(row.ott_id)]);
    }

    const pending = [];
    for (const card of cards) {
      const id = String(card.content_id);
      const cached = cache.get(cacheKey(id));
      if (stored.has(id)) decide(id, stored.get(id));
      // Confirmed by a discover filtered on all the user's OTTs: which one is known only when there is one.
      else if (knownAvailable.has(id)) result.set(id, { status: OTT_STATUS.AVAILABLE, ottNames: userOtt.names.length === 1 ? [...userOtt.names] : [] });
      else if (cached?.ottIds) decide(id, cached.ottIds);
      else if (cached?.failed) result.set(id, { status: OTT_STATUS.UNKNOWN, ottNames: [] });
      else pending.push(card);
    }

    const queue = pending.filter((card) => {
      if (!card.tmdb_id || budget.remaining <= 0) {
        result.set(String(card.content_id), { status: OTT_STATUS.UNKNOWN, ottNames: [] });
        enqueueBackground(card, userOtt.mapping);
        return false;
      }
      budget.remaining -= 1;
      return true;
    });
    const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
      while (queue.length) {
        const card = queue.shift();
        const ottIds = await lookup(card, userOtt.mapping);
        if (ottIds !== null) decide(String(card.content_id), ottIds);
        else {
          result.set(String(card.content_id), { status: OTT_STATUS.UNKNOWN, ottNames: [] });
          // Rate-limited lookups were not cached as failures; retry them in the background.
          enqueueBackground(card, userOtt.mapping);
        }
      }
    });
    await Promise.all(workers);
    return result;
  };

  return { classify, createBudget, drainBackground, resolveUserOtts };
};

module.exports = { OTT_STATUS, createExploreOtt, ...createExploreOtt() };
