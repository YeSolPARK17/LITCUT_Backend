const test = require('node:test');
const assert = require('node:assert/strict');
const { matchesGenres } = require('../services/chatGenres');
const { createChatRecommendationService } = require('../services/chatRecommendationService');
const recFixtures={excludedIds:async()=>[],genreCandidates:async()=>[],ottFor:async()=>new Map(),overviewsFor:async()=>new Map(),onboarding:{getOnboardingPreferences:async()=>({genreIds:[]})},genreRepository:{getAnimationGenreIds:async()=>['16']}};
test('Korean DB genres match English model labels and vice versa, without substring matches', () => {
  assert(matchesGenres('드라마, 코미디', ['Comedy']));
  assert(matchesGenres('Romance | Drama', ['로맨스']));
  assert(matchesGenres(' SF ', ['Science Fiction']));
  assert(matchesGenres('휴먼·드라마', ['Drama']));
  assert(matchesGenres('역사·시대극, 다큐', ['History']));
  assert(matchesGenres('다큐', ['Documentary']));
  assert(matchesGenres('스릴러', ['Mystery'], 'DRAMA'));
  assert(matchesGenres('역사·시대극', ['War & Politics'], 'DRAMA'));
  assert(matchesGenres('SF', ['Sci-Fi & Fantasy'], 'DRAMA'));
  assert(!matchesGenres('스릴러', ['Mystery'], 'MOVIE'));
  assert(!matchesGenres('Awards', ['War']));
  assert(!matchesGenres('', ['Comedy']));
});
test('chat repository results survive the Korean/English genre filter', async () => {
  const service = createChatRecommendationService({birthDateFor:async()=>'1990-01-01',...recFixtures,readRows:async()=>[],repository:{
    getRecommendedContents:async()=>[{content_id:'1',title:'작품',content_type:'MOVIE',genres:'코미디, 드라마',overview:'줄거리'}],getPopularContents:async()=>[],
  }});
  const result = await service.recommend({userId:'7',intent:{contentType:'MOVIE',genres:['Comedy'],keywords:[]},limit:5});
  assert.equal(result.length,1);
});
