const homeRepository = require('../repositories/homeRepository');

const HOME_RECOMMENDATION_LIMIT = 10;
const DESCRIPTION_LIMIT = 80;
const IGNORABLE_FALLBACK_ERRORS = new Set(['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR']);

const truncateText = (value) => {
  if (!value) {
    return '';
  }

  const text = String(value).trim();
  return text.length > DESCRIPTION_LIMIT ? `${text.slice(0, DESCRIPTION_LIMIT)}...` : text;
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

const getRecommendedContentsWithFallback = async ({ userId, contentType, limit, repository = homeRepository }) => {
  try {
    const recommendedContents = await repository.getRecommendedContents({ userId, contentType, limit });

    if (recommendedContents.length > 0) {
      return { contents: recommendedContents, source: 'STORED_RECOMMENDATION' };
    }
  } catch (error) {
    if (!IGNORABLE_FALLBACK_ERRORS.has(error.code)) {
      throw error;
    }
  }

  const popularContents = await repository.getPopularContents({ contentType, limit });
  return {
    contents: popularContents,
    source: popularContents.length > 0 ? 'POPULAR_FALLBACK' : 'EMPTY',
  };
};

const getHomeView = async ({ userId, repository = homeRepository }) => {
  const [user, recentRecord, recommendedMovies, recommendedDramas, newContents] = await Promise.all([
    repository.getUserById(userId),
    repository.getRecentRecord(userId),
    getRecommendedContentsWithFallback({ userId, contentType: 'MOVIE', limit: HOME_RECOMMENDATION_LIMIT, repository }),
    getRecommendedContentsWithFallback({ userId, contentType: 'DRAMA', limit: HOME_RECOMMENDATION_LIMIT, repository }),
    repository.getNewContents(HOME_RECOMMENDATION_LIMIT),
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
    recommendedMovies: recommendedMovies.contents.map(toHomeContent),
    recommendedDramas: recommendedDramas.contents.map(toHomeContent),
    recommendationSources: {
      recommendedMovies: recommendedMovies.source,
      recommendedDramas: recommendedDramas.source,
    },
    newContents: newContents.map(toHomeContent),
  };
};

module.exports = {
  getHomeView,
  getRecommendedContentsWithFallback,
};
