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
module.exports = { canonicalGenre, displayGenre, matchesGenres };
