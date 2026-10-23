// Call point for the record-based explore sections (RECORD_PEOPLE, RECORD_STORY, RECORD_GENRE).
// Contract: docs/HOME_ROWS_EXPLORE_DESIGN.md section 4. The real implementation is Codex's
// services/tasteScores.js (getSimilarByGroup); until it lands, the stub below returns [] and the
// sections are EMPTY. The explore tab imports only this module, and the checks here apply to
// both implementations.
const { logWarning } = require('../utils/logger');

const stubProvider = {
  async getSimilarByGroup() {
    return [];
  },
};

// Integration: replace stubProvider with require('./tasteScores').
const provider = stubProvider;

const GROUPS = Object.freeze(['PEOPLE', 'STORY', 'GENRE']);
const CONTENT_TYPES = Object.freeze(['MOVIE', 'DRAMA']);
const MAX_LIMIT = 100;

const isId = (value) => (typeof value === 'number' && Number.isSafeInteger(value) && value > 0)
  || (typeof value === 'string' && /^[1-9][0-9]*$/.test(value));

const validateArgs = ({ userId, contentType, group, limit, excludeContentIds, excludeAnchorContentIds }) => {
  if (!isId(userId)) throw new TypeError('getSimilarByGroup: userId must be a positive integer ID');
  if (!CONTENT_TYPES.includes(contentType)) throw new TypeError('getSimilarByGroup: contentType must be MOVIE or DRAMA');
  if (!GROUPS.includes(group)) throw new TypeError('getSimilarByGroup: group must be PEOPLE, STORY or GENRE');
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new TypeError(`getSimilarByGroup: limit must be 1..${MAX_LIMIT}`);
  for (const [name, ids] of [['excludeContentIds', excludeContentIds], ['excludeAnchorContentIds', excludeAnchorContentIds]]) {
    if (!Array.isArray(ids) || !ids.every(isId)) throw new TypeError(`getSimilarByGroup: ${name} must be an array of IDs`);
  }
};

// Rows that break the contract are dropped (and logged) rather than shown.
const normalizeResult = (result, { group, contentType, limit, excludeContentIds, excludeAnchorContentIds }) => {
  if (!Array.isArray(result)) throw new TypeError('getSimilarByGroup: the implementation must return an array');
  const excluded = new Set(excludeContentIds.map(String));
  const excludedAnchors = new Set(excludeAnchorContentIds.map(String));
  const seen = new Set();
  let dropped = 0;

  const rows = result.flatMap((row) => {
    const valid = row && isId(row.contentId) && isId(row.anchorContentId)
      && typeof row.score === 'number' && Number.isFinite(row.score) && row.score >= 0 && row.score <= 1
      && typeof row.anchorTitle === 'string' && row.anchorTitle.trim()
      && String(row.contentId) !== String(row.anchorContentId);
    if (!valid) {
      dropped += 1;
      return [];
    }
    const contentId = String(row.contentId);
    if (excluded.has(contentId) || excludedAnchors.has(String(row.anchorContentId)) || seen.has(contentId)) return [];
    seen.add(contentId);
    return [{
      contentId,
      score: row.score,
      anchorContentId: String(row.anchorContentId),
      anchorTitle: row.anchorTitle.trim(),
      reasonDetail: row.reasonDetail && typeof row.reasonDetail === 'object' ? row.reasonDetail : null,
    }];
  });

  if (dropped) logWarning('similar_by_group_rows_dropped', { group, contentType, dropped });
  // Stable: score descending, then the implementation's order.
  return rows.map((row, index) => ({ row, index }))
    .sort((a, b) => b.row.score - a.row.score || a.index - b.index)
    .map(({ row }) => row)
    .slice(0, limit);
};

const createSimilarByGroup = (implementation = provider) => async (args) => {
  const options = { excludeContentIds: [], excludeAnchorContentIds: [], ...args };
  validateArgs(options);
  const result = await implementation.getSimilarByGroup({
    userId: options.userId,
    contentType: options.contentType,
    group: options.group,
    limit: options.limit,
    excludeContentIds: options.excludeContentIds,
    excludeAnchorContentIds: options.excludeAnchorContentIds,
  });
  return normalizeResult(result, options);
};

module.exports = {
  GROUPS,
  createSimilarByGroup,
  getSimilarByGroup: createSimilarByGroup(),
};
