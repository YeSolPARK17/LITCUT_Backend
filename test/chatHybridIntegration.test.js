const test = require('node:test');
const assert = require('node:assert/strict');
const { createChatService } = require('../services/chatService');
const { createChatHybridService, createChatMetadataClient } = require('../services/chatHybridService');
const { createHybridRecommender } = require('../services/hybridRecommendationService');
const { createChatHybridRepository } = require('../repositories/chatHybridRepository');
const { createOpenAIChatClient } = require('../services/openaiChatClient');
const userId='9007199254740993';
const env={CHAT_RECOMMENDATION_MODE:'hybrid',CHAT_HYBRID_CANDIDATE_LIMIT:'40'};
const gate={configured(){},understand(){throw Error('legacy AI must not run');}};
const intent=()=>({contentType:'MOVIE',genrePreferences:['코미디'],situationSummary:'퇴근 후 웃고 싶음',
  mustHave:[],mustAvoid:[],clarificationQuestion:null,
  conditions:{requiredGenreIds:[35],preferredGenreIds:[],excludedGenreIds:[],countryCodes:[],maxRuntimeMinutes:100}});
function setup({ rows, details, repository }={}) {
  const history=[{user_id:userId,tmdb_id:'99',content_type:'MOVIE',interaction_status:'WATCHED'}];
  let prompt;
  const hybrid=createChatHybridService({env,repository:repository||{
    async interactions(id){assert.equal(id,userId);return history;},
    async catalog(keys){assert.deepEqual(keys.map(k=>k.tmdbId),['123']);return [{contentId:'456',tmdbId:'123',contentType:'MOVIE',title:'DB 제목',overview:'설명'}];},
  },details:details|| (async()=>({source:'TMDB',content:{contentId:123,contentType:'MOVIE',title:'한국어 제목',overview:'확인된 줄거리',genres:[{id:35,name:'코미디'}],productionCountries:[{iso_3166_1:'KR'}],runtime:95}})),
  createRecommender:options=>createHybridRecommender({...options,
    extract:async()=>intent(),
    recommend:async args=>{assert.deepEqual(args.interactions,history);return rows||[{user_id:userId,recommended_tmdb_id:'123',recommended_type:'MOVIE',personalized_score:.8,recommendation_reason:'기존 모델 근거'}];},
    embed:async texts=>texts.map(()=>[1,0]),reply:async args=>{prompt=args;return '한국어 제목을 추천합니다.';},
  })});
  return {service:createChatService({ai:gate,env,hybrid}),getPrompt:()=>prompt};
}
test('chat hybrid: authenticated ID -> records -> typed DB mapping -> TMDB -> 50/30/20 -> response',async()=>{
  const {service,getPrompt}=setup();const result=await service.chat(userId,{message:'영화 추천'});
  assert.equal(result.success,true);assert.equal(result.type,'RECOMMENDATION');
  const r=result.recommendations[0];assert.equal(r.contentId,'456');assert.equal(r.tmdbId,'123');
  assert.equal(r.title,'한국어 제목');assert.equal(r.genres,'코미디');assert.equal(r.scoreBreakdown.finalScore,90);
  assert.equal(r.detailPath,'/api/contents/MOVIE/456/detail');assert.equal(r.source,'TFIDF_PROFILE');
  assert.equal(getPrompt().recommendations[0].reason,'기존 모델 근거');
});
test('cold start returns clarification; metadata failure is sanitized and never silently falls back',async()=>{
  assert.equal((await setup({rows:[]}).service.chat(userId,{message:'영화 추천'})).type,'CLARIFICATION');
  await assert.rejects(()=>setup({details:async()=>{throw Error('upstream secret');}}).service.chat(userId,{message:'추천'}),
    e=>e.code==='HYBRID_RECOMMENDATIONS_UNAVAILABLE'&&!e.message.includes('secret'));
});
test('disabled OpenAI gate protects the hybrid path too',async()=>{
  let called=false;const service=createChatService({env,ai:createOpenAIChatClient({env:{}}),hybrid:{chat(){called=true;}}});
  await assert.rejects(()=>service.chat('1',{message:'추천'}),e=>e.code==='CHAT_DISABLED');assert.equal(called,false);
});
test('hybrid rejects concurrent requests for one user and releases lock after failure',async()=>{
  let release;let calls=0;const service=createChatService({env,ai:gate,hybrid:{async chat(){calls++;await new Promise(r=>{release=r;});throw Error('failure');}}});
  const pending=service.chat('1',{message:'hi'});await assert.rejects(()=>service.chat('1',{message:'hi'}),e=>e.code==='CHAT_IN_PROGRESS');
  release();await assert.rejects(()=>pending);const next=service.chat('1',{message:'hi'});release();await assert.rejects(()=>next);assert.equal(calls,2);
});
test('repository scopes nondeleted records and parameterizes compound IDs without writes',async()=>{
  const calls=[];const repository=createChatHybridRepository({db:{async query(options,args){calls.push({options,args});return [[]];}}});
  await repository.interactions(userId);await repository.catalog([{contentType:'MOVIE',tmdbId:'123'},{contentType:'DRAMA',tmdbId:'123'}]);
  assert.match(calls[0].options.sql,/s.user_id=\?/);assert.match(calls[0].options.sql,/s.deleted_at IS NULL/);
  assert.deepEqual(calls[0].args,[userId]);assert.deepEqual(calls[1].args,['MOVIE','123','DRAMA','123']);
  assert(calls.every(c=>c.options.sql.startsWith('SELECT')&&c.options.bigNumberStrings));
});
test('metadata fetch uses Korean language, bounded signal and public cache',async()=>{
  let calls=0;const get=createChatMetadataClient({env:{TMDB_API_KEY:'test'},fetchImpl:async(url,options)=>{
    calls++;assert.equal(url.searchParams.get('language'),'ko-KR');assert(options.signal);
    return {ok:true,json:async()=>({id:123,title:'제목',genres:[{id:35,name:'코미디'}]})};
  }});
  const c={contentType:'MOVIE',tmdbId:'123'};await get(c);await get(c);assert.equal(calls,1);
});
