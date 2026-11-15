// Which recorded contents may be the anchor (seed) of the record-based explore sections
// (RECORD_EMOTION, RECORD_PEOPLE/STORY/GENRE and the RECORD_GENRE DB fallback).
// Pure functions: no DB, no TMDB. Settings: config/seedEmotionPolicy.json.
//
// 1. One record (an episode record or an overall review) -> RECORD_KIND by its emotions.
// 2. One content of one user -> IMPRESSION: the newest overall review with an emotion decides alone;
//    without one, the episode records with an emotion, weighted 1, 2, 3... in episode order.
// 3. IMPRESSION + watch status (+ completion) -> may it be an anchor, per section kind.
const defaultPolicy = require('../config/seedEmotionPolicy.json');

const CATEGORY = Object.freeze({ POSITIVE: 'POSITIVE', INTENSE: 'INTENSE', WEAK_NEGATIVE: 'WEAK_NEGATIVE' });
const RECORD_KIND = Object.freeze({ POS: 'POS', NEG: 'NEG', MIXED: 'MIXED', INTENSE: 'INTENSE', NONE: 'NONE' });
const IMPRESSION = Object.freeze({ POSITIVE: 'POSITIVE', INTENSE: 'INTENSE', UNDECIDED: 'UNDECIDED', NONE: 'NONE' });
// EMOTION: RECORD_EMOTION. OTHER: RECORD_PEOPLE/STORY/GENRE and the genre fallback.
const SECTION = Object.freeze({ EMOTION: 'EMOTION', OTHER: 'OTHER' });

const validatePolicy = (policy) => {
  const categories = policy?.categories;
  if (!categories || typeof categories !== 'object'
    || !Object.values(categories).every((value) => Object.values(CATEGORY).includes(value))) {
    throw new TypeError('seedEmotionPolicy: categories must map emotion IDs to POSITIVE, INTENSE or WEAK_NEGATIVE');
  }
  const threshold = policy.positiveRatioThreshold;
  if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold <= 0 || threshold > 1) {
    throw new TypeError('seedEmotionPolicy: positiveRatioThreshold must be a number in (0, 1]');
  }
  if (!Array.isArray(policy.blockedWatchStatuses) || typeof policy.intenseCompletedWatchStatus !== 'string'
    || !Array.isArray(policy.labelPriority)) {
    throw new TypeError('seedEmotionPolicy: blockedWatchStatuses, intenseCompletedWatchStatus and labelPriority are required');
  }
  return policy;
};

const timeOf = (value) => {
  if (value === null || value === undefined) return null;
  const time = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
};

// Ascending; a missing value sorts first (oldest), so it never counts as the newest.
const compareNullable = (a, b) => {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  return a < b ? -1 : 1;
};

const numberOrNull = (value) => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value));

const createSeedEligibility = (policy = defaultPolicy) => {
  validatePolicy(policy);
  const blocked = new Set(policy.blockedWatchStatuses);
  const priority = policy.labelPriority.map(Number);
  const categoryOf = (emotionId) => policy.categories[String(emotionId)] || null;

  // Rule 2. POS also when an intense emotion comes with it; NEG/MIXED depend on 애매해요 only.
  const classifyRecord = (emotionIds = []) => {
    const categories = new Set(emotionIds.map(categoryOf));
    const positive = categories.has(CATEGORY.POSITIVE);
    const weak = categories.has(CATEGORY.WEAK_NEGATIVE);
    if (positive && weak) return RECORD_KIND.MIXED;
    if (positive) return RECORD_KIND.POS;
    if (weak) return RECORD_KIND.NEG;
    if (categories.has(CATEGORY.INTENSE)) return RECORD_KIND.INTENSE;
    return RECORD_KIND.NONE;
  };

  // The emotion of a record used for the title: first of labelPriority among the given category.
  const labelOf = (record, category) => {
    const ids = record.emotionIds.map(Number).filter((id) => categoryOf(id) === category);
    if (!ids.length) return null;
    const ranked = [...ids].sort((a, b) => {
      const ra = priority.indexOf(a);
      const rb = priority.indexOf(b);
      return (ra === -1 ? Infinity : ra) - (rb === -1 ? Infinity : rb) || a - b;
    });
    return ranked[0];
  };

  // Records ordered oldest -> newest; returns { impression, emotionId } (emotionId for the title).
  const judge = (ordered) => {
    const withKind = ordered.map((record) => ({ record, kind: classifyRecord(record.emotionIds) }))
      .filter(({ kind }) => kind !== RECORD_KIND.NONE);
    if (!withKind.length) return { impression: IMPRESSION.NONE, emotionId: null };

    const newestFirst = [...withKind].reverse();
    const latestLabel = (category) => {
      for (const { record } of newestFirst) {
        const id = labelOf(record, category);
        if (id !== null) return id;
      }
      return null;
    };

    if (withKind[withKind.length - 1].kind === RECORD_KIND.NEG) return { impression: IMPRESSION.UNDECIDED, emotionId: null };
    if (withKind.every(({ kind }) => kind === RECORD_KIND.INTENSE)) {
      return { impression: IMPRESSION.INTENSE, emotionId: latestLabel(CATEGORY.INTENSE) };
    }
    let pos = 0;
    let total = 0;
    withKind.forEach(({ kind }, index) => {
      const weight = index + 1;
      if (kind === RECORD_KIND.POS) pos += weight;
      if (kind === RECORD_KIND.POS || kind === RECORD_KIND.NEG || kind === RECORD_KIND.MIXED) total += weight;
    });
    if (total > 0 && pos / total >= policy.positiveRatioThreshold) {
      return { impression: IMPRESSION.POSITIVE, emotionId: latestLabel(CATEGORY.POSITIVE) };
    }
    return { impression: IMPRESSION.UNDECIDED, emotionId: null };
  };

  // Rule 3. record: { id, emotionIds, episodeNumber, createdAt, recordedAt }.
  // overall: the newest overall review that has an emotion decides alone.
  // episodes: those with an emotion, by episode number (missing: by creation time), then creation
  // time, then record ID; weights 1, 2, 3... in that order.
  const contentImpression = ({ overall = [], episodes = [] } = {}) => {
    const overallWithEmotion = overall.filter((record) => classifyRecord(record.emotionIds) !== RECORD_KIND.NONE);
    if (overallWithEmotion.length) {
      const newest = [...overallWithEmotion].sort((a, b) => compareNullable(timeOf(a.recordedAt ?? a.createdAt), timeOf(b.recordedAt ?? b.createdAt))
        || compareNullable(numberOrNull(a.id), numberOrNull(b.id))).pop();
      return judge([newest]);
    }
    const ordered = [...episodes].sort((a, b) => {
      const ea = numberOrNull(a.episodeNumber);
      const eb = numberOrNull(b.episodeNumber);
      const byEpisode = ea !== null && eb !== null ? compareNullable(ea, eb) : 0;
      return byEpisode
        || compareNullable(timeOf(a.createdAt), timeOf(b.createdAt))
        || compareNullable(numberOrNull(a.id), numberOrNull(b.id));
    });
    return judge(ordered);
  };

  // "Finished" for an INTENSE content: the watch status, or the archive COMPLETED rule (an overall
  // review or completed_at). A blocked status is checked before this in isSeedEligible.
  const isFinished = ({ watchStatus = null, hasOverallReview = false, completedAt = null } = {}) => (
    watchStatus === policy.intenseCompletedWatchStatus || Boolean(hasOverallReview) || (completedAt !== null && completedAt !== undefined)
  );

  // Rule 4.
  const isSeedEligible = ({ impression, watchStatus = null, hasOverallReview = false, completedAt = null, section }) => {
    if (blocked.has(watchStatus)) return false;
    if (impression === IMPRESSION.POSITIVE) return true;
    if (impression === IMPRESSION.INTENSE) return isFinished({ watchStatus, hasOverallReview, completedAt });
    if (impression === IMPRESSION.NONE) return section !== SECTION.EMOTION;
    return false;
  };

  // emotionRows: exploreRepository.getEmotionRecords rows (newest first: one row per record and
  // emotion; source EPISODE|OVERALL, record_id, episode_number, created_at, recorded_at).
  // statusRows: exploreRepository.getSeedStatuses rows (content_id, watch_status, completed_at,
  // has_overall_review).
  // Returns per-request data for the explore service:
  //   emotionSeeds: RECORD_EMOTION anchors, newest record first, with the title emotion
  //   isAnchorAllowed(contentId): for RECORD_PEOPLE/STORY/GENRE and the genre fallback
  //   blockedAnchorIds: contents that must not be an anchor there (sent as excludeAnchorContentIds)
  const buildSeedPolicy = ({ emotionRows = [], statusRows = [] } = {}) => {
    const contents = new Map();
    const contentOf = (contentId) => {
      const key = String(contentId);
      if (!contents.has(key)) contents.set(key, { contentId: key, order: contents.size, info: null, records: new Map(), status: null });
      return contents.get(key);
    };

    emotionRows.forEach((row, index) => {
      const content = contentOf(row.content_id);
      if (!content.info) content.info = { content_id: row.content_id, title: row.title, content_type: row.content_type, tmdb_id: row.tmdb_id };
      const source = row.source === 'OVERALL' ? 'OVERALL' : 'EPISODE';
      const recordKey = `${source}:${row.record_id ?? `row${index}`}`;
      if (!content.records.has(recordKey)) {
        content.records.set(recordKey, {
          source,
          id: row.record_id ?? null,
          emotionIds: [],
          episodeNumber: row.episode_number ?? null,
          createdAt: row.created_at ?? row.recorded_at ?? null,
          recordedAt: row.recorded_at ?? null,
        });
      }
      content.records.get(recordKey).emotionIds.push(Number(row.emotion_id));
    });
    for (const row of statusRows) {
      contentOf(row.content_id).status = {
        watchStatus: row.watch_status ?? null,
        completedAt: row.completed_at ?? null,
        hasOverallReview: Boolean(Number(row.has_overall_review ?? 0)),
      };
    }

    const judged = [...contents.values()].map((content) => {
      const records = [...content.records.values()];
      const { impression, emotionId } = contentImpression({
        overall: records.filter((record) => record.source === 'OVERALL'),
        episodes: records.filter((record) => record.source === 'EPISODE'),
      });
      const state = { impression, ...(content.status || {}) };
      return {
        ...content,
        impression,
        emotionId,
        emotionAllowed: isSeedEligible({ ...state, section: SECTION.EMOTION }),
        otherAllowed: isSeedEligible({ ...state, section: SECTION.OTHER }),
      };
    });

    const emotionSeeds = judged
      .filter((content) => content.info && content.emotionAllowed && content.emotionId !== null)
      .sort((a, b) => a.order - b.order)
      .map((content) => ({ ...content.info, emotion_id: content.emotionId, impression: content.impression }));
    const blockedAnchorIds = judged.filter((content) => !content.otherAllowed).map((content) => content.contentId);
    const blockedSet = new Set(blockedAnchorIds);
    return {
      emotionSeeds,
      blockedAnchorIds,
      isAnchorAllowed: (contentId) => !blockedSet.has(String(contentId)),
    };
  };

  return { classifyRecord, contentImpression, isFinished, isSeedEligible, buildSeedPolicy };
};

module.exports = { CATEGORY, RECORD_KIND, IMPRESSION, SECTION, createSeedEligibility, ...createSeedEligibility() };
