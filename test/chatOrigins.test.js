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
  assert.deepEqual(args,{contentId:'10',contentType:'MOVIE'});assert.equal(result.contents[0].originalLanguage,'ko');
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
