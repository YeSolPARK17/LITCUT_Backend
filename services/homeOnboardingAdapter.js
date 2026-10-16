// Thin adapter between the home recommendation tiers and the onboarding repository owned by
// the onboarding branch. Only this file knows the repository's module path and function name.
const ONBOARDING_REPOSITORY_MODULE = '../repositories/onboardingRepository';
const CONTENT_TYPES = new Set(['MOVIE', 'DRAMA', 'BOTH']);
const SCHEMA_ERRORS = new Set(['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR']);

const ONBOARDING_STATUS = Object.freeze({
  COMPLETED: 'COMPLETED',
  REQUIRED: 'REQUIRED',
  LEGACY_SKIPPED: 'LEGACY_SKIPPED',
  UNAVAILABLE: 'UNAVAILABLE',
});

const emptyPreferences = (status) => ({
  status,
  preferredContentType: null,
  genreIds: [],
  ottIds: [],
  interestedContentIds: [],
});

const toIdList = (values) => (Array.isArray(values) ? values : [])
  .map((value) => String(value))
  .filter((value) => /^[1-9]\d*$/.test(value));

const normalizeOnboarding = (result) => {
  if (result === null || result === undefined) return emptyPreferences(ONBOARDING_STATUS.REQUIRED);
  if (result.status === ONBOARDING_STATUS.LEGACY_SKIPPED) return emptyPreferences(ONBOARDING_STATUS.LEGACY_SKIPPED);
  if (result.status !== ONBOARDING_STATUS.COMPLETED) return emptyPreferences(ONBOARDING_STATUS.UNAVAILABLE);

  const preferences = result.preferences || {};
  return {
    status: ONBOARDING_STATUS.COMPLETED,
    preferredContentType: CONTENT_TYPES.has(preferences.preferredContentType) ? preferences.preferredContentType : null,
    genreIds: toIdList(preferences.genreIds),
    ottIds: toIdList(preferences.ottIds),
    interestedContentIds: toIdList(preferences.interestedContentIds),
  };
};

// Resolves the onboarding repository lazily so this branch works before the onboarding
// module exists. Only a missing onboarding module is tolerated; any other load error surfaces.
const loadDefaultGetOnboarding = (load = require) => {
  let repositoryModule;
  try {
    repositoryModule = load(ONBOARDING_REPOSITORY_MODULE);
  } catch (error) {
    const firstLine = String(error.message).split('\n')[0];
    if (error.code === 'MODULE_NOT_FOUND' && firstLine.includes(ONBOARDING_REPOSITORY_MODULE)) return null;
    throw error;
  }

  const repository = typeof repositoryModule.createOnboardingRepository === 'function'
    ? repositoryModule.createOnboardingRepository()
    : repositoryModule;
  return typeof repository.getOnboarding === 'function' ? (userId) => repository.getOnboarding(userId) : null;
};

let defaultGetOnboarding;
const resolveDefaultGetOnboarding = () => {
  if (defaultGetOnboarding === undefined) defaultGetOnboarding = loadDefaultGetOnboarding();
  return defaultGetOnboarding;
};

const createHomeOnboardingAdapter = ({ getOnboarding } = {}) => ({
  async getOnboardingPreferences(userId) {
    const lookup = getOnboarding === undefined ? resolveDefaultGetOnboarding() : getOnboarding;
    if (typeof lookup !== 'function') return emptyPreferences(ONBOARDING_STATUS.UNAVAILABLE);

    try {
      return normalizeOnboarding(await lookup(userId));
    } catch (error) {
      // Onboarding tables may not be migrated yet; home must keep working without them.
      if (SCHEMA_ERRORS.has(error.code)) return emptyPreferences(ONBOARDING_STATUS.UNAVAILABLE);
      throw error;
    }
  },
});

module.exports = {
  ONBOARDING_STATUS,
  createHomeOnboardingAdapter,
  loadDefaultGetOnboarding,
  normalizeOnboarding,
  ...createHomeOnboardingAdapter(),
};
