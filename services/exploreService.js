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
const { toCardContent, toNumberOrNull } = require('./homeCards');
const emotionMapping = require('../config/emotionMapping.json');
const { logWarning } = require('../utils/logger');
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
// Candidates per section that go through the OTT filter.
const POOL_SIZE = 20;
// Results asked from getSimilarByGroup per content type.
const SIMILAR_LIMIT = 30;
// Preferred genres tried for the genre section.
const MAX_GENRES_TRIED = 3;
const MAX_HEADER_OTTS = 3;
const DISCOVER_CACHE_TTL_MS = 1000 * 60 * 60 * 6;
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
} = {}) => {
  const filter = createRecommendationFilter({ repository, facts });
  // TMDB discover -> upsert -> card rows (internal IDs), the ID list cached per filter.
  const discoverCards = async (contentType, params) => {
    const key = `explore-discover:v1:${contentType}:${JSON.stringify(params)}`;
    let ids = cache.get(key);
    if (!ids) {
      const contents = (await discover({ contentType, params })).slice(0, POOL_SIZE);
      await repository.upsertTmdbContents(contents);
      const found = await repository.findContentIdsByTmdbIds({ contentType, tmdbIds: contents.map((content) => content.contentId) });
      const idByTmdbId = new Map(found.map((row) => [String(row.tmdb_id), String(row.content_id)]));
      ids = contents.map((content) => {
        const id = idByTmdbId.get(String(content.contentId));
        if (id) facts.remember(id, content);
        return id;
      }).filter(Boolean);
      cache.set(key, ids, DISCOVER_CACHE_TTL_MS);
    }
    return repository.getCardsByIds(ids);
  };

  const providerParams = (ctx) => (ctx.userOtt.applied && ctx.userOtt.tmdbProviderIds.length ? {
    with_watch_providers: ctx.userOtt.tmdbProviderIds.join('|'),
    watch_region: 'KR',
    with_watch_monetization_types: 'flatrate',
  } : null);

  // Common filter for every section. rows are card rows in rank order.
  const finalize = async (ctx, rows, { reasonOf = () => null, knownAvailable } = {}) => {
    const pool = (await ctx.cardFilter.apply(uniqueRows(rows)
      .filter((row) => !ctx.excluded.has(String(row.content_id)) && !ctx.used.has(String(row.content_id)))))
      .slice(0, POOL_SIZE);

    let items;
    if (ctx.userOtt.applied) {
      const statuses = await ott.classify(pool, ctx.userOtt, { budget: ctx.budget, knownAvailable });
      const withStatus = pool.map((row) => ({ row, ...statuses.get(String(row.content_id)) }));
      const available = withStatus.filter((item) => item.status === OTT_STATUS.AVAILABLE);
      const unknown = withStatus.filter((item) => item.status === OTT_STATUS.UNKNOWN);
      items = available.length >= MIN_SECTION_ITEMS ? available : [...available, ...unknown];
    } else {
      items = pool.map((row) => ({ row, status: null, ottNames: [] }));
    }

    // Avoid repeating home only when enough is left.
    const notOnHome = items.filter((item) => !ctx.homeShown.has(String(item.row.content_id)));
    if (notOnHome.length >= MIN_SECTION_ITEMS) items = notOnHome;
    items = items.slice(0, copy.candidateLimit);
    if (items.length < MIN_SECTION_ITEMS) return null;

    const shown = copy.selectItems(items);
    shown.forEach((item) => ctx.used.add(String(item.row.content_id)));
    return shown.map((item) => ({
      ...toCardContent(item.row),
      reason: reasonOf(item.row),
      ottStatus: item.status,
      ottNames: item.ottNames || [],
    }));
  };

  const onboardingBlocked = (ctx) => {
    if (ctx.onboarding.status === ONBOARDING_STATUS.UNAVAILABLE) return SECTION_STATUS.ERROR;
    if (ctx.onboarding.status !== ONBOARDING_STATUS.COMPLETED || !ctx.onboarding.genreIds.length) return SECTION_STATUS.ONBOARDING_REQUIRED;
    return null;
  };

  // 1. Onboarding genre: provider-filtered TMDB discover (already on the user's OTTs) first, then
  // DB candidates of that genre. The first preferred genre that fills the section is used.
  const buildOnboardingGenre = async (ctx) => {
    const key = 'ONBOARDING_GENRE';
    const blocked = onboardingBlocked(ctx);
    if (blocked) return section({ key, status: blocked });

    const genreIds = ctx.onboarding.genreIds.slice(0, MAX_GENRES_TRIED);
    const names = new Map((await explore.getGenres(genreIds)).map((row) => [String(row.genre_id), row.genre_name]));
    const mappingRows = await explore.getTmdbGenreMapping(genreIds);
    const tmdbGenresOf = (genreId, contentType) => (mappingRows
      ? mappingRows.filter((row) => String(row.genre_id) === String(genreId) && row.content_type === contentType).map((row) => Number(row.tmdb_genre_id))
      : FALLBACK_TMDB_GENRES[names.get(String(genreId))]?.[contentType] || []);
    const types = contentTypesFor(ctx.onboarding.preferredContentType);

    for (const genreId of genreIds) {
      const genre = names.get(String(genreId));
      if (!genre) continue;

      const discovered = [];
      const providers = providerParams(ctx);
      if (providers) {
        for (const contentType of types) {
          const tmdbGenres = tmdbGenresOf(genreId, contentType);
          if (!tmdbGenres.length) continue;
          try {
            discovered.push(await discoverCards(contentType, {
              with_genres: tmdbGenres.join('|'), without_genres: withoutGenresFor(contentType, tmdbGenres, ctx.cardFilter.excludeAnimation), ...providers,
            }));
          } catch (error) {
            logSectionFailure('onboarding_genre_discover', error);
          }
        }
      }
      const fromDb = (await Promise.all(types.map((contentType) => repository.getOnboardingCandidates({
        userId: ctx.userId, contentType, genreIds: [genreId], ottIds: [], excludeIds: [...ctx.excluded, ...ctx.used], limit: POOL_SIZE,
      })))).flat().sort(byPopularity);

      const discoveredRows = interleave(discovered);
      const items = await finalize(ctx, [...discoveredRows, ...fromDb], {
        reasonOf: (row) => row.genres || row.genre || null,
        knownAvailable: new Set(discoveredRows.map((row) => String(row.content_id))),
      });
      if (items) return section({ key, status: SECTION_STATUS.OK, items, ...copy.title('explore', key, { nickname: ctx.nickname, genre }) });
    }
    return section({ key, status: SECTION_STATUS.INSUFFICIENT });
  };

  const similarReason = {
    PEOPLE: (detail) => (detail?.personName ? `${detail.personName} 출연` : null),
    STORY: (detail) => (Array.isArray(detail?.keywords) && detail.keywords.length
      ? detail.keywords.slice(0, 3).map((keyword) => `#${keyword}`).join(' ') : null),
    GENRE: (detail) => (Array.isArray(detail?.genreNames) && detail.genreNames.length ? detail.genreNames.join(' · ') : null),
  };

  // 2-4. getSimilarByGroup (Codex TF-IDF; stub returns []). One anchor per section: the anchor of
  // the best result (PEOPLE: anchor and person), so the title can name it. Anchors used by earlier
  // sections are avoided when another anchor exists.
  const buildRecordGroup = async (ctx, key, group) => {
    if (!ctx.hasRecords) return section({ key, status: SECTION_STATUS.RECORD_REQUIRED, emptyMessage: ctx.recordRequiredMessage });

    const ask = async (excludeAnchorContentIds) => {
      const lists = await Promise.all(CONTENT_TYPES.map((contentType) => getSimilarByGroup({
        userId: ctx.userId,
        contentType,
        group,
        limit: SIMILAR_LIMIT,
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

    let results = await ask([...ctx.usedAnchors]);
    if (!results.length && ctx.usedAnchors.size) results = await ask([]);
    if (!results.length) return section({ key, status: SECTION_STATUS.EMPTY });

    const top = results[0];
    const personKey = (row) => String(row.reasonDetail?.personId ?? row.reasonDetail?.personName);
    const chosen = results.filter((row) => row.anchorContentId === top.anchorContentId
      && (group !== 'PEOPLE' || personKey(row) === personKey(top)));
    const detailById = new Map(chosen.map((row) => [row.contentId, row.reasonDetail]));
    const cards = await repository.getCardsByIds(chosen.map((row) => row.contentId));
    const items = await finalize(ctx, cards, { reasonOf: (row) => similarReason[group](detailById.get(String(row.content_id))) });
    if (!items) return section({ key, status: SECTION_STATUS.INSUFFICIENT });

    ctx.usedAnchors.add(top.anchorContentId);
    const vars = { work: top.anchorTitle, person: top.reasonDetail?.personName, genre: top.reasonDetail?.genreNames?.[0] };
    return section({
      key,
      status: SECTION_STATUS.OK,
      anchor: { contentId: Number(top.anchorContentId), title: top.anchorTitle },
      items,
      ...copy.title('explore', key, vars),
    });
  };

  // 5. Emotion: the newest record with a mapped emotion (an anchor not used above when possible),
  // TMDB discover by the emotion's genres on the user's OTTs.
  const buildEmotion = async (ctx) => {
    const key = 'RECORD_EMOTION';
    if (!ctx.hasRecords) return section({ key, status: SECTION_STATUS.RECORD_REQUIRED, emptyMessage: ctx.recordRequiredMessage });

    const records = (await explore.getEmotionRecords(ctx.userId))
      .filter((record) => emotionMapping.emotions[String(record.emotion_id)]);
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
      ...copy.title('explore', key, { work: anchor.title, emotion: emotion.noun }, { emotionId: anchor.emotion_id }),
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

  const getExploreView = async ({ userId }) => {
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

    const ctx = {
      cardFilter: await filter.forUser(onboarding),
      userId,
      nickname,
      onboarding,
      userOtt,
      hasRecords: Array.isArray(recorded) && recorded.length > 0,
      recordRequiredMessage: copy.title('explore', 'recordRequired', { nickname }).title,
      excluded: new Set([...(recorded || []), ...onboarding.interestedContentIds.map(String)]),
      used: new Set(),
      usedAnchors: new Set(),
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

    const header = userOtt.applied && userOtt.names.length
      ? { ottFilterApplied: true, ottNames: userOtt.names, ...copy.title('explore', 'header', { ottNames: headerOttNames(userOtt.names) }) }
      : { ottFilterApplied: false, ottNames: [], ...copy.title('explore', 'headerNoOtt', { nickname }) };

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
