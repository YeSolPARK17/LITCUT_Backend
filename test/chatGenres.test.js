const test = require('node:test');
const assert = require('node:assert/strict');
const { matchesGenres } = require('../services/chatGenres');
const { createChatRecommendationService } = require('../services/chatRecommendationService');
test('Korean DB genres match English model labels and vice versa, without substring matches', () => {
  assert(matchesGenres('드라마, 코미디', ['Comedy']));
  assert(matchesGenres('Romance | Drama', ['로맨스']));
  assert(matchesGenres(' SF ', ['Science Fiction']));
  assert(!matchesGenres('Awards', ['War']));
  assert(!matchesGenres('', ['Comedy']));
});
test('chat repository results survive the Korean/English genre filter', async () => {
  const service = createChatRecommendationService({readRows:async()=>[],repository:{
    getRecommendedContents:async()=>[{content_id:'1',title:'작품',content_type:'MOVIE',genres:'코미디, 드라마'}],
  }});
  const result = await service.recommend({userId:'7',intent:{contentType:'MOVIE',genres:['Comedy'],keywords:[]},limit:5});
  assert.equal(result.length,1);
});
