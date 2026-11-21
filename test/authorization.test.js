const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const { createAuthService } = require('../services/authService');
const { createMemoryRepository } = require('./helpers/authMemoryRepository');
const { getAuthConfig } = require('../config/auth');
const { createAuthenticate } = require('../middleware/authenticate');
const { AuthError } = require('../utils/authError');

const resources = [['scene-records','scene_record','sceneRecordId','sceneTitle'],['overall-reviews','overall_review','overallReviewId','reviewText'],['episode-records','episode_record','episodeRecordId','reviewText']];
const privateRequests = [
  ['GET','/home'],['GET','/recommendations/explore'],['GET','/records/contents'],['GET','/contents/25/records'],['DELETE','/contents/25/records'],
  ['GET','/contents/25/user-state'],['PUT','/contents/25/user-state',{isFavorite:true}],
  ['PUT','/contents/25/watch-status',{status:'WATCHED'}],['GET','/contents/MOVIE/25/me'],
  ...resources.flatMap(([path,,,field]) => [['GET',`/contents/25/${path}`],['POST',`/contents/25/${path}`,{[field]:'synthetic',episodeNumber:1,sceneTime:60}],['GET',`/${path}/11`],['PATCH',`/${path}/11`,{[field]:'updated'}],['DELETE',`/${path}/11`]]),
];

async function fixture(env = {}) {
  // Two real auth-service users/sessions; record storage below is a SQL-contract fake.
  // No live MySQL, HTTP providers, SMS, .env or migration is used.
  const repository = createMemoryRepository();
  const config = {...getAuthConfig({JWT_SECRET:crypto.randomBytes(32).toString('hex'),AUTH_OTP_SECRET:crypto.randomBytes(32).toString('hex')}),bcryptCost:4};
  const service = createAuthService({repository,config});
  for (const id of ['1','2']) await repository.createUser({name:'Synthetic',nickname:`synthetic-${id}`,phone:`0100000000${id}`,birthDate:'2000-01-01',gender:'UNSPECIFIED'},null);
  const tokens = {};
  for (const id of ['1','2']) {
    const sid=crypto.randomUUID();await repository.addSession(sid,id,new Date(Date.now()+3600000));
    tokens[id]=jwt.sign({sid},config.jwtSecret,{algorithm:'HS256',subject:id,issuer:config.issuer,audience:config.audience,expiresIn:300});
  }
  const records = Object.fromEntries(resources.map(([,table,id]) => [table,[{[id]:11,userId:'1',contentId:25,emotionIds:'1,2',deleted:false},{[id]:22,userId:'2',contentId:25,emotionIds:'3',deleted:false},{[id]:33,userId:'1',contentId:25,deleted:true}]]));
  const calls=[]; let error=null;
  const run=async(sql,params=[])=>{
    calls.push({sql,params}); if(error) throw error;
    if (/UNION ALL/.test(sql) && /overall_review/.test(sql)) {
      assert((sql.match(/user_id = \?/g)||[]).length >= 3);
      assert.deepEqual(params.slice(0,3),['1','1','1']);
      return /COUNT\(\*\)/.test(sql) ? [[{totalElements:0}]] : [[]];
    }
    if (/LEFT JOIN user_content_status/.test(sql)) return [[]]; // public popularity aggregate
    // Archive state after a delete: one SELECT with three owner-scoped COUNT subqueries and the
    // owner's completion time.
    if (/AS overallReviewCount/.test(sql)) {
      assert.equal((sql.match(/user_id = \? AND content_id = \?/g)||[]).length,4);
      const [uid,cid]=params;
      assert.deepEqual(params,[uid,cid,uid,cid,uid,cid,uid,cid]);
      const count=(name)=>records[name].filter(r=>r.userId===uid&&r.contentId===cid&&!r.deleted).length;
      return [[{overallReviewCount:count('overall_review'),sceneRecordCount:count('scene_record'),episodeRecordCount:count('episode_record'),completedAt:null}]];
    }
    const table=resources.find(([,table]) => new RegExp(`(?:FROM|UPDATE|INTO) ${table}(?:\\s|$)`).test(sql));
    if (/FOR UPDATE/.test(sql)) {
      assert.match(sql,/user_id = \?/);const [,name,key]=table;
      if (/WHERE user_id = \? AND content_id = \?/.test(sql)) { // content-wide delete lock
        const [uid,cid]=params;
        return [records[name].filter(r=>r.userId===uid&&r.contentId===cid&&!r.deleted).map(r=>({id:r[key],imageUrl:null}))];
      }
      const [rid,uid]=params;
      return [records[name].filter(r=>r[key]===rid&&r.userId===uid&&!r.deleted).map(r=>({[`${name}_id`]:r[key],contentId:r.contentId,imageUrl:null}))];
    }
    if (/DELETE ere/.test(sql)) {assert.match(sql,/er.user_id = \?/);return [{affectedRows:1}];}
    if (/INSERT INTO episode_record_emotion/.test(sql)) return [{affectedRows:1}];
    if (/UPDATE (scene_record|overall_review|episode_record)/.test(sql) && /WHERE user_id = \?\s+AND content_id = \?/.test(sql)) {
      const [uid,cid]=params;let affectedRows=0;
      for(const r of records[table[1]]) if(r.userId===uid&&r.contentId===cid&&!r.deleted){r.deleted=true;affectedRows+=1;}
      return [{affectedRows}];
    }
    if (/UPDATE (scene_record|overall_review|episode_record)/.test(sql)) {
      assert.match(sql,/AND user_id = \?/);const [rid,uid]=params.slice(-2);
      const found=records[table[1]].find(r=>r[table[2]]===rid&&r.userId===uid&&!r.deleted);
      if(found && /SET deleted_at/.test(sql)) found.deleted=true;
      return [{affectedRows:found?1:0}];
    }
    if (/INSERT INTO (scene_record|overall_review|episode_record)/.test(sql)) {assert.equal(params[0],'1');return [{insertId:44,affectedRows:1}];}
    // Archive completion cleared after a delete: scoped to the caller (user_id, content_id).
    if (/UPDATE user_content_status\s+SET completed_at = NULL/.test(sql)) {assert.match(sql,/WHERE user_id = \? AND content_id = \?/);assert(['1','2'].includes(params[0]));return [{affectedRows:0}];}
    if (/user_content_status/.test(sql)) {assert.match(sql,/user_id/);assert(params.includes('1'));return /INSERT/.test(sql)?[{affectedRows:1}]:[[{watchStatus:'WATCHED',isFavorite:1}]];}
    if(table) {
      assert.match(sql,/(?:\w+\.)?user_id = \?/);
      const uid = /r\.\w+_id = \? AND r.user_id/.test(sql) ? params[1] : params.find(p=>p==='1'||p==='2');
      const own = records[table[1]].filter(r=>r.userId===uid&&!r.deleted);
      if (/r\.\w+_id = \? AND r.user_id/.test(sql)) return [own.filter(r=>r[table[2]]===params[0])];
      if (/COUNT\(\*\)/.test(sql)) return [[{totalElements:own.length}]];
      assert(params.includes(uid)); return [own];
    }
    if (/SELECT\s+content_id,\s+tmdb_id/.test(sql)) return [[{content_id:25,tmdb_id:25}]];
    if (/FROM `user`/.test(sql)) {assert.deepEqual(params,['1']);return [[{user_id:1,nickname:'synthetic-1'}]];}
    if (/FROM recommendation/.test(sql)) {assert.equal(params[0],'1');return [[]];}
    if (/COUNT\(\*\)/.test(sql)) return [[{totalElements:0}]];
    return [[]];
  };
  const connection={execute:run,query:run,beginTransaction:async()=>calls.push({sql:'BEGIN'}),commit:async()=>calls.push({sql:'COMMIT'}),rollback:async()=>calls.push({sql:'ROLLBACK'}),release:()=>calls.push({sql:'RELEASE'})};
  const pool={query:run,execute:run,getConnection:async()=>connection};
  const paths=['../config/db','../controllers/contentController','../controllers/recordController','../controllers/favoriteController','../routes/contentRoutes','../services/homeService','../repositories/homeRepository','../services/homeOnboardingAdapter','../repositories/onboardingRepository','../services/tmdbClient'];
  const saved=paths.map(p=>[require.resolve(p),require.cache[require.resolve(p)]]);
  for(const [p] of saved)delete require.cache[p];
  require.cache[require.resolve('../config/db')]={exports:pool};
  // The real adapter loads the onboarding repository lazily on the first request, after this
  // fixture restores the module cache, so it would bind the real DB pool. Pin "no profile" instead.
  const homeOnboardingAdapter=require('../services/homeOnboardingAdapter');
  require.cache[require.resolve('../services/homeOnboardingAdapter')]={exports:{...homeOnboardingAdapter,...homeOnboardingAdapter.createHomeOnboardingAdapter({getOnboarding:async()=>null})}};
  require.cache[require.resolve('../services/tmdbClient')]={exports:{getContentPageDetailFromTmdb:async()=>({content:{contentId:25,tmdbId:25,contentType:'MOVIE',title:'Public'},casts:[],videos:[],watchProviders:[]}),getContentDetailsFromTmdb:async()=>({content:{contentId:25}}),getContentsFromTmdb:async()=>({contents:[],totalElements:0}),getVideosFromTmdb:async()=>({videos:[]})}};
  const { createContentRouter }=require('../routes/contentRoutes');
  const app=express();app.use(express.json());
  const authenticate=createAuthenticate(()=>service);
  app.use('/api/demo',createContentRouter({demo:true,env}));
  app.use('/api',createContentRouter({authenticate}));
  app.use((err,req,res,next)=>res.status(err instanceof AuthError?err.status:500).json({success:false,code:err instanceof AuthError?err.code:'INTERNAL_SERVER_ERROR',message:'Request failed'}));
  for(const [p,previous] of saved){if(previous)require.cache[p]=previous;else delete require.cache[p];}
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  return {calls,records,service,tokens,config,setError(e){error=e;},async close(){await new Promise(resolve=>server.close(resolve));},async request(method,path,body,token=tokens['1'],headers={}){
    const response=await fetch(`http://127.0.0.1:${server.address().port}/api${path}`,{method,headers:{...(token?{Authorization:`Bearer ${token}`} : {}),...(body?{'Content-Type':'application/json'}:{}),...headers},...(body?{body:JSON.stringify(body)}:{})});
    return {status:response.status,body:await response.json(),headers:response.headers};
  }};
}

test('every personal route rejects missing/forged/expired/revoked access token before record SQL',async()=>{
  const f=await fixture();try {
    const expired=jwt.sign({sid:'fake'},f.config.jwtSecret,{algorithm:'HS256',subject:'1',issuer:f.config.issuer,audience:f.config.audience,expiresIn:-1});
    for(const [method,path,body] of privateRequests)for(const token of [null,'forged',expired])assert.equal((await f.request(method,path,body,token)).status,401,`${method} ${path}`);
    await f.service.logout(await f.service.authenticate(f.tokens['1']));
    assert.equal((await f.request('GET','/home')).status,401);assert.equal(f.calls.length,0);
  }finally{await f.close();}
});

test('new favorite routes use real authentication and reject foreign identity before SQL',async()=>{
  const f=await fixture();try{
    for(const [method,path,body] of [['GET','/favorites'],['GET','/contents/tmdb/MOVIE/123/user-state'],['PUT','/contents/tmdb/DRAMA/123/user-state',{isFavorite:true}]]){
      assert.equal((await f.request(method,path,body,null)).status,401);
      assert.equal((await f.request(method,path,body,'forged')).status,401);
      assert.equal((await f.request(method,path+'?userId=2',body)).status,403);
    }
    assert.equal(f.calls.length,0);
  }finally{await f.close();}
});

test('BOLA: every personal route rejects B userId supplied by A in query or body',async()=>{
  const f=await fixture();try {
    for(const [method,path,body]of privateRequests){
      assert.equal((await f.request(method,path+'?userId=2',body)).status,403,`${method} ${path}`);
      if(method!=='GET')assert.equal((await f.request(method,path,{...body,userId:2})).status,403);
    }
    assert.equal(f.calls.length,0);
    for(const value of ['abc','1&userId=2','1[user]=2'])assert.equal((await f.request('GET','/home?userId='+value)).status,400);
  }finally{await f.close();}
});

test('DELETE /contents/:contentId/records removes only the caller\'s records; others and repeats are 404',async()=>{
  const f=await fixture();try{
    const res=await f.request('DELETE','/contents/25/records');
    assert.equal(res.status,200);
    assert.deepEqual(res.body,{success:true,contentId:25,deletedCounts:{overallReviewCount:1,sceneRecordCount:1,episodeRecordCount:1},
      archive:{inArchive:false,archiveStatus:null,completedAt:null,overallReviewCount:0,sceneRecordCount:0,episodeRecordCount:0}});
    for(const [,table] of resources) {
      assert.equal(f.records[table][0].deleted,true,`${table} own row deleted`);
      assert.equal(f.records[table][1].deleted,false,`${table} other user's row kept`);
    }
    for(const call of f.calls.filter(c=>/UPDATE /.test(c.sql))) {assert.match(call.sql,/user_id = \?/);assert.equal(call.params[0],'1');}
    const again=await f.request('DELETE','/contents/25/records');
    const missing=await f.request('DELETE','/contents/999/records');
    assert.equal(again.status,404);assert.deepEqual(again.body,missing.body);
    assert.equal((await f.request('DELETE','/contents/25/records',undefined,f.tokens['2'])).status,200,'caller 2 deletes only their own');
  }finally{await f.close();}
});

for(const [path,table,id,field]of resources) {
  test(`IDOR ${path}: own GET/PATCH/DELETE succeeds; foreign, missing and deleted IDs are indistinguishable`,async()=>{
    const f=await fixture();try {
      const read=await f.request('GET',`/${path}/11`);assert.equal(read.status,200);assert.equal(read.body.record.userId,'1');
      const other=await f.request('GET',`/${path}/22`,undefined,f.tokens['2']);assert.equal(other.status,200);assert.equal(other.body.record.userId,'2');
      for(const method of ['GET','PATCH','DELETE']) {
        const body=method==='PATCH'?{[field]:'safe',...(table==='episode_record'?{emotionIds:[2]}:{})}:undefined;
        const foreign=await f.request(method,`/${path}/22`,body);
        const missing=await f.request(method,`/${path}/999`,body);
        const deleted=await f.request(method,`/${path}/33`,body);
        assert.equal(foreign.status,404);assert.deepEqual(foreign.body,missing.body);assert.deepEqual(foreign.body,deleted.body);
      }
      assert.equal(f.records[table][1].deleted,false);
      assert.equal((await f.request('PATCH',`/${path}/11`,{[field]:'own',user_id:2})).status,200);
      assert.equal((await f.request('DELETE',`/${path}/11`)).status,200);
      assert.equal((await f.request('GET',`/${path}/11`)).status,404);
      for(const call of f.calls.filter(c=>/UPDATE (scene_record|overall_review|episode_record)/.test(c.sql))) {assert.match(call.sql,/AND user_id = \?/);assert.equal(call.params.at(-1),'1');}
      // Completion changes after a delete (incl. the review-caused completion, 2026-11-21) are scoped to the caller too.
      for(const call of f.calls.filter(c=>/UPDATE user_content_status/.test(c.sql))) {assert.match(call.sql,/WHERE (ucs\.)?user_id = \? AND (ucs\.)?content_id = \?/);assert.equal(call.params[0],'1');}
    }finally{await f.close();}
  });
  test(`DELETE ${path} returns the caller's recomputed archive state`,async()=>{
    const f=await fixture();try{
      const res=await f.request('DELETE',`/${path}/11`);
      assert.equal(res.status,200);assert.equal(res.body[id],11);assert.equal(res.body.contentId,25);
      // Caller 1 still has the other two record kinds for content 25; caller 2's rows never count.
      const left={overallReviewCount:1,sceneRecordCount:1,episodeRecordCount:1,[{'scene-records':'sceneRecordCount','overall-reviews':'overallReviewCount','episode-records':'episodeRecordCount'}[path]]:0};
      assert.deepEqual(res.body.archive,{inArchive:true,archiveStatus:left.overallReviewCount?'COMPLETED':'IN_PROGRESS',completedAt:null,...left});
      assert(f.calls.some(c=>c.sql==='COMMIT'));
    }finally{await f.close();}
  });
  test(`private ${path} list and counts scope to caller even without userId`,async()=>{
    const f=await fixture();try{const r=await f.request('GET',`/contents/25/${path}`);assert.equal(r.status,200);const rows=r.body[{'scene-records':'sceneRecords','overall-reviews':'overallReviews','episode-records':'episodeRecords'}[path]];assert.equal(rows.length,1);assert.equal(rows[0][id],11);assert.equal(r.body.totalElements,1);assert(f.calls.every(c=>/user_id = \?/.test(c.sql)&&c.params.includes('1')));}finally{await f.close();}
  });
}

test('foreign episode emotion-only update cannot delete or insert child rows',async()=>{
  const f=await fixture();try{assert.equal((await f.request('PATCH','/episode-records/22',{emotionIds:[1,2]})).status,404);assert(f.calls.some(c=>/FOR UPDATE/.test(c.sql)));assert(f.calls.some(c=>c.sql==='ROLLBACK'));assert(!f.calls.some(c=>/UPDATE |DELETE |INSERT /.test(c.sql)&&!c.sql.includes('FOR UPDATE')));
    f.calls.length=0;assert.equal((await f.request('PATCH','/episode-records/11',{emotionIds:[2]})).status,200);const child=f.calls.find(c=>/DELETE ere/.test(c.sql));assert.match(child.sql,/er.user_id = \?/);assert.deepEqual(child.params,[11,'1']);
  }finally{await f.close();}
});

test('favorites, watch status, record creation and personal previews bind caller ID',async()=>{
  const f=await fixture();try{
    for(const [method,path,body]of privateRequests.filter(([m,p])=>m==='POST'||p.includes('user-state')||p.includes('watch-status')||p==='/contents/25/records'))assert.equal((await f.request(method,path,body)).status,method==='POST'?201:200,`${method} ${path}`);
    assert.equal((await f.request('GET','/home')).status,200);
    assert.equal((await f.request('GET','/home?userId=1')).status,200);
    assert.equal((await f.request('GET','/records/contents')).status,200);
    assert.equal((await f.request('GET','/contents/MOVIE/25/me')).status,200);
  }finally{await f.close();}
});

test('authenticated identity preserves BIGINT precision and rejects ambiguous IDs',()=>{
  const {getCurrentUserId}=require('../utils/currentUser');
  const res={status(code){this.code=code;return this;},json(){return this;}};
  assert.equal(getCurrentUserId({user:{id:'9007199254740993'}},res),'9007199254740993');
  for(const id of [Number.MAX_SAFE_INTEGER+1,'0','-1','1 OR 1=1','18446744073709551616',null]){assert.equal(getCurrentUserId({user:{id}},res),null);assert.equal(res.code,401);}
});

test('public search, autocomplete, emotions, metadata and videos need no token; detail cannot leak personal data',async()=>{
  const f=await fixture();try {
    for(const path of ['/contents','/contents/autocomplete?query=Public','/emotions','/contents/MOVIE/25','/contents/MOVIE/25/detail','/videos?contentType=MOVIE&contentId=25'])assert.equal((await f.request('GET',path,undefined,null)).status,200,path);
    f.calls.length=0;const detail=await f.request('GET','/contents/MOVIE/25/detail?userId=2');assert.equal(detail.status,200);assert.equal(detail.body.myRecord,null);assert.equal(detail.body.userState,null);assert(!f.calls.some(c=>/overall_review|scene_record|episode_record|user_content_status/.test(c.sql)));
  }finally{await f.close();}
});

test('content creation fails closed until a real administrator permission model exists',async()=>{
  const f=await fixture();try{assert.equal((await f.request('POST','/contents',{title:'attack'},null)).status,401);assert.equal((await f.request('POST','/contents',{title:'attack',role:'ADMIN',isAdmin:true})).status,403);assert.equal(f.calls.length,0);}finally{await f.close();}
});

test('database errors return generic 500/409/422 without SQL, message or stack',async()=>{
  const f=await fixture();try{for(const [code,status]of [['ER_PARSE_ERROR',500],['ER_DUP_ENTRY',409],['ER_NO_REFERENCED_ROW_2',422]]){f.setError(Object.assign(new Error('SECRET SQL SELECT password FROM user'),{code,sql:'SECRET SQL',stack:'SECRET STACK'}));const r=await f.request('GET','/scene-records/11');assert.equal(r.status,status);assert(!JSON.stringify(r.body).includes('SECRET'));}}finally{await f.close();}
});

test('demo is explicit loopback development only; normal routes never fall back',async()=>{
  for(const env of [{},{NODE_ENV:'production',HOST:'127.0.0.1',AUTH_DEMO_ENABLED:'true'},{NODE_ENV:'development',HOST:'0.0.0.0',AUTH_DEMO_ENABLED:'true'},{NODE_ENV:'development',HOST:'127.0.0.1',AUTH_DEMO_ENABLED:'false'}]){const f=await fixture(env);try{assert.equal((await f.request('GET','/demo/scene-records/11',undefined,null)).status,404);assert.equal((await f.request('GET','/scene-records/11',undefined,null)).status,401);assert.equal(f.calls.length,0);}finally{await f.close();}}
  const f=await fixture({NODE_ENV:'development',HOST:'127.0.0.1',AUTH_DEMO_ENABLED:'true'});try{assert.equal((await f.request('GET','/demo/scene-records/11',undefined,null)).status,200);assert.equal((await f.request('GET','/demo/scene-records/11?userId=2',undefined,null)).status,403);assert.equal((await f.request('GET','/demo/scene-records/11',undefined,null,{'X-Forwarded-For':'127.0.0.1'})).status,404);assert.equal((await f.request('GET','/demo/scene-records/11')).status,404);assert.equal((await f.request('GET','/scene-records/11',undefined,null)).status,401);}finally{await f.close();}
});

test('Swagger declares private Bearer authentication and removes identity inputs',()=>{
  const spec=require('../swagger/index');for(const [path,item]of Object.entries(spec.paths))for(const [method,op]of Object.entries(item)){if(!['get','post','put','patch','delete'].includes(method)||path.startsWith('/api/auth'))continue;if(Object.hasOwn(require('../swagger/imageSwagger').imageSwaggerPaths,path)){assert.equal(op['x-access-policy'],'DEV_API_KEY');assert.deepEqual(op.security,[{ImageUploadApiKey:[]}],path);}else if(op['x-access-policy']!=='PUBLIC')assert.deepEqual(op.security,[{bearerAuth:[]}],path);else assert.deepEqual(op.security,[],path);assert(!(op.parameters||[]).some(p=>p.name==='userId'||p.$ref?.endsWith('/userId')));assert(!JSON.stringify(op.requestBody||{}).includes('userId'));}
  for(const path of ['/api/home','/api/recommendations/explore','/api/records/contents','/api/contents/{contentId}/records','/api/contents/{contentId}/watch-status','/api/contents/{contentId}/user-state','/api/scene-records/{sceneRecordId}','/api/overall-reviews/{overallReviewId}','/api/episode-records/{episodeRecordId}','/api/contents/{contentType}/{contentId}/me','/api/auth/me'])assert.deepEqual(spec.paths[path].get?.security||spec.paths[path].put?.security,[{bearerAuth:[]}],path);
  assert(!JSON.stringify(spec.components.requestBodies).includes('userId'));
});
