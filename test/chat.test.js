const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const jwt=require('jsonwebtoken');
const express=require('express');
const {createOpenAIChatClient}=require('../services/openaiChatClient');
const {createChatRecommendationService,readAlgorithmRows}=require('../services/chatRecommendationService');
const {createChatService}=require('../services/chatService');
const {createChatRouter}=require('../routes/chatRoutes');
const {createAuthenticate}=require('../middleware/authenticate');
const {createAuthService}=require('../services/authService');
const {createMemoryRepository}=require('./helpers/authMemoryRepository');
const {getAuthConfig}=require('../config/auth');
const intent={contentType:'MOVIE',genres:['Drama'],keywords:[]};
const item={contentId:'25',title:'Synthetic movie',contentType:'MOVIE',genres:'Drama',posterUrl:null,detailPath:'/api/contents/MOVIE/25/detail',source:'TFIDF_PROFILE',algorithmReason:'similarity'};
function fakeAI(){return {configured(){},async understand(){return structuredClone(intent);},async explain(m,i,items){return {reply:'추천해요.',reasons:items.map(c=>({contentId:c.contentId,reason:'선호 장르와 관련돼요.'}))};}};}
const rejects=(fn,code)=>assert.rejects(fn,e=>e.code===code);

const recFixtures={excludedIds:async()=>[],genreCandidates:async()=>[],ottFor:async()=>new Map(),overviewsFor:async()=>new Map(),onboarding:{getOnboardingPreferences:async()=>({genreIds:[]})},genreRepository:{getAnimationGenreIds:async()=>['16']}};
test('chat is disabled or unconfigured without constructing SDK',async()=>{
  let calls=0;const clientFactory=()=>{calls++;throw Error('must not construct');};
  await rejects(()=>createOpenAIChatClient({env:{},clientFactory}).understand('hi'),'CHAT_DISABLED');
  await rejects(()=>createOpenAIChatClient({env:{OPENAI_CHAT_ENABLED:'true'},clientFactory}).understand('hi'),'OPENAI_NOT_CONFIGURED');assert.equal(calls,0);
});
test('SDK adapter uses environment model, Responses schema, no storage/retries/logging',async()=>{
  let options;const requests=[];const ai=createOpenAIChatClient({env:{OPENAI_CHAT_ENABLED:'true',OPENAI_API_KEY:'synthetic-not-a-key',OPENAI_TEXT_MODEL:'synthetic-model'},clientFactory:o=>{options=o;return {responses:{async create(body){requests.push(body);return {status:'completed',output_text:JSON.stringify(intent)};}}};}});
  assert.deepEqual(await ai.understand('영화 추천'),intent);await ai.explain('hi',intent,[item]);
  assert.equal(options.logLevel,'off');assert.equal(options.maxRetries,0);assert.equal(options.timeout,20000);
  for(const body of requests){assert.equal(body.model,'synthetic-model');assert.equal(body.store,false);assert.equal(body.text.format.strict,true);assert.equal(body.text.format.type,'json_schema');assert(!JSON.stringify(body).includes('synthetic-not-a-key'));assert(!body.input.includes('userId'));}
});
test('provider errors, malformed, incomplete and refused responses are sanitized',async()=>{
  for(const [response,error,code]of [[null,{status:429,message:'secret'},'OPENAI_RATE_LIMITED'],[null,{status:401,message:'secret'},'OPENAI_UNAVAILABLE'],[{status:'completed',output_text:'bad-json'},null,'OPENAI_INVALID_RESPONSE'],[{status:'incomplete',output_text:'{}'},null,'OPENAI_INVALID_RESPONSE'],[{status:'completed',output:[]},null,'OPENAI_INVALID_RESPONSE']]){
    const ai=createOpenAIChatClient({env:{OPENAI_CHAT_ENABLED:'true',OPENAI_API_KEY:'synthetic',OPENAI_TEXT_MODEL:'mock'},logFailure(){},clientFactory:()=>({responses:{async create(){if(error)throw error;return response;}}})});
    await assert.rejects(()=>ai.understand('hi'),e=>e.code===code&&!e.message.includes('secret'));
  }
});
const providerEnv={OPENAI_CHAT_ENABLED:'true',OPENAI_API_KEY:'synthetic-not-a-key',OPENAI_TEXT_MODEL:'mock-model'};
const realSdk=fetch=>o=>new (require('openai').OpenAI)({...o,fetch});
test('real SDK errors are logged by stage with identifiers only',async()=>{
  const logs=[];const error=(status,body)=>async()=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
  const rejected=error(400,{error:{message:'provider-secret-text',type:'invalid_request_error',code:'unsupported_parameter',param:'max_output_tokens'}});
  await rejects(()=>createOpenAIChatClient({env:providerEnv,clientFactory:realSdk(rejected),logFailure:(event,details)=>logs.push({event,details})}).understand('user-secret-message'),'OPENAI_UNAVAILABLE');
  await rejects(()=>createOpenAIChatClient({env:providerEnv,clientFactory:realSdk(rejected),logFailure:(event,details)=>logs.push({event,details})}).explain('user-secret-message',intent,[item]),'OPENAI_UNAVAILABLE');
  assert.equal(logs[0].event,'openai_chat_request_failed');
  assert.deepEqual(logs.map(l=>l.details.stage),['INTENT','EXPLANATION']);
  const {durationMs,...details}=logs[0].details;assert(Number.isInteger(durationMs)&&durationMs>=0);
  assert.deepEqual(details,{level:'error',stage:'INTENT',model:'mock-model',failure:'PROVIDER_ERROR',status:400,type:'invalid_request_error',code:'unsupported_parameter',param:'max_output_tokens',errorClass:'BadRequestError',causeCode:null});
  const text=JSON.stringify(logs);for(const secret of ['provider-secret-text','user-secret-message','synthetic-not-a-key'])assert(!text.includes(secret));
});
test('connection failures log the cause code; provider free text never reaches the log',async()=>{
  const logs=[],logFailure=(event,details)=>logs.push(details);
  const offline=async()=>{throw Object.assign(new TypeError('fetch failed secret'),{cause:Object.assign(new Error('connect secret'),{code:'ENOTFOUND'})});};
  await rejects(()=>createOpenAIChatClient({env:providerEnv,clientFactory:realSdk(offline),logFailure}).understand('hi'),'OPENAI_UNAVAILABLE');
  assert.equal(logs[0].status,null);assert.equal(logs[0].errorClass,'APIConnectionError');assert.equal(logs[0].causeCode,'ENOTFOUND');
  const free={status:400,type:'free text with spaces',code:'sk-'+'x'.repeat(200),param:'message: private'};
  await rejects(()=>createOpenAIChatClient({env:providerEnv,logFailure,clientFactory:()=>({responses:{async create(){throw free;}}})}).understand('hi'),'OPENAI_UNAVAILABLE');
  assert.equal(logs[1].type,null);assert.equal(logs[1].code,null);assert.equal(logs[1].param,null);assert.equal(logs[1].status,400);
  assert(!JSON.stringify(logs).includes('secret'));
});
test('incomplete and unparsable responses are logged without the response body',async()=>{
  const logs=[],logFailure=(event,details)=>logs.push(details);
  for(const response of [{status:'incomplete',incomplete_details:{reason:'max_output_tokens'},output_text:'response-body-text'},{status:'completed',output_text:'response-body-text'}]){
    await rejects(()=>createOpenAIChatClient({env:providerEnv,logFailure,clientFactory:()=>({responses:{async create(){return response;}}})}).explain('hi',intent,[item]),'OPENAI_INVALID_RESPONSE');
  }
  assert.equal(logs[0].failure,'INCOMPLETE_RESPONSE');assert.equal(logs[0].incompleteReason,'max_output_tokens');assert.equal(logs[0].stage,'EXPLANATION');assert.equal(logs[1].failure,'INVALID_JSON');
  assert(!JSON.stringify(logs).includes('response-body-text'));
});
test('the logger keeps the OpenAI failure fields',()=>{
  const {redact}=require('../utils/redact');const details={level:'error',stage:'INTENT',model:'mock-model',durationMs:5,failure:'PROVIDER_ERROR',status:400,type:'invalid_request_error',code:'unsupported_parameter',param:'max_output_tokens',errorClass:'BadRequestError',causeCode:null};
  assert.deepEqual(redact(details),details);
});
test('diagnostic script refuses to call OpenAI when chat is disabled and prints no key',()=>{
  const {spawnSync}=require('node:child_process');
  const result=spawnSync(process.execPath,[path.join(__dirname,'../scripts/diagnose_chat_openai.cjs')],{encoding:'utf8',env:{...process.env,OPENAI_CHAT_ENABLED:'false',OPENAI_API_KEY:'synthetic-diagnostic-key',OPENAI_TEXT_MODEL:'mock-model'}});
  assert.equal(result.status,1);assert.match(result.stdout,/"appCode": "CHAT_DISABLED"/);assert.match(result.stdout,/"keyConfigured": true/);
  assert(!`${result.stdout}${result.stderr}`.includes('synthetic-diagnostic-key'));
});
test('TF-IDF output scopes REAL_DB user, excludes synthetic users and binds content lookup',async()=>{
  const calls=[],rows=[{user_id:'1',user_source:'REAL_DB',rank:'1',recommended_tmdb_id:'100',recommended_type:'MOVIE'},
    {user_id:'2',user_source:'REAL_DB',rank:'1',recommended_tmdb_id:'200',recommended_type:'MOVIE'},
    {user_id:'1',user_source:'SYNTHETIC_TEST',rank:'1',recommended_tmdb_id:'300',recommended_type:'MOVIE'}];
  const service=createChatRecommendationService({birthDateFor:async()=>'1990-01-01',...recFixtures,readRows:async()=>rows,db:{async query(options,args){if(String(options?.sql??options).includes('information_schema'))return [[]];calls.push({options,args});return [[{content_id:'25',title:'영화',content_type:'MOVIE',genres:'Drama',overview:'줄거리'}]];}},repository:{async getRecommendedContents(){return [];},async getPopularContents(){return [];}}});
  const result=await service.recommend({userId:'1',intent,limit:5});assert.equal(result.length,1);assert.equal(result[0].source,'TFIDF_PROFILE');assert.equal(calls.length,1);assert.deepEqual(calls[0].args,['100','MOVIE']);assert.match(calls[0].options.sql,/deleted_at IS NULL/);
});
test('CSV parses BOM/quoted fields and handles absent output without writes',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'litcut-chat-')),filename=path.join(dir,'output.csv');
  try{await fs.writeFile(filename,'\uFEFFuser_id,recommended_title\n1,"A, B"\n');assert.equal((await readAlgorithmRows(filename))[0].recommended_title,'A, B');assert.deepEqual(await readAlgorithmRows(path.join(dir,'missing.csv')),[]);}
  finally{await fs.unlink(filename);await fs.rmdir(dir);}
});
test('stored/cold-start recommendations reuse repository, deduplicate and apply preferences',async()=>{
  for(const missing of [false,true]){
    const calls=[],row={content_id:25,title:'키워드 영화',content_type:'MOVIE',genres:'Drama',overview:'줄거리'};
    const service=createChatRecommendationService({birthDateFor:async()=>'1990-01-01',...recFixtures,readRows:async()=>[],repository:{async getRecommendedContents(input){calls.push(input);if(missing)throw {code:'ER_NO_SUCH_TABLE'};return [row,row];},async getPopularContents(){return [row];}}});
    const result=await service.recommend({userId:'9007199254740993',intent,limit:5});assert.equal(result.length,1);assert.equal(result[0].source,missing?'POPULAR_FALLBACK':'STORED_RECOMMENDATION');assert.equal(calls[0].userId,'9007199254740993');
    assert.equal((await service.recommend({userId:'1',intent:{...intent,genres:['Comedy']},limit:5})).length,0);
    assert.equal((await service.recommend({userId:'1',intent:{...intent,keywords:['missing']},limit:5})).length,0);
  }
});
test('chat preserves candidate order and rejects hallucinated IDs or malformed intent',async()=>{
  const ai=fakeAI(),items=[item,{...item,contentId:'26'}],recommendations={async recommend(){return items;}};
  const output=await createChatService({ai,recommendations}).chat('1',{message:'영화 추천',limit:2});assert.deepEqual(output.recommendations.map(c=>c.contentId),['25','26']);assert.equal(output.recommendations[0].algorithmReason,undefined);
  ai.explain=async()=>({reply:'ok',reasons:[{contentId:'unknown',reason:'made up'},{contentId:'25',reason:'ok'}]});await rejects(()=>createChatService({ai,recommendations}).chat('1',{message:'hi'}),'OPENAI_INVALID_RESPONSE');
  ai.understand=async()=>({contentType:'SQL',genres:[],keywords:[]});await rejects(()=>createChatService({ai,recommendations}).chat('1',{message:'hi'}),'OPENAI_INVALID_RESPONSE');
});
test('invalid input, empty results and DB errors do not leak or perform extra inference',async()=>{
  const ai=fakeAI();let calls=0;const service=createChatService({ai,recommendations:{async recommend(){calls++;return [];}}});
  for(const body of [{},{message:''},{message:'x'.repeat(2001)},{message:'hi',limit:0},{message:'hi',limit:'5'}])await assert.rejects(()=>service.chat('1',body));assert.equal(calls,0);
  assert.deepEqual((await service.chat('1',{message:'hi'})).recommendations,[]);
  await rejects(()=>createChatService({ai,recommendations:{async recommend(){throw Error('DB secret');}}}).chat('1',{message:'hi'}),'RECOMMENDATIONS_UNAVAILABLE');
});
test('per-user chat limit resets without DB writes',async()=>{
  let now=0;const service=createChatService({clock:()=>now,ai:fakeAI(),recommendations:{async recommend(){return [];}}});
  for(let i=0;i<10;i++)await service.chat('1',{message:'hi'});await rejects(()=>service.chat('1',{message:'hi'}),'CHAT_RATE_LIMITED');now=60001;await service.chat('1',{message:'hi'});
});
test('HTTP chat aliases require real JWT, reject foreign identity and do not expose demo',async()=>{
  const repo=createMemoryRepository(),config=getAuthConfig({JWT_SECRET:crypto.randomBytes(32).toString('hex'),AUTH_OTP_SECRET:crypto.randomBytes(32).toString('hex')});
  await repo.createUser({nickname:'synthetic'},null);const sid=crypto.randomUUID();await repo.addSession(sid,'1',new Date(Date.now()+3600000));
  const token=jwt.sign({sid},config.jwtSecret,{algorithm:'HS256',subject:'1',issuer:config.issuer,audience:config.audience,expiresIn:300});
  const auth=createAuthService({repository:repo,config}),calls=[],app=express();app.use(express.json());
  const router=createChatRouter({authenticate:createAuthenticate(()=>auth),service:createChatService({ai:{configured(){}},env:{CHAT_RECOMMENDATION_MODE:'hybrid'},hybrid:{async chat(id){calls.push(id);return {success:true,type:'RECOMMENDATION',reply:'mock',recommendations:[]};}}})});app.use(['/chat','/api/chat'],router);
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  const call=(route,bearer,body={message:'hi'})=>fetch(`http://127.0.0.1:${server.address().port}${route}`,{method:'POST',headers:{'Content-Type':'application/json',...(bearer?{Authorization:`Bearer ${bearer}`}:{})},body:JSON.stringify(body)});
  try{for(const route of ['/chat','/api/chat']){assert.equal((await call(route)).status,401);assert.equal((await call(route,'forged')).status,401);assert.equal((await call(route,token,{message:'hi',userId:'2'})).status,403);assert.equal((await call(route,token)).status,200);}assert.deepEqual(calls,['1','1']);assert.equal((await call('/api/demo/chat',token)).status,404);await auth.logout({sessionId:sid});assert.equal((await call('/chat',token)).status,401);}
  finally{await new Promise(resolve=>server.close(resolve));}
});
test('messages omit labeled secrets and Swagger declares JWT on both paths',async()=>{
  const ai=fakeAI();let message;ai.understand=async m=>{message=m;return intent;};
  await createChatService({ai,recommendations:{async recommend(){return [];}}}).chat('1',{message:'phone:01000000000 password:private'});assert(!message.includes('01000000000'));assert(!message.includes('private'));
  const spec=require('../swagger');for(const route of ['/chat','/api/chat'])assert.deepEqual(spec.paths[route].post.security,[{bearerAuth:[]}]);assert(spec.components.schemas.ChatResponse);
});
