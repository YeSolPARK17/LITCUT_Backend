// Call point for the record-based explore sections (RECORD_PEOPLE, RECORD_STORY, RECORD_GENRE).
// Contract: docs/RECOMMENDATION_CONTRACT.md section 2. The explore tab imports only this module,
// and the checks here apply to every provider.
//
// Provider: SIMILARITY_PROVIDER=stub|tfidf (default stub).
//   stub  -> always [] (the sections are EMPTY). Production stays on stub until the TF-IDF
//            metadata/neighbor tables and the model artifacts exist there.
//   tfidf -> Codex's services/tasteScores.js, required on the first call only, so with stub the
//            module is never loaded.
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
const MAX_LIMIT = 50;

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

// The provider named by SIMILARITY_PROVIDER, loaded on first use. An unknown name falls back to
// the stub (with a warning) so a typo cannot turn on an unready provider.
const createProviderResolver = ({ env = process.env, providers = PROVIDERS, warn = logWarning } = {}) => {
  let resolved = null;
  return () => {
    if (resolved) return resolved;
    const name = String(env.SIMILARITY_PROVIDER || 'stub').trim().toLowerCase();
    if (!Object.hasOwn(providers, name)) {
      warn('similarity_provider_unknown', { fallback: 'stub' });
      resolved = providers.stub();
    } else {
      resolved = providers[name]();
    }
    return resolved;
  };
};

const createSimilarByGroup = (implementation = null, { resolveProvider = createProviderResolver(), warn = logWarning } = {}) => async (args) => {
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
  MAX_LIMIT,
  createProviderResolver,
  createSimilarByGroup,
  getSimilarByGroup: createSimilarByGroup(),
};
