const test=require('node:test');
const assert=require('node:assert/strict');
const {createChatOriginPolicy,createChatOrigins,validateOrigins}=require('../services/chatOrigins');
const {prepareOrigins}=require('../scripts/prepare-chat-origins');
const metadata=[{contentType:'MOVIE',tmdbId:'10',originalLanguage:'en',countryCodes:['US']},
  {contentType:'MOVIE',tmdbId:'11',originalLanguage:'ko',countryCodes:['KR']},
  {contentType:'DRAMA',tmdbId:'12',originalLanguage:'ko',countryCodes:['KR']}];
const artifact=()=>({version:'chat-origins-v1',generatedAt:'2026-11-10T00:00:00Z',contents:metadata});
const items=[{contentId:'1',contentType:'MOVIE'},{contentId:'2',contentType:'MOVIE'},{contentId:'3',contentType:'DRAMA'}];
const refs=[{content_id:'1',content_type:'MOVIE',tmdb_id:'10'},
  {content_id:'2',content_type:'MOVIE',tmdb_id:'11'},{content_id:'3',content_type:'DRAMA',tmdb_id:'12'}];
function policy(){return createChatOriginPolicy({origins:{get:async()=>validateOrigins(artifact())},
  repository:{getContentRefsByIds:async()=>refs}});}
test('legacy uses actual TMDB identity rather than localized title to put Korean works first',async()=>{
  assert.deepEqual((await policy().order(items,{contentType:'ANY',limit:3})).map(c=>c.contentId),['2','3','1']);
  assert.deepEqual((await policy().order(items.slice(0,2),{contentType:'MOVIE',limit:1})).map(c=>c.contentId),['2']);
});
test('foreign onboarding selection keeps the original ranking; unknown selection is not guessed foreign',async()=>{
  assert.deepEqual((await policy().order(items,{interestedContentIds:['1'],limit:3})).map(c=>c.contentId),['1','2','3']);
  assert.deepEqual((await policy().order(items,{interestedContentIds:['999'],limit:3})).map(c=>c.contentId),['2','3','1']);
});
test('country ordering precedes type mixing and never replaces internal content IDs',async()=>{
  const out=await policy().order([items[0],items[1]],{contentType:'ANY',limit:1});
  assert.equal(out[0].contentId,'2');assert(!('tmdbId' in out[0]));
});
test('missing optional origin file preserves existing selection without network; configured bad file fails safely',async()=>{
  let queried=false;
  const p=createChatOriginPolicy({origins:createChatOrigins({env:{}}),repository:{getContentRefsByIds:async()=>{queried=true;}}});
  assert.equal((await p.order(items,{contentType:'MOVIE',limit:1}))[0].contentId,'1');assert.equal(queried,false);
  await assert.rejects(()=>createChatOrigins({env:{CHAT_TMDB_ORIGINS_PATH:'bad'},readFile:async()=>'{bad'}).get(),e=>e.code==='CHAT_ORIGINS_INVALID');
});
test('origin artifact validates typed IDs, country codes and language and caches one read',async()=>{
  let reads=0;const source=createChatOrigins({env:{CHAT_TMDB_ORIGINS_PATH:'ok'},readFile:async()=>{reads++;return JSON.stringify(artifact());}});
  await Promise.all([source.get(),source.get()]);assert.equal(reads,1);
  for(const contents of [[...metadata,metadata[0]],[{...metadata[0],countryCodes:['USA']}],[{...metadata[0],originalLanguage:'한국어'}]]){
    assert.throws(()=>validateOrigins({...artifact(),contents}),e=>e.code==='CHAT_ORIGINS_INVALID');
  }
});
test('offline origin preparation reuses app TMDB client format; no OpenAI, scores or embeddings required',async()=>{
  let args;
  const result=await prepareOrigins([{contentType:'MOVIE',tmdbId:'10'}],async input=>{args=input;
    return {source:'TMDB_CACHE',content:{contentId:10,contentType:'MOVIE',originalLanguage:'ko',productionCountries:[{iso_3166_1:'KR'}]}};});
  assert.deepEqual(args,{contentId:'10',contentType:'MOVIE',timeoutMs:15000});assert.equal(result.contents[0].originalLanguage,'ko');
  await assert.rejects(()=>prepareOrigins([{contentType:'DRAMA',tmdbId:'10'}],async()=>({source:'TMDB',content:{contentId:10,contentType:'MOVIE'}})),/MISMATCH/);
});
test('country lookup parameterizes IDs and preserves BIGINT strings',async()=>{
  const {createChatOriginRepository}=require('../services/chatOrigins');let query;
  const repository=createChatOriginRepository({query:async(options,args)=>{
    query={options,args};return [[{content_id:'9007199254740993',tmdb_id:'11',content_type:'MOVIE'}]];
  }});
  const p=createChatOriginPolicy({repository,origins:{get:async()=>validateOrigins(artifact())}});
  const out=await p.order([{contentId:'9007199254740993',contentType:'MOVIE'}],{limit:1});
  assert.equal(out[0].contentId,'9007199254740993');
  assert.match(query.options.sql,/CAST\(content_id AS CHAR\)/);assert.match(query.options.sql,/deleted_at IS NULL/);
  assert.equal(query.options.bigNumberStrings,true);assert.deepEqual(query.args,['9007199254740993']);
});
test('origin batch: 404 is unknown origin, 429 waits and retries, other TMDB failures stop with a code only',async()=>{
  const {prepareOrigins,tmdbCode}=require('../scripts/prepare-chat-origins');
  const ok=(id,type,language,countries)=>({source:'TMDB',content:{contentId:Number(id),contentType:type,originalLanguage:language,productionCountries:countries.map(iso_3166_1=>({iso_3166_1}))}});
  let calls=0;const missing=[];const waits=[];
  const result=await prepareOrigins([{contentType:'MOVIE',tmdbId:'1'},{contentType:'DRAMA',tmdbId:'2'},{contentType:'MOVIE',tmdbId:'3'}],async({contentId,contentType})=>{
    calls++;
    if(contentId==='2')throw Object.assign(Error('TMDB request failed: 404 secret body'),{status:404});
    if(contentId==='3'&&calls<5)throw Object.assign(Error('TMDB request failed: 429'),{status:429,retryAfterMs:1});
    return ok(contentId,contentType,contentId==='1'?'ko':'en',contentId==='1'?['KR']:['US']);
  },{concurrency:1,sleep:async ms=>{waits.push(ms);},onMissing:c=>missing.push(c.tmdbId)});
  assert.deepEqual(result.contents.map(c=>[c.tmdbId,c.originalLanguage,c.countryCodes]),[['1','ko',['KR']],['2',null,[]],['3','en',['US']]]);
  assert.deepEqual(missing,['2']);assert.deepEqual(waits,[1,1]);
  const stop=async error=>{let caught;await prepareOrigins([{contentType:'MOVIE',tmdbId:'1'}],async()=>{throw error;},{sleep:async()=>{}}).catch(e=>{caught=e;});return caught;};
  const unauthorized=await stop(Object.assign(Error('TMDB request failed: 401 {"status_message":"Invalid API key: secret"}'),{status:401}));
  assert.deepEqual([unauthorized.originStage,unauthorized.originCode,unauthorized.work],['TMDB','TMDB_HTTP_401','MOVIE:1']);
  assert(!unauthorized.message.includes('secret'));
  // One work that keeps failing is 100% of the batch: no file.
  const busy=await stop(Object.assign(Error('429'),{status:429}));
  assert.deepEqual([busy.originCode,busy.failed,busy.total,busy.failureCodes],['TOO_MANY_FAILURES',1,1,{TMDB_HTTP_429:1}]);
  assert.equal((await stop(Object.assign(TypeError('fetch failed'),{cause:{code:'ENOTFOUND'}}))).failureCodes.NETWORK_ENOTFOUND,1);
  assert.equal(tmdbCode(Error('TMDB_API_KEY is not configured.')),'TMDB_KEY_MISSING');
});
test('origin batch: transient network/5xx errors back off and retry 3 times, then the work is unknown; >5% failures stop',async()=>{
  const {prepareOrigins}=require('../scripts/prepare-chat-origins');
  const ok=(id,type)=>({source:'TMDB',content:{contentId:Number(id),contentType:type,originalLanguage:'ko',productionCountries:[{iso_3166_1:'KR'}]}});
  const works=Array.from({length:40},(_,i)=>({contentType:'MOVIE',tmdbId:String(i+1)}));
  const attempts=new Map();const waits=[];const failed=[];const timeouts=new Set();
  const flaky=async({contentId,contentType,timeoutMs})=>{
    timeouts.add(timeoutMs);const n=(attempts.get(contentId)||0)+1;attempts.set(contentId,n);
    if(contentId==='5'&&n<3)throw Object.assign(TypeError('fetch failed'),{cause:{code:'ETIMEDOUT'}});
    if(contentId==='6'&&n<2)throw Object.assign(Error('TMDB request failed: 502'),{status:502});
    if(contentId==='7')throw Object.assign(TypeError('fetch failed'),{cause:{code:'ECONNRESET'}});
    return ok(contentId,contentType);
  };
  const result=await prepareOrigins(works,flaky,{sleep:async ms=>{waits.push(ms);},onFailure:(c,code)=>failed.push([c.tmdbId,code])});
  assert.deepEqual([...timeouts],[15000]);
  assert.deepEqual([attempts.get('5'),attempts.get('6'),attempts.get('7')],[3,2,4]);
  assert.deepEqual(failed,[['7','NETWORK_ECONNRESET']]);
  assert.deepEqual(result.contents[6],{contentType:'MOVIE',tmdbId:'7',originalLanguage:null,countryCodes:[],ageRating:null});
  assert.equal(result.contents[4].originalLanguage,'ko');
  assert.deepEqual(waits.sort((a,b)=>a-b),[1000,1000,1000,2000,2000,4000]); // work 5: 1s,2s; work 6: 1s; work 7: 1s,2s,4s
  // 3 of 40 failing (7.5%) is over 5%.
  const many=async({contentId,contentType})=>{if(['1','2','3'].includes(contentId))throw Object.assign(Error('500'),{status:500});return ok(contentId,contentType);};
  await assert.rejects(()=>prepareOrigins(works,many,{sleep:async()=>{}}),e=>e.originCode==='TOO_MANY_FAILURES'&&e.failed===3&&e.total===40);
  // 2 of 40 (5%) is allowed.
  const two=async({contentId,contentType})=>{if(['1','2'].includes(contentId))throw Object.assign(Error('500'),{status:500});return ok(contentId,contentType);};
  assert.equal((await prepareOrigins(works,two,{sleep:async()=>{}})).contents.length,40);
});
test('origin lookup gets language, countries and age rating in one TMDB request',async()=>{
  const {getContentOriginFromTmdb}=require('../services/tmdbClient');
  const previousFetch=global.fetch,previousKey=process.env.TMDB_API_KEY;const urls=[];
  process.env.TMDB_API_KEY='test-key';
  global.fetch=async url=>{urls.push(String(url));return {ok:true,json:async()=>({id:77,original_language:'ko',production_countries:[{iso_3166_1:'KR'}],
    release_dates:{results:[{iso_3166_1:'KR',release_dates:[{certification:'18'}]}]}})};};
  try{
    const value=await getContentOriginFromTmdb({contentId:'77',contentType:'MOVIE',timeoutMs:15000});
    assert.deepEqual(value,{source:'TMDB',content:{contentId:77,contentType:'MOVIE',originalLanguage:'ko',productionCountries:[{iso_3166_1:'KR'}],ageRating:'19'}});
    assert.equal(urls.length,1);assert.match(urls[0],/\/movie\/77\?.*append_to_response=release_dates/);
  }finally{global.fetch=previousFetch;if(previousKey===undefined)delete process.env.TMDB_API_KEY;else process.env.TMDB_API_KEY=previousKey;}
});
