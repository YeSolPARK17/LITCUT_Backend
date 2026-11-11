// Turns the intent model output into what the legacy recommender searches with.
// mood, excludeGenres and ott are internal: the public response keeps contentType/genres/keywords only.
const moodConfig = require('../config/chatMoodMapping.json');
const emotionMapping = require('../config/emotionMapping.json');
const { canonicalGenre, displayGenre, genreFromTmdbId, isWeakGenre } = require('./chatGenres');
const { OTT_KEYS } = require('./chatOtt');

const MOODS = ['NONE', ...Object.keys(moodConfig.moods)];
const uniqueDisplay = list => [...new Set(list.map(displayGenre))];
const validTerms = list => Array.isArray(list) && list.length <= 5 && list.every(s => typeof s === 'string' && s.trim() && s.length <= 80);

function moodGenres(mood) {
  const m = moodConfig.moods[mood];
  if (!m) return { genres: [], exclude: [] };
  const fromEmotion = m.fromEmotion
    ? Object.values(emotionMapping.emotions[m.fromEmotion]?.genres || {}).flat().map(genreFromTmdbId).filter(Boolean)
    : [];
  return { genres: uniqueDisplay([...(m.genres || []), ...fromEmotion]), exclude: uniqueDisplay(m.exclude || []) };
}
const isLightRequest = message => moodConfig.lightRequest.words.some(word => message.includes(word));
// "드라마" alone is the format (TV series), not the TMDB Drama genre.
const asksHumanDrama = message => /휴먼|감동|휴머니즘|인간\s?드라마/u.test(message);

// Returns null when the internal fields are malformed (caller answers 502).
function normalizeIntent(raw, message) {
  const mood = raw.mood === undefined ? 'NONE' : raw.mood;
  const ott = raw.ott === undefined ? 'NONE' : raw.ott;
  const excludeGenres = raw.excludeGenres === undefined ? [] : raw.excludeGenres;
  if (!MOODS.includes(mood) || !OTT_KEYS.includes(ott) || !validTerms(excludeGenres)) return null;

  let genres = uniqueDisplay(raw.genres);
  if (!asksHumanDrama(message)) {
    const strong = genres.filter(g => !isWeakGenre(g));
    if (strong.length) genres = strong;
    else if (genres.length && raw.contentType === 'DRAMA') genres = [];
  }
  const fromMood = moodGenres(mood);
  // A mood with no genre of its own (or only Drama, which the model infers from feelings) searches the mood genres.
  if (mood !== 'NONE' && (genres.length === 0 || (genres.every(isWeakGenre) && !asksHumanDrama(message)))) genres = fromMood.genres;

  const requested = new Set(genres.map(canonicalGenre));
  const lightExclude = moodConfig.lightRequest.exclude;
  // "웃긴 공포영화" asks for horror on purpose: the light-request rule steps aside.
  const light = isLightRequest(message) && !lightExclude.some(g => requested.has(canonicalGenre(g)));
  const exclude = uniqueDisplay([...excludeGenres, ...fromMood.exclude, ...(light ? lightExclude : [])])
    .filter(g => !requested.has(canonicalGenre(g)));
  return { contentType: raw.contentType, genres, keywords: raw.keywords, mood, ott, excludeGenres: exclude };
}
const publicIntent = ({ contentType, genres, keywords }) => ({ contentType, genres, keywords });
module.exports = { MOODS, normalizeIntent, publicIntent, moodGenres };
