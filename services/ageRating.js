// Country certification -> internal age rating (ALL / 12 / 15 / 19 / UNKNOWN).
// US values follow the buckets the Android RatingBadge already uses.
const AGE_RATING_TABLE = {
  KR: {
    ALL: 'ALL',
    '전체': 'ALL',
    '7': 'ALL',
    '12': '12',
    '15': '15',
    '18': '19',
    '19': '19',
    'RESTRICTED SCREENING': '19',
  },
  US: {
    G: 'ALL',
    'TV-Y': 'ALL',
    'TV-Y7': 'ALL',
    'TV-G': 'ALL',
    PG: '12',
    'PG-13': '12',
    'TV-PG': '12',
    'TV-14': '15',
    R: '19',
    'NC-17': '19',
    'TV-MA': '19',
  },
};

const RATING_COUNTRIES = ['KR', 'US'];

const toInternalCode = (country, raw) => AGE_RATING_TABLE[country]?.[raw.trim().toUpperCase()] || 'UNKNOWN';

const certificationsOf = (contentType, entry) => (contentType === 'MOVIE'
  ? (entry.release_dates || []).map((item) => item?.certification)
  : [entry.rating]);

// data is TMDB /movie/{id}/release_dates or /tv/{id}/content_ratings.
// Returns null when neither KR nor US has a non-empty certification.
const extractAgeRating = ({ contentType, data }) => {
  const results = Array.isArray(data?.results) ? data.results : [];

  for (const country of RATING_COUNTRIES) {
    const raw = results
      .filter((entry) => entry?.iso_3166_1 === country)
      .flatMap((entry) => certificationsOf(contentType, entry))
      .find((value) => typeof value === 'string' && value.trim());

    if (raw) {
      return { code: toInternalCode(country, raw), source: country, raw: raw.trim() };
    }
  }

  return null;
};

module.exports = {
  AGE_RATING_TABLE,
  extractAgeRating,
};
