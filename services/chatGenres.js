// Match labels, not DB primary keys or substring fragments (War != Award).
const groups = [
  ['action','액션'], ['adventure','모험','어드벤처'], ['animation','애니메이션'],
  ['comedy','코미디','코메디'], ['crime','범죄'], ['documentary','다큐멘터리','다큐'],
  ['drama','드라마','휴먼·드라마'], ['family','가족'], ['fantasy','판타지'], ['history','역사','역사·시대극'],
  ['horror','공포'], ['music','음악'], ['mystery','미스터리'], ['romance','로맨스','멜로'],
  ['science fiction','sci-fi','sf','공상과학'], ['thriller','스릴러'], ['war','전쟁'],
  ['western','서부'], ['action & adventure','액션 & 모험'],
  ['sci-fi & fantasy','sf & 판타지'], ['war & politics','전쟁 & 정치'],
];
const clean = value => String(value).normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');
const aliases = new Map(groups.flatMap(group => group.map(name => [clean(name), group[0]])));
const canonicalGenre = value => aliases.get(clean(value)) || clean(value);
const koreanNames = {action:'액션',adventure:'모험',animation:'애니메이션',comedy:'코미디',crime:'범죄',
  documentary:'다큐',drama:'휴먼·드라마',family:'가족',fantasy:'판타지',history:'역사·시대극',
  horror:'공포',music:'음악',mystery:'미스터리',romance:'로맨스','science fiction':'SF',
  thriller:'스릴러',war:'전쟁',western:'서부','action & adventure':'액션',
  'sci-fi & fantasy':'SF','war & politics':'역사·시대극'};
const displayGenre = value => koreanNames[canonicalGenre(value)] || String(value).trim();
function matchesGenres(value, requested, contentType) {
  if (!requested.length) return true;
  const labels = Array.isArray(value) ? value : String(value || '').split(/[,|/]/);
  const present = new Set(labels.map(canonicalGenre));
  // Match the team's TV display mappings; never merge these into movie semantics.
  const tvLabels = { 'action & adventure': ['action'], 'sci-fi & fantasy': ['science fiction', 'fantasy'],
    'war & politics': ['history'], mystery: ['thriller'], crime: ['thriller'] };
  return requested.some(label => {
    const key = canonicalGenre(label);
    return [key, ...(contentType === 'DRAMA' ? tvLabels[key] || [] : [])].some(name => present.has(name));
  });
}
// TMDB genre IDs (movie + TV lists) used by config/emotionMapping.json.
const tmdbGenreKeys = {28:'action',12:'adventure',16:'animation',35:'comedy',80:'crime',99:'documentary',18:'drama',
  10751:'family',14:'fantasy',36:'history',27:'horror',10402:'music',9648:'mystery',10749:'romance',878:'science fiction',
  53:'thriller',10752:'war',37:'western',10759:'action & adventure',10765:'sci-fi & fantasy',10768:'war & politics'};
const genreFromTmdbId = id => tmdbGenreKeys[id] || null;
// Drama (휴먼·드라마) is on almost every TMDB title, so it only counts when nothing stronger is asked.
const isWeakGenre = value => canonicalGenre(value) === 'drama';
const genreLabels = value => (Array.isArray(value) ? value : String(value || '').split(/[,|/]/)).map(s => String(s).trim()).filter(Boolean);
// Number of requested strong genres present; drama adds a tie-breaker only.
function genreScore(value, requested, contentType) {
  let score = 0;
  for (const label of requested) {
    if (!matchesGenres(value, [label], contentType)) continue;
    score += isWeakGenre(label) ? 0.5 : 2;
  }
  return score;
}
module.exports = { canonicalGenre, displayGenre, matchesGenres, genreFromTmdbId, isWeakGenre, genreLabels, genreScore };
