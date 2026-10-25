const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createPreparedChatData, embeddingText, embeddingHash } = require('../services/chatPreparedData');
const { prepareCatalog } = require('../scripts/prepare-chat-catalog');
const { scoreConditions } = require('../services/hybridRecommendationService');
const env={CHAT_RECOMMENDATIONS_CSV:'scores.csv',CHAT_HYBRID_CATALOG_PATH:'catalog.json',OPENAI_EMBEDDING_MODEL:'test-model'};
const c={contentType:'DRAMA',tmdbId:'123',title:'DB 한국어 제목',overview:'검증된 줄거리',embedding:[1,0],
  tmdbMetadata:{source:'TMDB',contentType:'DRAMA',tmdbId:'123',genreIds:[18],countryCodes:['KR'],runtimeMinutes:50}};
c.embeddingHash=embeddingHash(env.OPENAI_EMBEDDING_MODEL,embeddingText(c));
const row={user_source:'REAL_DB',user_id:'9007199254740993',recommended_type:'DRAMA',recommended_tmdb_id:'123',personalized_score:'0.8',rank:'1'};
const artifact=()=>({version:'chat-catalog-v1',generatedAt:'2026-10-25T00:00:00Z',embeddingModel:'test-model',contents:[structuredClone(c)]});
function data({value=artifact(),rows=[row],options={}}={}) {
  return createPreparedChatData({env,readFile:async()=>JSON.stringify(value),readRows:async()=>rows,...options});
}
test('prepared scores are numeric, user-scoped and never accept synthetic evaluation users',async()=>{
  const d=data({rows:[row,{...row,user_source:'SYNTHETIC_TEST',user_id:'2'}]});
  assert.equal((await d.recommend({userId:row.user_id}))[0].personalized_score,.8);
  assert.deepEqual(await d.recommend({userId:'2'}),[]);
  assert.deepEqual(await d.recommend({userId:'9007199254740992'}),[]);
  for(const rows of [[{...row,personalized_score:''}],[{...row,personalized_score:'NaN'}],[{...row,personalized_score:'1.1'}],[row,row]]) {
    await assert.rejects(()=>data({rows}).recommend({userId:row.user_id}),e=>e.code==='CHAT_SCORES_INVALID');
  }
});
test('prepared catalog rejects stale hashes/models, duplicate keys, malformed metadata and zero vectors',async()=>{
  for(const mutate of [v=>v.embeddingModel='other',v=>v.contents[0].overview='변경',v=>v.contents.push(v.contents[0]),
    v=>v.contents[0].embedding=[0,0],v=>v.contents[0].tmdbMetadata.contentType='MOVIE',
    v=>v.contents[0].tmdbMetadata.countryCodes=['NOT_A_COUNTRY'],v=>v.contents[0].tmdbMetadata.runtimeMinutes=-1]) {
    const value=artifact();mutate(value);
    await assert.rejects(()=>data({value}).recommend({userId:row.user_id}),e=>e.code==='CHAT_CATALOG_INVALID');
  }
});
test('catalog enrichment preserves live DB identity/genre order, excludes missing/type-mismatched/stale title rows',async()=>{
  const d=data();const live={contentId:'9',contentType:'DRAMA',tmdbId:'123',title:c.title,overview:'old',genres:'로맨스, 휴먼·드라마'};
  const result=await d.enrich([live,{...live,contentType:'MOVIE'},{...live,tmdbId:'999'},{...live,title:'바뀐 제목'}]);
  assert.equal(result.length,1);assert.equal(result[0].contentId,'9');assert.equal(result[0].genres,live.genres);
  assert.equal(result[0].overview,c.overview);assert.equal(result[0].genreSource,'DB');
});
test('catalog loads once per service instance and missing batches fail closed',async()=>{
  let reads=0;const d=data({options:{readFile:async()=>{reads++;return JSON.stringify(artifact());}}});
  await Promise.all([d.recommend({userId:row.user_id}),d.recommend({userId:'2'})]);assert.equal(reads,1);
  await assert.rejects(()=>createPreparedChatData({env:{}}).recommend({userId:row.user_id}),e=>e.code==='CHAT_BATCH_NOT_READY');
});
test('TV keyword-derived romance uses DB canonical genres without fabricating raw TMDB IDs',()=>{
  const intent={contentType:'DRAMA',conditions:{requiredGenreIds:[10749],excludedGenreIds:[],preferredGenreIds:[],countryCodes:[],maxRuntimeMinutes:null}};
  const content={...c,genreSource:'DB',genres:'로맨스, 휴먼·드라마'};
  assert.equal(scoreConditions(content,intent).eligible,true);
  assert.equal(scoreConditions(content,intent).checks[1].source,'DB_CANONICAL_GENRE');
  assert.equal(scoreConditions({...content,genres:'휴먼·드라마'},intent).eligible,false);
  assert.equal(scoreConditions({...content,genres:''},intent).eligible,false);
  assert.deepEqual(content.tmdbMetadata.genreIds,[18]);
});
test('offline catalog builder uses Korean TMDB facts, retains DB title and embeds only public content',async()=>{
  let fetches=0,embeds=0;
  const result=await prepareCatalog({contents:[{...c,contentId:'9'}],env:{...env,TMDB_API_KEY:'test',OPENAI_API_KEY:'test'},
    fetchImpl:async(url,options)=>{fetches++;assert.equal(url.searchParams.get('language'),'ko-KR');assert(options.signal);
      return {ok:true,json:async()=>({id:123,name:'TMDB title',overview:c.overview,genres:[{id:18}],production_countries:[{iso_3166_1:'KR'}],episode_run_time:[45,60]})};},
    embed:async(texts)=>{embeds++;assert.deepEqual(texts,[embeddingText(c)]);return [[1,0]];}});
  assert.equal(fetches,1);assert.equal(embeds,1);assert.equal(result.contents[0].title,c.title);
  assert.equal(result.contents[0].tmdbMetadata.runtimeMinutes,60);assert.equal(result.contents[0].embeddingHash,c.embeddingHash);
  assert(!('contentId' in result.contents[0]));
});
test('production chat dependency graph never imports child_process or demo Python adapter',()=>{
  const result=spawnSync(process.execPath,['-e',`
    const Module=require('node:module'),original=Module._load;
    Module._load=function(id,...args){
      if(['child_process','node:child_process'].includes(id)||id.includes('demoRecommendationService'))throw Error('Forbidden runtime dependency');
      return original.call(this,id,...args);
    };
    require('./services/chatService');
  `],{cwd:require('node:path').join(__dirname,'..'),encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
});
