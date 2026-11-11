const test=require('node:test');
const assert=require('node:assert/strict');
const {createChatRecommendationService}=require('../services/chatRecommendationService');
const {createChatService}=require('../services/chatService');
const {createHybridRecommender}=require('../services/hybridRecommendationService');
const {displayGenre}=require('../services/chatGenres');
const user='9007199254740993';
const intent={contentType:'MOVIE',genres:['Comedy'],keywords:[]};
const row=(id,title,genres='코미디')=>({content_id:String(id),title,content_type:'MOVIE',genres,overview:`${title} 이야기`});
function service({genreRows=[row(2,'한국 코미디')],onboardingGenreIds=[],excluded=['3'],originPolicy}={}){
  const queries=[];
  const repo=createChatRecommendationService({birthDateFor:async()=>'1990-01-01',readRows:async()=>[],env:{},...(originPolicy?{originPolicy}:{}),
    excludedIds:async()=>excluded,genreCandidates:async(type,genres)=>{queries.push({type,genres});return genreRows;},
    overviewsFor:async()=>new Map(),ottFor:async()=>new Map([['2',[{name:'웨이브',logoUrl:null,watchUrl:null}]]]),
    onboarding:{getOnboardingPreferences:async()=>({genreIds:onboardingGenreIds})},genreRepository:{getAnimationGenreIds:async()=>['8']},
    repository:{getRecommendedContents:async()=>[],getPopularContents:async()=>[row(3,'이미 본 영화'),row(4,'스릴러','스릴러')]}});
  return {repo,queries};
}
test('genre-linked candidates precede popularity, mismatches and recorded works never fill count',async()=>{
  const {repo,queries}=service();const out=await repo.recommend({userId:user,intent,limit:5});
  assert.deepEqual(out.map(x=>x.contentId),['2']);assert.equal(out[0].source,'GENRE_MATCH');
  assert.deepEqual(out[0].ottProviders.map(x=>x.name),['웨이브']);assert.equal(out[0].overview,'한국 코미디 이야기');
  assert.deepEqual(queries,[{type:'MOVIE',genres:['Comedy']}]);
});
test('onboarding animation choice controls legacy candidates',async()=>{
  const animation=row(5,'애니 영화','애니메이션, 코미디');
  const no=(await service({genreRows:[animation]}).repo.recommend({userId:user,intent,limit:5}));
  const yes=(await service({genreRows:[animation],onboardingGenreIds:['8']}).repo.recommend({userId:user,intent,limit:5}));
  assert.deepEqual(no,[]);assert.equal(yes[0].contentId,'5');
});
test('English intent genres are Korean in the public response',async()=>{
  const ai={configured(){},understand:async()=>structuredClone(intent),explain:async(_m,_i,items)=>({reply:'추천해요.',reasons:items.map(i=>({contentId:i.contentId,reason:'줄거리가 밝아요.'}))})};
  const result=await createChatService({ai,recommendations:service().repo,env:{}}).chat(user,{message:'심심해'});
  assert.deepEqual(result.intent.genres,['코미디']);assert.equal(displayGenre('Drama'),'휴먼·드라마');
});
test('daily 50 request limit resets on Korean calendar day',async()=>{
  let now=Date.parse('2026-11-10T00:00:00+09:00');
  const ai={configured(){},understand:async()=>({contentType:'ANY',genres:[],keywords:[]})};
  const s=createChatService({ai,recommendations:{recommend:async()=>[]},env:{CHAT_DAILY_LIMIT:'50'},clock:()=>now});
  for(let i=0;i<50;i++){await s.chat(user,{message:'추천'});now+=61000;}
  await assert.rejects(()=>s.chat(user,{message:'추천'}),e=>e.code==='CHAT_DAILY_LIMITED');
  now=Date.parse('2026-11-11T00:00:00+09:00');
  assert.equal((await s.chat(user,{message:'추천'})).recommendations.length,0);
});
test('hybrid excludes animation, puts verified Korean works first and mixes ANY types',async()=>{
  const metadata=(id,type,genreIds,countryCodes)=>({source:'TMDB',tmdbId:String(id),contentType:type,genreIds,countryCodes,runtimeMinutes:95});
  const catalog=[
    {contentId:'1',tmdbId:'1',contentType:'MOVIE',title:'외국 영화',overview:'코미디',tmdbMetadata:metadata(1,'MOVIE',[35],['US'])},
    {contentId:'2',tmdbId:'2',contentType:'MOVIE',title:'한국 영화',overview:'코미디',tmdbMetadata:metadata(2,'MOVIE',[35],['KR'])},
    {contentId:'3',tmdbId:'3',contentType:'DRAMA',title:'한국 드라마',overview:'코미디',tmdbMetadata:metadata(3,'DRAMA',[35],['KR'])},
    {contentId:'4',tmdbId:'4',contentType:'MOVIE',title:'애니',overview:'코미디',tmdbMetadata:metadata(4,'MOVIE',[16,35],['KR'])},
  ];
  const rows=catalog.map((c,i)=>({user_id:user,recommended_tmdb_id:c.tmdbId,recommended_type:c.contentType,personalized_score:1-i*.1}));
  const run=createHybridRecommender({extract:async()=>({contentType:'ANY',situationSummary:'웃고 싶어요',mustHave:[],mustAvoid:[],clarificationQuestion:null,conditions:{requiredGenreIds:[35],preferredGenreIds:[],excludedGenreIds:[],countryCodes:[],maxRuntimeMinutes:null}}),
    recommend:async()=>rows,embed:async texts=>texts.map(()=>[1,0]),reply:async()=> '추천해요.'});
  const result=await run({userId:user,message:'심심해',interactions:[],catalog,allowAnimation:false,preferKorean:true,limit:3});
  assert.deepEqual(result.recommendations.map(x=>x.contentId),['2','3','1']);
  assert.equal(result.recommendations[2].scoreBreakdown.finalScore,100);
});

test('legacy recommendation path applies TMDB country priority before truncating cards',async()=>{
  const {createChatOriginPolicy}=require('../services/chatOrigins');
  const metadata=new Map([['MOVIE:10',{originalLanguage:'en',countryCodes:['US']}],['MOVIE:11',{originalLanguage:'ko',countryCodes:['KR']}]]);
  const originPolicy=createChatOriginPolicy({origins:{get:async()=>metadata},repository:{getContentRefsByIds:async()=>[
    {content_id:'1',content_type:'MOVIE',tmdb_id:'10'},{content_id:'2',content_type:'MOVIE',tmdb_id:'11'}]}});
  const {repo}=service({originPolicy,genreRows:[row(1,'한국어로 번역된 외국 영화'),row(2,'한국 영화')]});
  const out=await repo.recommend({userId:user,intent,limit:1});
  assert.equal(out[0].contentId,'2');assert.equal(out[0].source,'GENRE_MATCH');
});

test('default exclusion query also drops works that only have episode records',async()=>{
  let captured;
  const db={query:async(options,params)=>{captured={sql:options.sql,params};return [[{content_id:'7'}]];}};
  const repo=createChatRecommendationService({birthDateFor:async()=>'1990-01-01',db,readRows:async()=>[],env:{},
    genreCandidates:async()=>[row(7,'에피소드만 기록한 작품'),row(8,'새 코미디')],
    overviewsFor:async()=>new Map(),ottFor:async()=>new Map(),
    onboarding:{getOnboardingPreferences:async()=>({genreIds:[]})},genreRepository:{getAnimationGenreIds:async()=>[]},
    originPolicy:{order:async items=>items},
    repository:{getRecommendedContents:async()=>[],getPopularContents:async()=>[]}});
  const out=await repo.recommend({userId:user,intent,limit:5});
  assert.match(captured.sql,/FROM episode_record WHERE user_id=\? AND deleted_at IS NULL/);
  assert.deepEqual(captured.params,[user,user,user,user]);
  assert.deepEqual(out.map(x=>x.contentId),['8']);
});

test('malformed explanation is 502 before the 해요체 check, formal wording is retried once',async()=>{
  const make=explain=>createChatService({ai:{configured(){},understand:async()=>structuredClone(intent),explain},recommendations:service().repo,env:{}});
  for(const bad of [null,{reply:'추천해요.'},{reply:'추천해요.',reasons:[null]},{reply:'추천해요.',reasons:[{contentId:'2'}]}])
    await assert.rejects(()=>make(async()=>bad).chat(user,{message:'심심해'}),e=>e.code==='OPENAI_INVALID_RESPONSE');
  const calls=[];
  const result=await make(async(_m,_i,items,retry=false)=>{calls.push(retry);
    return {reply:retry?'추천해요.':'볼 만합니다. 재미있습니다.',reasons:items.map(i=>({contentId:i.contentId,reason:'밝아요.'}))};}).chat(user,{message:'심심해'});
  assert.deepEqual(calls,[false,true]);assert.equal(result.reply,'추천해요.');
  await assert.rejects(()=>make(async(_m,_i,items)=>({reply:'재미있습니다.',reasons:items.map(i=>({contentId:i.contentId,reason:'밝아요.'}))})).chat(user,{message:'심심해'}),
    e=>e.code==='OPENAI_INVALID_RESPONSE');
});
