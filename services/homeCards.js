// Card DTOs shared by the home sections, home rows and the explore tab (Android ContentSummary).
const { firstGenre } = require('../repositories/genreListSql');

const DESCRIPTION_LIMIT = 80;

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
  // genre: the representative genre (first of the ordered list); genres: the ordered list.
  genre: firstGenre(row.genres || row.genre),
  genres: row.genres || row.genre || null,
  detailPath: `/api/contents/${row.content_type}/${row.content_id}/detail`,
});

const toCardContent = (row) => ({
  ...toHomeContent(row),
  tmdbId: toNumberOrNull(row.tmdb_id),
  releaseDate: row.release_date || null,
  overview: row.overview ? truncateText(row.overview) : null,
  popularity: toNumberOrNull(row.popularity),
  voteAverage: toNumberOrNull(row.vote_average),
});

const toRecommendedContent = (row, recommendationSource, reason) => ({
  ...toCardContent(row),
  recommendationSource,
  reason,
});

module.exports = {
  toCardContent,
  toHomeContent,
  toNumberOrNull,
  toRecommendedContent,
  truncateText,
};
