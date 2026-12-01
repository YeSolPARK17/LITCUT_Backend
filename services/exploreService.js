// GET /api/recommendations/explore: the five explore sections for one user.
// Every section leaves out recorded contents, liked titles and earlier sections, keeps only
// contents on the user's onboarding OTTs (UNKNOWN tops up when short), and avoids what home just
// showed when that still leaves enough. A failing section is ERROR; the others are still served.
// Design: docs/HOME_ROWS_EXPLORE_DESIGN.md section 3.
const memoryCache = require('./memoryCache');
const tmdbClient = require('./tmdbClient');
const homeRepository = require('../repositories/homeRepository');
const exploreRepository = require('../repositories/exploreRepository');
const homeOnboardingAdapter = require('./homeOnboardingAdapter');
const { ONBOARDING_STATUS } = require('./homeOnboardingAdapter');
const exploreOtt = require('./exploreOtt');
const { OTT_STATUS } = require('./exploreOtt');
const similarByGroup = require('./similarByGroup');
const recommendationCopy = require('./recommendationCopy');
const homeRows = require('./homeRows');
const { createRecommendationFilter } = require('./recommendationFilter');
const contentFacts = require('./contentFacts');
const { TMDB_ANIMATION_GENRE } = require('./contentFacts');
const { createDiscoverCards } = require('./discoverCards');
const { dramaKeywordDiscovers } = require('./genreKeywords');
const { toCardContent, toNumberOrNull } = require('./homeCards');
const emotionMapping = require('../config/emotionMapping.json');
const seedEligibility = require('./seedEligibility');
const { readConfig: readReviewSentimentConfig } = require('./reviewSentiment');
const { logWarning } = require('../utils/logger');
const { hasHangul } = require('../utils/contentTitle');
const { errorCode } = require('../utils/redact');

const SECTION_STATUS = Object.freeze({
  OK: 'OK',
  RECORD_REQUIRED: 'RECORD_REQUIRED',
  ONBOARDING_REQUIRED: 'ONBOARDING_REQUIRED',
  INSUFFICIENT: 'INSUFFICIENT',
  EMPTY: 'EMPTY',
  ERROR: 'ERROR',
});

const MIN_SECTION_ITEMS = 3;
// Candidates per section that go through the OTT filter (after the home exclusion, 2026-11-21).
const POOL_SIZE = 20;
// Candidate reads grow by the number of works home showed (they are left out before the pool cut, so
// the pool can still fill up), up to these caps. No extra query: the same queries read more rows.
const MAX_DB_CANDIDATES = 100;
// RECORD_GENRE results per content type, at most (grown by the home count from SIMILAR_LIMIT).
const MAX_SIMILAR_LIMIT = 50;
// RECORD_STORY results per content type (2026-11-21): EXPLORE_STORY_SIMILAR_LIMIT, an integer 1..100,
// default 100. The results span every allowed anchor and the section uses one anchor's, so a larger
// read leaves that anchor more candidates after the filters. 100 is services/similarByGroup.js MAX_LIMIT.
const DEFAULT_STORY_SIMILAR_LIMIT = 100;
const MAX_STORY_SIMILAR_LIMIT = 100;
// RECORD_STORY anchor choice (2026-11-21): the anchors of the best results, at most this many, are
// compared after every filter (see chooseStoryAnchor).
const STORY_ANCHOR_CANDIDATES = 5;
// Results asked from getSimilarByGroup per content type.
const SIMILAR_LIMIT = 30;
// RECORD_PEOPLE asks for the provider maximum: the section is one (anchor, person) group, and a
// group of 3 or more is often found below the first results.
const PEOPLE_LIMIT = 50;
// At most this many PEOPLE groups are tried when the OTT/title filter leaves a group short.
const MAX_PEOPLE_GROUPS = 3;
// Anchor reuse, RECORD_STORY only and off by default: with EXPLORE_ANCHOR_REUSE_RATIO set (0..1),
// STORY moves to an anchor not used by an earlier section only while its top score stays at or
// above that share of the best top score (any anchor); below it, the earlier anchor is reused.
// Off (unset): an unused anchor whenever one has results, as before. Turn it on only after the
// common STORY keyword problem is fixed; it compares the top scores of two calls, so the value is
// to be set from a trial. An invalid value keeps it off, with a warning.
const ANCHOR_REUSE_SECTIONS = new Set(['RECORD_STORY']);
const storySimilarLimitFrom = (value, warn) => {
  if (value === undefined || value === null || String(value).trim() === '') return DEFAULT_STORY_SIMILAR_LIMIT;
  const limit = Number(value);
  if (Number.isInteger(limit) && limit >= 1 && limit <= MAX_STORY_SIMILAR_LIMIT) return limit;
  warn('explore_story_similar_limit_invalid', { fallback: DEFAULT_STORY_SIMILAR_LIMIT });
  return DEFAULT_STORY_SIMILAR_LIMIT;
};
const anchorReuseRatioFrom = (value, warn) => {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const ratio = Number(value);
  if (Number.isFinite(ratio) && ratio >= 0 && ratio <= 1) return ratio;
  warn('explore_anchor_reuse_ratio_invalid', { fallback: 'off' });
  return null;
};
// Preferred genres tried for the genre section.
const MAX_GENRES_TRIED = 3;
// RECORD_GENRE fallback while TF-IDF is not active: recorded contents looked at (newest first),
// tried as anchors, and same-genre candidates read per anchor.
const GENRE_FALLBACK_RECORDS = 10;
// Emotion rows read per request for the seed rules (one row per record and emotion). A content's
// impression needs all its episode records, so this is a safety cap rather than a page size.
const SEED_EMOTION_ROWS = 2000;
const GENRE_FALLBACK_ANCHORS = 3;
const GENRE_FALLBACK_CANDIDATES = 60;
const MAX_HEADER_OTTS = 3;
const DEFAULT_NICKNAME = '회원';
const CONTENT_TYPES = ['MOVIE', 'DRAMA'];

// Same rows as scripts/migrations/proposed_apply_onboarding_tmdb_genre_mappings.sql, keyed by the
// internal genre name. Used only while tmdb_genre_mapping does not exist.
const FALLBACK_TMDB_GENRES = Object.freeze({
  액션: { MOVIE: [28], DRAMA: [10759] },
  로맨스: { MOVIE: [10749], DRAMA: [] },
  SF: { MOVIE: [878], DRAMA: [10765] },
  코미디: { MOVIE: [35], DRAMA: [35] },
  애니메이션: { MOVIE: [16], DRAMA: [16] },
  스릴러: { MOVIE: [53], DRAMA: [9648, 80] },
  공포: { MOVIE: [27], DRAMA: [] },
  판타지: { MOVIE: [14], DRAMA: [10765] },
});

const RECORD_SECTIONS = Object.freeze([
  ['RECORD_PEOPLE', 'PEOPLE'],
  ['RECORD_STORY', 'STORY'],
  ['RECORD_GENRE', 'GENRE'],
]);

const section = ({ key, status, title = null, titleId = null, anchor = null, items = [], emptyMessage = null }) => ({
  key, title, titleId, status, anchor, items, emptyMessage,
});

const contentTypesFor = (preferredContentType) => (CONTENT_TYPES.includes(preferredContentType) ? [preferredContentType] : CONTENT_TYPES);

const byPopularity = (a, b) => (toNumberOrNull(b.popularity) ?? -1) - (toNumberOrNull(a.popularity) ?? -1)
  || Number(a.content_id) - Number(b.content_id);

const uniqueRows = (rows) => {
  const seen = new Set();
  return rows.filter((row) => {
    const id = String(row.content_id);
    return !seen.has(id) && seen.add(id);
  });
};

const interleave = (lists) => {
  const merged = [];
  for (let index = 0; lists.some((list) => index < list.length); index += 1) {
    for (const list of lists) if (index < list.length) merged.push(list[index]);
  }
  return merged;
};

// TV discover leaves out variety/kids/news, except a genre the filter asks for (e.g. Animation).
// Movies leave out Animation when the user did not pick it.
const withoutGenresFor = (contentType, genreIds, excludeAnimation) => {
  const asked = genreIds.map(String);
  if (contentType === 'DRAMA') return tmdbClient.NON_DRAMA_TV_GENRES.split(',').filter((id) => !asked.includes(id)).join(',');
  return excludeAnimation && !asked.includes(String(TMDB_ANIMATION_GENRE)) ? String(TMDB_ANIMATION_GENRE) : undefined;
};

// PEOPLE results (score order) grouped by (anchor, person); groups of at least MIN_SECTION_ITEMS,
// highest score sum first, ties by the earlier first result. Each group keeps score order.
const peopleGroups = (results) => {
  const byKey = new Map();
  results.forEach((row, index) => {
    const key = `${row.anchorContentId}|${row.reasonDetail?.personId ?? row.reasonDetail?.personName}`;
    if (!byKey.has(key)) byKey.set(key, { rows: [], sum: 0, first: index });
    const entry = byKey.get(key);
    entry.rows.push(row);
    entry.sum += row.score;
  });
  return [...byKey.values()]
    .filter((entry) => entry.rows.length >= MIN_SECTION_ITEMS)
    .sort((a, b) => b.sum - a.sum || a.first - b.first)
    .map((entry) => entry.rows);
};

// "휴먼·드라마"/"드라마" is too broad for a title ("〈X〉처럼 드라마가 끌린다면"); another genre is used
// when there is one.
const BROAD_GENRES = new Set(['휴먼·드라마', '드라마', 'drama']);
const titleGenre = (genreNames = []) => {
  const names = (Array.isArray(genreNames) ? genreNames : []).filter((name) => typeof name === 'string' && name.trim());
  return names.find((name) => !BROAD_GENRES.has(name.trim().toLowerCase())) || names[0];
};
const STORY_DEFAULT_REASON = '비슷한 이야기';
const SIMILARITY_SECTION_TIMEOUT_MS = 1000 * 3;

const parseIdList = (value) => String(value ?? '').split(',').map((id) => Number(id.trim())).filter((id) => Number.isSafeInteger(id) && id > 0);
const mergeIdLists = (list, ids) => [...new Set([...parseIdList(list), ...ids])].join(',');

const headerOttNames = (names) => (names.length > MAX_HEADER_OTTS
  ? `${names.slice(0, MAX_HEADER_OTTS).join(', ')} 외 ${names.length - MAX_HEADER_OTTS}곳`
  : names.join(', '));

const logSectionFailure = (part, error) => {
  logWarning('explore_part_failed', { part, code: errorCode(error), reason: error?.name || null });
};

const createExploreService = ({
  repository = homeRepository,
  explore = exploreRepository,
  onboardingAdapter = homeOnboardingAdapter,
  ott = exploreOtt,
  getSimilarByGroup = similarByGroup.getSimilarByGroup,
  discover = (args) => tmdbClient.discoverFromTmdb(args),
  copy = recommendationCopy,
  cache = memoryCache,
  getHomeShownIds = (userId) => homeRows.getRecentlyShownContentIds(userId),
  facts = contentFacts,
  seeds = seedEligibility,
  // Review text sentiment flags (REVIEW_SENTIMENT_USE_IN_RECO, _MIN_CONFIDENCE, _OVERRIDE_ICON,
  // _OVERRIDE_MIN_CONFIDENCE), read per request; injectable for tests.
  reviewSentimentConfig = () => readReviewSentimentConfig(process.env),
  // Age rule (services/ageRatingPolicy.js); injectable for tests.
  ages,
  // Provider phase per record section (getSimilarByGroup calls, including the retry).
  similarityTimeoutMs = SIMILARITY_SECTION_TIMEOUT_MS,
  anchorReuseRatio = process.env.EXPLORE_ANCHOR_REUSE_RATIO,
  storySimilarLimit = process.env.EXPLORE_STORY_SIMILAR_LIMIT,
  // true while the real similarity provider (TF-IDF) answers; then RECORD_GENRE never uses the
  // DB genre fallback. Stub (SIMILARITY_PROVIDER unset/stub) or a provider not ready: false.
  similarityActive = () => similarByGroup.similarityProviderHealth() === 'available',
  warn = logWarning,
  // Random source for the RECORD_STORY anchor among those that fill the section; injectable for tests.
  random = Math.random,
  // Diagnostics hook (scripts/diagnose_explore.cjs): trace(event, details). No-op in the server.
  trace = () => {},
} = {}) => {
  anchorReuseRatio = anchorReuseRatioFrom(anchorReuseRatio, warn);
  storySimilarLimit = storySimilarLimitFrom(storySimilarLimit, warn);
  // Explore's own item limits (config/recommendationCopy.json scopeLimits.explore; home keeps the
  // top-level ones).
  const exploreCopy = copy.forScope ? copy.forScope('explore') : copy;
  const filter = createRecommendationFilter({ repository, facts, ...(ages && { ages }) });
  const discoverCards = createDiscoverCards({ repository, discover, cache, facts });

  const providerParams = (ctx) => (ctx.userOtt.applied && ctx.userOtt.tmdbProviderIds.length ? {
    with_watch_providers: ctx.userOtt.tmdbProviderIds.join('|'),
    watch_region: 'KR',
    with_watch_monetization_types: 'flatrate',
  } : null);

  // How many candidates to read when the pool must fill up after the home exclusion.
  const withHomeRoom = (ctx, base, cap) => Math.min(cap, Math.max(base, POOL_SIZE + ctx.homeShown.size));

  // Pool cut, OTT filter (statuses from ott.classify, null without the OTT filter) and candidate
  // limit over rows already filtered; null when fewer than MIN_SECTION_ITEMS are left.
  const rank = (ctx, rows, statuses) => {
    const pool = rows.slice(0, POOL_SIZE);
    let items;
    if (ctx.userOtt.applied) {
      const withStatus = pool.map((row) => ({ row, ...statuses.get(String(row.content_id)) }));
      const available = withStatus.filter((item) => item.status === OTT_STATUS.AVAILABLE);
      const unknown = withStatus.filter((item) => item.status === OTT_STATUS.UNKNOWN);
      items = available.length >= MIN_SECTION_ITEMS ? available : [...available, ...unknown];
    } else {
      items = pool.map((row) => ({ row, status: null, ottNames: [] }));
    }
    items = items.slice(0, exploreCopy.candidateLimit);
    return items.length >= MIN_SECTION_ITEMS ? items : null;
  };
  const classifyPool = (ctx, rows, knownAvailable) => (ctx.userOtt.applied
    ? ott.classify(rows, ctx.userOtt, { budget: ctx.budget, knownAvailable })
    : null);
  const pick = async (ctx, rows, knownAvailable) => rank(ctx, rows, await classifyPool(ctx, rows.slice(0, POOL_SIZE), knownAvailable));

  // The shown items of a section (displayLimit of the candidates), recorded as used.
  const show = (ctx, items, reasonOf) => {
    const shown = exploreCopy.selectItems(items);
    shown.forEach((item) => ctx.used.add(String(item.row.content_id)));
    return shown.map((item) => ({
      ...toCardContent(item.row),
      reason: reasonOf(item.row),
      ottStatus: item.status,
      ottNames: item.ottNames || [],
    }));
  };

  // Common filter for every section. rows are card rows in rank order.
  // Order (2026-11-21): recorded/liked and earlier sections out -> card filter -> what home showed
  // out -> pool of POOL_SIZE -> OTT -> candidateLimit -> displayLimit shown. Home works leave before
  // the pool cut, so the pool fills with other works; only when fewer than MIN_SECTION_ITEMS are left
  // without them, the home works may fill the section (as before).
  const finalize = async (ctx, rows, { reasonOf = () => null, knownAvailable } = {}) => {
    const filtered = await ctx.cardFilter.apply(uniqueRows(rows)
      .filter((row) => !ctx.excluded.has(String(row.content_id)) && !ctx.used.has(String(row.content_id))));
    const notOnHome = filtered.filter((row) => !ctx.homeShown.has(String(row.content_id)));
    let items = await pick(ctx, notOnHome, knownAvailable);
    if (!items && notOnHome.length < filtered.length) items = await pick(ctx, filtered, knownAvailable);
    if (!items) return null;
    return show(ctx, items, reasonOf);
  };

  // RECORD_STORY anchor (2026-11-21). The title names one anchor, so the section shows one anchor's
  // works. The anchors of the best results (at most STORY_ANCHOR_CANDIDATES, best score first) go
  // through every filter of finalize together: one card query, one card filter and one OTT lookup for
  // all of them, then split by anchor. An anchor whose candidates fill the display limit is preferred
  // (one of them at random, so the same user does not always get the same anchor); without one, the
  // anchor with the most candidates left (ties: the better score). null when none has
  // MIN_SECTION_ITEMS.
  const chooseStoryAnchor = async (ctx, results) => {
    const anchorIds = [...new Set(results.map((row) => String(row.anchorContentId)))].slice(0, STORY_ANCHOR_CANDIDATES);
    const rowsOf = new Map(anchorIds.map((id) => [id, results.filter((row) => String(row.anchorContentId) === id)]));
    const ordered = anchorIds.flatMap((id) => rowsOf.get(id));
    const anchorOf = new Map(ordered.map((row) => [String(row.contentId), String(row.anchorContentId)]));
    const cards = await repository.getCardsByIds(ordered.map((row) => row.contentId));
    const filtered = await ctx.cardFilter.apply(uniqueRows(cards)
      .filter((row) => !ctx.excluded.has(String(row.content_id)) && !ctx.used.has(String(row.content_id))));
    const byAnchor = anchorIds.map((id) => filtered.filter((row) => anchorOf.get(String(row.content_id)) === id));
    const notOnHome = (rows) => rows.filter((row) => !ctx.homeShown.has(String(row.content_id)));
    // Every pool finalize could look at, for one OTT lookup.
    const statuses = await classifyPool(ctx, uniqueRows(byAnchor.flatMap((rows) => [...notOnHome(rows).slice(0, POOL_SIZE), ...rows.slice(0, POOL_SIZE)])));
    const evaluated = anchorIds.map((id, index) => {
      const rows = byAnchor[index];
      const homeless = notOnHome(rows);
      const items = rank(ctx, homeless, statuses) || (homeless.length < rows.length ? rank(ctx, rows, statuses) : null);
      return { id, index, rows: rowsOf.get(id), items, left: items ? items.length : 0 };
    });
    const filling = evaluated.filter((entry) => entry.left >= exploreCopy.displayLimit);
    const chosen = filling.length
      ? filling[Math.min(filling.length - 1, Math.floor(random() * filling.length))]
      : evaluated.filter((entry) => entry.items).sort((a, b) => b.left - a.left || a.index - b.index)[0] || null;
    trace('story_anchors', {
      anchors: evaluated.map((entry) => ({
        results: entry.rows.length, afterFilters: byAnchor[entry.index].length, left: entry.left,
        contentIds: entry.rows.map((row) => String(row.contentId)),
      })),
      chosenIndex: chosen ? chosen.index : null,
    });
    return chosen;
  };

  const onboardingBlocked = (ctx) => {
    if (ctx.onboarding.status === ONBOARDING_STATUS.UNAVAILABLE) return SECTION_STATUS.ERROR;
    if (ctx.onboarding.status !== ONBOARDING_STATUS.COMPLETED || !ctx.onboarding.genreIds.length) return SECTION_STATUS.ONBOARDING_REQUIRED;
    return null;
  };

  // 1. Onboarding genre: provider-filtered TMDB discover (already on the user's OTTs) first, then
  // DB candidates of that genre, movie and drama lists alternating. Dramas of a genre TMDB TV
  // lacks (로맨스) come from a keyword discover instead, with or without the OTT filter.
  // The first preferred genre that fills the section is used.
  const buildOnboardingGenre = async (ctx) => {
    const key = 'ONBOARDING_GENRE';
    const blocked = onboardingBlocked(ctx);
    if (blocked) return section({ key, status: blocked });

    const genreIds = ctx.onboarding.genreIds.slice(0, MAX_GENRES_TRIED);
    const names = new Map((await explore.getGenres(genreIds)).map((row) => [String(row.genre_id), row.genre_name]));
    const mappingRows = await explore.getTmdbGenreMapping(genreIds);
    // [{ tmdbGenreId, skip: [TMDB genre IDs that make the row unused] }]
    const tmdbRulesOf = (genreId, contentType) => (mappingRows
      ? mappingRows.filter((row) => String(row.genre_id) === String(genreId) && row.content_type === contentType)
        .map((row) => ({ tmdbGenreId: Number(row.tmdb_genre_id), skip: parseIdList(row.skip_if_tmdb_genre_ids) }))
      : (FALLBACK_TMDB_GENRES[names.get(String(genreId))]?.[contentType] || []).map((tmdbGenreId) => ({ tmdbGenreId, skip: [] })));
    const types = contentTypesFor(ctx.onboarding.preferredContentType);

    for (const genreId of genreIds) {
      const genre = names.get(String(genreId));
      if (!genre) continue;

      const providers = providerParams(ctx);
      const knownAvailable = new Set();
      const byKeyword = new Set();
      const lists = [];
      for (const contentType of types) {
        const rules = tmdbRulesOf(genreId, contentType);
        const keywordFilters = contentType === 'DRAMA' && !rules.length ? dramaKeywordDiscovers(genre) : [];
        // Unconditional TMDB genres in one request; a conditional one (Adventure -> 액션 without
        // Family/Animation) in its own request that leaves those genres out.
        const plain = rules.filter((rule) => !rule.skip.length).map((rule) => rule.tmdbGenreId);
        const genreFilters = [
          ...(plain.length ? [{ with_genres: plain.join('|'), without_genres: withoutGenresFor(contentType, plain, ctx.cardFilter.excludeAnimation) }] : []),
          ...rules.filter((rule) => rule.skip.length).map((rule) => ({
            with_genres: String(rule.tmdbGenreId),
            without_genres: mergeIdLists(withoutGenresFor(contentType, [rule.tmdbGenreId], ctx.cardFilter.excludeAnimation), rule.skip),
          })),
        ];
        const filters = keywordFilters.length ? keywordFilters : (providers ? genreFilters : []);
        const discovered = [];
        for (const params of filters) {
          try {
            const rows = await discoverCards(contentType, { ...params, ...(providers || {}) });
            for (const row of rows) {
              if (providers) knownAvailable.add(String(row.content_id));
              if (keywordFilters.length) byKeyword.add(String(row.content_id));
            }
            discovered.push(...rows);
          } catch (error) {
            logSectionFailure('onboarding_genre_discover', error);
          }
        }
        const fromDb = (await repository.getOnboardingCandidates({
          userId: ctx.userId, contentType, genreIds: [genreId], ottIds: [], excludeIds: [...ctx.excluded, ...ctx.used], limit: withHomeRoom(ctx, POOL_SIZE, MAX_DB_CANDIDATES),
        })).sort(byPopularity);
        lists.push([...discovered, ...fromDb]);
      }

      const items = await finalize(ctx, interleave(lists), {
        // Keyword-found dramas have no content_genre yet; the genre they were found for is the reason.
        reasonOf: (row) => row.genres || row.genre || (byKeyword.has(String(row.content_id)) ? genre : null),
        knownAvailable,
      });
      if (items) return section({ key, status: SECTION_STATUS.OK, items, ...ctx.copy.title('explore', key, { nickname: ctx.nickname, genre }) });
    }
    return section({ key, status: SECTION_STATUS.INSUFFICIENT });
  };

  const similarReason = {
    PEOPLE: (detail) => (detail?.personName ? `${detail.personName} 출연` : null),
    // Only Korean keywords are shown (the provider may return TMDB's English ones).
    STORY: (detail) => {
      const keywords = (Array.isArray(detail?.keywords) ? detail.keywords : []).filter((keyword) => hasHangul(keyword));
      return keywords.length ? keywords.slice(0, 3).map((keyword) => `#${keyword}`).join(' ') : STORY_DEFAULT_REASON;
    },
    GENRE: (detail) => (Array.isArray(detail?.genreNames) && detail.genreNames.length ? detail.genreNames.join(' · ') : null),
  };

  // The provider phase of one section, bounded: past the limit the section is ERROR (the provider
  // call itself cannot be cancelled and finishes in the background).
  const withSectionTimeout = (promise) => {
    let timer;
    const timeout = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error('SIMILARITY_SECTION_TIMEOUT'), { code: 'SIMILARITY_SECTION_TIMEOUT' })), similarityTimeoutMs);
      timer.unref?.();
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
  };

  // Seed rules (services/seedEligibility.js), read once per request: emotion records (up to
  // SEED_EMOTION_ROWS, not the repository default of 20) and watch states -> RECORD_EMOTION anchors
  // and the contents no record section may use as its anchor.
  // A failed read resolves to null (one warning per request): RECORD_PEOPLE/STORY/GENRE and the
  // genre fallback then work as before the rules; RECORD_EMOTION is EMPTY.
  // Review text results (services/reviewSentiment.js), read only when a flag needs them:
  //   REVIEW_SENTIMENT_USE_IN_RECO   records without an icon -> textRows
  //   REVIEW_SENTIMENT_OVERRIDE_ICON records with an icon -> iconTextRows (POS icon + NEG text -> MIXED)
  // A failed read only drops them (one warning); the icon rules work as without the flags. Both
  // flags off: no extra query and the seed rules get exactly { emotionRows, statusRows }.
  const textInputsOf = (ctx) => {
    const config = reviewSentimentConfig();
    if ((!config.useInReco && !config.overrideIcon) || typeof explore.getTextSentimentRecords !== 'function') return Promise.resolve(null);
    const read = config.overrideIcon
      ? explore.getTextSentimentRecords(ctx.userId, SEED_EMOTION_ROWS, { includeIconRecords: true })
      : explore.getTextSentimentRecords(ctx.userId, SEED_EMOTION_ROWS);
    return read.then((rows) => {
      const hasIcon = (row) => Number(row.has_icon) === 1;
      return {
        ...(config.useInReco ? { textRows: rows.filter((row) => !hasIcon(row)), minConfidence: config.minConfidence } : {}),
        ...(config.overrideIcon ? { iconTextRows: rows.filter(hasIcon), overrideMinConfidence: config.overrideMinConfidence } : {}),
      };
    }).catch((error) => {
      warn('explore_review_sentiment_unavailable', { code: errorCode(error), reason: error?.name || null });
      return null;
    });
  };
  const seedPolicyOf = (ctx) => {
    if (!ctx.seedPolicy) {
      ctx.seedPolicy = Promise.all([explore.getEmotionRecords(ctx.userId, SEED_EMOTION_ROWS), explore.getSeedStatuses(ctx.userId), textInputsOf(ctx)])
        .then(([emotionRows, statusRows, textInputs]) => seeds.buildSeedPolicy(textInputs
          ? { emotionRows, statusRows, ...textInputs }
          : { emotionRows, statusRows }))
        .catch((error) => {
          warn('explore_seed_rules_unavailable', { code: errorCode(error), reason: error?.name || null });
          return null;
        });
    }
    return ctx.seedPolicy;
  };

  // RECORD_EMOTION anchors, newest record first; only emotions with a title/discover mapping.
  // null when the seed rules could not be read.
  const emotionRecordsOf = async (ctx) => {
    const policy = await seedPolicyOf(ctx);
    return policy ? policy.emotionSeeds.filter((record) => emotionMapping.emotions[String(record.emotion_id)]) : null;
  };

  // RECORD_GENRE without TF-IDF: a recorded content (anchor) and DB contents sharing its genres
  // (content_genre), most shared genres first, then by popularity. The broad 휴먼·드라마 is used only
  // when the anchor has no other genre. The anchor the emotion section will use is avoided when
  // another recorded content fills the section. Same filters (finalize), title and reason format
  // as the TF-IDF GENRE section.
  const buildGenreFallback = async (ctx, key) => {
    const policy = await seedPolicyOf(ctx);
    // Seed rules: dropped / not interested / undecided / unfinished INTENSE contents are no anchor.
    // Rules unavailable (null): every recorded content, as before the rules.
    const anchors = (await explore.getRecordAnchors(ctx.userId, GENRE_FALLBACK_RECORDS))
      .filter((anchor) => !policy || policy.isAnchorAllowed(anchor.content_id));
    if (!anchors.length) return section({ key, status: SECTION_STATUS.EMPTY });

    // The anchor RECORD_EMOTION will use; unknown when the rules could not be read.
    const records = (await emotionRecordsOf(ctx)) || [];
    const next = records.find((record) => !ctx.usedAnchors.has(String(record.content_id))) || records[0];
    const emotionAnchor = next ? String(next.content_id) : null;
    const avoid = new Set([...ctx.usedAnchors, ...(emotionAnchor ? [emotionAnchor] : [])]);
    const tried = [
      ...anchors.filter((anchor) => !avoid.has(String(anchor.content_id))),
      ...anchors.filter((anchor) => avoid.has(String(anchor.content_id))),
    ].slice(0, GENRE_FALLBACK_ANCHORS);
    const genreRows = await explore.getContentGenres(tried.map((anchor) => String(anchor.content_id)));

    let status = SECTION_STATUS.EMPTY;
    for (const anchor of tried) {
      const own = genreRows.filter((row) => String(row.content_id) === String(anchor.content_id) && row.genre_name);
      const specific = own.filter((row) => !BROAD_GENRES.has(row.genre_name.trim().toLowerCase()));
      const matching = specific.length ? specific : own;
      if (!matching.length) continue;
      const names = matching.map((row) => row.genre_name);
      const candidates = await explore.getSameGenreContentIds({
        genreIds: matching.map((row) => String(row.genre_id)),
        excludeIds: [...ctx.excluded, ...ctx.used, String(anchor.content_id)],
        limit: withHomeRoom(ctx, GENRE_FALLBACK_CANDIDATES, MAX_DB_CANDIDATES),
      });
      if (!candidates.length) continue;
      const cards = await repository.getCardsByIds(candidates.map((row) => String(row.content_id)));
      const items = await finalize(ctx, cards, {
        // The anchor genres this card shares ("스릴러 · 액션"), like the TF-IDF reason.
        reasonOf: (row) => {
          const cardGenres = String(row.genres || row.genre || '').split(',').map((name) => name.trim());
          const shared = names.filter((name) => cardGenres.includes(name));
          return shared.length ? shared.join(' · ') : null;
        },
      });
      if (!items) {
        status = SECTION_STATUS.INSUFFICIENT;
        continue;
      }
      ctx.usedAnchors.add(String(anchor.content_id));
      return section({
        key,
        status: SECTION_STATUS.OK,
        anchor: { contentId: Number(anchor.content_id), title: anchor.title },
        items,
        ...ctx.copy.title('explore', key, { work: anchor.title, genre: titleGenre(names) }),
      });
    }
    return section({ key, status });
  };

  // 2-4. getSimilarByGroup (Codex TF-IDF; stub returns []). One anchor per section, so the title can
  // name it. STORY/GENRE: the anchor of the best result. PEOPLE: results grouped by (anchor, person);
  // among the groups of 3 or more, the one with the highest score sum (ties: the one with the
  // better first result); no such group -> INSUFFICIENT. Anchors used by earlier sections are
  // avoided when another anchor has results; with anchorReuseRatio on, RECORD_STORY also reuses
  // the earlier anchor when the other one's top score falls below that share of the best.
  const buildRecordGroup = async (ctx, key, group) => {
    if (!ctx.hasRecords) return section({ key, status: SECTION_STATUS.RECORD_REQUIRED, emptyMessage: ctx.recordRequiredMessage });

    // Contents the seed rules rule out as anchors. Always sent, also on the retries below that drop
    // the anchors used by earlier sections, so a ruled-out content never comes back as the anchor.
    // Rules unavailable (null): no extra exclusions, as before the rules.
    const blockedAnchorIds = (await seedPolicyOf(ctx))?.blockedAnchorIds || [];
    const ask = async (usedAnchorIds) => {
      const excludeAnchorContentIds = [...new Set([...usedAnchorIds, ...blockedAnchorIds])];
      const lists = await Promise.all(CONTENT_TYPES.map((contentType) => getSimilarByGroup({
        userId: ctx.userId,
        contentType,
        group,
        limit: group === 'PEOPLE' ? PEOPLE_LIMIT
          : group === 'STORY' ? withHomeRoom(ctx, storySimilarLimit, MAX_STORY_SIMILAR_LIMIT)
            : withHomeRoom(ctx, SIMILAR_LIMIT, MAX_SIMILAR_LIMIT),
        excludeContentIds: [...ctx.excluded, ...ctx.used],
        excludeAnchorContentIds,
      })));
      return lists.flat().map((row, index) => ({ row, index }))
        .sort((a, b) => b.row.score - a.row.score || a.index - b.index)
        .map(({ row }) => row)
        // PEOPLE titles need the person, GENRE titles the genre.
        .filter((row) => (group === 'PEOPLE' ? row.reasonDetail?.personName : true)
          && (group === 'GENRE' ? row.reasonDetail?.genreNames?.[0] : true));
    };

    const results = await withSectionTimeout((async () => {
      if (!ctx.usedAnchors.size) return ask([]);
      if (anchorReuseRatio === null || !ANCHOR_REUSE_SECTIONS.has(key)) {
        const fresh = await ask([...ctx.usedAnchors]);
        return fresh.length ? fresh : ask([]);
      }
      const [fresh, any] = await Promise.all([ask([...ctx.usedAnchors]), ask([])]);
      if (!fresh.length) return any;
      return any.length && fresh[0].score < anchorReuseRatio * any[0].score ? any : fresh;
    })());
    if (!results.length) {
      // Only GENRE has a fallback, and only while TF-IDF is not active (PEOPLE/STORY stay hidden).
      if (group === 'GENRE' && !similarityActive()) return buildGenreFallback(ctx, key);
      return section({ key, status: SECTION_STATUS.EMPTY });
    }

    // GENRE: the title names one genre (titleGenre of the top result), so only the works that share
    // that genre with the anchor stay; fewer than MIN_SECTION_ITEMS -> INSUFFICIENT as before.
    const titleGenreName = group === 'GENRE' ? titleGenre(results[0].reasonDetail?.genreNames)?.trim() : null;
    const sharesTitleGenre = (row) => !titleGenreName
      || (row.reasonDetail?.genreNames || []).some((name) => typeof name === 'string' && name.trim() === titleGenreName);
    let top;
    let items = null;
    if (group === 'STORY') {
      const chosen = await chooseStoryAnchor(ctx, results);
      if (chosen) {
        const detailById = new Map(chosen.rows.map((row) => [String(row.contentId), row.reasonDetail]));
        items = show(ctx, chosen.items, (row) => similarReason.STORY(detailById.get(String(row.content_id))));
        [top] = chosen.rows;
      }
    }
    const groups = group === 'STORY' ? []
      : group === 'PEOPLE'
        ? peopleGroups(results).slice(0, MAX_PEOPLE_GROUPS)
        : [results.filter((row) => row.anchorContentId === results[0].anchorContentId && sharesTitleGenre(row))];
    for (const chosen of groups) {
      // getSimilarByGroup returns numeric IDs; DB rows may carry them as strings.
      const detailById = new Map(chosen.map((row) => [String(row.contentId), row.reasonDetail]));
      const cards = await repository.getCardsByIds(chosen.map((row) => row.contentId));
      items = await finalize(ctx, cards, { reasonOf: (row) => similarReason[group](detailById.get(String(row.content_id))) });
      [top] = chosen;
      if (items) break;
    }
    if (!items) return section({ key, status: SECTION_STATUS.INSUFFICIENT });

    if (ctx.usedAnchors.has(String(top.anchorContentId))) ctx.anchorReused += 1;
    ctx.usedAnchors.add(String(top.anchorContentId));
    const vars = { work: top.anchorTitle, person: top.reasonDetail?.personName, genre: titleGenre(top.reasonDetail?.genreNames) };
    return section({
      key,
      status: SECTION_STATUS.OK,
      anchor: { contentId: Number(top.anchorContentId), title: top.anchorTitle },
      items,
      ...ctx.copy.title('explore', key, vars),
    });
  };

  // 5. Emotion: the most recently recorded content the seed rules allow here (POSITIVE, or INTENSE
  // and finished; an anchor not used above when possible), TMDB discover by its title emotion's
  // genres on the user's OTTs. Title emotion: the newest positive one (POSITIVE) or the newest
  // intense one (INTENSE: 화나요 -> 통쾌함, 슬퍼요 -> the common titles), as before.
  const buildEmotion = async (ctx) => {
    const key = 'RECORD_EMOTION';
    if (!ctx.hasRecords) return section({ key, status: SECTION_STATUS.RECORD_REQUIRED, emptyMessage: ctx.recordRequiredMessage });

    // Seed rules unavailable (null): EMPTY rather than an anchor the rules might have ruled out.
    const records = (await emotionRecordsOf(ctx)) || [];
    const anchor = records.find((record) => !ctx.usedAnchors.has(String(record.content_id))) || records[0];
    if (!anchor) return section({ key, status: SECTION_STATUS.EMPTY });

    const emotion = emotionMapping.emotions[String(anchor.emotion_id)];
    const providers = providerParams(ctx) || {};
    // Korean-language titles first, then any language (without it, foreign soap operas lead).
    const groups = [];
    for (const language of [{ with_original_language: 'ko' }, {}]) {
      const lists = [];
      for (const contentType of CONTENT_TYPES) {
        const genres = emotion.genres[contentType] || [];
        if (!genres.length) continue;
        const keywordIds = emotion.keywordIds?.[contentType] || [];
        try {
          lists.push(await discoverCards(contentType, {
            with_genres: genres.join('|'),
            without_genres: withoutGenresFor(contentType, genres, ctx.cardFilter.excludeAnimation),
            ...(keywordIds.length && { with_keywords: keywordIds.join('|') }),
            ...(emotion.minVoteAverage && { 'vote_average.gte': emotion.minVoteAverage }),
            ...(emotion.minVoteCount?.[contentType] && { 'vote_count.gte': emotion.minVoteCount[contentType] }),
            ...language,
            ...providers,
          }));
        } catch (error) {
          logSectionFailure('emotion_discover', error);
        }
      }
      groups.push(interleave(lists));
    }
    const rows = groups.flat();
    const items = await finalize(ctx, rows, {
      knownAvailable: providers.with_watch_providers ? new Set(rows.map((row) => String(row.content_id))) : undefined,
    });
    if (!items) return section({ key, status: SECTION_STATUS.INSUFFICIENT });

    ctx.usedAnchors.add(String(anchor.content_id));
    return section({
      key,
      status: SECTION_STATUS.OK,
      anchor: { contentId: Number(anchor.content_id), title: anchor.title },
      items,
      ...ctx.copy.title('explore', key, { work: anchor.title, emotion: emotion.noun }, { emotionId: anchor.emotion_id }),
    });
  };

  const settle = async (part, load, fallback) => {
    try {
      return await load();
    } catch (error) {
      logSectionFailure(part, error);
      return fallback();
    }
  };

  const getExploreView = async ({ userId, excludeTitleIds = [] }) => {
    const [user, onboarding, recorded] = await Promise.all([
      settle('user', () => repository.getUserById(userId), () => null),
      settle('onboarding', () => onboardingAdapter.getOnboardingPreferences(userId), () => ({
        status: ONBOARDING_STATUS.UNAVAILABLE, preferredContentType: null, genreIds: [], ottIds: [], interestedContentIds: [],
      })),
      settle('recorded_contents', () => repository.getRecordedContentIds(userId), () => null),
    ]);
    const nickname = user?.nickname?.trim() || DEFAULT_NICKNAME;
    // Without the OTT lookup the sections are served unfiltered rather than empty.
    const userOtt = await settle('user_otts', () => ott.resolveUserOtts(onboarding.ottIds), () => ({ applied: false, ottIds: [], names: [], tmdbProviderIds: [], mapping: null }));

    // Titles and shown items rotate per request (config/recommendationCopy.json titleRotation).
    const userCopy = exploreCopy.forRequest ? exploreCopy.forRequest({ excludeTitleIds }) : exploreCopy;
    const ctx = {
      cardFilter: await filter.forUser(onboarding, { userId }),
      userId,
      nickname,
      onboarding,
      userOtt,
      hasRecords: Array.isArray(recorded) && recorded.length > 0,
      copy: userCopy,
      recordRequiredMessage: userCopy.title('explore', 'recordRequired', { nickname }).title,
      excluded: new Set([...(recorded || []), ...onboarding.interestedContentIds.map(String)]),
      used: new Set(),
      usedAnchors: new Set(),
      anchorReused: 0,
      homeShown: new Set(getHomeShownIds(userId)),
      budget: ott.createBudget(),
    };

    const builders = [
      ['ONBOARDING_GENRE', () => buildOnboardingGenre(ctx)],
      ...RECORD_SECTIONS.map(([key, group]) => [key, () => buildRecordGroup(ctx, key, group)]),
      ['RECORD_EMOTION', () => buildEmotion(ctx)],
    ];
    const sections = [];
    // In order: later sections leave out what earlier ones showed.
    for (const [key, build] of builders) {
      if (recorded === null && key !== 'ONBOARDING_GENRE') {
        sections.push(section({ key, status: SECTION_STATUS.ERROR }));
        continue;
      }
      try {
        sections.push(await build());
      } catch (error) {
        logSectionFailure(key, error);
        sections.push(section({ key, status: SECTION_STATUS.ERROR }));
      }
    }

    // Count only: how many record sections reused an earlier section's anchor.
    if (ctx.anchorReused) warn('explore_anchor_reused', { count: ctx.anchorReused });

    const header = userOtt.applied && userOtt.names.length
      ? { ottFilterApplied: true, ottNames: userOtt.names, ...userCopy.title('explore', 'header', { ottNames: headerOttNames(userOtt.names) }) }
      : { ottFilterApplied: false, ottNames: [], ...userCopy.title('explore', 'headerNoOtt', { nickname }) };

    return {
      header,
      // UNKNOWN: the record lookup failed (record sections are ERROR).
      recordStatus: recorded === null ? 'UNKNOWN' : (ctx.hasRecords ? 'HAS_RECORDS' : 'RECORD_REQUIRED'),
      sections,
    };
  };

  return { getExploreView };
};

module.exports = { SECTION_STATUS, createExploreService, ...createExploreService() };
