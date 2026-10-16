'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const dbPath = require.resolve('../config/db');
const controllerPath = require.resolve('../controllers/recordController');
const created = day => `2026-10-${String(day).padStart(2,'0')}T00:00:00.000Z`;
const record = (kind, extra = {}) => ({kind,contentId:1,userId:'7',createdAt:created(1),updatedAt:created(1),deleted:false,...extra});

// SQL-contract fake: no database driver/connection, network, files or actual SQL.
// Aggregates model the returned SQL rows; assertions check both real query scopes,
// aggregate predicates, parameter order and ordering. Actual MySQL execution remains separate QA.
function fixture(records, { contents = [{contentId:1,contentType:'MOVIE'}], states = [] } = {}) {
  const calls=[], sqlErrors=[];
  const pool={async query(sql,params) {
    calls.push({sql,params});
    try {
    assert.match(sql,/^\s*SELECT/);
    for(const table of ['overall_review','scene_record','episode_record']) {
      assert.match(sql,new RegExp('FROM '+table+'\\s+WHERE user_id = \\?\\s+AND deleted_at IS NULL'));
    }
    assert.match(sql,/WHERE c.deleted_at IS NULL/);
    assert.match(sql,/ucs.user_id = \? AND ucs.content_id = c.content_id AND ucs.deleted_at IS NULL/);
    assert.deepEqual(params.slice(0,4),Array(4).fill(params[0]));
    const count = sql.includes('COUNT(*) AS totalElements');
    if(!count) {
      assert.match(sql,/MIN\(r.created_at\) AS firstRecordAt/);
      assert.match(sql,/MAX\(COALESCE\(r.updated_at, r.created_at\)\) AS latestRecordAt/);
      assert.match(sql,/ORDER BY firstRecordAt ASC, c.content_id ASC\s+LIMIT \? OFFSET \?/);
      assert.doesNotMatch(sql,/ORDER BY latestRecordAt/);
    }
    let cursor=4;
    const type=sql.includes('c.content_type = ?')?params[cursor++]:undefined;
    const watch=sql.includes('ucs.watch_status = ?')?params[cursor++]:undefined;
    const archive=sql.includes('HAVING')?params[cursor++]:undefined;
    if(archive) assert.match(sql,/HAVING CASE WHEN SUM\(CASE WHEN r.record_type = 'OVERALL' THEN 1 ELSE 0 END\) > 0 THEN 'COMPLETED' ELSE 'IN_PROGRESS' END = \?/);
    const rows=[];
    for(const content of contents) {
      const own=records.filter(r=>r.userId===params[0] && r.contentId===content.contentId && !r.deleted);
      if(content.deleted || !own.length || (type && content.contentType!==type)) continue;
      const status=states.find(s=>s.userId===params[0] && s.contentId===content.contentId && !s.deleted)?.watchStatus ?? null;
      const overalls=own.filter(r=>r.kind==='OVERALL').length;
      if((watch && status!==watch) || (archive && (overalls>0?'COMPLETED':'IN_PROGRESS')!==archive)) continue;
      rows.push({...content,watchStatus:status,totalRecordCount:String(own.length),overallReviewCount:String(overalls),
        sceneRecordCount:String(own.filter(r=>r.kind==='SCENE').length),episodeRecordCount:String(own.filter(r=>r.kind==='EPISODE').length),
        firstRecordAt:own.map(r=>r.createdAt).sort()[0],latestRecordAt:own.map(r=>r.updatedAt ?? r.createdAt).sort().at(-1)});
    }
    if(count) {assert.equal(cursor,params.length);return [[{totalElements:String(rows.length)}]];}
    assert.equal(cursor+2,params.length);
    rows.sort((a,b)=>a.firstRecordAt.localeCompare(b.firstRecordAt)||a.contentId-b.contentId);
    const [limit,offset]=params.slice(-2);return [rows.slice(offset,offset+limit)];
    } catch(error) { sqlErrors.push(error); throw error; }
  }};
  const oldDb=require.cache[dbPath];delete require.cache[controllerPath];
  require.cache[dbPath]={exports:pool};
  let controller;
  try{controller=require('../controllers/recordController');}
  finally{if(oldDb)require.cache[dbPath]=oldDb;else delete require.cache[dbPath];delete require.cache[controllerPath];}
  return {calls,async get(query={},userId='7') {
    const res={statusCode:200,status(n){this.statusCode=n;return this;},json(body){this.body=body;return this;}};
    await controller.getRecordContents({user:userId?{id:userId}:undefined,query},res);
    if(sqlErrors.length) throw sqlErrors[0];
    return res;
  }};
}

for(const [name,kinds,status] of [
  ['scene only',['SCENE'],'IN_PROGRESS'],['episode only',['EPISODE'],'IN_PROGRESS'],
  ['scene and episode',['SCENE','EPISODE'],'IN_PROGRESS'],['overall only',['OVERALL'],'COMPLETED'],
  ['scene and overall',['SCENE','OVERALL'],'COMPLETED'],
]) test('archive policy: '+name,async()=>{
  const f=fixture(kinds.map(k=>record(k)));const r=await f.get();
  assert.equal(r.statusCode,200);assert.equal(r.body.contents[0].archiveStatus,status);
  assert.equal(r.body.contents[0].totalRecordCount,kinds.length);
});

test('soft-deleting overall reclassifies remaining scene; all deleted removes content',async()=>{
  const records=[record('SCENE'),record('OVERALL')];const f=fixture(records);
  assert.equal((await f.get()).body.contents[0].archiveStatus,'COMPLETED');
  records[1].deleted=true;
  const progress=await f.get({archiveStatus:'IN_PROGRESS'});
  assert.equal(progress.body.contents[0].archiveStatus,'IN_PROGRESS');assert.equal(progress.body.totalElements,1);
  assert.equal((await f.get({archiveStatus:'COMPLETED'})).body.totalElements,0);
  records[0].deleted=true;
  const empty=await f.get();assert.deepEqual(empty.body.contents,[]);assert.equal(empty.body.totalElements,0);
});
test('archive completion is independent of WATCHED, WATCHING and missing viewing state',async()=>{
  const f=fixture([record('SCENE'),record('OVERALL',{contentId:2}),record('SCENE',{contentId:3})],{
    contents:[1,2,3].map(contentId=>({contentId,contentType:'MOVIE'})),
    states:[{userId:'7',contentId:1,watchStatus:'WATCHED'},{userId:'7',contentId:2,watchStatus:'WATCHING'}],
  });
  const rows=(await f.get()).body.contents;
  assert.deepEqual(rows.map(r=>[r.watchStatus,r.archiveStatus]),[['WATCHED','IN_PROGRESS'],['WATCHING','COMPLETED'],[null,'IN_PROGRESS']]);
  const filtered=await f.get({archiveStatus:'IN_PROGRESS',watchStatus:'WATCHED'});
  assert.deepEqual(filtered.body.contents.map(r=>r.contentId),[1]);
});
test('watch status without records does not create an archive entry',async()=>{
  const f=fixture([],{states:[{userId:'7',contentId:1,watchStatus:'WATCHED'}]});
  assert.deepEqual((await f.get()).body.contents,[]);
});
test('foreign records do not determine state/date/count; users have isolated archives',async()=>{
  const f=fixture([record('SCENE',{createdAt:created(5)}),record('OVERALL',{userId:'8',createdAt:created(1)})]);
  const a=(await f.get()).body.contents[0], b=(await f.get({},'8')).body.contents[0];
  assert.equal(a.archiveStatus,'IN_PROGRESS');assert.equal(a.firstRecordAt,created(5));assert.equal(a.totalRecordCount,1);
  assert.equal(b.archiveStatus,'COMPLETED');assert.equal(b.firstRecordAt,created(1));
});
test('deleted content and deleted viewing state are excluded from their respective scopes',async()=>{
  const f=fixture([record('SCENE'),record('OVERALL',{contentId:2})],{
    contents:[{contentId:1,contentType:'MOVIE'},{contentId:2,contentType:'DRAMA',deleted:true}],
    states:[{userId:'7',contentId:1,watchStatus:'WATCHED',deleted:true}],
  });
  const rows=(await f.get()).body.contents;assert.equal(rows.length,1);assert.equal(rows[0].watchStatus,null);
});
test('MOVIE/DRAMA and archive filters combine before pagination and total count',async()=>{
  const contents=[1,2,3,4,5].map(contentId=>({contentId,contentType:contentId===5?'MOVIE':'DRAMA'}));
  const f=fixture([record('SCENE'),...contents.slice(1).map(c=>record('OVERALL',{contentId:c.contentId}))],{contents});
  const r=await f.get({contentType:'DRAMA',archiveStatus:'COMPLETED',page:'1',size:'1'});
  assert.deepEqual(r.body.contents.map(c=>c.contentId),[3]);assert.equal(r.body.totalElements,3);assert.equal(r.body.page,1);assert.equal(r.body.size,1);
  const movie=await f.get({contentType:'MOVIE',archiveStatus:'COMPLETED'});assert.deepEqual(movie.body.contents.map(c=>c.contentId),[5]);
  const beyond=await f.get({contentType:'DRAMA',archiveStatus:'COMPLETED',page:'4',size:'1'});
  assert.deepEqual(beyond.body.contents,[]);assert.equal(beyond.body.totalElements,3);
});
test('first active creation sorts ascending with deterministic content ID ties',async()=>{
  const contents=[1,2,3].map(contentId=>({contentId,contentType:'MOVIE'}));
  const f=fixture([record('SCENE',{createdAt:created(3)}),record('EPISODE',{contentId:3}),record('OVERALL',{contentId:2})],{contents});
  assert.deepEqual((await f.get()).body.contents.map(c=>c.contentId),[2,3,1]);
});
test('editing timestamps/emotions and adding later records preserves existing order',async()=>{
  const records=[record('SCENE'),record('SCENE',{contentId:2,createdAt:created(2)})];
  const f=fixture(records,{contents:[1,2].map(contentId=>({contentId,contentType:'MOVIE'}))});
  const before=await f.get();records[0].updatedAt=created(18);
  records.push(record('OVERALL',{createdAt:created(17),updatedAt:created(17)}));
  const after=await f.get();
  assert.deepEqual(after.body.contents.map(r=>r.contentId),before.body.contents.map(r=>r.contentId));
  assert.equal(after.body.contents[0].firstRecordAt,created(1));assert.equal(after.body.contents[0].latestRecordAt,created(18));
  assert.equal(after.body.contents[0].archiveStatus,'COMPLETED');
});
test('deleting earliest record recalculates firstRecordAt from remaining valid records',async()=>{
  const records=[record('SCENE'),record('EPISODE',{createdAt:created(5)}),record('SCENE',{contentId:2,createdAt:created(2)})];
  const f=fixture(records,{contents:[1,2].map(contentId=>({contentId,contentType:'MOVIE'}))});
  records[0].deleted=true;
  const r=await f.get();assert.deepEqual(r.body.contents.map(c=>c.contentId),[2,1]);assert.equal(r.body.contents[1].firstRecordAt,created(5));
});
for(const query of [{archiveStatus:'WATCHED'},{archiveStatus:''},{archiveStatus:'COMPLETED OR 1=1'},{contentType:'TV'},{page:'-1'},{size:'101'}]) {
  test('invalid archive request is rejected before querying: '+JSON.stringify(query),async()=>{
    const f=fixture([]);const r=await f.get(query);assert.equal(r.statusCode,400);assert.equal(f.calls.length,0);
  });
}
test('archive requires authentication before SQL',async()=>{
  const f=fixture([]);const r=await f.get({},null);assert.equal(r.statusCode,401);assert.equal(f.calls.length,0);
});
test('full, record-only Swagger and saved OpenAPI describe the same independent archive contract',()=>{
  for(const spec of [require('../swagger/index'),require('../swagger/recordSwagger'),require('../openapi.json')]) {
    const operation=spec.paths['/api/records/contents'].get;
    const params=Object.fromEntries(operation.parameters.filter(p=>p.name).map(p=>[p.name,p]));
    assert.deepEqual(params.archiveStatus.schema.enum,['IN_PROGRESS','COMPLETED']);assert(params.contentType);assert(params.watchStatus);assert.equal(params.sort,undefined);
    const props=spec.components.schemas.RecordedContent.properties;
    assert(props.archiveStatus);assert(props.firstRecordAt);assert(props.latestRecordAt);assert.equal(props.watchStatus.nullable,true);
    assert.match(operation.description,/firstRecordAt ASC, contentId ASC/);assert.match(operation.description,/Independent of watchStatus/);
    assert.match(spec.paths['/api/contents/{contentType}/{contentId}/detail']?.get.description || 'Public TMDB metadata',/Public/);
    const me=spec.paths['/api/contents/{contentType}/{contentId}/me'].get;
    assert(me.responses['200'].content['application/json'].schema.properties.myRecord.properties.overallReview.properties.emotionIds);
  }
});
