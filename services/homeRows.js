// GET /home?layout=rows: the five home rows. Rows 1-3 are shared by every user (homeCommonRows);
// rows 4-5 come from the onboarding answers. Every row is optional: a failure becomes that row's
// ERROR status and the other rows are still served.
const memoryCache = require('./memoryCache');
const homeRepository = require('../repositories/homeRepository');
const homeCommonRows = require('./homeCommonRows');
const interestedSimilarContents = require('./interestedSimilarContents');
const recommendationCopy = require('./recommendationCopy');
const contentFacts = require('./contentFacts');
const { createRecommendationFilter } = require('./recommendationFilter');
const { createDiscoverCards } = require('./discoverCards');
const { dramaKeywordDiscovers } = require('./genreKeywords');
const { ONBOARDING_STATUS } = require('./homeOnboardingAdapter');
const { toCardContent, toNumberOrNull } = require('./homeCards');
const { logWarning } = require('../utils/logger');
const { errorCode } = require('../utils/redact');

const ROW_STATUS = Object.freeze({
  OK: 'OK',
  ONBOARDING_REQUIRED: 'ONBOARDING_REQUIRED',
  EMPTY: 'EMPTY',
  ERROR: 'ERROR',
});

// A personal row with fewer items than this tries the next genre/liked title, and is EMPTY if none has more.
const MIN_PERSONAL_ITEMS = 3;
// At most this many liked titles are tried as the anchor of the INTERESTED_SIMILAR row.
const MAX_INTERESTED_ANCHORS = 5;
// Contents shown on home, kept per user so the explore tab can avoid repeating them.
const SHOWN_CACHE_TTL_MS = 1000 * 60 * 10;
const shownCacheKey = (userId) => `home-shown:v1:${userId}`;
const DEFAULT_NICKNAME = '회원';

const toRow = ({ key, status, title = null, titleId = null, anchor = null, rows = [], copy }) => ({
  key,
  title,
  titleId,
  status,
  anchor,
  items: copy.selectItems(rows).map((row) => ({ ...toCardContent(row), reason: null })),
});

const contentTypesFor = (preferredContentType) => (
  ['MOVIE', 'DRAMA'].includes(preferredContentType) ? [preferredContentType] : ['MOVIE', 'DRAMA']
);

const byPopularity = (a, b) => (toNumberOrNull(b.popularity) ?? -1) - (toNumberOrNull(a.popularity) ?? -1)
  || Number(a.content_id) - Number(b.content_id);

const onboardingBlocker = (onboarding) => {
  if (onboarding.status === ONBOARDING_STATUS.UNAVAILABLE) return ROW_STATUS.ERROR;
  if (onboarding.status !== ONBOARDING_STATUS.COMPLETED) return ROW_STATUS.ONBOARDING_REQUIRED;
  return null;
};

// Personal rows ask for this many times the row size, since the card filter drops some.
const OVERFETCH = 2;

const interleave = (lists) => {
  const merged = [];
  for (let index = 0; lists.some((list) => index < list.length); index += 1) {
    for (const list of lists) if (index < list.length) merged.push(list[index]);
  }
  return merged;
};

const uniqueById = (rows) => {
  const seen = new Set();
  return rows.filter((row) => !seen.has(String(row.content_id)) && seen.add(String(row.content_id)));
};

// Row 4: the preferred genre with the most candidates (ties keep the onboarding order).
// Dramas of a genre TMDB TV lacks (로맨스) are found by keywords (Korean titles first); the
// movie and drama lists then alternate. Other genres keep one popularity order.
const buildGenreRow = async ({ repository, userId, onboarding, nickname, excludeIds, copy, cardFilter, discoverCards }) => {
  const key = 'ONBOARDING_GENRE';
  const blocked = onboardingBlocker(onboarding);
  if (blocked) return toRow({ key, status: blocked, copy });

  let names = new Map();
  try {
    names = new Map((await repository.getGenreNames(onboarding.genreIds)).map((row) => [String(row.genre_id), row.genre_name]));
  } catch (error) {
    // Without names the row still works from matched_genres, only without the keyword supplement.
    logRowFailure('genre_names', error);
  }

  let best = null;
  for (const genreId of onboarding.genreIds) {
    const types = contentTypesFor(onboarding.preferredContentType);
    const lists = await Promise.all(types.map((contentType) => repository.getOnboardingCandidates({
      userId, contentType, genreIds: [genreId], ottIds: [], excludeIds, limit: copy.candidateLimit * OVERFETCH,
    })));

    let keywordDramas = [];
    if (types.includes('DRAMA')) {
      for (const params of dramaKeywordDiscovers(names.get(String(genreId)))) {
        try {
          keywordDramas.push(...await discoverCards('DRAMA', params));
        } catch (error) {
          logRowFailure('genre_keyword_discover', error);
        }
      }
      keywordDramas = keywordDramas.filter((row) => !excludeIds.includes(String(row.content_id)));
    }

    const merged = keywordDramas.length
      ? interleave(types.map((contentType, index) => (contentType === 'DRAMA'
        ? uniqueById([...keywordDramas, ...lists[index].sort(byPopularity)])
        : lists[index].sort(byPopularity))))
      : lists.flat().sort(byPopularity);
    const rows = (await cardFilter.apply(merged)).slice(0, copy.candidateLimit);
    const genre = names.get(String(genreId)) || rows.find((row) => row.matched_genres)?.matched_genres;
    if (rows.length && (!best || rows.length > best.rows.length)) best = { genre, rows };
    if (best && best.rows.length >= copy.candidateLimit) break;
  }

  if (!best || best.rows.length < MIN_PERSONAL_ITEMS || !best.genre) return toRow({ key, status: ROW_STATUS.EMPTY, copy });
  return toRow({ key, status: ROW_STATUS.OK, rows: best.rows, copy, ...copy.title('home', key, { nickname, genre: best.genre }) });
};

// Row 5: TMDB recommendations of one liked title, so the row title can name it. The first liked
// title (onboarding order) with enough candidates is the anchor.
const buildInterestedRow = async ({ repository, interestedSimilar, userId, onboarding, excludeIds, copy, cardFilter }) => {
  const key = 'INTERESTED_SIMILAR';
  const blocked = onboardingBlocker(onboarding);
  if (blocked) return toRow({ key, status: blocked, copy });
  if (!onboarding.interestedContentIds.length) return toRow({ key, status: ROW_STATUS.EMPTY, copy });

  const order = new Map(onboarding.interestedContentIds.map((id, index) => [String(id), index]));
  const sources = (await repository.getContentRefsByIds(onboarding.interestedContentIds))
    .sort((a, b) => order.get(String(a.content_id)) - order.get(String(b.content_id)))
    .slice(0, MAX_INTERESTED_ANCHORS);

  let best = null;
  for (const source of sources) {
    const candidates = await interestedSimilar.getCandidates({
      contentType: source.content_type, interestedContentIds: [source.content_id],
    });
    if (!candidates.length) continue;
    const rows = (await cardFilter.apply(await repository.getContentsByIds({
      userId,
      contentType: source.content_type,
      ids: candidates.map((candidate) => candidate.contentId),
      excludeIds,
      limit: copy.candidateLimit * OVERFETCH,
    }))).slice(0, copy.candidateLimit);
    if (!best || rows.length > best.rows.length) best = { source, rows };
    if (rows.length >= MIN_PERSONAL_ITEMS) break;
  }

  if (!best || best.rows.length < MIN_PERSONAL_ITEMS) return toRow({ key, status: ROW_STATUS.EMPTY, copy });
  return toRow({
    key,
    status: ROW_STATUS.OK,
    anchor: { contentId: best.source.content_id, title: best.source.title },
    rows: best.rows,
    copy,
    ...copy.title('home', key, { work: best.source.title }),
  });
};

const logRowFailure = (row, error) => {
  logWarning('home_row_failed', { row, code: errorCode(error), reason: error?.name || null });
};

const buildHomeRows = async ({
  userId,
  user,
  onboarding,
  repository = homeRepository,
  commonRows = homeCommonRows,
  interestedSimilar = interestedSimilarContents,
  copy: baseCopy = recommendationCopy,
  // titleIds the app showed last time (prevTitleIds): another candidate is picked when there is one.
  excludeTitleIds = [],
  cache = memoryCache,
  facts = contentFacts,
  discover,
  // Age rule (services/ageRatingPolicy.js); injectable for tests.
  ages,
}) => {
  const nickname = user?.nickname?.trim() || DEFAULT_NICKNAME;
  // Titles and shown items rotate per request (config/recommendationCopy.json titleRotation).
  const copy = baseCopy.forRequest ? baseCopy.forRequest({ excludeTitleIds }) : baseCopy;
  const cardFilter = await createRecommendationFilter({ repository, facts, ...(ages && { ages }) }).forUser(onboarding, { userId });
  const discoverCards = createDiscoverCards({ repository, cache, facts, ...(discover && { discover }) });

  const common = await Promise.all(homeCommonRows.COMMON_ROWS.map(async (key) => {
    try {
      // Common rows keep animation (rows 1-3 are the same for everyone); titles are still checked.
      const rows = await cardFilter.apply(await commonRows.getRow(key), { animation: false });
      return toRow({ key, status: rows.length ? ROW_STATUS.OK : ROW_STATUS.EMPTY, rows, copy, ...copy.title('home', key) });
    } catch (error) {
      logRowFailure(key, error);
      return toRow({ key, status: ROW_STATUS.ERROR, copy, ...copy.title('home', key) });
    }
  }));

  let recorded = [];
  try {
    recorded = await repository.getRecordedContentIds(userId);
  } catch (error) {
    // Status rows are still excluded by the tier queries themselves.
    logRowFailure('recorded_contents', error);
  }

  // Personal rows leave out what the common rows already show, everything the user recorded and
  // the liked titles; row 5 also leaves out row 4.
  const excluded = new Set([
    ...recorded,
    ...onboarding.interestedContentIds.map(String),
    ...common.flatMap((row) => row.items.map((item) => String(item.contentId))),
  ]);
  const personal = [];
  for (const [key, build] of [['ONBOARDING_GENRE', buildGenreRow], ['INTERESTED_SIMILAR', buildInterestedRow]]) {
    let row;
    try {
      row = await build({ repository, interestedSimilar, userId, onboarding, nickname, excludeIds: [...excluded], copy, cardFilter, discoverCards });
    } catch (error) {
      logRowFailure(key, error);
      row = toRow({ key, status: ROW_STATUS.ERROR, copy });
    }
    row.items.forEach((item) => excluded.add(String(item.contentId)));
    personal.push(row);
  }

  const rows = [...common, ...personal];
  cache.set(shownCacheKey(userId), rows.flatMap((row) => row.items.map((item) => String(item.contentId))), SHOWN_CACHE_TTL_MS);
  return rows;
};

// Content IDs this user was shown on home in the last few minutes, or [] if unknown.
const getRecentlyShownContentIds = (userId, cache = memoryCache) => cache.get(shownCacheKey(userId)) || [];

module.exports = {
  MIN_PERSONAL_ITEMS,
  ROW_STATUS,
  buildHomeRows,
  getRecentlyShownContentIds,
};
