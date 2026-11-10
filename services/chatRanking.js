// Prefer verified Korean productions without excluding foreign works or changing component scores.
const isKorean = item => item.originalLanguage === 'ko' ||
  (item.originalLanguage == null && item.countryCodes?.includes('KR'));
function koreanFirst(items) {
  return [...items.filter(item => isKorean(item.evidence?.origin || {})),
    ...items.filter(item => !isKorean(item.evidence?.origin || {}))];
}
function interleaveByType(items, limit) {
  const movies = items.filter(item => item.contentType === 'MOVIE');
  const dramas = items.filter(item => item.contentType === 'DRAMA');
  if (!movies.length || !dramas.length) return items.slice(0, limit);
  const first = items[0].contentType === 'MOVIE' ? movies : dramas;
  const second = first === movies ? dramas : movies;
  const result = [];
  for (let i = 0; result.length < limit && (i < first.length || i < second.length); i++) {
    if (i < first.length) result.push(first[i]);
    if (i < second.length && result.length < limit) result.push(second[i]);
  }
  return result;
}
module.exports = { isKorean, koreanFirst, interleaveByType };
