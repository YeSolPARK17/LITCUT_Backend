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

const getRecommendedContentsWithFallback = async ({ userId, contentType, limit }) => {
  try {
    const recommendedContents = await homeRepository.getRecommendedContents({ userId, contentType, limit });

    if (recommendedContents.length > 0) {
      return recommendedContents;
    }
  } catch (error) {
    if (!IGNORABLE_FALLBACK_ERRORS.has(error.code)) {
      throw error;
    }
  }

  return homeRepository.getPopularContents({ contentType, limit });
};

const getHomeView = async ({ userId }) => {
  const [user, recentRecord, recommendedMovies, recommendedDramas, newContents] = await Promise.all([
    homeRepository.getUserById(userId),
    homeRepository.getRecentRecord(userId),
    getRecommendedContentsWithFallback({ userId, contentType: 'MOVIE', limit: HOME_RECOMMENDATION_LIMIT }),
    getRecommendedContentsWithFallback({ userId, contentType: 'DRAMA', limit: HOME_RECOMMENDATION_LIMIT }),
    homeRepository.getNewContents(HOME_RECOMMENDATION_LIMIT),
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
    recommendedMovies: recommendedMovies.map(toHomeContent),
    recommendedDramas: recommendedDramas.map(toHomeContent),
    newContents: newContents.map(toHomeContent),
  };
};

module.exports = {
  getHomeView,
};
