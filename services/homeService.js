const homeRepository = require('../repositories/homeRepository');
const homeOnboardingAdapter = require('./homeOnboardingAdapter');
const { ONBOARDING_STATUS } = require('./homeOnboardingAdapter');
const koreanPopularContents = require('./koreanPopularContents');
const interestedSimilarContents = require('./interestedSimilarContents');
const { logWarning } = require('../utils/logger');
const { errorCode } = require('../utils/redact');

const HOME_RECOMMENDATION_LIMIT = 10;
const DESCRIPTION_LIMIT = 80;
const SCHEMA_ERRORS = new Set(['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR']);

// Values Android may receive. ALGORITHM is reserved for stored algorithm results, which plug
// in as an extra tier in front of DEFAULT_RECOMMENDATION_TIERS without changing the contract.
const RECOMMENDATION_SOURCE = Object.freeze({
  ALGORITHM: 'ALGORITHM',
  ONBOARDING_PREFERENCE: 'ONBOARDING_PREFERENCE',
  POPULAR_FALLBACK: 'POPULAR_FALLBACK',
  EMPTY: 'EMPTY',
  RECORD: 'RECORD',
  INTERESTED_SIMILAR: 'INTERESTED_SIMILAR',
});

// Finer than source: which tier filled the items (recommendationSections[].origins).
const RECOMMENDATION_ORIGIN = Object.freeze({
  RECORD: 'RECORD',
  INTERESTED_SIMILAR: 'INTERESTED_SIMILAR',
  ONBOARDING: 'ONBOARDING',
  TMDB_KR_POPULAR: 'TMDB_KR_POPULAR',
  DB_POPULAR: 'DB_POPULAR',
});

const truncateText = (value) => {
  if (!value) {
    return '';
  }

  const text = String(value).trim();
  return text.length > DESCRIPTION_LIMIT ? `${text.slice(0, DESCRIPTION_LIMIT)}...` : text;
};

const toNumberOrNull = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

const toHomeContent = (row) => ({
  contentId: row.content_id,
  title: row.title,
  posterUrl: row.poster_url,
  contentType: row.content_type,
  releaseYear: row.release_year,
  genre: row.genres || row.genre || null,
  genres: row.genres || row.genre || null,
  detailPath: `/api/contents/${row.content_type}/${row.content_id}/detail`,
});

const toRecommendedContent = (row, recommendationSource, reason) => ({
  ...toHomeContent(row),
  tmdbId: toNumberOrNull(row.tmdb_id),
  releaseDate: row.release_date || null,
  overview: row.overview ? truncateText(row.overview) : null,
  popularity: toNumberOrNull(row.popularity),
  voteAverage: toNumberOrNull(row.vote_average),
  recommendationSource,
  reason,
});

const toRecentRecord = (row) => {
  if (!row) {
    return null;
  }

  return {
    recordId: String(row.record_id),
    recordType: row.record_type,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    recentRecordAt: row.recent_record_at,
    contentId: row.content_id,
    title: row.title,
    posterUrl: row.poster_url,
    releaseYear: row.release_year,
    episodeNumber: row.episode_number,
    contentType: row.content_type,
    description: truncateText(row.description),
    detailPath: `/api/contents/${row.content_type}/${row.content_id}/detail`,
  };
};

// Record-based recommendations come first once the per-row criteria are decided by the team.
// Until then the tier yields nothing and users with records fall through to onboarding/popular.
const recordTier = {
  source: RECOMMENDATION_SOURCE.RECORD,
  origin: RECOMMENDATION_ORIGIN.RECORD,
  appliesTo: () => true,
  fetch: async () => [],
  reason: () => null,
};

// "좋아하신 기생충과 비슷해요": 과 after a final consonant, otherwise 와. A trailing digit is read
// in Korean (1988 -> 팔 -> 과); other non-Hangul endings (e.g. Latin letters) use 와.
const DIGITS_WITH_FINAL = new Set(['0', '1', '3', '6', '7', '8']); // 영 일 삼 육 칠 팔
const withParticle = (title) => {
  const text = title.trim();
  const last = text.slice(-1);
  const code = last.charCodeAt(0) - 0xac00;
  const hasFinal = (code >= 0 && code <= 11171) ? code % 28 !== 0 : DIGITS_WITH_FINAL.has(last);
  return `${text}${hasFinal ? '과' : '와'}`;
};

// Titles recommended by TMDB for the onboarding interested contents (liked titles), Korean first.
const interestedTier = {
  source: RECOMMENDATION_SOURCE.INTERESTED_SIMILAR,
  origin: RECOMMENDATION_ORIGIN.INTERESTED_SIMILAR,
  appliesTo: ({ onboarding }) => onboarding.interestedContentIds.length > 0,
  async fetch({ repository, interestedSimilar, userId, contentType, onboarding, excludeIds, limit }) {
    const candidates = await interestedSimilar.getCandidates({ contentType, interestedContentIds: onboarding.interestedContentIds });
    if (!candidates.length) return [];
    const sourceTitle = new Map(candidates.map((candidate) => [String(candidate.contentId), candidate.sourceTitle]));
    const rows = await repository.getContentsByIds({
      userId, contentType, ids: candidates.map((candidate) => candidate.contentId), excludeIds, limit,
    });
    return rows.map((row) => ({ ...row, interested_source_title: sourceTitle.get(String(row.content_id)) || null }));
  },
  reason: (row) => (row.interested_source_title ? `좋아하신 ${withParticle(row.interested_source_title)} 비슷해요` : null),
};

const onboardingTier = {
  source: RECOMMENDATION_SOURCE.ONBOARDING_PREFERENCE,
  origin: RECOMMENDATION_ORIGIN.ONBOARDING,
  appliesTo: ({ onboarding, contentType }) => onboarding.status === ONBOARDING_STATUS.COMPLETED
    && [contentType, 'BOTH', null].includes(onboarding.preferredContentType)
    && (onboarding.genreIds.length > 0 || onboarding.ottIds.length > 0),
  async fetch({ repository, userId, contentType, onboarding, excludeIds, limit }) {
    try {
      return await repository.getOnboardingCandidates({
        userId,
        contentType,
        genreIds: onboarding.genreIds,
        ottIds: onboarding.ottIds,
        excludeIds,
        limit,
      });
    } catch (error) {
      if (SCHEMA_ERRORS.has(error.code)) return [];
      throw error;
    }
  },
  reason: (row) => {
    if (row.matched_genres) return `선호 장르: ${row.matched_genres}`;
    return Number(row.ott_match) === 1 ? '구독 중인 OTT에서 볼 수 있어요' : null;
  },
};

// TMDB discover (watch_region=KR, Korean originals first), cached for all users.
const koreanPopularTier = {
  source: RECOMMENDATION_SOURCE.POPULAR_FALLBACK,
  origin: RECOMMENDATION_ORIGIN.TMDB_KR_POPULAR,
  appliesTo: () => true,
  async fetch({ repository, koreanPopular, userId, contentType, excludeIds, limit }) {
    const ids = await koreanPopular.getContentIds(contentType);
    return repository.getContentsByIds({ userId, contentType, ids, excludeIds, limit });
  },
  reason: () => null,
};

// Popular contents already in the DB; only tops up when TMDB failed or ran short.
const popularTier = {
  source: RECOMMENDATION_SOURCE.POPULAR_FALLBACK,
  origin: RECOMMENDATION_ORIGIN.DB_POPULAR,
  appliesTo: () => true,
  async fetch({ repository, userId, contentType, excludeIds, limit }) {
    try {
      return await repository.getPopularCandidates({ userId, contentType, excludeIds, limit });
    } catch (error) {
      if (error.code !== 'ER_BAD_FIELD_ERROR') throw error;
      // Older schemas without popularity/release_date: keep serving the legacy popular list.
      return repository.getPopularContents({ contentType, limit: limit + excludeIds.length });
    }
  },
  reason: () => null,
};

const DEFAULT_RECOMMENDATION_TIERS = Object.freeze([recordTier, interestedTier, onboardingTier, koreanPopularTier, popularTier]);

const logHomeFailure = (part, error, details = {}) => {
  logWarning('home_part_failed', { part, ...details, code: errorCode(error), reason: error?.name || null });
};

// Fills one section tier by tier; later tiers only top up what earlier tiers left empty.
// A failing tier is logged and skipped, so the section is filled by the next tiers instead of a 500.
const buildRecommendationSection = async ({ repository, koreanPopular, interestedSimilar, tiers, userId, contentType, onboarding, limit }) => {
  const excluded = new Set(onboarding.interestedContentIds.map(String));
  const items = [];
  const origins = [];

  for (const tier of tiers) {
    if (items.length >= limit) break;
    if (!tier.appliesTo({ onboarding, contentType })) continue;

    let rows;
    try {
      rows = await tier.fetch({
        repository,
        koreanPopular,
        interestedSimilar,
        userId,
        contentType,
        onboarding,
        excludeIds: [...excluded],
        limit: limit - items.length,
      });
    } catch (error) {
      logHomeFailure('recommendation_tier', error, { tier: tier.origin || tier.source, contentType });
      continue;
    }

    const before = items.length;
    for (const row of rows || []) {
      const key = String(row.content_id);
      if (excluded.has(key)) continue;
      excluded.add(key);
      items.push(toRecommendedContent(row, tier.source, tier.reason(row)));
      if (items.length >= limit) break;
    }
    if (items.length > before) origins.push(tier.origin || tier.source);
  }

  return {
    contents: items,
    source: items.length > 0 ? items[0].recommendationSource : RECOMMENDATION_SOURCE.EMPTY,
    sources: [...new Set(items.map((item) => item.recommendationSource))],
    origins,
    limit,
  };
};

const toSectionSummary = (section) => ({
  source: section.source,
  sources: section.sources,
  origins: section.origins,
  count: section.contents.length,
  limit: section.limit,
});

const unavailableOnboarding = () => ({
  status: ONBOARDING_STATUS.UNAVAILABLE,
  preferredContentType: null,
  genreIds: [],
  ottIds: [],
  interestedContentIds: [],
});

// Every part of the home view is optional: a failure is logged and replaced by its empty value.
const settle = async (part, load, fallback) => {
  try {
    return await load();
  } catch (error) {
    logHomeFailure(part, error);
    return fallback();
  }
};

const getHomeView = async ({
  userId,
  repository = homeRepository,
  onboardingAdapter = homeOnboardingAdapter,
  koreanPopular = koreanPopularContents,
  interestedSimilar = interestedSimilarContents,
  tiers = DEFAULT_RECOMMENDATION_TIERS,
}) => {
  const [user, recentRecord, onboarding, newContents] = await Promise.all([
    settle('user', () => repository.getUserById(userId), () => null),
    settle('recent_record', () => repository.getRecentRecord(userId), () => null),
    // UNAVAILABLE, not REQUIRED: a lookup failure must not send the user back to onboarding.
    settle('onboarding', () => onboardingAdapter.getOnboardingPreferences(userId), unavailableOnboarding),
    settle('new_contents', () => repository.getNewContents(HOME_RECOMMENDATION_LIMIT), () => []),
  ]);

  const sectionOptions = { repository, koreanPopular, interestedSimilar, tiers, userId, onboarding, limit: HOME_RECOMMENDATION_LIMIT };
  const [recommendedMovies, recommendedDramas] = await Promise.all([
    buildRecommendationSection({ ...sectionOptions, contentType: 'MOVIE' }),
    buildRecommendationSection({ ...sectionOptions, contentType: 'DRAMA' }),
  ]);

  return {
    user: user ? {
      userId: user.user_id,
      nickname: user.nickname,
    } : {
      userId,
      nickname: null,
    },
    recentRecord: toRecentRecord(recentRecord),
    recommendedMovies: recommendedMovies.contents,
    recommendedDramas: recommendedDramas.contents,
    recommendationSources: {
      recommendedMovies: recommendedMovies.source,
      recommendedDramas: recommendedDramas.source,
    },
    recommendationSections: {
      recommendedMovies: toSectionSummary(recommendedMovies),
      recommendedDramas: toSectionSummary(recommendedDramas),
    },
    onboardingStatus: onboarding.status,
    newContents: newContents.map(toHomeContent),
  };
};

module.exports = {
  DEFAULT_RECOMMENDATION_TIERS,
  HOME_RECOMMENDATION_LIMIT,
  RECOMMENDATION_ORIGIN,
  RECOMMENDATION_SOURCE,
  buildRecommendationSection,
  getHomeView,
};
