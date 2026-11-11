// Turns the intent model output into what the legacy recommender searches with.
// mood, situations, themes, excludeGenres and ott are internal: the public response keeps contentType/genres/keywords only.
const moodConfig = require('../config/chatMoodMapping.json');
const situationConfig = require('../config/chatSituationMapping.json');
const emotionMapping = require('../config/emotionMapping.json');
const { canonicalGenre, displayGenre, genreFromTmdbId, isWeakGenre } = require('./chatGenres');
const { OTT_KEYS } = require('./chatOtt');

const MOODS = ['NONE', ...Object.keys(moodConfig.moods)];
const SITUATIONS = Object.keys(situationConfig.situations);
const uniqueDisplay = list => [...new Set(list.map(displayGenre))];
const validTerms = list => Array.isArray(list) && list.length <= 5 && list.every(s => typeof s === 'string' && s.trim() && s.length <= 80);

function moodGenres(mood) {
  const m = moodConfig.moods[mood];
  if (!m) return { genres: [], exclude: [] };
  const fromEmotion = m.fromEmotion
    ? Object.values(emotionMapping.emotions[m.fromEmotion]?.genres || {}).flat().map(genreFromTmdbId).filter(Boolean)
    : [];
  const without = new Set((m.withoutGenres || []).map(canonicalGenre));
  return { genres: uniqueDisplay([...(m.genres || []), ...fromEmotion]).filter(g => !without.has(canonicalGenre(g))),
    exclude: uniqueDisplay(m.exclude || []) };
}
// Genres, exclusions and plot themes implied by a feeling and/or viewing situations ("비 오는 날", "친구랑 여행").
function contextOf(mood, situations = []) {
  const m = moodGenres(mood);
  const s = situations.map(key => situationConfig.situations[key]);
  return { genres: uniqueDisplay([...m.genres, ...s.flatMap(x => x.genres || [])]),
    exclude: uniqueDisplay([...m.exclude, ...s.flatMap(x => x.exclude || [])]), themes: s.flatMap(x => x.themes || []),
    dramaMatches: s.some(x => x.dramaMatches === true) };
}
const validSituations = list => Array.isArray(list) && list.length <= 3 && new Set(list).size === list.length && list.every(k => SITUATIONS.includes(k));
// Explicit request for adult-rated works (server rule, not the model).
const ADULT_REQUEST = /청불|청소년\s*관람\s*불가|19\s*금|19\s*세|19\s*등급|성인/u;
const isLightRequest = message => moodConfig.lightRequest.words.some(word => message.includes(word));
// "드라마" alone is the format (TV series), not the TMDB Drama genre.
const asksHumanDrama = message => /휴먼|감동|휴머니즘|인간\s?드라마/u.test(message);

// Returns null when the internal fields are malformed (caller answers 502).
function normalizeIntent(raw, message) {
  const mood = raw.mood === undefined ? 'NONE' : raw.mood;
  const ott = raw.ott === undefined ? 'NONE' : raw.ott;
  const excludeGenres = raw.excludeGenres === undefined ? [] : raw.excludeGenres;
  const modelThemes = raw.themes === undefined ? [] : raw.themes;
  const situations = raw.situations === undefined ? [] : raw.situations;
  if (!MOODS.includes(mood) || !OTT_KEYS.includes(ott) || !validTerms(excludeGenres) || !validTerms(modelThemes) || !validSituations(situations)
    || !(raw.offTopic === undefined || typeof raw.offTopic === 'boolean')) return null;

  let genres = uniqueDisplay(raw.genres);
  if (!asksHumanDrama(message)) {
    const strong = genres.filter(g => !isWeakGenre(g));
    if (strong.length) genres = strong;
    else if (genres.length && raw.contentType === 'DRAMA') genres = [];
  }
  const contextual = mood !== 'NONE' || situations.length > 0;
  const context = contextOf(mood, situations);
  // A feeling or situation with no genre of its own (or only Drama, which the model infers from feelings)
  // searches the mood/situation genres.
  const fromContext = contextual && context.genres.length > 0 && (genres.length === 0 || (genres.every(isWeakGenre) && !asksHumanDrama(message)));
  if (fromContext) genres = context.genres;
  // RAINY/ALONE: a work with only 휴먼·드라마 counts as a genre match (the recommender reads this flag).
  const dramaMatches = fromContext && context.dramaMatches;

  const requested = new Set(genres.map(canonicalGenre));
  const lightExclude = moodConfig.lightRequest.exclude;
  // "웃긴 공포영화" asks for horror on purpose: the light-request rule steps aside.
  const light = isLightRequest(message) && !lightExclude.some(g => requested.has(canonicalGenre(g)));
  const exclude = uniqueDisplay([...excludeGenres, ...context.exclude, ...(light ? lightExclude : [])])
    .filter(g => !requested.has(canonicalGenre(g)));
  // Feeling/situation words ("강아지별") are themes that only raise a work's rank, never a title filter.
  // The model adds 2-4 plot words per feeling/situation (강아지별 -> 강아지, 개, 반려견, 반려동물); rank only.
  const themes = [...new Set([...(contextual ? raw.keywords : []), ...modelThemes, ...context.themes].map(t => t.trim()))];
  const keywords = contextual ? [] : raw.keywords;
  // Off-topic only when nothing in the message points at a recommendation (the model flag alone is not enough).
  const offTopic = raw.offTopic === true && !contextual && ott === 'NONE' && !raw.genres.length && !raw.keywords.length;
  return { contentType: raw.contentType, genres, keywords, themes, mood, situations, ott, excludeGenres: exclude, offTopic, dramaMatches,
    adultRequested: ADULT_REQUEST.test(message) };
}
// Looser searches tried in order when a search finds nothing (DB only, no OpenAI call).
// A mood or situation request must not end empty: last step searches without genres, keeping the exclusions.
function relaxedIntents(intent) {
  const steps = [];
  const contextual = intent.mood !== 'NONE' || (intent.situations || []).length > 0;
  const contextGenres = contextOf(intent.mood, intent.situations || []).genres;
  if (intent.keywords.length) {
    steps.push({ ...intent, keywords: [], themes: [...(intent.themes || []), ...intent.keywords],
      genres: intent.genres.length || !contextual ? intent.genres : contextGenres });
  }
  if (contextual) {
    const base = steps.at(-1) || intent;
    const moodOnly = contextGenres;
    if (base.genres.join() !== moodOnly.join()) steps.push({ ...base, keywords: [], genres: moodOnly });
    steps.push({ ...base, keywords: [], genres: [] });
  }
  return steps;
}
const publicIntent = ({ contentType, genres, keywords }) => ({ contentType, genres, keywords });
module.exports = { MOODS, SITUATIONS, normalizeIntent, publicIntent, moodGenres, contextOf, relaxedIntents };
