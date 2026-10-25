// TMDB TV has no Romance genre, so romance dramas are found by TMDB keywords instead. The keyword
// IDs are the ones checked for the 설렘 emotion (config/emotionMapping.json, emotion 1).
const emotionMapping = require('../config/emotionMapping.json');
const { NON_DRAMA_TV_GENRES } = require('./tmdbClient');

const DRAMA_KEYWORDS_BY_GENRE = Object.freeze({
  로맨스: emotionMapping.emotions['1'].keywordIds.DRAMA,
});

// Discover filters for the dramas of one internal genre (by name): Korean-language titles first,
// then any language (as in the emotion section). [] when the genre needs no keyword supplement.
const dramaKeywordDiscovers = (genreName) => {
  const keywordIds = DRAMA_KEYWORDS_BY_GENRE[genreName] || [];
  if (!keywordIds.length) return [];
  const base = { with_keywords: keywordIds.join('|'), without_genres: NON_DRAMA_TV_GENRES };
  return [{ ...base, with_original_language: 'ko' }, base];
};

module.exports = { DRAMA_KEYWORDS_BY_GENRE, dramaKeywordDiscovers };
