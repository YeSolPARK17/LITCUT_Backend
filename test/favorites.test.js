const test=require('node:test');
const assert=require('node:assert/strict');
const express=require('express');
const {authorizeUser}=require('../middleware/authorizeUser');
async function fixture(){
  const contents=new Map(),states=new Map(),calls=[];let nextId=700,failure=null;
  const key=(type,id)=>`${type}:${id}`;
  const execute=async(sql,args=[])=>{
    calls.push({sql,args});if(failure && sql.includes('INSERT INTO user_content_status'))throw {code:'ER_TEST'};
    if(sql.startsWith('SELECT content_id'))return [[contents.get(key(...args))].filter(Boolean)];
    if(sql.includes('INSERT INTO content')){const [id,,type]=args;if(!contents.has(key(type,id)))contents.set(key(type,id),{content_id:nextId++,deleted_at:null});return [{affectedRows:1}];}
    if(sql.includes('INSERT INTO user_content_status')){const [uid,cid,value]=args;states.set(`${uid}:${cid}`,{is_favorite:Number(value),watch_status:states.get(`${uid}:${cid}`)?.watch_status||'WANT_TO_WATCH'});return [{affectedRows:1}];}
    if(sql.startsWith('SELECT is_favorite'))return [[states.get(`${args[0]}:${args[1]}`)].filter(Boolean)];
    if(sql.includes('SELECT watch_status AS watchStatus')){const row=states.get(`${args[0]}:${args[1]}`);return [row?[{watchStatus:row.watch_status,isFavorite:row.is_favorite}]:[]];}
    if(sql.includes('JOIN content'))return [[...states.entries()].filter(([k,v])=>k.startsWith(args[0]+':')&&v.is_favorite).map(([k])=>({contentId:Number(k.split(':')[1])}))];
    throw new Error('Unexpected SQL');
  };
  let snapshot;
  const connection={execute,async beginTransaction(){snapshot=new Map(contents);calls.push({sql:'BEGIN'});},async commit(){calls.push({sql:'COMMIT'});},async rollback(){contents.clear();for(const [k,v]of snapshot)contents.set(k,v);calls.push({sql:'ROLLBACK'});},release(){calls.push({sql:'RELEASE'});}};
  const paths=['../config/db','../services/tmdbClient','../controllers/favoriteController','../controllers/recordController'];
  const saved=paths.map(p=>[require.resolve(p),require.cache[require.resolve(p)]]);saved.forEach(([p])=>delete require.cache[p]);
  require.cache[require.resolve('../config/db')]={exports:{execute,getConnection:async()=>connection}};
  let upstreamCalls=0,upstreamFailure=false;
  require.cache[require.resolve('../services/tmdbClient')]={exports:{async getContentDetailsFromTmdb({contentId,contentType}){upstreamCalls++;if(upstreamFailure)throw Error('upstream');return {content:{contentId,contentType,title:'Verified content'}};}}};
  const controller=require('../controllers/favoriteController');
  const records=require('../controllers/recordController');
  for(const [p,v]of saved){if(v)require.cache[p]=v;else delete require.cache[p];}
  const app=express();app.use(express.json());app.use((req,res,next)=>{const token=req.headers.authorization;if(!['Bearer A','Bearer B'].includes(token))return res.status(401).json({success:false});req.user={id:token==='Bearer A'?'41':'82'};next();},authorizeUser);
  app.get('/favorites',controller.listFavorites);app.get('/contents/tmdb/:contentType/:tmdbId/user-state',controller.getTmdbState);app.put('/contents/tmdb/:contentType/:tmdbId/user-state',controller.putTmdbState);
  app.get('/contents/:contentId/user-state',records.getUserContentState);app.put('/contents/:contentId/user-state',records.updateUserContentState);
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  return {contents,states,calls,setFailure(){failure=true;},setUpstreamFailure(){upstreamFailure=true;},get upstreamCalls(){return upstreamCalls;},async close(){await new Promise(r=>server.close(r));},async request(method,path,body,token='A'){
    const r=await fetch(`http://127.0.0.1:${server.address().port}${path}`,{method,headers:{...(token?{Authorization:`Bearer ${token}`} :{}),'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,body:await r.json()};
  }};
}
for(const type of ['MOVIE','DRAMA'])test(`${type}: register missing TMDB content, favorite, reload/restart, isolate users and remove`,async()=>{
  const f=await fixture();try{
    const path=`/contents/tmdb/${type}/123/user-state`;
    assert.equal((await f.request('GET',path)).body.isFavorite,false);assert.equal(f.contents.size,0);
    const saved=await f.request('PUT',path,{isFavorite:true});assert.equal(saved.status,200);assert.equal(saved.body.contentId,700);
    assert.equal((await f.request('GET',path)).body.isFavorite,true); // fresh request after no client state
    assert.equal((await f.request('GET',path,null,'B')).body.isFavorite,false);
    assert.equal((await f.request('GET','/favorites')).body.contents.length,1);
    assert.equal((await f.request('GET','/favorites',null,'B')).body.contents.length,0);
    f.states.get('41:700').watch_status='WATCHED';
    await f.request('PUT',path,{isFavorite:true});assert.equal(f.upstreamCalls,1);assert.equal(f.contents.size,1);
    assert.equal((await f.request('PUT',path,{isFavorite:false})).body.isFavorite,false);
    assert.equal(f.states.get('41:700').watch_status,'WATCHED');assert.equal((await f.request('GET',path)).body.isFavorite,false);
    assert.equal((await f.request('GET','/favorites')).body.contents.length,0);
    assert.match(f.calls.find(c=>c.sql.includes('INSERT INTO content')).sql,/ON DUPLICATE KEY UPDATE content_id=content_id/);
  }finally{await f.close();}
});
test('typed identities do not confuse movie/drama or DB primary keys',async()=>{
  const f=await fixture();try{for(const t of ['MOVIE','DRAMA'])await f.request('PUT',`/contents/tmdb/${t}/123/user-state`,{isFavorite:true});assert.equal(f.contents.size,2);assert.equal(f.states.size,2);}finally{await f.close();}
});
test('existing DB-ID API saves/removes and fresh clients reread persisted user state',async()=>{
  const f=await fixture();try{
    for(const cid of [700,701]){
      const path=`/contents/${cid}/user-state`;
      assert.equal((await f.request('PUT',path,{isFavorite:true})).body.isFavorite,true);
      assert.equal((await f.request('GET',path)).body.isFavorite,true);
      assert.equal((await f.request('GET',path,null,'B')).body.isFavorite,false);
      assert.equal((await f.request('PUT',path,{isFavorite:false})).body.isFavorite,false);
      assert.equal((await f.request('GET',path)).body.isFavorite,false);
    }
  }finally{await f.close();}
});
test('unauthenticated/mismatched users and invalid input never write',async()=>{
  const f=await fixture();try{const p='/contents/tmdb/MOVIE/123/user-state';assert.equal((await f.request('PUT',p,{isFavorite:true},null)).status,401);assert.equal((await f.request('PUT',p,{isFavorite:true,userId:82})).status,403);assert.equal((await f.request('PUT',p,{isFavorite:'true'})).status,400);assert.equal((await f.request('PUT','/contents/tmdb/OTHER/123/user-state',{isFavorite:true})).status,400);assert.equal(f.calls.length,0);}finally{await f.close();}
});
test('upstream failure and database failure do not report a saved favorite; transaction rolls back new content',async()=>{
  for(const upstream of [true,false]){const f=await fixture();try{if(upstream)f.setUpstreamFailure();else f.setFailure();const r=await f.request('PUT','/contents/tmdb/MOVIE/123/user-state',{isFavorite:true});assert.equal(r.status,upstream?502:500);assert.equal(r.body.success,false);assert.equal(f.contents.size,0);assert.equal(f.states.size,0);if(!upstream)assert(f.calls.some(c=>c.sql==='ROLLBACK'));}finally{await f.close();}}
});
test('absent removal never creates content and soft-deleted content is never resurrected',async()=>{
  const f=await fixture();try{
    const path='/contents/tmdb/DRAMA/123/user-state';
    assert.equal((await f.request('PUT',path,{isFavorite:false})).body.isFavorite,false);
    assert.equal(f.upstreamCalls,0);assert.equal(f.contents.size,0);
    f.contents.set('DRAMA:123',{content_id:700,deleted_at:'2026-01-01'});
    assert.equal((await f.request('GET',path)).status,404);
    assert.equal((await f.request('PUT',path,{isFavorite:true})).status,404);
    assert.equal(f.states.size,0);assert.equal(f.upstreamCalls,0);
  }finally{await f.close();}
});
test('favorite API documentation is authenticated',()=>{
  const spec=require('../swagger');
  for(const path of ['/api/favorites','/api/contents/tmdb/{contentType}/{tmdbId}/user-state'])
    for(const operation of Object.values(spec.paths[path]))assert.deepEqual(operation.security,[{bearerAuth:[]}]);
});
