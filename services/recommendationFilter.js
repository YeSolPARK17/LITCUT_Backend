// Card filter shared by the home rows and the explore tab:
// - the display title is the Korean title, else the English title; cards with neither are dropped;
// - animation (TMDB 16) is dropped unless the user picked the animation genre in onboarding.
const homeRepository = require('../repositories/homeRepository');
const contentFacts = require('./contentFacts');
const { logWarning } = require('../utils/logger');
const { errorCode } = require('../utils/redact');

const createRecommendationFilter = ({ repository = homeRepository, facts = contentFacts } = {}) => {
  // For one request. excludeAnimation is decided once from the onboarding genres.
  const forUser = async (onboarding) => {
    // Without the genre lookup, animation is still dropped by the TMDB genre facts.
    const animationGenreIds = await Promise.resolve().then(() => repository.getAnimationGenreIds()).catch((error) => {
      logWarning('recommendation_filter_genres_failed', { code: errorCode(error), reason: error?.name || null });
      return [];
    });
    const pickedAnimation = (onboarding?.genreIds || []).map(String).some((id) => animationGenreIds.includes(id));
    const excludeAnimation = !pickedAnimation;

    // rows: card rows (content_id, title, ...). Returns the kept rows, title replaced by the display title.
    const apply = async (rows, { animation = excludeAnimation } = {}) => {
      const titled = rows.flatMap((row) => {
        const title = facts.displayTitle(row);
        return title ? [{ ...row, title }] : [];
      });
      if (!animation || !titled.length) return titled;
      const inAnimation = new Set(!animationGenreIds.length ? [] : await repository.getContentIdsInGenres({
        contentIds: titled.map((row) => String(row.content_id)),
        genreIds: animationGenreIds,
      }));
      return titled.filter((row) => !inAnimation.has(String(row.content_id)) && !facts.isAnimation(row.content_id));
    };

    return { apply, excludeAnimation };
  };

  return { forUser };
};

module.exports = { createRecommendationFilter, ...createRecommendationFilter() };
