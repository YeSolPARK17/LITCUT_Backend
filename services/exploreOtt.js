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
// TMDB lookups per explore request, shared by all sections, and how many run at once.
const LOOKUP_BUDGET = 40;
const LOOKUP_CONCURRENCY = 4;

const normalizeName = (name) => String(name || '').trim().toLowerCase();

const createExploreOtt = ({
  repository = exploreRepository,
  fetchProviderIds = (args) => tmdbClient.getWatchProviderIdsFromTmdb(args),
  cache = memoryCache,
  concurrency = LOOKUP_CONCURRENCY,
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
      const entry = byOtt.get(ottId) || { name: row.display_name_ko || nameById.get(ottId) || null, tmdbProviderIds: [] };
      entry.tmdbProviderIds.push(Number(row.tmdb_provider_id));
      byOtt.set(ottId, entry);
    }
    for (const [ottId, name] of nameById) if (!byOtt.has(ottId)) byOtt.set(ottId, { name, tmdbProviderIds: [] });
    return { byTmdbProvider, byOtt };
  };

  // The user's onboarding OTTs in onboarding order, with display names and TMDB provider IDs.
  const resolveUserOtts = async (ottIds) => {
    if (!ottIds.length) return { applied: false, ottIds: [], names: [], tmdbProviderIds: [], mapping: null };
    const mapping = await loadMapping();
    const known = ottIds.map(String).filter((id) => mapping.byOtt.has(id));
    return {
      applied: known.length > 0,
      ottIds: known,
      names: known.map((id) => mapping.byOtt.get(id).name).filter(Boolean),
      tmdbProviderIds: known.flatMap((id) => mapping.byOtt.get(id).tmdbProviderIds),
      mapping,
    };
  };

  const createBudget = (size = LOOKUP_BUDGET) => ({ remaining: size });

  // TMDB lookup for one content; returns ottIds or null when it failed. Never throws.
  const lookup = async (card, mapping) => {
    const key = `explore-ott:v1:${card.content_id}`;
    const cached = cache.get(key);
    if (cached) return cached.failed ? null : cached.ottIds;
    try {
      const providerIds = await fetchProviderIds({ contentType: card.content_type, tmdbId: card.tmdb_id });
      const ottIds = [...new Set(providerIds.map((id) => mapping.byTmdbProvider.get(id)).filter(Boolean))];
      cache.set(key, { ottIds }, CACHE_TTL_MS);
      if (ottIds.length) {
        await repository.insertContentOtt(ottIds.map((ottId) => ({ contentId: card.content_id, ottId })))
          .catch((error) => logWarning('explore_ott_write_failed', { code: errorCode(error), reason: error?.name || null }));
      }
      return ottIds;
    } catch (error) {
      logWarning('explore_ott_lookup_failed', { status: error?.status ?? null, code: errorCode(error), reason: error?.name || null });
      cache.set(key, { failed: true }, FAILURE_CACHE_TTL_MS);
      return null;
    }
  };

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
      if (stored.has(id)) decide(id, stored.get(id));
      else if (knownAvailable.has(id)) result.set(id, { status: OTT_STATUS.AVAILABLE, ottNames: [] });
      else pending.push(card);
    }

    const queue = pending.filter((card) => {
      if (!card.tmdb_id || budget.remaining <= 0) {
        result.set(String(card.content_id), { status: OTT_STATUS.UNKNOWN, ottNames: [] });
        return false;
      }
      budget.remaining -= 1;
      return true;
    });
    const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
      while (queue.length) {
        const card = queue.shift();
        const ottIds = await lookup(card, userOtt.mapping);
        if (ottIds === null) result.set(String(card.content_id), { status: OTT_STATUS.UNKNOWN, ottNames: [] });
        else decide(String(card.content_id), ottIds);
      }
    });
    await Promise.all(workers);
    return result;
  };

  return { classify, createBudget, resolveUserOtts };
};

module.exports = { OTT_STATUS, createExploreOtt, ...createExploreOtt() };
