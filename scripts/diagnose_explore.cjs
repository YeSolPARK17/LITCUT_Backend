// Read-only diagnosis of the explore tab (GET /api/recommendations/explore) for one user: where each
// section's candidates are lost, before and after the home rows went from 10/5 to 20/10.
//
// Usage (repository root, on the server):
//   node scripts/diagnose_explore.cjs --user=<id>                           RECORD_STORY read 30 vs 100 (default)
//   node scripts/diagnose_explore.cjs --user=<id> --story-limits=30,50,100  any RECORD_STORY reads (1..100)
//   node scripts/diagnose_explore.cjs --user=<id> --compare=home            home rows 10/5 vs 20/10
//   add --json for JSON
//
// - DB: read only. Every statement through config/db must be a SELECT (anything else is refused
//   before it reaches MySQL) and each connection is set to READ ONLY. The two writes on this path
//   (TMDB works upserted into content, OTT links into content_ott) are replaced by no-ops, so TMDB
//   works not yet in the DB count as "정보 없음" here (the server would store them).
// - Prints counts only: no titles, no content IDs, no user data.
// - Home is built first in the same process (as the app opens home before explore). Each run differs
//   in one setting only: the RECORD_STORY read (EXPLORE_STORY_SIMILAR_LIMIT) or, with --compare=home,
//   the home limits (10 computed / 5 shown vs 20 / 10). Item rotation is off so runs are comparable.
// - TMDB and the similarity provider are called as the server calls them (read only).
// - The cache the server keeps between requests is empty here (each run starts cold), so TMDB lookups
//   the server already cached are made again.

const SECTION_LABELS = {
  ONBOARDING_GENRE: '취향 장르',
  RECORD_PEOPLE: '배우',
  RECORD_STORY: '이야기',
  RECORD_GENRE: '장르(기록 기준)',
  RECORD_EMOTION: '감정',
};
const SECTION_ORDER = Object.keys(SECTION_LABELS);
const POOL_SIZE = 20; // services/exploreService.js
const MIN_SECTION_ITEMS = 3; // services/exploreService.js
const READ_ONLY_SQL = /^\s*(\(\s*)*(SELECT|WITH|SHOW|SET SESSION TRANSACTION READ ONLY)\b/i;

const makeCache = () => {
  const store = new Map();
  return { get: (key) => (store.has(key) ? store.get(key) : null), set: (key, value) => store.set(key, value) };
};
const ids = (rows, key = 'content_id') => rows.map((row) => String(row[key]));

// ── Trace of one explore request, built from the dependencies the service calls ──
// An "attempt" is one pass through the service's finalize(): the rows fetched for it, then the card
// filter (title -> animation -> age rule), the home filter, the pool cut and the OTT filter
// (the order since 2026-11-21: home works leave before the pool cut).
const createTracer = () => {
  const t = { section: null, attempts: [], sections: {}, pending: null };
  const sectionInfo = (key) => {
    t.sections[key] ||= { provider: {}, fallback: false };
    return t.sections[key];
  };
  t.flush = () => {
    if (t.pending?.filtered) t.attempts.push(t.pending);
    t.pending = null;
  };
  t.setSection = (key) => {
    if (t.section === key) return;
    t.flush();
    t.section = key;
    sectionInfo(key);
  };
  t.attempt = () => {
    if (!t.pending || t.pending.filtered) {
      t.flush();
      t.pending = {
        section: t.section, requested: 0, requestedIds: [], rows: [], dbMissing: 0, notInDb: 0, preExcluded: [],
        titleCalls: 0, titleNull: 0, titleIds: [], noTitleIds: [], ageIn: 0, ageInIds: [], ageOutIds: [], ott: null, filtered: false,
      };
    }
    return t.pending;
  };
  t.sectionInfo = sectionInfo;
  return t;
};

// Wrappers: the explore service gets these instead of the real dependencies; each passes the call
// through and records counts.
const wrapHomeRepository = (repository, t) => new Proxy(repository, {
  get(target, name) {
    if (name === 'getCardsByIds') {
      return async (requested = []) => {
        const rows = await target.getCardsByIds(requested);
        if (!t.section) return rows;
        const attempt = t.attempt();
        attempt.requested += requested.length;
        attempt.requestedIds.push(...requested.map(String));
        attempt.dbMissing += requested.length - rows.length;
        attempt.rows.push(...rows);
        return rows;
      };
    }
    if (name === 'getOnboardingCandidates') {
      return async (args) => {
        const rows = await target.getOnboardingCandidates(args);
        if (!t.section) return rows;
        const attempt = t.attempt();
        // The query already leaves out recorded/liked/earlier works; ask once more without that to count them.
        const raw = await target.getOnboardingCandidates({ ...args, excludeIds: [] });
        const excluded = new Set((args.excludeIds || []).map(String));
        attempt.preExcluded.push(...ids(raw).filter((id) => excluded.has(id)));
        attempt.requested += rows.length;
        attempt.requestedIds.push(...ids(rows));
        attempt.rows.push(...rows);
        return rows;
      };
    }
    if (name === 'findContentIdsByTmdbIds') {
      return async (args) => {
        const found = await target.findContentIdsByTmdbIds(args);
        if (t.section) t.attempt().notInDb += Math.max(0, (args.tmdbIds || []).length - found.length);
        return found;
      };
    }
    if (name === 'upsertTmdbContents') return async () => {};
    return target[name];
  },
});

const wrapExploreRepository = (repository, t) => new Proxy(repository, {
  get(target, name) {
    if (name === 'getGenres') {
      return async (...args) => { t.setSection('ONBOARDING_GENRE'); return target.getGenres(...args); };
    }
    if (name === 'getRecordAnchors') {
      return async (...args) => {
        t.setSection('RECORD_GENRE');
        t.sectionInfo('RECORD_GENRE').fallback = true;
        return target.getRecordAnchors(...args);
      };
    }
    if (name === 'getSameGenreContentIds') {
      return async (args) => {
        const rows = await target.getSameGenreContentIds(args);
        const raw = await target.getSameGenreContentIds({ ...args, excludeIds: [] });
        const excluded = new Set((args.excludeIds || []).map(String));
        t.attempt().preExcluded.push(...ids(raw).filter((id) => excluded.has(id)));
        return rows;
      };
    }
    if (name === 'insertContentOtt') return async () => {};
    return target[name];
  },
});

const wrapSimilar = (getSimilarByGroup, t) => async (args) => {
  t.setSection(`RECORD_${args.group}`);
  const rows = await getSimilarByGroup(args);
  // Results without the "already recorded / shown" exclusion, to count what the provider left out.
  const raw = await getSimilarByGroup({ ...args, excludeContentIds: [] });
  const excluded = new Set((args.excludeContentIds || []).map(String));
  t.sectionInfo(t.section).limit = args.limit;
  t.sectionInfo(t.section).provider[args.contentType] = {
    returned: rows.length,
    preExcluded: ids(raw, 'contentId').filter((id) => excluded.has(id)),
  };
  return rows;
};

const wrapDiscover = (discover, t) => async (args) => {
  // Discover after the record sections is the emotion section (onboarding discovers come first).
  if (t.section && t.section !== 'ONBOARDING_GENRE') t.setSection('RECORD_EMOTION');
  return discover(args);
};

const wrapFacts = (facts, t) => ({
  ...facts,
  displayTitle: (row) => {
    const title = facts.displayTitle(row);
    if (t.pending && !t.pending.filtered) {
      t.pending.titleCalls += 1;
      t.pending.titleIds.push(String(row.content_id));
      if (!title) {
        t.pending.titleNull += 1;
        t.pending.noTitleIds.push(String(row.content_id));
      }
    }
    return title;
  },
});

const wrapAges = (ages, t) => ({
  ...ages,
  ruleFor: (...args) => ages.ruleFor(...args),
  order: async (rows, rule, repository) => {
    const out = await ages.order(rows, rule, repository);
    if (t.section) {
      const attempt = t.attempt();
      attempt.ageIn = rows.length;
      attempt.ageInIds = ids(rows);
      attempt.ageOutIds = ids(out);
      attempt.filtered = true;
    }
    return out;
  },
});

const wrapOtt = (ott, t) => ({
  ...ott,
  classify: async (cards, userOtt, options) => {
    const statuses = await ott.classify(cards, userOtt, options);
    // finalize may classify twice (without home works, then with them): keep every answer.
    if (t.pending?.filtered) {
      t.pending.ott ||= { statuses: new Map() };
      for (const [id, value] of statuses) t.pending.ott.statuses.set(String(id), value);
    }
    return statuses;
  },
});

// ── Counting ──
// Where an excluded work belongs (first match wins): shown by an earlier section, recorded, not
// interested, another status row (보고싶어요·보는 중·다 봄·하차·좋아요), an onboarding liked title, the anchor.
const createClassifier = ({ usedBefore, user }) => (id) => {
  if (usedBefore.has(id)) return 'shownEarlier';
  if (user.recorded.has(id)) return 'recorded';
  if (user.notInterested.has(id)) return 'notInterested';
  if (user.otherStatus.has(id)) return 'statusOnly';
  if (user.liked.has(id)) return 'liked';
  return 'anchorOrOther';
};

const emptyCounts = () => ({
  initial: 0, final: 0,
  shownOnHome: 0, shownEarlier: 0, recorded: 0, statusOnly: 0, notInterested: 0, age19: 0,
  notInDb: 0, dbMissing: 0, noTitle: 0,
  otherGroup: 0, duplicate: 0, liked: 0, anchorOrOther: 0, animation: 0, poolCut: 0, ottUnavailable: 0,
  candidateCut: 0, displayCut: 0, belowMinimum: 0,
  check: 0,
});

// The part of an attempt that belongs to the given works (one RECORD_STORY anchor of several that were
// filtered together). Same shape as an attempt.
const restrictAttempt = (attempt, only) => {
  const keep = (list) => list.filter((id) => only.has(String(id)));
  const requestedIds = keep(attempt.requestedIds);
  const rows = attempt.rows.filter((row) => only.has(String(row.content_id)));
  const titleIds = keep(attempt.titleIds);
  const noTitleIds = keep(attempt.noTitleIds);
  const ageInIds = keep(attempt.ageInIds);
  return {
    ...attempt,
    requested: requestedIds.length, requestedIds, rows, dbMissing: requestedIds.length - rows.length,
    titleCalls: titleIds.length, titleNull: noTitleIds.length, titleIds, noTitleIds,
    ageIn: ageInIds.length, ageInIds, ageOutIds: keep(attempt.ageOutIds),
  };
};

// One attempt -> counts. displayLimit/candidateLimit: the explore copy limits.
const countAttempt = (attempt, { classify, homeShown, candidateLimit, displayLimit }, counts = emptyCounts()) => {
  counts.initial += attempt.preExcluded.length + attempt.notInDb + attempt.requested;
  for (const id of attempt.preExcluded) counts[classify(id)] += 1;
  counts.notInDb += attempt.notInDb;
  counts.dbMissing += attempt.dbMissing;

  const seen = new Set();
  const unique = [];
  for (const id of ids(attempt.rows)) {
    if (seen.has(id)) counts.duplicate += 1;
    else { seen.add(id); unique.push(id); }
  }
  let remaining = 0;
  for (const id of unique) {
    const kind = classify(id);
    if (kind === 'anchorOrOther') remaining += 1;
    else counts[kind] += 1;
  }
  // The card filter saw `remaining` rows; it calls displayTitle once per row.
  counts.check += remaining - attempt.titleCalls;
  counts.noTitle += attempt.titleNull;
  counts.animation += Math.max(0, attempt.titleCalls - attempt.titleNull - attempt.ageIn);
  counts.age19 += attempt.ageIn - attempt.ageOutIds.length;

  // Same order as finalize: home works out, then the pool cut, OTT and the candidate limit; when fewer
  // than MIN_SECTION_ITEMS are left without the home works, the home works may fill the section.
  const pick = (rows) => {
    const pool = rows.slice(0, POOL_SIZE);
    let items = pool;
    if (attempt.ott) {
      const status = (id) => attempt.ott.statuses.get(id)?.status;
      const available = pool.filter((id) => status(id) === 'AVAILABLE');
      const keep = new Set(available.length >= MIN_SECTION_ITEMS ? available : pool.filter((id) => ['AVAILABLE', 'UNKNOWN'].includes(status(id))));
      items = pool.filter((id) => keep.has(id));
    }
    const candidates = items.slice(0, candidateLimit);
    return { poolCut: rows.length - pool.length, ott: pool.length - items.length, candidateCut: items.length - candidates.length, candidates };
  };
  const all = attempt.ageOutIds;
  const notOnHome = all.filter((id) => !homeShown.has(id));
  let picked = pick(notOnHome);
  let homeDrop = all.length - notOnHome.length;
  if (picked.candidates.length < MIN_SECTION_ITEMS && homeDrop > 0) {
    picked = pick(all);
    homeDrop = 0;
  }
  counts.shownOnHome += homeDrop;
  counts.poolCut += picked.poolCut;
  counts.ottUnavailable += picked.ott;
  counts.candidateCut += picked.candidateCut;
  const { candidates } = picked;
  if (candidates.length < MIN_SECTION_ITEMS) {
    counts.belowMinimum += candidates.length;
    return { counts, shown: 0 };
  }
  const shown = Math.min(displayLimit, candidates.length);
  counts.displayCut += candidates.length - shown;
  counts.final += shown;
  return { counts, shown };
};

const add = (a, b) => { for (const key of Object.keys(a)) a[key] += b[key]; return a; };

// The explore view and its trace -> one summary per section (counts only).
const summarize = ({ view, tracer, homeShown, user, candidateLimit, displayLimit, storyAnchors = null }) => {
  const usedBefore = new Set();
  return SECTION_ORDER.map((key) => {
    const section = view.sections.find((s) => s.key === key) || { status: 'MISSING', items: [] };
    const info = tracer.sections[key] || { provider: {}, fallback: false };
    let attempts = tracer.attempts.filter((a) => a.section === key);
    // RECORD_STORY filters several anchors together; count the chosen anchor's share (or the top
    // anchor's when none was chosen).
    let anchors = null;
    if (key === 'RECORD_STORY' && storyAnchors && attempts.length) {
      const index = storyAnchors.chosenIndex ?? 0;
      const only = new Set(storyAnchors.anchors[index]?.contentIds || []);
      attempts = [...attempts.slice(0, -1), restrictAttempt(attempts.at(-1), only)];
      anchors = storyAnchors.anchors.map((anchor, i) => ({
        results: anchor.results, afterFilters: anchor.afterFilters, left: anchor.left, chosen: i === storyAnchors.chosenIndex,
      }));
    }
    const classify = createClassifier({ usedBefore: new Set(usedBefore), user });
    const counts = emptyCounts();
    // Record sections (TF-IDF): what the provider returned and what it had already left out.
    const providerRows = Object.values(info.provider);
    if (providerRows.length && !info.fallback) {
      const returned = providerRows.reduce((sum, row) => sum + row.returned, 0);
      const pre = providerRows.flatMap((row) => row.preExcluded);
      counts.initial += pre.length + returned;
      for (const id of pre) counts[classify(id)] += 1;
      // Only the results of one anchor (and one person / title genre) form the section.
      const used = attempts.at(-1)?.requested ?? 0;
      counts.otherGroup += returned - used;
      counts.initial -= used; // countAttempt adds the cards of the last attempt again.
    }
    // The last attempt decided the section (earlier ones: genres, people groups or anchors tried before).
    const last = attempts.at(-1);
    if (last) countAttempt(last, { classify, homeShown, candidateLimit, displayLimit }, counts);
    if (section.status !== 'OK') counts.final = 0;
    section.items.forEach((item) => usedBefore.add(String(item.contentId)));
    return {
      key,
      label: SECTION_LABELS[key],
      similarLimit: info.limit ?? null,
      status: section.status,
      attempts: attempts.length,
      shownByServer: section.items.length,
      counts,
      ...(anchors && { anchors }),
    };
  });
};

// Readable report lines (Korean), counts only.
const bucketLine = (c) => {
  const recorded = c.recorded + c.statusOnly;
  const noInfo = c.notInDb + c.dbMissing + c.noTitle;
  const other = c.otherGroup + c.duplicate + c.liked + c.anchorOrOther + c.animation + c.poolCut + c.ottUnavailable + c.candidateCut + c.displayCut + c.belowMinimum;
  return {
    text: `홈에서 보여준 작품 ${c.shownOnHome} | 앞 섹션에서 보여준 작품 ${c.shownEarlier} | 기록함 ${recorded} | 관심 없음 ${c.notInterested} | 19세 ${c.age19} | 정보 없음 ${noInfo} | 기타 ${other}`,
    details: [
      recorded ? `기록함: 기록 ${c.recorded}, 상태만(보고싶어요·보는 중·다 봄·하차·좋아요) ${c.statusOnly}` : null,
      noInfo ? `정보 없음: DB에 없는 TMDB 작품 ${c.notInDb}, 삭제·없는 작품 ${c.dbMissing}, 제목 없음 ${c.noTitle}` : null,
      other ? `기타: 다른 기준작·배우·장르 묶음 ${c.otherGroup}, 표시 한도로 이번에 안 보임 ${c.displayCut}, 후보 풀(${POOL_SIZE}) 초과 ${c.poolCut}, OTT에 없음 ${c.ottUnavailable}, 3개 미만이라 숨김 ${c.belowMinimum}, 온보딩 관심작 ${c.liked}, 애니메이션 ${c.animation}, 중복 ${c.duplicate}, 후보 한도 초과 ${c.candidateCut}, 기준작 등 ${c.anchorOrOther}` : null,
    ].filter(Boolean),
  };
};

const formatRun = (label, run) => {
  const lines = [`\n=== ${label}: 홈 줄 ${run.home.limits} (홈 줄별 표시 ${run.home.rowCounts.join('/')}, 홈에서 보여준 작품 ${run.home.shown}개)`];
  lines.push(`홈 1회 조회량(줄 5개, 캐시 빈 상태): DB 쿼리 ${run.meter.homeCold.db}, TMDB 요청 ${run.meter.homeCold.tmdb} / 같은 캐시로 한 번 더: DB ${run.meter.homeWarm.db}, TMDB ${run.meter.homeWarm.tmdb}`);
  for (const s of run.sections) {
    const c = s.counts;
    const head = `[${s.label}] ${s.status}, 최종 ${s.shownByServer}개${s.similarLimit ? ` (유사작 조회 ${s.similarLimit}개/유형)` : ''}${s.attempts > 1 ? ` (시도 ${s.attempts}번, 마지막 시도 기준)` : ''}`;
    lines.push(head);
    if (!s.attempts && !c.initial) continue;
    const { text, details } = bucketLine(c);
    lines.push(`  처음 후보 ${c.initial}`);
    lines.push(`  빠진 수: ${text}`);
    for (const detail of details) lines.push(`    ${detail}`);
    lines.push(`  최종 ${c.final}${c.final !== s.shownByServer || c.check ? `  (검산 차이: 서버 ${s.shownByServer}, 필터 입력 차이 ${c.check})` : ''}`);
    if (s.anchors) {
      lines.push(`  기준작 후보 ${s.anchors.length}개 (유사도 순, 남는 후보 = 모든 필터·후보 한도 뒤):`);
      s.anchors.forEach((a, i) => lines.push(`    ${i + 1}. 유사작 ${a.results} → 제목·19세 등 필터 후 ${a.afterFilters} → 남는 후보 ${a.left}${a.chosen ? '  ← 선택' : ''}`));
    }
  }
  return lines.join('\n');
};

// ── One run: home (with the given home copy), then explore, traced ──
const runOnce = async ({ userId, homeCopy, exploreCopy, storySimilarLimit, deps, meter }) => {
  const { buildHomeRows } = require('../services/homeRows');
  const { createHomeCommonRows } = require('../services/homeCommonRows');
  const { createInterestedSimilarContents } = require('../services/interestedSimilarContents');
  const { createExploreService } = require('../services/exploreService');
  const { createExploreOtt } = require('../services/exploreOtt');
  const { createContentFacts } = require('../services/contentFacts');

  const facts = createContentFacts({ cache: makeCache() });
  const homeCache = makeCache();
  const commonRows = deps.commonRows || createHomeCommonRows({ repository: deps.homeRepository, cache: makeCache(), limit: homeCopy.candidateLimit, facts });
  const interestedSimilar = deps.interestedSimilar || createInterestedSimilarContents({ repository: deps.homeRepository, cache: makeCache(), facts });
  const [user, onboarding] = await Promise.all([deps.homeRepository.getUserById(userId), deps.onboardingAdapter.getOnboardingPreferences(userId)]);
  const buildHome = () => buildHomeRows({
    userId, user, onboarding, repository: deps.homeRepository, commonRows, interestedSimilar, copy: homeCopy, cache: homeCache, facts,
    ...(deps.discover && { discover: deps.discover }), ...(deps.ages && { ages: deps.ages }),
  });

  meter.phase = 'homeCold';
  const rows = await buildHome();
  meter.phase = 'homeWarm';
  await buildHome();
  meter.phase = 'explore';
  const homeShown = new Set(rows.flatMap((row) => row.items.map((item) => String(item.contentId))));

  const tracer = createTracer();
  let storyAnchors = null;
  const ages = wrapAges(deps.ages || require('../services/ageRatingPolicy'), tracer);
  const explore = wrapExploreRepository(deps.exploreRepository, tracer);
  const service = createExploreService({
    copy: exploreCopy,
    ...(storySimilarLimit !== undefined && { storySimilarLimit }),
    repository: wrapHomeRepository(deps.homeRepository, tracer),
    explore,
    onboardingAdapter: deps.onboardingAdapter,
    ott: wrapOtt(createExploreOtt({ repository: explore, cache: makeCache(), ...(deps.fetchProviderIds && { fetchProviderIds: deps.fetchProviderIds }) }), tracer),
    getSimilarByGroup: wrapSimilar(deps.getSimilarByGroup, tracer),
    discover: wrapDiscover(deps.discover || ((args) => require('../services/tmdbClient').discoverFromTmdb(args)), tracer),
    cache: makeCache(),
    getHomeShownIds: () => [...homeShown],
    facts: wrapFacts(facts, tracer),
    ages,
    ...(deps.similarityActive && { similarityActive: deps.similarityActive }),
    warn: () => {},
    // The same user, the same anchor between runs: the first anchor that fills the section.
    random: () => 0,
    trace: (event, details) => { if (event === 'story_anchors') storyAnchors = details; },
  });
  const view = await service.getExploreView({ userId: String(userId) });
  tracer.flush();
  meter.phase = 'idle';

  return {
    home: {
      limits: `${homeCopy.candidateLimit}/${homeCopy.displayLimit}`,
      rowCounts: rows.map((row) => row.items.length),
      shown: homeShown.size,
    },
    sections: summarize({ view, tracer, homeShown, user: deps.userSets, candidateLimit: exploreCopy.candidateLimit, displayLimit: exploreCopy.displayLimit, storyAnchors }),
    meter: { homeCold: { ...meter.counts.homeCold }, homeWarm: { ...meter.counts.homeWarm } },
  };
};

const createMeter = () => {
  const meter = { phase: 'idle', counts: {} };
  meter.hit = (kind) => {
    meter.counts[meter.phase] ||= { db: 0, tmdb: 0 };
    meter.counts[meter.phase][kind] += 1;
  };
  meter.reset = () => { meter.counts = { homeCold: { db: 0, tmdb: 0 }, homeWarm: { db: 0, tmdb: 0 } }; };
  meter.reset();
  return meter;
};

// The user's own sets for the buckets, read once (SELECT only).
const readUserSets = async (db, userId, onboarding) => {
  const [statusRows] = await db.query(
    'SELECT content_id, watch_status FROM user_content_status WHERE user_id = ? AND deleted_at IS NULL', [userId]);
  const [recordRows] = await db.query(
    `SELECT content_id FROM overall_review WHERE user_id = ? AND deleted_at IS NULL
     UNION SELECT content_id FROM episode_record WHERE user_id = ? AND deleted_at IS NULL
     UNION SELECT content_id FROM scene_record WHERE user_id = ? AND deleted_at IS NULL`, [userId, userId, userId]);
  const recorded = new Set(ids(recordRows));
  return {
    recorded,
    notInterested: new Set(ids(statusRows.filter((row) => row.watch_status === 'NOT_INTERESTED'))),
    otherStatus: new Set(ids(statusRows.filter((row) => row.watch_status !== 'NOT_INTERESTED'))),
    liked: new Set((onboarding?.interestedContentIds || []).map(String)),
  };
};

// Runs that differ in one setting, same user. compare 'story' (default): RECORD_STORY reads
// storyLimits with the shipped home limits. compare 'home': home 10/5 vs the shipped home limits.
const diagnose = async ({ userId, deps, meter = createMeter(), config = require('../config/recommendationCopy.json'), compare = 'story', storyLimits = [30, 100] }) => {
  const { createRecommendationCopy } = require('../services/recommendationCopy');
  const { scopeLimits, ...base } = config;
  const off = { rotation: false };
  const current = createRecommendationCopy(config, off);
  const exploreCopy = current.forScope('explore');
  const homeNow = current.forScope('home');
  const variants = compare === 'home'
    ? [
      { label: '홈 10/5', homeCopy: createRecommendationCopy({ ...base, candidateLimit: 10, displayLimit: 5 }, off) },
      { label: `홈 ${homeNow.candidateLimit}/${homeNow.displayLimit}`, homeCopy: homeNow },
    ]
    : storyLimits.map((limit) => ({ label: `이야기 조회 ${limit}`, homeCopy: homeNow, storySimilarLimit: limit }));
  const runs = [];
  for (const { label, homeCopy, storySimilarLimit } of variants) {
    meter.reset();
    runs.push({ label, ...(await runOnce({ userId, homeCopy, exploreCopy, storySimilarLimit, deps, meter })) });
  }
  return runs;
};

const comparison = (runs) => {
  const lines = [`\n=== 섹션별 최종 개수: ${runs.map((run) => run.label).join(' → ')}`];
  for (const key of SECTION_ORDER) {
    const per = runs.map((run) => run.sections.find((s) => s.key === key));
    lines.push(`${SECTION_LABELS[key]}: ${per.map((s) => `${s.status} ${s.shownByServer}`).join(' → ')} (홈에서 빠짐 ${per.map((s) => s.counts.shownOnHome).join(' → ')}, 다른 기준작 묶음 ${per.map((s) => s.counts.otherGroup).join(' → ')})`);
  }
  return lines.join('\n');
};

// ── CLI: read-only DB guard, real dependencies ──
const guardPool = (pool, meter) => {
  const check = (sql) => {
    const text = typeof sql === 'string' ? sql : sql?.sql;
    if (!READ_ONLY_SQL.test(String(text || ''))) {
      throw Object.assign(new Error('diagnose_explore: only SELECT statements are allowed'), { code: 'READ_ONLY_GUARD' });
    }
  };
  for (const method of ['query', 'execute']) {
    const original = pool[method].bind(pool);
    pool[method] = async (sql, ...rest) => { check(sql); meter.hit('db'); return original(sql, ...rest); };
  }
  const getConnection = pool.getConnection.bind(pool);
  pool.getConnection = async () => {
    const connection = await getConnection();
    for (const method of ['query', 'execute']) {
      const original = connection[method].bind(connection);
      connection[method] = async (sql, ...rest) => { check(sql); meter.hit('db'); return original(sql, ...rest); };
    }
    return connection;
  };
  // Second line of defence: MySQL itself refuses writes on these connections.
  pool.pool?.on?.('connection', (connection) => connection.query('SET SESSION TRANSACTION READ ONLY'));
};

const parseArgs = (argv) => {
  const args = Object.fromEntries(argv.filter((a) => a.startsWith('--')).map((a) => {
    const [key, ...value] = a.slice(2).split('=');
    return [key, value.length ? value.join('=') : true];
  }));
  const usage = '사용법: node scripts/diagnose_explore.cjs --user=<숫자 ID> [--story-limits=30,100 | --compare=home] [--json]';
  if (!/^[1-9][0-9]{0,19}$/.test(String(args.user || ''))) throw new Error(usage);
  const compare = args.compare === undefined ? 'story' : String(args.compare);
  if (!['story', 'home'].includes(compare)) throw new Error(usage);
  const storyLimits = args['story-limits'] === undefined ? [30, 100] : String(args['story-limits']).split(',').map(Number);
  if (!storyLimits.length || storyLimits.length > 5 || !storyLimits.every((n) => Number.isInteger(n) && n >= 1 && n <= 100)) throw new Error(usage);
  return { userId: String(args.user), json: Boolean(args.json), compare, storyLimits };
};

const main = async () => {
  // No log lines from this run in the server's log files.
  process.env.LOG_FILE_ENABLED = 'false';
  require('../config/env').loadEnv();
  const { userId, json, compare, storyLimits } = parseArgs(process.argv.slice(2));
  const meter = createMeter();
  const pool = require('../config/db');
  guardPool(pool, meter);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (url, ...rest) => {
    if (String(url).includes('api.themoviedb.org')) meter.hit('tmdb');
    return originalFetch(url, ...rest);
  };

  const { createHomeRepository } = require('../repositories/homeRepository');
  const { createExploreRepository } = require('../repositories/exploreRepository');
  const similarByGroup = require('../services/similarByGroup');
  const onboardingAdapter = require('../services/homeOnboardingAdapter');
  const homeRepository = createHomeRepository(pool);
  homeRepository.upsertTmdbContents = async () => {}; // write on this path: skipped
  const exploreRepository = createExploreRepository(pool);
  exploreRepository.insertContentOtt = async () => {}; // write on this path: skipped

  await similarByGroup.initializeSimilarityProvider();
  try {
    const onboarding = await onboardingAdapter.getOnboardingPreferences(userId);
    const deps = {
      homeRepository, exploreRepository, onboardingAdapter,
      getSimilarByGroup: similarByGroup.getSimilarByGroup,
      userSets: await readUserSets(pool, userId, onboarding),
    };
    const runs = await diagnose({ userId, deps, meter, compare, storyLimits });
    if (json) {
      console.log(JSON.stringify({ similarityProvider: similarByGroup.similarityProviderHealth(), runs }, null, 2));
    } else {
      console.log(`유사도 provider: ${similarByGroup.similarityProviderHealth()}`);
      for (const run of runs) console.log(formatRun(run.label, run));
      console.log(comparison(runs));
    }
  } finally {
    await Promise.resolve().then(() => similarByGroup.closeSimilarityProvider?.()).catch(() => {});
    await pool.end().catch(() => {});
  }
};

if (require.main === module) {
  main().then(() => process.exit(0), (error) => {
    console.error(error.code === 'READ_ONLY_GUARD' ? error.message : `진단 실패: ${error.code || error.name}: ${error.message}`);
    process.exit(1);
  });
}

module.exports = { diagnose, summarize, countAttempt, createTracer, formatRun, comparison, guardPool, parseArgs, createMeter, READ_ONLY_SQL };
