const { createOnboardingRepository } = require('../repositories/onboardingRepository');

const CONTENT_TYPES = [
  { code: 'MOVIE', displayName: '영화' },
  { code: 'DRAMA', displayName: '드라마' },
  { code: 'BOTH', displayName: '둘 다 즐겨봐요' },
];
const MOOD_CODES = new Set([
  'IMMERSIVE', 'MOVING', 'CHEERFUL', 'SUSPENSEFUL', 'CALM', 'EXCITING',
  'THOUGHT_PROVOKING', 'WARM', 'SATISFYING', 'LINGERING', 'SPOOKY', 'UNPREDICTABLE',
]);
const FIELD_NAMES = ['preferredContentType', 'interestedContentIds', 'genreIds', 'moodCodes', 'ottIds'];
const MAX_VALUES = { interestedContentIds: 50, genreIds: 20, moodCodes: 12, ottIds: 20 };
const UINT64_MAX = 18446744073709551615n;
const GENRE_LABELS = new Map([
  ['action', '액션'], ['액션', '액션'],
  ['romance', '로맨스'], ['로맨스', '로맨스'],
  ['sciencefiction', 'SF'], ['scifi', 'SF'], ['sf', 'SF'],
  ['코미디', '코미디'], ['comedy', '코미디'],
  ['animation', '애니메이션'], ['애니메이션', '애니메이션'],
  ['thriller', '스릴러'], ['스릴러', '스릴러'],
  ['horror', '공포'], ['공포', '공포'],
  ['fantasy', '판타지'], ['판타지', '판타지'],
  ['superhero', '히어로'], ['hero', '히어로'], ['히어로', '히어로'],
]);
const OTT_LABELS = new Map([
  ['netflix', '넷플릭스'], ['넷플릭스', '넷플릭스'],
  ['tving', '티빙'], ['티빙', '티빙'],
  ['coupangplay', '쿠팡플레이'], ['쿠팡플레이', '쿠팡플레이'],
  ['disneyplus', '디즈니+'], ['disney+', '디즈니+'], ['disney', '디즈니+'], ['디즈니+', '디즈니+'],
  ['watcha', '왓챠'], ['왓챠', '왓챠'],
  ['wavve', '웨이브'], ['wave', '웨이브'], ['웨이브', '웨이브'],
  ['laftel', '라프텔'], ['라프텔', '라프텔'],
  ['appletv', 'Apple TV'], ['appletvplus', 'Apple TV'], ['appletv+', 'Apple TV'],
  ['amazonprime', '아마존 프라임'], ['amazonprimevideo', '아마존 프라임'],
]);

class OnboardingError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

const fail = (status, code) => { throw new OnboardingError(status, code); };
const normalizeLabelKey = value => String(value).normalize('NFKC').trim().toLowerCase().replace(/[^a-z0-9가-힣+]/g, '');
const idLabel = (id, name, map) => ({ id: String(id), name, displayName: map.get(normalizeLabelKey(name)) || name });

const normalizeUserId = userId => {
  if (typeof userId !== 'string' || !/^[1-9]\d{0,19}$/.test(userId)) fail(401, 'AUTHENTICATION_REQUIRED');
  if (BigInt(userId) > UINT64_MAX) fail(401, 'AUTHENTICATION_REQUIRED');
  return userId;
};

const normalizeIdArray = (value, fieldName) => {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_VALUES[fieldName]) {
    fail(400, 'INVALID_REQUEST');
  }
  const seen = new Set();
  for (const id of value) {
    if (typeof id !== 'string' || !/^[1-9]\d{0,19}$/.test(id) || BigInt(id) > UINT64_MAX || seen.has(id)) {
      fail(400, 'INVALID_REQUEST');
    }
    seen.add(id);
  }
  return [...value];
};

const normalizePreferences = body => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'INVALID_REQUEST');
  const keys = Object.keys(body);
  if (keys.length !== FIELD_NAMES.length || keys.some(key => !FIELD_NAMES.includes(key))) fail(400, 'INVALID_REQUEST');
  if (!['MOVIE', 'DRAMA', 'BOTH'].includes(body.preferredContentType)) fail(400, 'INVALID_REQUEST');
  const moodCodes = body.moodCodes;
  if (!Array.isArray(moodCodes) || moodCodes.length < 1 || moodCodes.length > MOOD_CODES.size ||
      moodCodes.some(code => typeof code !== 'string' || !MOOD_CODES.has(code)) ||
      new Set(moodCodes).size !== moodCodes.length) fail(400, 'INVALID_REQUEST');
  return {
    preferredContentType: body.preferredContentType,
    interestedContentIds: normalizeIdArray(body.interestedContentIds, 'interestedContentIds'),
    genreIds: normalizeIdArray(body.genreIds, 'genreIds'),
    moodCodes: [...moodCodes],
    ottIds: normalizeIdArray(body.ottIds, 'ottIds'),
  };
};

const normalizeOptionFilters = filters => {
  const input = filters === undefined ? {} : filters;
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, 'INVALID_REQUEST');
  const allowed = new Set(['contentQuery', 'contentType', 'page', 'size']);
  if (Object.keys(input).some(key => !allowed.has(key))) fail(400, 'INVALID_REQUEST');
  const contentQuery = input.contentQuery === undefined ? '' : input.contentQuery;
  if (typeof contentQuery !== 'string' || contentQuery.trim().length > 100) fail(400, 'INVALID_REQUEST');
  const contentType = input.contentType === undefined || input.contentType === '' ? null : input.contentType;
  if (contentType !== null && !['MOVIE', 'DRAMA'].includes(contentType)) fail(400, 'INVALID_REQUEST');
  const parseInteger = (value, fallback, min, max) => {
    if (value === undefined) return fallback;
    const parsed = typeof value === 'number' ? value : (typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value) ? Number(value) : NaN);
    if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) fail(400, 'INVALID_REQUEST');
    return parsed;
  };
  return {
    contentQuery: contentQuery.trim(),
    contentType,
    page: parseInteger(input.page, 0, 0, 1000000),
    size: parseInteger(input.size, 20, 1, 50),
  };
};

// Without a search query the list is the curated Korean popular list (services/onboardingPopularContents.js);
// when that is unavailable, or with a query, the DB is used as before.
const createOnboardingService = ({
  repository = createOnboardingRepository(),
  popularContents = require('./onboardingPopularContents'),
} = {}) => ({
  async get(userId) {
    const id = normalizeUserId(userId);
    const result = await repository.getOnboarding(id);
    return result || { status: 'REQUIRED', preferences: null };
  },

  async save(userId, body) {
    const id = normalizeUserId(userId);
    const preferences = normalizePreferences(body);
    return repository.replacePreferences(id, preferences);
  },

  async options(userId, filters) {
    normalizeUserId(userId);
    const normalized = normalizeOptionFilters(filters);
    let contentIds = null;
    if (!normalized.contentQuery && popularContents) {
      const candidates = await popularContents.getCandidates();
      if (candidates.length) {
        contentIds = candidates
          .filter((item) => !normalized.contentType || item.contentType === normalized.contentType)
          .map((item) => item.contentId);
      }
    }
    const result = await repository.getOptions(contentIds ? { ...normalized, contentIds } : normalized);
    return {
      preferredContentTypes: CONTENT_TYPES,
      genres: result.genres.map(row => idLabel(row.genre_id, row.genre_name, GENRE_LABELS)),
      moodCodes: result.moods.map(row => ({ code: row.mood_code, displayName: row.display_name })),
      ottProviders: result.ottProviders.map(row => idLabel(row.ott_id, row.ott_name, OTT_LABELS)),
      interestedContents: {
        ...result.interestedContents,
        contents: result.interestedContents.contents.map(row => ({
          contentId: String(row.content_id),
          title: row.title,
          contentType: row.content_type,
          releaseYear: row.release_year,
          posterUrl: row.poster_url,
        })),
      },
    };
  },
});

module.exports = {
  CONTENT_TYPES,
  MOOD_CODES,
  OnboardingError,
  createOnboardingService,
  normalizeOptionFilters,
  normalizePreferences,
  normalizeUserId,
};
