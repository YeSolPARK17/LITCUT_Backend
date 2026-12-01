/*
 * Read-only check of the review text sentiment rules in the explore recommendation for one user:
 * which recorded contents may be an anchor (seed), why not, and what the sentiment flags
 * (REVIEW_SENTIMENT_USE_IN_RECO, REVIEW_SENTIMENT_OVERRIDE_ICON) change. docs/REVIEW_TEXT_SENTIMENT.md
 *
 * Usage (repository root, on the server):
 *   node scripts/verify_sentiment_reco.cjs --user=<id>
 *       Every recorded content of the user: judgement, anchor eligibility (record sections / emotion
 *       section) and the reasons, and whether the sentiment results changed it. Also the analysis
 *       delay of the user's recent reviews (seconds).
 *   node scripts/verify_sentiment_reco.cjs --user=<id> --content=<id>
 *       One content in detail (overall/episode records, icons, text result, override, weights,
 *       ratio, final eligibility), then the explore tab once (story anchor candidates, emotion
 *       anchors, the anchor of each section) to see whether the content is used.
 *   node scripts/verify_sentiment_reco.cjs --user=<id> --content=<id> --text="..." [--emotion=1] [--type=OVERALL|EPISODE] [--episode=<n>]
 *       Simulation: the text is judged by OpenAI (nothing is stored) and added as a new overall review
 *       (or episode record) with that icon; before/after of the judgement and of the explore tab.
 *       --assume=NEG:0.92 uses that result instead of OpenAI (no call).
 *   Options: --force-flags  assume REVIEW_SENTIMENT_USE_IN_RECO and REVIEW_SENTIMENT_OVERRIDE_ICON on
 *            --no-explore   skip the explore run (no TMDB calls)
 *            --json         JSON output
 *
 * - DB: read only. Every statement must be a SELECT (anything else is refused before it reaches
 *   MySQL) and each connection is set to READ ONLY (scripts/diagnose_explore.cjs guardPool). The two
 *   writes of the explore path (TMDB works into content, OTT links into content_ott) are no-ops.
 * - OpenAI (--text only): one classification call with the prepared text (services/reviewSentiment.js
 *   prepareText: e-mail/phone masked), store:false; the result is not written anywhere.
 * - Output: content IDs, titles, counts and judgements only. Never the nickname, e-mail, review texts
 *   or the --text input.
 * - The explore run starts with empty caches (as a fresh server) and picks the first story anchor that
 *   fills the section (the server picks one of those at random).
 */
'use strict';

const SEED_ROWS = 2000; // services/exploreService.js SEED_EMOTION_ROWS
const LAG_REALTIME_MAX_SECONDS = 600;
const EMOTION_NAMES = Object.freeze({ 1: '설레요', 2: '놀랐어요', 3: '애매해요', 4: '화나요', 5: '슬퍼요' });
const IMPRESSION_LABELS = Object.freeze({ POSITIVE: '긍정', INTENSE: '강한 감정', UNDECIDED: '미정(제외)', NONE: '감정 없음' });
const REASON_LABELS = Object.freeze({
  WATCH_STATUS: '시청 상태',
  LAST_RECORD_NEG: '마지막 기록이 부정(애매해요)',
  LAST_RECORD_NEG_TEXT: '마지막 기록이 부정(감상평 판정)',
  POSITIVE_RATIO_LOW: '긍정 비율이 기준 미만',
  INTENSE_NOT_FINISHED: '강한 감정인데 완료 전',
  SENTIMENT_OVERRIDE: '감상평 보정(긍정 아이콘 + 부정 감상평)',
  TEXT_SENTIMENT: '감상평 판정(아이콘 없는 기록)',
  NO_EMOTION_ICON: '감정 아이콘 없음',
  NO_TITLE_EMOTION: '제목용 긍정 아이콘 없음',
  EMOTION_NOT_MAPPED: '감정 섹션에 매핑 없는 감정',
});
const SECTION_KEYS = ['RECORD_PEOPLE', 'RECORD_STORY', 'RECORD_GENRE', 'RECORD_EMOTION'];

// ── arguments ──
const parseArgs = (argv) => {
  const args = Object.fromEntries(argv.filter((a) => a.startsWith('--')).map((a) => {
    const [key, ...value] = a.slice(2).split('=');
    return [key, value.length ? value.join('=') : true];
  }));
  const usage = '사용법: node scripts/verify_sentiment_reco.cjs --user=<id> [--content=<id>] [--text="..." [--emotion=1] [--type=OVERALL|EPISODE] [--episode=<n>] [--assume=NEG:0.9]] [--force-flags] [--no-explore] [--json]';
  const fail = (message) => { throw Object.assign(new Error(`${message}\n${usage}`), { code: 'USAGE' }); };
  const id = (value) => /^[1-9][0-9]{0,19}$/.test(String(value ?? ''));
  if (!id(args.user)) fail('--user는 숫자 ID여야 해요.');
  if (args.content !== undefined && !id(args.content)) fail('--content는 숫자 ID여야 해요.');
  const simulate = args.text !== undefined || args.assume !== undefined;
  if (simulate && args.content === undefined) fail('--text/--assume에는 --content가 필요해요.');
  if (args.text === true) fail('--text="..." 형식으로 글을 넣어 주세요.');
  if (!simulate && (args.emotion !== undefined || args.type !== undefined || args.episode !== undefined)) fail('--emotion/--type/--episode는 --text와 함께 써요.');
  const emotionId = args.emotion === undefined ? null : Number(args.emotion);
  if (emotionId !== null && !EMOTION_NAMES[emotionId]) fail('--emotion은 1~5예요.');
  const type = args.type === undefined ? 'OVERALL' : String(args.type).toUpperCase();
  if (!['OVERALL', 'EPISODE'].includes(type)) fail('--type은 OVERALL 또는 EPISODE예요.');
  const episode = args.episode === undefined ? null : Number(args.episode);
  if (episode !== null && (!Number.isInteger(episode) || episode < 1 || type !== 'EPISODE')) fail('--episode는 --type=EPISODE에서 1 이상의 정수예요.');
  let assume = null;
  if (args.assume !== undefined) {
    const match = /^(POS|NEG|MIXED|NONE):(0(\.\d+)?|1(\.0+)?)$/.exec(String(args.assume));
    if (!match) fail('--assume은 NEG:0.92 같은 형식이에요.');
    assume = { label: match[1], confidence: Number(match[2]) };
  }
  return {
    userId: String(args.user),
    contentId: args.content === undefined ? null : String(args.content),
    simulate: simulate ? { text: args.text === undefined ? null : String(args.text), emotionId, type, episode, assume } : null,
    forceFlags: Boolean(args['force-flags']),
    explore: !args['no-explore'],
    json: Boolean(args.json),
  };
};

// ── flags ──
const flagsOf = (env, force) => {
  const { readConfig } = require('../services/reviewSentiment');
  const config = readConfig(env);
  const flags = {
    useInReco: config.useInReco, overrideIcon: config.overrideIcon,
    minConfidence: config.minConfidence, overrideMinConfidence: config.overrideMinConfidence,
  };
  return force ? { ...flags, useInReco: true, overrideIcon: true, forced: true } : { ...flags, forced: false };
};
const OFF = (flags) => ({ ...flags, useInReco: false, overrideIcon: false });

// ── errors: which step failed ──
// Every DB/OpenAI step runs through step(name, fn); a failure carries error.stage so the CLI can say
// which query failed (with err.code / err.sqlMessage, never the parameters).
const step = async (stage, fn) => {
  try {
    return await fn();
  } catch (error) {
    if (error && typeof error === 'object' && !error.stage) error.stage = stage;
    throw error;
  }
};
// MySQL quotes the SQL near the error; mysql2 query() has the parameters inlined there, so numbers
// and quoted values inside that part are replaced (SQL constants of this feature are kept).
// Secrets, phones and e-mails are masked as in the logs.
const KEPT_LITERALS = /^'(OVERALL|EPISODE|SCENE|POS|NEG|MIXED|NONE|rule:short-text)'$/;
const safeSqlMessage = (message) => {
  if (typeof message !== 'string' || !message) return null;
  const { redactText } = require('../utils/redact');
  const masked = message.replace(/near '([\s\S]*)' at line (\d+)/, (match, near, line) => {
    const cleaned = near
      .replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/g, (quoted) => (KEPT_LITERALS.test(quoted) ? quoted : '?'))
      .replace(/\b\d+(?:\.\d+)?\b/g, (n) => (n === '256' ? n : '?'));
    return `near '${cleaned}' at line ${line}`;
  });
  return redactText(masked.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[EMAIL]')).slice(0, 400);
};
const describeFailure = (error) => {
  const code = error?.code && /^[A-Z][A-Z0-9_]{1,63}$/.test(error.code) ? error.code : error?.name || 'Error';
  if (code === 'USAGE' || code === 'READ_ONLY_GUARD') return error.message;
  const parts = [`확인 실패${error?.stage ? ` [${error.stage}]` : ''}: ${code}`];
  if (Number.isInteger(error?.errno)) parts.push(`errno ${error.errno}`);
  const sqlMessage = safeSqlMessage(error?.sqlMessage);
  if (sqlMessage) parts.push(sqlMessage);
  return parts.join(' | ');
};

// ── SQL this script sends itself (repository queries: repositories/exploreRepository.js) ──
const SQL = Object.freeze({
  recordedContents: `SELECT content_id FROM overall_review WHERE user_id = ? AND deleted_at IS NULL
       UNION SELECT content_id FROM episode_record WHERE user_id = ? AND deleted_at IS NULL
       UNION SELECT content_id FROM scene_record WHERE user_id = ? AND deleted_at IS NULL`,
  contentTitles: (count) => `SELECT content_id, title, content_type, tmdb_id FROM content WHERE content_id IN (${Array.from({ length: count }, () => '?').join(',')})`,
  // lag_seconds, not lag: LAG is a reserved word (window function) since MySQL 8.0.2.
  analysisLag: (() => {
    const part = (type, table, id, text) => `
    SELECT TIMESTAMPDIFF(SECOND, COALESCE(r.updated_at, r.created_at), s.analyzed_at) AS lag_seconds
    FROM review_text_sentiment s
    INNER JOIN ${table} r ON s.record_type = '${type}' AND r.${id} = s.record_id AND r.user_id = s.user_id
      AND r.deleted_at IS NULL AND s.text_hash = SHA2(COALESCE(r.${text}, ''), 256)
    WHERE s.user_id = ? AND s.model <> 'rule:short-text'`;
    return `${part('OVERALL', 'overall_review', 'overall_review_id', 'review_text')} UNION ALL ${part('EPISODE', 'episode_record', 'episode_record_id', 'review_text')}`;
  })(),
  maxEpisode: 'SELECT MAX(episode_number) AS max_episode FROM episode_record WHERE user_id = ? AND content_id = ? AND deleted_at IS NULL',
});

// ── data (read only) ──
const readUserData = async ({ explore, db, userId }) => {
  const [emotionRows, statusRows, sentimentRows, [recordRows]] = await Promise.all([
    step('emotion_records', () => explore.getEmotionRecords(userId, SEED_ROWS)),
    step('seed_statuses', () => explore.getSeedStatuses(userId)),
    step('text_sentiment_records', () => explore.getTextSentimentRecords(userId, SEED_ROWS, { includeIconRecords: true })),
    step('recorded_contents', () => db.query(SQL.recordedContents, [userId, userId, userId])),
  ]);
  return { emotionRows, statusRows, sentimentRows, recordedIds: recordRows.map((row) => String(row.content_id)) };
};

const readTitles = async (db, contentIds) => {
  if (!contentIds.length) return new Map();
  const [rows] = await step('content_titles', () => db.query(SQL.contentTitles(contentIds.length), contentIds));
  return new Map(rows.map((row) => [String(row.content_id), row]));
};

// Analysis delay of the user's current results: seconds from the record's last save to analyzed_at.
// Up to LAG_REALTIME_MAX_SECONDS counts as a save-time analysis; the rest (backfill, a later save
// without a text change) is only counted.
const readLag = async (db, userId) => {
  try {
    const [rows] = await step('analysis_lag', () => db.query(SQL.analysisLag, [userId, userId]));
    const lags = rows.map((row) => Number(row.lag_seconds)).filter(Number.isFinite);
    const realtime = lags.filter((lag) => lag >= 0 && lag <= LAG_REALTIME_MAX_SECONDS).sort((a, b) => a - b);
    const at = (q) => (realtime.length ? realtime[Math.min(realtime.length - 1, Math.floor(q * realtime.length))] : null);
    return { analyzed: lags.length, realtime: realtime.length, medianSeconds: at(0.5), p90Seconds: at(0.9), maxSeconds: realtime.length ? realtime[realtime.length - 1] : null, other: lags.length - realtime.length };
  } catch (error) {
    if (error.code === 'ER_NO_SUCH_TABLE') return { tableMissing: true };
    throw error;
  }
};

// ── simulation: one new record of the content ──
const SIM_ID = 'SIMULATED';
const simulatedData = (data, { contentId, info, type, emotionId, episode, sentiment, now = new Date() }) => {
  const base = {
    content_id: Number(contentId), title: info?.title ?? null, content_type: info?.content_type ?? null, tmdb_id: info?.tmdb_id ?? null,
    source: type, record_id: SIM_ID, episode_number: type === 'EPISODE' ? episode : null, created_at: now, recorded_at: now,
  };
  const emotionRows = emotionId ? [{ ...base, emotion_id: emotionId }, ...data.emotionRows] : data.emotionRows;
  const sentimentRows = ['POS', 'NEG', 'MIXED'].includes(sentiment.label)
    ? [{ ...base, label: sentiment.label, confidence: sentiment.confidence, has_icon: emotionId ? 1 : 0 }, ...data.sentimentRows]
    : data.sentimentRows;
  let statusRows = data.statusRows;
  if (type === 'OVERALL') {
    const found = statusRows.some((row) => String(row.content_id) === String(contentId));
    statusRows = found
      ? statusRows.map((row) => (String(row.content_id) === String(contentId) ? { ...row, has_overall_review: 1 } : row))
      : [...statusRows, { content_id: Number(contentId), watch_status: null, completed_at: null, has_overall_review: 1 }];
  }
  return { ...data, emotionRows, sentimentRows, statusRows, recordedIds: [...new Set([...data.recordedIds, String(contentId)])] };
};

// ── judgement ──
const analyze = (data, flags) => {
  const seeds = require('../services/seedEligibility');
  const emotionMapping = require('../config/emotionMapping.json');
  const policy = seeds.buildSeedPolicy(seeds.seedPolicyInputs(data, flags, flags.useInReco || flags.overrideIcon ? data.sentimentRows : null));
  const mapped = (id) => Boolean(emotionMapping.emotions[String(id)]);
  const emotionSeedIds = policy.emotionSeeds.filter((seed) => mapped(seed.emotion_id)).map((seed) => String(seed.content_id));
  const rawText = new Map(data.sentimentRows.map((row) => [`${row.source === 'OVERALL' ? 'OVERALL' : 'EPISODE'}:${row.record_id}`, row]));
  const explained = new Map(policy.explain().map((content) => [content.contentId, content]));
  const ids = [...new Set([...data.recordedIds, ...data.emotionRows.map((row) => String(row.content_id)), ...data.sentimentRows.map((row) => String(row.content_id))])];
  const contents = ids.map((contentId) => {
    const c = explained.get(contentId) || {
      contentId, impression: 'NONE', emotionId: null, emotionAllowed: false, otherAllowed: true, decidedBy: null, rule: 'NO_EMOTION', records: [], status: null, pos: null, total: null, ratio: null,
    };
    const watchStatus = c.status?.watchStatus ?? null;
    const considered = c.records.filter((record) => record.weight !== null);
    const reasons = [];
    if (['DROPPED', 'NOT_INTERESTED'].includes(watchStatus)) reasons.push(`WATCH_STATUS:${watchStatus}`);
    if (c.impression === 'UNDECIDED') {
      if (c.rule === 'LAST_NEG') {
        const last = [...considered].sort((a, b) => a.weight - b.weight).pop();
        reasons.push(last?.fromText ? 'LAST_RECORD_NEG_TEXT' : 'LAST_RECORD_NEG');
      } else reasons.push('POSITIVE_RATIO_LOW');
    }
    if (c.impression === 'INTENSE' && !c.otherAllowed && !reasons.length) reasons.push('INTENSE_NOT_FINISHED');
    if (considered.some((record) => record.overridden)) reasons.push('SENTIMENT_OVERRIDE');
    if (considered.some((record) => record.fromText)) reasons.push('TEXT_SENTIMENT');
    const emotionReasons = [];
    if (!c.emotionAllowed) {
      if (c.impression === 'NONE') emotionReasons.push('NO_EMOTION_ICON');
      else emotionReasons.push(...reasons.filter((reason) => reason !== 'TEXT_SENTIMENT' || c.impression !== 'POSITIVE'));
    } else if (c.emotionId === null) emotionReasons.push('NO_TITLE_EMOTION');
    else if (!mapped(c.emotionId)) emotionReasons.push('EMOTION_NOT_MAPPED');
    return {
      contentId,
      impression: c.impression,
      emotionId: c.emotionId,
      decidedBy: c.decidedBy,
      rule: c.rule,
      pos: c.pos,
      total: c.total,
      ratio: c.ratio,
      watchStatus,
      anchorAllowed: c.otherAllowed,
      emotionAnchor: emotionSeedIds.includes(contentId),
      reasons: c.otherAllowed ? reasons.filter((reason) => ['SENTIMENT_OVERRIDE', 'TEXT_SENTIMENT'].includes(reason)) : reasons,
      emotionReasons: emotionSeedIds.includes(contentId) ? [] : emotionReasons,
      records: c.records.map((record) => {
        const text = rawText.get(`${record.source}:${record.id}`);
        return {
          source: record.source,
          recordId: String(record.id),
          episodeNumber: record.episodeNumber,
          emotions: record.emotionIds.map((id) => EMOTION_NAMES[id] || String(id)),
          iconKind: record.iconKind,
          text: text ? { label: text.label, confidence: Number(text.confidence) } : null,
          overridden: record.overridden,
          fromText: record.fromText,
          kind: record.kind,
          weight: record.weight,
        };
      }),
    };
  });
  return { contents, emotionSeedIds, blockedAnchorIds: policy.blockedAnchorIds.map(String) };
};

// Before (no sentiment) vs with the flags: per content, anchor / emotion anchor changed?
const withBaseline = (data, flags) => {
  const current = analyze(data, flags);
  const baseline = analyze(data, OFF(flags));
  const before = new Map(baseline.contents.map((c) => [c.contentId, c]));
  current.contents.forEach((c) => {
    const b = before.get(c.contentId);
    c.changedBySentiment = Boolean(b) && (b.anchorAllowed !== c.anchorAllowed || b.emotionAnchor !== c.emotionAnchor || b.impression !== c.impression);
    c.withoutSentiment = b ? { impression: b.impression, anchorAllowed: b.anchorAllowed, emotionAnchor: b.emotionAnchor } : null;
  });
  return current;
};

// ── explore run (read only, like scripts/diagnose_explore.cjs) ──
const makeCache = () => {
  const store = new Map();
  return { get: (key) => (store.has(key) ? store.get(key) : null), set: (key, value) => store.set(key, value) };
};
const injectExplore = (explore, sim) => new Proxy(explore, {
  get(target, name) {
    if (name === 'getEmotionRecords') return async () => sim.emotionRows;
    if (name === 'getSeedStatuses') return async () => sim.statusRows;
    if (name === 'getTextSentimentRecords') {
      return async (userId, limit, options) => (options?.includeIconRecords ? sim.sentimentRows : sim.sentimentRows.filter((row) => Number(row.has_icon) !== 1));
    }
    const value = target[name];
    return typeof value === 'function' ? value.bind(target) : value;
  },
});
const runExplore = async ({ userId, deps, flags, sim = null }) => {
  const { buildHomeRows } = require('../services/homeRows');
  const { createHomeCommonRows } = require('../services/homeCommonRows');
  const { createInterestedSimilarContents } = require('../services/interestedSimilarContents');
  const { createExploreService } = require('../services/exploreService');
  const { createExploreOtt } = require('../services/exploreOtt');
  const { createContentFacts } = require('../services/contentFacts');
  const { createRecommendationCopy } = require('../services/recommendationCopy');
  const seedEligibility = require('../services/seedEligibility');
  const emotionMapping = require('../config/emotionMapping.json');

  const copy = createRecommendationCopy(require('../config/recommendationCopy.json'), { rotation: false });
  const homeCopy = copy.forScope('home');
  const facts = createContentFacts({ cache: makeCache() });
  const [user, onboarding] = await Promise.all([deps.homeRepository.getUserById(userId), deps.onboardingAdapter.getOnboardingPreferences(userId)]);
  const rows = await buildHomeRows({
    userId, user, onboarding, repository: deps.homeRepository, copy: homeCopy, cache: makeCache(), facts,
    commonRows: createHomeCommonRows({ repository: deps.homeRepository, cache: makeCache(), limit: homeCopy.candidateLimit, facts }),
    interestedSimilar: createInterestedSimilarContents({ repository: deps.homeRepository, cache: makeCache(), facts }),
  });
  const homeShown = new Set(rows.flatMap((row) => row.items.map((item) => String(item.contentId))));
  const explore = sim ? injectExplore(deps.exploreRepository, sim) : deps.exploreRepository;
  let policy = null;
  let storyAnchors = null;
  const service = createExploreService({
    copy: copy.forScope('explore'),
    repository: deps.homeRepository,
    explore,
    onboardingAdapter: deps.onboardingAdapter,
    ott: createExploreOtt({ repository: explore, cache: makeCache() }),
    getSimilarByGroup: deps.getSimilarByGroup,
    cache: makeCache(),
    getHomeShownIds: () => [...homeShown],
    facts,
    seeds: { ...seedEligibility, buildSeedPolicy: (args) => { policy = seedEligibility.buildSeedPolicy(args); return policy; } },
    reviewSentimentConfig: () => flags,
    warn: () => {},
    random: () => 0,
    trace: (event, details) => { if (event === 'story_anchors') storyAnchors = details; },
  });
  const view = await service.getExploreView({ userId: String(userId) });
  return {
    sections: Object.fromEntries(view.sections.filter((s) => SECTION_KEYS.includes(s.key))
      .map((s) => [s.key, { status: s.status, anchorContentId: s.anchor?.contentId === undefined || s.anchor?.contentId === null ? null : String(s.anchor.contentId) }])),
    blockedAnchorIds: policy ? policy.blockedAnchorIds.map(String) : null,
    emotionSeedIds: policy ? policy.emotionSeeds.filter((seed) => emotionMapping.emotions[String(seed.emotion_id)]).map((seed) => String(seed.content_id)) : null,
    storyAnchorIds: storyAnchors ? storyAnchors.anchors.map((a) => String(a.anchorContentId)) : null,
    storyChosen: storyAnchors && storyAnchors.chosenIndex !== null ? String(storyAnchors.anchors[storyAnchors.chosenIndex].anchorContentId) : null,
  };
};
const exploreFor = (run, contentId) => (run ? {
  blocked: run.blockedAnchorIds ? run.blockedAnchorIds.includes(contentId) : null,
  emotionSeedRank: run.emotionSeedIds ? run.emotionSeedIds.indexOf(contentId) + 1 || null : null,
  emotionSeedCount: run.emotionSeedIds ? run.emotionSeedIds.length : null,
  storyCandidate: run.storyAnchorIds ? run.storyAnchorIds.includes(contentId) : null,
  storyCandidateIds: run.storyAnchorIds,
  anchorIn: SECTION_KEYS.filter((key) => run.sections[key]?.anchorContentId === contentId),
  sections: run.sections,
} : null);

// ── the whole check (dependencies injectable for tests) ──
const verify = async ({ options, deps, env = process.env }) => {
  const { userId, contentId, simulate } = options;
  const flags = flagsOf(env, options.forceFlags);
  const data = await readUserData({ explore: deps.exploreRepository, db: deps.db, userId });
  const report = { userId, flags, lag: await readLag(deps.db, userId) };
  const current = withBaseline(data, flags);
  const titleIds = [...new Set([...current.contents.map((c) => c.contentId), ...(contentId ? [contentId] : [])])];
  const titles = await readTitles(deps.db, titleIds);
  const titled = (c) => ({ ...c, title: titles.get(c.contentId)?.title ?? null });
  report.contents = current.contents.map(titled);
  report.summary = {
    contents: current.contents.length,
    anchorAllowed: current.contents.filter((c) => c.anchorAllowed).length,
    emotionAnchors: current.emotionSeedIds.length,
    changedBySentiment: current.contents.filter((c) => c.changedBySentiment).length,
  };
  if (!contentId) return report;

  const target = report.contents.find((c) => c.contentId === contentId) || null;
  report.target = { contentId, title: titles.get(contentId)?.title ?? null, recorded: data.recordedIds.includes(contentId), before: target };
  let sim = null;
  if (simulate) {
    let sentiment;
    if (simulate.assume) {
      sentiment = { ...simulate.assume, source: 'assume' };
    } else {
      const { prepareText } = require('../services/reviewSentiment');
      const prepared = prepareText(simulate.text);
      sentiment = prepared === null
        ? { label: 'NONE', confidence: null, source: 'short-text' }
        : { ...(await step('openai_classify', () => deps.classifier.classify(prepared))), source: 'openai' };
    }
    let episode = simulate.episode;
    if (simulate.type === 'EPISODE' && episode === null) {
      const [[row]] = await step('max_episode', () => deps.db.query(SQL.maxEpisode, [userId, contentId]));
      episode = Number(row?.max_episode || 0) + 1;
    }
    sim = simulatedData(data, { contentId, info: titles.get(contentId), type: simulate.type, emotionId: simulate.emotionId, episode, sentiment });
    const after = withBaseline(sim, flags).contents.find((c) => c.contentId === contentId);
    report.simulation = {
      type: simulate.type,
      emotion: simulate.emotionId ? EMOTION_NAMES[simulate.emotionId] : null,
      episodeNumber: simulate.type === 'EPISODE' ? episode : null,
      sentiment: { label: sentiment.label, confidence: sentiment.confidence ?? null, source: sentiment.source, model: sentiment.model ?? null },
      after: after ? titled(after) : null,
    };
  }
  if (options.explore) {
    const before = await step('explore_before', () => deps.runExplore({ userId, deps, flags }));
    report.explore = {
      similarityProvider: deps.similarityProvider?.() ?? null,
      before: exploreFor(before, contentId),
      after: sim ? exploreFor(await step('explore_after', () => deps.runExplore({ userId, deps, flags, sim })), contentId) : null,
      note: sim && !report.target.recorded
        ? '이 작품은 아직 기록이 없어 유사도 모델(TF-IDF)이 기준작으로 읽지 않아요. 시뮬레이션의 이야기·배우·장르 후보에는 반영되지 않아요.'
        : null,
    };
  }
  return report;
};

// ── text output ──
const yes = (value) => (value === null || value === undefined ? '-' : value ? 'O' : 'X');
const reasonText = (reasons) => reasons.map((reason) => {
  const [code, detail] = reason.split(':');
  return detail ? `${REASON_LABELS[code] || code} ${detail}` : (REASON_LABELS[code] || code);
}).join(', ') || '-';
const contentLine = (c) => `${c.contentId}\t${c.title ?? '-'}\t${IMPRESSION_LABELS[c.impression] || c.impression}\t기준작 ${yes(c.anchorAllowed)}\t감정섹션 ${yes(c.emotionAnchor)}\t${c.changedBySentiment ? '감상평으로 바뀜' : ''}\t제외 이유: ${reasonText(c.reasons)}${c.emotionAnchor ? '' : ` / 감정섹션 아님: ${reasonText(c.emotionReasons)}`}`;
const detailLines = (c) => {
  if (!c) return ['  (이 사용자의 기록 없음: 기준작 대상 아님)'];
  const lines = [];
  // Overall reviews first, then episodes by episode number.
  const order = (r) => (r.source === 'OVERALL' ? -1 : Number(r.episodeNumber ?? 0));
  for (const r of [...c.records].sort((a, b) => order(a) - order(b))) {
    lines.push(`  - ${r.source === 'OVERALL' ? '총평' : `회차 ${r.episodeNumber ?? '?'}`}${r.recordId === SIM_ID ? ' (시뮬레이션)' : ''}: 아이콘 [${r.emotions.join(',') || '없음'}] → ${r.iconKind}`
      + `, 감상평 ${r.text ? `${r.text.label} ${r.text.confidence}` : '-'}`
      + `${r.overridden ? ', 보정 적용 → MIXED' : ''}${r.fromText ? ', 감상평 판정 사용' : ''}`
      + `, 최종 ${r.kind}${r.weight !== null ? `, 가중치 ${r.weight}` : ', 계산 제외'}`);
  }
  const how = c.decidedBy === 'OVERALL_ICON' ? '아이콘 있는 최신 총평 단독' : c.decidedBy === 'OVERALL_TEXT' ? '감상평 판정 총평 단독' : c.decidedBy === 'EPISODES' ? '회차 기록 가중치' : '감정 기록 없음';
  const ratio = c.rule === 'RATIO' ? `, 긍정 ${c.pos}/${c.total} = ${c.ratio === null ? '-' : c.ratio.toFixed(2)} (기준 0.6)` : c.rule === 'LAST_NEG' ? ', 마지막 기록이 NEG' : c.rule === 'ALL_INTENSE' ? ', 모두 강한 감정' : '';
  lines.push(`  결정: ${how}${ratio} → ${IMPRESSION_LABELS[c.impression] || c.impression}${c.watchStatus ? ` (시청 상태 ${c.watchStatus})` : ''}`);
  lines.push(`  기준작(배우·이야기·장르) ${yes(c.anchorAllowed)}, 감정 섹션 ${yes(c.emotionAnchor)}${c.emotionId ? ` (제목 감정 ${EMOTION_NAMES[c.emotionId]})` : ''}`);
  if (!c.anchorAllowed || c.reasons.length) lines.push(`  이유: ${reasonText(c.reasons)}`);
  if (c.withoutSentiment) lines.push(`  감상평 규칙이 없을 때: ${IMPRESSION_LABELS[c.withoutSentiment.impression]}, 기준작 ${yes(c.withoutSentiment.anchorAllowed)}, 감정 섹션 ${yes(c.withoutSentiment.emotionAnchor)}${c.changedBySentiment ? '  ← 감상평 규칙으로 바뀜' : ''}`);
  return lines;
};
const exploreLines = (label, e) => {
  if (!e) return [];
  const sections = SECTION_KEYS.map((key) => `${key.replace('RECORD_', '')} ${e.sections[key]?.status ?? '-'}${e.sections[key]?.anchorContentId ? `(기준작 ${e.sections[key].anchorContentId})` : ''}`).join(', ');
  return [
    `  [${label}] 제외 목록 ${yes(e.blocked)} / 이야기 기준작 후보(최대 5) ${yes(e.storyCandidate)} [${(e.storyCandidateIds || []).join(', ') || '-'}]`
      + ` / 감정 섹션 후보 ${e.emotionSeedRank ? `${e.emotionSeedRank}번째/${e.emotionSeedCount}` : `X (${e.emotionSeedCount ?? '-'}개 중)`}`
      + ` / 실제 기준작으로 쓰인 섹션: ${e.anchorIn.join(', ') || '없음'}`,
    `    섹션: ${sections}`,
  ];
};
const format = (report) => {
  const f = report.flags;
  const lines = [
    `플래그${f.forced ? ' (--force-flags로 켠 상태 가정)' : ' (.env 값)'}: USE_IN_RECO=${f.useInReco}, OVERRIDE_ICON=${f.overrideIcon} (보정 기준 ${f.overrideMinConfidence}, 텍스트 기준 ${f.minConfidence})`,
  ];
  const lag = report.lag;
  lines.push(lag.tableMissing ? '감상평 분석 지연: review_text_sentiment 테이블 없음'
    : `감상평 분석 지연(이 사용자, 현재 결과 ${lag.analyzed}건): 저장 직후 분석 ${lag.realtime}건, 중앙값 ${lag.medianSeconds ?? '-'}초, 90% ${lag.p90Seconds ?? '-'}초, 최대 ${lag.maxSeconds ?? '-'}초 (그 외 백필 등 ${lag.other}건)`);
  lines.push(`기록한 작품 ${report.summary.contents}개: 기준작 가능 ${report.summary.anchorAllowed}, 감정 섹션 후보 ${report.summary.emotionAnchors}, 감상평 규칙으로 바뀐 작품 ${report.summary.changedBySentiment}`);
  lines.push('content_id\t제목\t판정\t기준작\t감정섹션\t\t이유');
  report.contents.forEach((c) => lines.push(contentLine(c)));
  if (report.target) {
    lines.push('', `=== 작품 ${report.target.contentId} ${report.target.title ?? ''} 계산 과정 (현재)`);
    lines.push(...detailLines(report.target.before));
  }
  if (report.simulation) {
    const s = report.simulation;
    lines.push('', `=== 시뮬레이션: ${s.type === 'OVERALL' ? '총평' : `회차 ${s.episodeNumber}`} 추가, 아이콘 ${s.emotion ?? '없음'}, 감상평 판정 ${s.sentiment.label} ${s.sentiment.confidence ?? '-'} (${s.sentiment.source}${s.sentiment.model ? `, ${s.sentiment.model}` : ''}, 저장 안 함)`);
    lines.push(...detailLines(s.after));
    const b = report.target.before;
    const a = s.after;
    lines.push(`  전→후: 판정 ${b ? IMPRESSION_LABELS[b.impression] : '-'} → ${a ? IMPRESSION_LABELS[a.impression] : '-'}, 기준작 ${yes(b?.anchorAllowed)} → ${yes(a?.anchorAllowed)}, 감정 섹션 ${yes(b?.emotionAnchor)} → ${yes(a?.emotionAnchor)}`);
  }
  if (report.explore) {
    lines.push('', `=== 추천 탭 실제 계산 (유사도 provider: ${report.explore.similarityProvider ?? '-'})`);
    lines.push(...exploreLines('현재', report.explore.before));
    lines.push(...exploreLines('시뮬레이션 후', report.explore.after));
    if (report.explore.note) lines.push(`  참고: ${report.explore.note}`);
  }
  return lines.join('\n');
};

// ── CLI ──
const main = async () => {
  process.env.LOG_FILE_ENABLED = 'false';
  require('../config/env').loadEnv();
  const options = parseArgs(process.argv.slice(2));
  const { guardPool, createMeter } = require('./diagnose_explore.cjs');
  const pool = require('../config/db');
  guardPool(pool, createMeter());
  const { createHomeRepository } = require('../repositories/homeRepository');
  const { createExploreRepository } = require('../repositories/exploreRepository');
  const similarByGroup = require('../services/similarByGroup');
  const homeRepository = createHomeRepository(pool);
  homeRepository.upsertTmdbContents = async () => {}; // write on the explore path: skipped
  const exploreRepository = createExploreRepository(pool);
  exploreRepository.insertContentOtt = async () => {}; // write on the explore path: skipped
  const { createSentimentClassifier } = require('../services/reviewSentiment');
  try {
    if (options.explore && options.contentId) await similarByGroup.initializeSimilarityProvider();
    const report = await verify({
      options,
      deps: {
        db: pool, homeRepository, exploreRepository,
        onboardingAdapter: require('../services/homeOnboardingAdapter'),
        getSimilarByGroup: similarByGroup.getSimilarByGroup,
        similarityProvider: () => similarByGroup.similarityProviderHealth(),
        classifier: createSentimentClassifier(),
        runExplore,
      },
    });
    console.log(options.json ? JSON.stringify(report, null, 2) : format(report));
  } finally {
    await Promise.resolve().then(() => similarByGroup.closeSimilarityProvider?.()).catch(() => {});
    await pool.end().catch(() => {});
  }
};

if (require.main === module) {
  main().then(() => process.exit(0), (error) => {
    console.error(describeFailure(error));
    process.exit(1);
  });
}

module.exports = {
  parseArgs, flagsOf, analyze, withBaseline, simulatedData, verify, format, injectExplore, exploreFor, readLag, SIM_ID,
  SQL, step, safeSqlMessage, describeFailure,
};
