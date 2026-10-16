const homeRepository = require('../repositories/homeRepository');
const homeOnboardingAdapter = require('./homeOnboardingAdapter');
const { ONBOARDING_STATUS } = require('./homeOnboardingAdapter');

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

const onboardingTier = {
  source: RECOMMENDATION_SOURCE.ONBOARDING_PREFERENCE,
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

const popularTier = {
  source: RECOMMENDATION_SOURCE.POPULAR_FALLBACK,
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

const DEFAULT_RECOMMENDATION_TIERS = Object.freeze([onboardingTier, popularTier]);

// Fills one section tier by tier; later tiers only top up what earlier tiers left empty.
const buildRecommendationSection = async ({ repository, tiers, userId, contentType, onboarding, limit }) => {
  const excluded = new Set(onboarding.interestedContentIds.map(String));
  const items = [];

  for (const tier of tiers) {
    if (items.length >= limit) break;
    if (!tier.appliesTo({ onboarding, contentType })) continue;

    const rows = await tier.fetch({
      repository,
      userId,
      contentType,
      onboarding,
      excludeIds: [...excluded],
      limit: limit - items.length,
    });

    for (const row of rows) {
      const key = String(row.content_id);
      if (excluded.has(key)) continue;
      excluded.add(key);
      items.push(toRecommendedContent(row, tier.source, tier.reason(row)));
      if (items.length >= limit) break;
    }
  }

  return {
    contents: items,
    source: items.length > 0 ? items[0].recommendationSource : RECOMMENDATION_SOURCE.EMPTY,
  };
};

const getHomeView = async ({
  userId,
  repository = homeRepository,
  onboardingAdapter = homeOnboardingAdapter,
  tiers = DEFAULT_RECOMMENDATION_TIERS,
}) => {
  const [user, recentRecord, onboarding, newContents] = await Promise.all([
    repository.getUserById(userId),
    repository.getRecentRecord(userId),
    onboardingAdapter.getOnboardingPreferences(userId),
    repository.getNewContents(HOME_RECOMMENDATION_LIMIT),
  ]);

  const sectionOptions = { repository, tiers, userId, onboarding, limit: HOME_RECOMMENDATION_LIMIT };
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
    onboardingStatus: onboarding.status,
    newContents: newContents.map(toHomeContent),
  };
};

module.exports = {
  DEFAULT_RECOMMENDATION_TIERS,
  RECOMMENDATION_SOURCE,
  buildRecommendationSection,
  getHomeView,
};
