// Which recorded contents may be the anchor (seed) of the record-based explore sections
// (RECORD_EMOTION, RECORD_PEOPLE/STORY/GENRE and the RECORD_GENRE DB fallback).
// Pure functions: no DB, no TMDB. Settings: config/seedEmotionPolicy.json.
//
// 1. One record (an episode record or an overall review) -> RECORD_KIND by its emotions.
// 2. One content of one user -> IMPRESSION: the newest overall review with an emotion decides alone;
//    without one, the episode records with an emotion, weighted 1, 2, 3... in episode order.
// 3. IMPRESSION + watch status (+ completion) -> may it be an anchor, per section kind.
// Review text sentiment (services/reviewSentiment.js, REVIEW_SENTIMENT_USE_IN_RECO=true): a record
// WITHOUT an emotion icon may carry textLabel POS|NEG|MIXED, which counts as POS|NEG|MIXED in rule 1.
// A record with an icon is judged by its icons only (the text label is ignored). Text labels give no
// title emotion: the RECORD_EMOTION title still comes from icons only.
// Icon override (REVIEW_SENTIMENT_OVERRIDE_ICON=true): a record whose icons give POS (설레요/놀랐어요,
// also with an intense icon next to them) and whose text is judged NEG at or above
// REVIEW_SENTIMENT_OVERRIDE_MIN_CONFIDENCE (record.textNegOverride) counts as MIXED. Icons giving
// INTENSE (화나요/슬퍼요 only), NEG (애매해요) or MIXED are never changed, and a POS text never turns a
// NEG icon around. An overridden record gives no title emotion.
const defaultPolicy = require('../config/seedEmotionPolicy.json');

const CATEGORY = Object.freeze({ POSITIVE: 'POSITIVE', INTENSE: 'INTENSE', WEAK_NEGATIVE: 'WEAK_NEGATIVE' });
const RECORD_KIND = Object.freeze({ POS: 'POS', NEG: 'NEG', MIXED: 'MIXED', INTENSE: 'INTENSE', NONE: 'NONE' });
const IMPRESSION = Object.freeze({ POSITIVE: 'POSITIVE', INTENSE: 'INTENSE', UNDECIDED: 'UNDECIDED', NONE: 'NONE' });
// EMOTION: RECORD_EMOTION. OTHER: RECORD_PEOPLE/STORY/GENRE and the genre fallback.
const SECTION = Object.freeze({ EMOTION: 'EMOTION', OTHER: 'OTHER' });
const TEXT_KINDS = Object.freeze({ POS: RECORD_KIND.POS, NEG: RECORD_KIND.NEG, MIXED: RECORD_KIND.MIXED });
// Seed-rule label of one stored text result: below minConfidence, missing or unknown -> NONE.
const effectiveLabel = (label, confidence, minConfidence) => {
  if (!TEXT_KINDS[label] || confidence === null || confidence === undefined || confidence === '') return 'NONE';
  const value = Number(confidence);
  return Number.isFinite(value) && value >= minConfidence ? label : 'NONE';
};

// The buildSeedPolicy input for the review text flags (services/reviewSentiment.js readConfig):
// sentimentRows = exploreRepository.getTextSentimentRecords rows (has_icon 1 = a record with an
// icon; a row without has_icon counts as icon-less), or null when they were not read. null -> exactly
// { emotionRows, statusRows } (the rules without text). Used by services/exploreService.js and
// scripts/verify_sentiment_reco.cjs, so both build the same policy.
const seedPolicyInputs = ({ emotionRows, statusRows }, config, sentimentRows) => {
  if (!sentimentRows) return { emotionRows, statusRows };
  const hasIcon = (row) => Number(row.has_icon) === 1;
  return {
    emotionRows,
    statusRows,
    ...(config.useInReco ? { textRows: sentimentRows.filter((row) => !hasIcon(row)), minConfidence: config.minConfidence } : {}),
    ...(config.overrideIcon ? { iconTextRows: sentimentRows.filter(hasIcon), overrideMinConfidence: config.overrideMinConfidence } : {}),
  };
};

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
  // textLabel (POS|NEG|MIXED, already filtered by confidence) is used only when the icons give NONE.
  const classifyRecord = (emotionIds = [], textLabel = null) => {
    const categories = new Set(emotionIds.map(categoryOf));
    const positive = categories.has(CATEGORY.POSITIVE);
    const weak = categories.has(CATEGORY.WEAK_NEGATIVE);
    if (positive && weak) return RECORD_KIND.MIXED;
    if (positive) return RECORD_KIND.POS;
    if (weak) return RECORD_KIND.NEG;
    if (categories.has(CATEGORY.INTENSE)) return RECORD_KIND.INTENSE;
    return TEXT_KINDS[textLabel] || RECORD_KIND.NONE;
  };
  const isOverridden = (record) => record.textNegOverride === true && classifyRecord(record.emotionIds) === RECORD_KIND.POS;
  const kindOf = (record) => (isOverridden(record) ? RECORD_KIND.MIXED : classifyRecord(record.emotionIds, record.textLabel ?? null));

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

  // Records ordered oldest -> newest; returns { impression, emotionId, steps } (emotionId for the
  // title; steps: how it was decided, for explain() and scripts/verify_sentiment_reco.cjs).
  const judge = (ordered) => {
    const withKind = ordered.map((record) => ({ record, kind: kindOf(record) }))
      .filter(({ kind }) => kind !== RECORD_KIND.NONE);
    const steps = (rule, extra = {}) => ({
      rule, considered: withKind.map(({ record, kind }, index) => ({ record, kind, weight: index + 1 })), ...extra,
    });
    if (!withKind.length) return { impression: IMPRESSION.NONE, emotionId: null, steps: steps('NO_EMOTION') };

    const newestFirst = [...withKind].reverse();
    const latestLabel = (category) => {
      for (const { record } of newestFirst) {
        if (isOverridden(record)) continue;
        const id = labelOf(record, category);
        if (id !== null) return id;
      }
      return null;
    };

    if (withKind[withKind.length - 1].kind === RECORD_KIND.NEG) return { impression: IMPRESSION.UNDECIDED, emotionId: null, steps: steps('LAST_NEG') };
    if (withKind.every(({ kind }) => kind === RECORD_KIND.INTENSE)) {
      return { impression: IMPRESSION.INTENSE, emotionId: latestLabel(CATEGORY.INTENSE), steps: steps('ALL_INTENSE') };
    }
    let pos = 0;
    let total = 0;
    withKind.forEach(({ kind }, index) => {
      const weight = index + 1;
      if (kind === RECORD_KIND.POS) pos += weight;
      if (kind === RECORD_KIND.POS || kind === RECORD_KIND.NEG || kind === RECORD_KIND.MIXED) total += weight;
    });
    const ratio = total > 0 ? pos / total : null;
    const ratioSteps = steps('RATIO', { pos, total, ratio, threshold: policy.positiveRatioThreshold });
    if (total > 0 && pos / total >= policy.positiveRatioThreshold) {
      return { impression: IMPRESSION.POSITIVE, emotionId: latestLabel(CATEGORY.POSITIVE), steps: ratioSteps };
    }
    return { impression: IMPRESSION.UNDECIDED, emotionId: null, steps: ratioSteps };
  };

  // Rule 3. record: { id, emotionIds, episodeNumber, createdAt, recordedAt }.
  // overall: the newest overall review that has an emotion decides alone.
  // episodes: those with an emotion, by episode number (missing: by creation time), then creation
  // time, then record ID; weights 1, 2, 3... in that order.
  // With text labels: an overall review with an icon still wins over one judged by its text only;
  // when the deciding overall review has a text label only, the title emotion (none from text) is
  // taken from the newest icon of the same category among all records of the content.
  // explainImpression: the same, plus decidedBy (OVERALL_ICON | OVERALL_TEXT | EPISODES) and steps.
  const explainImpression = ({ overall = [], episodes = [] } = {}) => {
    const newestOf = (records) => [...records].sort((a, b) => compareNullable(timeOf(a.recordedAt ?? a.createdAt), timeOf(b.recordedAt ?? b.createdAt))
      || compareNullable(numberOrNull(a.id), numberOrNull(b.id))).pop();
    const overallWithEmotion = overall.filter((record) => classifyRecord(record.emotionIds) !== RECORD_KIND.NONE);
    if (overallWithEmotion.length) {
      return { ...judge([newestOf(overallWithEmotion)]), decidedBy: 'OVERALL_ICON' };
    }
    const overallWithText = overall.filter((record) => kindOf(record) !== RECORD_KIND.NONE);
    if (overallWithText.length) {
      const result = { ...judge([newestOf(overallWithText)]), decidedBy: 'OVERALL_TEXT' };
      if (result.impression !== IMPRESSION.POSITIVE) return result;
      const iconRecords = [...overall, ...episodes].filter((record) => (record.emotionIds || []).length && !isOverridden(record))
        .sort((a, b) => compareNullable(timeOf(a.recordedAt ?? a.createdAt), timeOf(b.recordedAt ?? b.createdAt))
          || compareNullable(numberOrNull(a.id), numberOrNull(b.id)))
        .reverse();
      const fallback = iconRecords.map((record) => labelOf(record, CATEGORY.POSITIVE)).find((id) => id !== null) ?? null;
      return { ...result, emotionId: fallback };
    }
    const ordered = [...episodes].sort((a, b) => {
      const ea = numberOrNull(a.episodeNumber);
      const eb = numberOrNull(b.episodeNumber);
      const byEpisode = ea !== null && eb !== null ? compareNullable(ea, eb) : 0;
      return byEpisode
        || compareNullable(timeOf(a.createdAt), timeOf(b.createdAt))
        || compareNullable(numberOrNull(a.id), numberOrNull(b.id));
    });
    return { ...judge(ordered), decidedBy: 'EPISODES' };
  };
  const contentImpression = (records = {}) => {
    const { impression, emotionId } = explainImpression(records);
    return { impression, emotionId };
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
  // textRows (optional): exploreRepository.getTextSentimentRecords rows (records without an icon,
  // current text, label POS|NEG|MIXED, confidence); minConfidence: below it a row counts as NONE.
  // No textRows (the default and REVIEW_SENTIMENT_USE_IN_RECO off): exactly the rules without text.
  // iconTextRows (optional, REVIEW_SENTIMENT_OVERRIDE_ICON): text results of records WITH icons; a NEG
  // at or above overrideMinConfidence marks that record (textNegOverride). A row whose record is not
  // among the emotion rows is ignored.
  const buildSeedPolicy = ({
    emotionRows = [], statusRows = [], textRows = [], minConfidence = 1, iconTextRows = [], overrideMinConfidence = 1,
  } = {}) => {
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
    textRows.forEach((row) => {
      const label = effectiveLabel(row.label, row.confidence, minConfidence);
      if (label === 'NONE' || row.record_id === null || row.record_id === undefined) return;
      const content = contentOf(row.content_id);
      if (!content.info) content.info = { content_id: row.content_id, title: row.title, content_type: row.content_type, tmdb_id: row.tmdb_id };
      const source = row.source === 'OVERALL' ? 'OVERALL' : 'EPISODE';
      const recordKey = `${source}:${row.record_id}`;
      // A record that also has emotion rows is judged by its icons (classifyRecord ignores the label).
      if (!content.records.has(recordKey)) {
        content.records.set(recordKey, {
          source,
          id: row.record_id,
          emotionIds: [],
          episodeNumber: row.episode_number ?? null,
          createdAt: row.created_at ?? row.recorded_at ?? null,
          recordedAt: row.recorded_at ?? null,
        });
      }
      content.records.get(recordKey).textLabel = label;
    });
    iconTextRows.forEach((row) => {
      if (effectiveLabel(row.label, row.confidence, overrideMinConfidence) !== 'NEG') return;
      const source = row.source === 'OVERALL' ? 'OVERALL' : 'EPISODE';
      const record = contents.get(String(row.content_id))?.records.get(`${source}:${row.record_id}`);
      if (record && record.emotionIds.length) record.textNegOverride = true;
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
      const { impression, emotionId, decidedBy, steps } = explainImpression({
        overall: records.filter((record) => record.source === 'OVERALL'),
        episodes: records.filter((record) => record.source === 'EPISODE'),
      });
      const state = { impression, ...(content.status || {}) };
      return {
        ...content,
        impression,
        emotionId,
        decidedBy,
        steps,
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
    // Per content, how the rules decided (diagnostics only: scripts/verify_sentiment_reco.cjs).
    // records: every record of the content with its icon kind, text label, override and final kind;
    // weight is set for the records the deciding step counted (1, 2, 3... oldest first).
    const explain = () => judged.map((content) => {
      const weights = new Map(content.steps.considered.map(({ record, weight }) => [record, weight]));
      return {
        contentId: content.contentId,
        info: content.info,
        status: content.status,
        impression: content.impression,
        emotionId: content.emotionId,
        emotionAllowed: content.emotionAllowed,
        otherAllowed: content.otherAllowed,
        decidedBy: content.steps.rule === 'NO_EMOTION' ? null : content.decidedBy,
        rule: content.steps.rule,
        pos: content.steps.pos ?? null,
        total: content.steps.total ?? null,
        ratio: content.steps.ratio ?? null,
        threshold: policy.positiveRatioThreshold,
        records: [...content.records.values()].map((record) => {
          const iconKind = classifyRecord(record.emotionIds);
          const kind = kindOf(record);
          return {
            source: record.source,
            id: record.id,
            episodeNumber: record.episodeNumber,
            emotionIds: [...record.emotionIds],
            iconKind,
            textLabel: record.textLabel ?? null,
            textNegOverride: record.textNegOverride === true,
            overridden: isOverridden(record),
            fromText: iconKind === RECORD_KIND.NONE && kind !== RECORD_KIND.NONE,
            kind,
            weight: weights.get(record) ?? null,
          };
        }),
      };
    });
    return {
      emotionSeeds,
      blockedAnchorIds,
      isAnchorAllowed: (contentId) => !blockedSet.has(String(contentId)),
      explain,
    };
  };

  return { classifyRecord, contentImpression, explainImpression, isFinished, isSeedEligible, buildSeedPolicy };
};

module.exports = { CATEGORY, RECORD_KIND, IMPRESSION, SECTION, effectiveLabel, seedPolicyInputs, createSeedEligibility, ...createSeedEligibility() };
