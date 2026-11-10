const test = require('node:test');
const assert = require('node:assert/strict');
const { createChatService } = require('../services/chatService');
const { createChatHybridService, validateExplanation } = require('../services/chatHybridService');
const { createHybridRecommender } = require('../services/hybridRecommendationService');
const { createChatHybridRepository } = require('../repositories/chatHybridRepository');
const { createOpenAIChatClient } = require('../services/openaiChatClient');
const userId='9007199254740993';
const env={CHAT_RECOMMENDATION_MODE:'hybrid',CHAT_HYBRID_CANDIDATE_LIMIT:'40'};
const gate={configured(){},understand(){throw Error('legacy AI must not run');}};
const { createPreparedChatData, embeddingHash, embeddingText } = require('../services/chatPreparedData');
const { OpenAiServiceError } = require('../services/openAiChatService');
const intent=()=>({contentType:'MOVIE',genrePreferences:['코미디'],keywords:[],moodPreferences:[],avoidGenres:[],missingInfo:[],situationSummary:'퇴근 후 웃고 싶음',
  mustHave:[],mustAvoid:[],clarificationQuestion:null,
  conditions:{requiredGenreIds:[35],preferredGenreIds:[],excludedGenreIds:[],countryCodes:[],maxRuntimeMinutes:100}});
const c={contentId:'456',tmdbId:'123',contentType:'MOVIE',title:'DB 제목',overview:'확인된 줄거리',genres:'코미디, 휴먼·드라마',
  tmdbMetadata:{source:'TMDB',tmdbId:'123',contentType:'MOVIE',genreIds:[35],countryCodes:['KR'],runtimeMinutes:95}};
const score={user_source:'REAL_DB',rank:'1',user_id:userId,recommended_tmdb_id:'123',recommended_type:'MOVIE',personalized_score:'.8',recommendation_reason:'기존 모델 근거'};
const model='text-embedding-3-small';
const artifact=()=>({version:'chat-catalog-v1',generatedAt:'2026-10-25T00:00:00Z',embeddingModel:model,
  contents:[{...c,embedding:[1,0],embeddingHash:embeddingHash(model,embeddingText(c))}]});
function setup({ rows=[score], extract=async()=>intent(), explain, history, prepared }={}) {
  let prompt; let embedCalls=0;
  const data=prepared||createPreparedChatData({env:{...env,CHAT_RECOMMENDATIONS_CSV:'scores.csv',CHAT_HYBRID_CATALOG_PATH:'catalog.json'},
    readRows:async()=>rows,readFile:async()=>JSON.stringify(artifact())});
  const hybrid=createChatHybridService({env,prepared:data,extract,
    onboarding:{async getOnboardingPreferences(){return {genreIds:[]};}},
    genreRepository:{async getAnimationGenreIds(){return ['16'];}}, repository:{
    async interactions(id){assert.equal(id,userId);return history||[{user_id:userId,tmdb_id:'99',content_type:'MOVIE',interaction_status:'WATCHED'}];},
    async catalog(keys){assert.deepEqual(keys.map(k=>k.tmdbId),['123']);return [c];},
  },explain:explain|| (async args=>{prompt=args;return {reply:'DB 제목을 추천해요.',reasons:[{contentId:'456',reason:'짧은 코미디를 찾는 요청에 맞아요.'}]};}),
  createRecommender:options=>createHybridRecommender({...options,
    embed:async texts=>{embedCalls++;assert.deepEqual(texts,['퇴근 후 웃고 싶음']);return [[1,0]];},
  })});
  return {service:createChatService({ai:gate,env,hybrid}),getPrompt:()=>prompt,getEmbedCalls:()=>embedCalls};
}
test('chat hybrid uses REAL_DB batch scores and content vectors, current DB identity/genres and structured LLM reasons',async()=>{
  const {service,getPrompt,getEmbedCalls}=setup();const result=await service.chat(userId,{message:'영화 추천'});
  assert.equal(result.success,true);assert.equal(result.type,'RECOMMENDATION');
  const r=result.recommendations[0];assert.equal(r.contentId,'456');assert.equal(r.tmdbId,'123');
  assert.equal(r.title,'DB 제목');assert.equal(r.genres,'코미디, 휴먼·드라마');assert.equal(r.scoreBreakdown.finalScore,90);
  assert.equal(r.detailPath,'/api/contents/MOVIE/456/detail');assert.equal(r.source,'TFIDF_PROFILE');
  assert.equal(r.reason,'짧은 코미디를 찾는 요청에 맞아요.');assert.equal(r.algorithmReason,'기존 모델 근거');
  assert.equal(getPrompt().recommendations[0].reason,'기존 모델 근거');
  assert.equal(getEmbedCalls(),1); // query only; never TMDB or content embedding
});
test('missing score artifact is not misreported as missing watch history',async()=>{
  await assert.rejects(()=>setup({rows:[]}).service.chat(userId,{message:'영화 추천'}),e=>e.code==='CHAT_BATCH_NOT_READY');
  const rows=[{...score,user_id:'2'}];
  assert.equal((await setup({rows}).service.chat(userId,{message:'영화 추천'})).code,'PREFERENCE_BATCH_PENDING');
  assert.equal((await setup({rows,history:[]}).service.chat(userId,{message:'영화 추천'})).code,'PREFERENCE_PROFILE_REQUIRED');
});
test('malformed intent is an invalid upstream response and title keywords filter candidates',async()=>{
  for(const value of [{...intent(),keywords:['x'.repeat(81)]},{...intent(),genrePreferences:Array(6).fill('Comedy')},{...intent(),conditions:null}]) {
    await assert.rejects(()=>setup({extract:async()=>value}).service.chat(userId,{message:'추천'}),e=>e.code==='OPENAI_INVALID_RESPONSE');
  }
  const result=await setup({extract:async()=>({...intent(),keywords:['없는 제목']})}).service.chat(userId,{message:'없는 제목 영화'});
  assert.deepEqual(result.recommendations,[]);assert.deepEqual(result.intent.keywords,['없는 제목']);
  const any=await setup({extract:async()=>({...intent(),contentType:null})}).service.chat(userId,{message:'추천'});
  assert.equal(any.intent.contentType,'ANY');
});
test('OpenAI rate limits, invalid output and transport errors preserve documented HTTP codes',async()=>{
  for(const [code,status,expected,http] of [['OPENAI_TEMPORARY_FAILURE',429,'OPENAI_RATE_LIMITED',503],
    ['OPENAI_INVALID_OUTPUT',null,'OPENAI_INVALID_RESPONSE',502],['OPENAI_UNAVAILABLE',null,'OPENAI_UNAVAILABLE',502]]) {
    await assert.rejects(()=>setup({extract:async()=>{throw new OpenAiServiceError(code,'upstream secret',status);}}).service.chat(userId,{message:'추천'}),
      e=>e.code===expected&&e.status===http&&!e.message.includes('secret'));
  }
});
test('structured reasons reject missing/foreign/duplicate IDs and retain deterministic order',()=>{
  const recs=[{contentId:'1'},{contentId:'2'}];
  const good={reply:'추천',reasons:[{contentId:'2',reason:'둘'},{contentId:'1',reason:'하나'}]};
  assert.deepEqual(recs.map(r=>validateExplanation(good,recs).reasons.get(r.contentId)),['하나','둘']);
  for(const value of [{...good,reasons:[]},{...good,reply:'x'.repeat(2001)},
    {...good,reasons:[{contentId:'1',reason:'하나'},{contentId:'1',reason:'또'}]},
    {...good,reasons:[{contentId:'1',reason:'하나'},{contentId:'9',reason:'외부'}]},
    {...good,reasons:[{contentId:'1',reason:'하나'},{contentId:'2',reason:'x'.repeat(501)}]}]) {
    assert.throws(()=>validateExplanation(value,recs),e=>e.code==='OPENAI_INVALID_RESPONSE');
  }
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
  const calls=[];const repository=createChatHybridRepository({schema:{get:async()=>({hasTable:()=>false,hasColumn:()=>false})},db:{async query(options,args){calls.push({options,args});return [[]];}}});
  await repository.interactions(userId);await repository.catalog([{contentType:'MOVIE',tmdbId:'123'},{contentType:'DRAMA',tmdbId:'123'}]);
  assert.match(calls[0].options.sql,/s.user_id=\?/);assert.match(calls[0].options.sql,/s.deleted_at IS NULL/);
  assert.deepEqual(calls[0].args,[userId]);assert.deepEqual(calls[1].args,['MOVIE','123','DRAMA','123']);
  assert(calls.every(c=>c.options.sql.startsWith('SELECT')&&c.options.bigNumberStrings));
});
