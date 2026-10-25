const { OpenAiServiceError } = require('./openAiChatService');

// Convert the existing tmdbClient.getContentDetailsFromTmdb result.
// In that older client contentId means TMDB ID; preserve the separate DB ID.
function withTmdbDetails(dbContent, result) {
  const d = result?.content;
  if (!['TMDB', 'TMDB_CACHE'].includes(result?.source) || !d
      || String(d.contentId) !== dbContent.tmdbId || d.contentType !== dbContent.contentType) {
    throw new OpenAiServiceError('METADATA_MISMATCH', 'TMDB details must match the database content type and TMDB ID.');
  }
  const runtimes = (d.episodeRunTime || []).filter((n) => Number.isFinite(n) && n > 0);
  return { ...dbContent, overview: d.overview || dbContent.overview || '',
    genres: Array.isArray(d.genres) ? d.genres.map(g => g.name).filter(n => typeof n === 'string').join(', ') : '',
    tmdbMetadata: { source: 'TMDB', tmdbId: dbContent.tmdbId, contentType: dbContent.contentType,
      genreIds: Array.isArray(d.genres) ? d.genres.map((g) => g.id) : null,
      countryCodes: Array.isArray(d.productionCountries) ? d.productionCountries.map((c) => c.iso_3166_1) : null,
      runtimeMinutes: dbContent.contentType === 'MOVIE' ? d.runtime : (runtimes.length ? Math.max(...runtimes) : null) } };
}
module.exports = { withTmdbDetails };
