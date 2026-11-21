// Call point for the record-based explore sections (RECORD_PEOPLE, RECORD_STORY, RECORD_GENRE).
// Contract: docs/RECOMMENDATION_CONTRACT.md section 2. The explore tab imports only this module,
// and the checks here apply to every provider.
//
// Provider: SIMILARITY_PROVIDER=stub|tfidf (default stub).
//   stub  -> always [] (the sections are EMPTY). Production stays on stub until the TF-IDF
//            metadata/neighbor tables and the model artifacts exist there.
//   tfidf -> Codex's services/tasteScores.js. app.js awaits initializeSimilarityProvider() before
//            listening: initializeProvider(), then getProviderStatus().ready decides (a missing
//            model initializes fine but is not ready). Until it is ready, and for good when it
//            failed or is not ready (checked once, no retry: restart to recover), the stub
//            answers. With stub the module is never loaded.
const { logWarning } = require('../utils/logger');
const { errorCode } = require('../utils/redact');

const stubProvider = {
  async getSimilarByGroup() {
    return [];
  },
};

const PROVIDERS = Object.freeze({
  stub: () => stubProvider,
  tfidf: () => require('./tasteScores'),
});

const GROUPS = Object.freeze(['PEOPLE', 'STORY', 'GENRE']);
const CONTENT_TYPES = Object.freeze(['MOVIE', 'DRAMA']);
// The TF-IDF provider rejects more than 50 before touching the DB or the model.
// 100 since 2026-11-21 (RECORD_STORY asks up to EXPLORE_STORY_SIMILAR_LIMIT, default 100).
const MAX_LIMIT = 100;

// Positive safe integer from a number or a decimal string; null otherwise (e.g. beyond 2^53).
const toId = (value) => {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? value : null;
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
};

const validateArgs = ({ userId, contentType, group, limit, excludeContentIds, excludeAnchorContentIds }) => {
  if (toId(userId) === null) throw new TypeError('getSimilarByGroup: userId must be a positive integer ID');
  if (!CONTENT_TYPES.includes(contentType)) throw new TypeError('getSimilarByGroup: contentType must be MOVIE or DRAMA');
  if (!GROUPS.includes(group)) throw new TypeError('getSimilarByGroup: group must be PEOPLE, STORY or GENRE');
  if (!Number.isSafeInteger(limit)) throw new TypeError('getSimilarByGroup: limit must be an integer');
  for (const [name, ids] of [['excludeContentIds', excludeContentIds], ['excludeAnchorContentIds', excludeAnchorContentIds]]) {
    if (!Array.isArray(ids) || !ids.every((id) => toId(id) !== null)) throw new TypeError(`getSimilarByGroup: ${name} must be an array of IDs`);
  }
};

// Rows that break the contract are dropped (and counted in a warning, without values).
// IDs come back as numbers; exclusion and de-duplication compare numbers.
const normalizeResult = (result, { group, contentType, limit, excludeContentIds, excludeAnchorContentIds }, warn) => {
  if (!Array.isArray(result)) throw new TypeError('getSimilarByGroup: the implementation must return an array');
  const excluded = new Set(excludeContentIds.map(toId));
  const excludedAnchors = new Set(excludeAnchorContentIds.map(toId));
  const seen = new Set();
  let invalidIds = 0;
  let invalidRows = 0;

  const rows = result.flatMap((row) => {
    const contentId = toId(row?.contentId);
    const anchorContentId = toId(row?.anchorContentId);
    if (row && (contentId === null || anchorContentId === null)) {
      invalidIds += 1;
      return [];
    }
    const valid = row && typeof row.score === 'number' && Number.isFinite(row.score) && row.score >= 0 && row.score <= 1
      && typeof row.anchorTitle === 'string' && row.anchorTitle.trim()
      && contentId !== anchorContentId;
    if (!valid) {
      invalidRows += 1;
      return [];
    }
    if (excluded.has(contentId) || excludedAnchors.has(anchorContentId) || seen.has(contentId)) return [];
    seen.add(contentId);
    return [{
      contentId,
      score: row.score,
      anchorContentId,
      anchorTitle: row.anchorTitle.trim(),
      reasonDetail: row.reasonDetail && typeof row.reasonDetail === 'object' ? row.reasonDetail : null,
    }];
  });

  if (invalidIds || invalidRows) warn('similar_by_group_rows_dropped', { group, contentType, invalidIds, invalidRows });
  // Stable: score descending, then the implementation's order.
  return rows.map((row, index) => ({ row, index }))
    .sort((a, b) => b.row.score - a.row.score || a.index - b.index)
    .map(({ row }) => row)
    .slice(0, limit);
};

// error.code, else a code-shaped message (the TF-IDF provider throws e.g. Error('TFIDF_MODEL_CHECKSUM'));
// never a free-text message.
const providerErrorCode = (error) => {
  const code = errorCode(error);
  if (code !== 'UNCLASSIFIED_ERROR') return code;
  return typeof error?.message === 'string' && /^[A-Z][A-Z0-9_]{2,63}$/.test(error.message) ? error.message : code;
};

// Initialization longer than this counts as failed (the server starts on the stub).
const INITIALIZE_TIMEOUT_MS = 1000 * 30;
// getProviderStatus().code: NOT_INITIALIZED, READY, MODEL_NOT_FOUND, MODEL_INVALID, DB_UNAVAILABLE.
// Anything not code-shaped is reported as UNKNOWN.
const statusCode = (status) => (typeof status?.code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(status.code) ? status.code : 'UNKNOWN');

// The provider named by SIMILARITY_PROVIDER and its lifecycle. An unknown name falls back to the
// stub (with a warning) so a typo cannot turn on an unready provider.
//   initialize(): stub -> nothing is loaded; tfidf -> require + await initializeProvider() once.
//   current():    the provider for a request: tfidf only once it is ready, the stub otherwise.
//   close():      the provider's closeProvider() (its DB pool), when it has one.
const createSimilarityProvider = ({
  env = process.env,
  providers = PROVIDERS,
  warn = logWarning,
  log = console.log,
  initializeTimeoutMs = INITIALIZE_TIMEOUT_MS,
} = {}) => {
  const requested = String(env.SIMILARITY_PROVIDER || 'stub').trim().toLowerCase();
  const name = Object.hasOwn(providers, requested) ? requested : 'stub';
  let unknownWarned = false;
  let state = name === 'stub' ? 'stub' : 'pending';
  let failureCode = null;
  let stub = null;
  let loaded = null;
  let initializing = null;

  const stubProvider = () => {
    if (!stub) stub = providers.stub();
    return stub;
  };

  const initialize = () => {
    if (initializing) return initializing;
    initializing = (async () => {
      if (requested !== name && !unknownWarned) {
        unknownWarned = true;
        warn('similarity_provider_unknown', { fallback: 'stub' });
      }
      if (name === 'stub') {
        log('Similarity provider: stub');
        return status();
      }
      let timer;
      try {
        loaded = providers[name]();
        const timeout = new Promise((resolve, reject) => {
          timer = setTimeout(() => reject(Object.assign(new Error('SIMILARITY_PROVIDER_INIT_TIMEOUT'), { code: 'SIMILARITY_PROVIDER_INIT_TIMEOUT' })), initializeTimeoutMs);
          timer.unref?.();
        });
        if (typeof loaded?.initializeProvider === 'function') await Promise.race([loaded.initializeProvider(), timeout]);
        if (typeof loaded?.getProviderStatus === 'function') {
          const providerStatus = await loaded.getProviderStatus();
          if (providerStatus?.ready !== true) {
            state = 'not_ready';
            failureCode = statusCode(providerStatus);
            warn('similarity_provider_not_ready', { provider: name, code: failureCode });
            log(`Similarity provider: ${name} not ready (${failureCode})`);
            return status();
          }
        } else {
          // An older provider: initializeProvider() succeeding is all there is to go on.
          warn('similarity_provider_status_unavailable', { provider: name });
        }
        state = 'ready';
        log(`Similarity provider: ${name} ready`);
      } catch (error) {
        state = 'failed';
        failureCode = providerErrorCode(error);
        warn('similarity_provider_init_failed', { provider: name, code: failureCode, reason: error?.name || null });
        log(`Similarity provider: ${name} failed(${failureCode})`);
      } finally {
        clearTimeout(timer);
      }
      return status();
    })();
    return initializing;
  };

  const current = () => {
    if (requested !== name && !unknownWarned) {
      unknownWarned = true;
      warn('similarity_provider_unknown', { fallback: 'stub' });
    }
    return state === 'ready' ? loaded : stubProvider();
  };

  const close = async () => {
    if (typeof loaded?.closeProvider !== 'function') return;
    try {
      await loaded.closeProvider();
    } catch (error) {
      warn('similarity_provider_close_failed', { provider: name, code: providerErrorCode(error), reason: error?.name || null });
    }
  };

  // { provider: 'stub' | 'tfidf', state: 'stub' | 'pending' | 'ready' | 'failed' | 'not_ready', code }
  const status = () => ({ provider: name, state, code: failureCode });

  // For /health, which is public: neither the provider name nor the status codes (those are in the
  // startup line and the warning log). disabled = stub on purpose; unavailable = not ready, failed
  // or not initialized yet.
  const health = () => {
    if (state === 'stub') return 'disabled';
    return state === 'ready' ? 'available' : 'unavailable';
  };

  return { initialize, current, close, status, health };
};

const defaultProvider = createSimilarityProvider();

const createSimilarByGroup = (implementation = null, { resolveProvider = defaultProvider.current, warn = logWarning } = {}) => async (args) => {
  const options = { excludeContentIds: [], excludeAnchorContentIds: [], ...args };
  validateArgs(options);
  // 1..50: larger requests are cut to the provider maximum, not sent.
  const limit = Math.min(Math.max(options.limit, 1), MAX_LIMIT);
  const provider = implementation || resolveProvider();
  let result;
  try {
    result = await provider.getSimilarByGroup({
      userId: options.userId,
      contentType: options.contentType,
      group: options.group,
      limit,
      excludeContentIds: options.excludeContentIds,
      excludeAnchorContentIds: options.excludeAnchorContentIds,
    });
  } catch (error) {
    // The caller turns this into the section's ERROR; only the code is logged.
    warn('similar_by_group_failed', { group: options.group, contentType: options.contentType, code: providerErrorCode(error), reason: error?.name || null });
    throw error;
  }
  return normalizeResult(result, { ...options, limit }, warn);
};

module.exports = {
  GROUPS,
  INITIALIZE_TIMEOUT_MS,
  MAX_LIMIT,
  createSimilarityProvider,
  createSimilarByGroup,
  getSimilarByGroup: createSimilarByGroup(),
  // Server lifecycle (app.js).
  initializeSimilarityProvider: defaultProvider.initialize,
  closeSimilarityProvider: defaultProvider.close,
  similarityProviderStatus: defaultProvider.status,
  similarityProviderHealth: defaultProvider.health,
};
