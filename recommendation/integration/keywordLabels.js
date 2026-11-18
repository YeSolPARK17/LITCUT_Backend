'use strict';

// Curated display labels for verified TMDB keyword IDs and source names.
// The English source remains intact in the model and TF-IDF feature vectors.
const LABELS = new Map([
  ['818', ['based on novel or book', '소설 원작']],
  ['288474', ['based on webcomic or webtoon', '웹툰 원작']],
  ['9840', ['romance', '로맨스']],
  ['6054', ['friendship', '우정']],
  ['9748', ['revenge', '복수']],
  ['6149', ['police', '경찰']],
  ['6270', ['high school', '고등학교']],
  ['9714', ['remake', '리메이크']],
  ['157303', ['first love', '첫사랑']],
  ['10683', ['coming of age', '성장']],
  ['10349', ['survival', '생존']],
  ['5340', ['investigation', '수사']],
  ['9672', ['based on true story', '실화 바탕']],
  ['703', ['detective', '형사']],
  ['4379', ['time travel', '시간 여행']],
  ['290327', ['seoul, south korea', '서울']],
  ['261681', ['south korea', '대한민국']],
]);

function keywordLabel(keyword) {
  const known = LABELS.get(String(keyword?.id));
  if (known && known[0] === keyword.name) return known[1];
  if (typeof keyword?.name === 'string' && /[가-힣]/.test(keyword.name)) return keyword.name.trim();
  return null;
}

module.exports = { keywordLabel };
