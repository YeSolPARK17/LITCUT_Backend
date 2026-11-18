// Card filter shared by the home rows and the explore tab:
// - the display title is the Korean title, else the English title; cards with neither are dropped;
// - animation (TMDB 16) is dropped unless the user picked the animation genre in onboarding;
// - age rule (services/ageRatingPolicy.js, same as the chatbot): under 19 or no birth date -> 19 works
//   dropped and works without a known rating after the rated ones; adults -> 19 works last.
const homeRepository = require('../repositories/homeRepository');
const contentFacts = require('./contentFacts');
const ageRatingPolicy = require('./ageRatingPolicy');
const { logWarning } = require('../utils/logger');
const { errorCode } = require('../utils/redact');

const createRecommendationFilter = ({ repository = homeRepository, facts = contentFacts, ages = ageRatingPolicy } = {}) => {
  // For one request. excludeAnimation is decided once from the onboarding genres, the age rule once
  // from the user's birth date.
  const forUser = async (onboarding, { userId } = {}) => {
    const ageRule = await ages.ruleFor({ repository, userId });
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
      let kept = titled;
      if (animation && titled.length) {
        const inAnimation = new Set(!animationGenreIds.length ? [] : await repository.getContentIdsInGenres({
          contentIds: titled.map((row) => String(row.content_id)),
          genreIds: animationGenreIds,
        }));
        kept = titled.filter((row) => !inAnimation.has(String(row.content_id)) && !facts.isAnimation(row.content_id));
      }
      return ages.order(kept, ageRule, repository);
    };

    return { apply, excludeAnimation, ageRule };
  };

  return { forUser };
};

module.exports = { createRecommendationFilter, ...createRecommendationFilter() };
