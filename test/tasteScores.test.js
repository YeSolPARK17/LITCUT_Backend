'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createTasteScores,getSimilarByGroup}=require('../services/tasteScores');
const row=(n,extra={})=>({content_id:String(n),tmdb_id:String(100+n),content_type:'MOVIE',title:`Synthetic ${n}`,actors:[{id:'100',name:'Actual fixture actor'}],directors:[{id:'900',name:'Fixture director'}],writers:[{id:'901',name:'Fixture writer'}],genres:[{id:'18',name:'Drama'}],keywords:[{id:'10',name:'space'}],...extra});
const edge=(a,c,score=.8,group='PEOPLE',storyScore=.3)=>({anchorContentId:String(a),contentId:String(c),contentType:'MOVIE',score,group,storyScore});
const request=(extra={})=>({userId:'1',contentType:'MOVIE',group:'PEOPLE',limit:10,...extra});
function fixture(){
 const model={rows:[row(1),row(2),row(3),row(4)],neighbors:[edge(1,3,.9),edge(2,3,.7)]};
 const context={activeContentIds:['1','2','3','4'],anchors:[1,2].map(n=>({userId:'1',contentId:String(n),title:`Actual anchor ${n}`,contentType:'MOVIE',watchStatus:'WATCHED'}))};
 const provider=createTasteScores({loadModel:async()=>model,loadUserContext:async userId=>{assert.equal(userId,'1');return context;}});
 return {model,context,provider};
}
test('CommonJS exports exact getSimilarByGroup entrypoint and argument shape',async()=>{
 assert.equal(typeof getSimilarByGroup,'function');assert.equal(getSimilarByGroup.length,1);
 const {provider}=fixture();const [r]=await provider.getSimilarByGroup(request());
 assert.deepEqual(Object.keys(r).sort(),['contentId','score','anchorContentId','anchorTitle','reasonDetail'].sort());
});
test('PEOPLE excludes missing or whitespace personName',async()=>{
 for(const name of ['', '   ',null]){const f=fixture();f.model.rows[2].actors=[{id:'100',name}];assert.deepEqual(await f.provider.getSimilarByGroup(request()),[]);}
});
test('GENRE excludes missing or whitespace genreNames',async()=>{
 const f=fixture();f.model.neighbors=[edge(1,3,.8,'GENRE')];f.model.rows[2].genres=[{id:'18',name:' '}];assert.deepEqual(await f.provider.getSimilarByGroup(request({group:'GENRE'})),[]);
});
test('PEOPLE uses actual shared actor ID and name',async()=>{
 const f=fixture();f.model.neighbors[0].reasonDetail={personId:'999',personName:'Fabricated'};
 const [r]=await f.provider.getSimilarByGroup(request());assert.deepEqual(r.reasonDetail,{personId:'100',personName:'Actual fixture actor'});
 f.model.rows[2].actors=[{id:'101',name:'Unshared actor'}];assert.deepEqual(await f.provider.getSimilarByGroup(request()),[]);
});

test('OTT absence or an unmapped provider never suppresses an otherwise valid TF-IDF result',async()=>{
 const {model,provider}=fixture();
 model.rows.forEach(r=>{r.ottIds=[];r.watch_providers_json={KR:{flatrate:[{provider_id:623,provider_name:'WeTV'}]}};});
 const [result]=await provider.getSimilarByGroup(request());
 assert.equal(result.contentId,'3');assert.equal(result.reasonDetail.personName,'Actual fixture actor');
});
test('PEOPLE never uses shared directors or writers',async()=>{
 const f=fixture();f.model.rows.forEach(r=>{r.actors=[];});assert.deepEqual(await f.provider.getSimilarByGroup(request()),[]);
});
test('excludeContentIds excludes candidates without excluding them as anchors',async()=>{
 const f=fixture();assert.deepEqual(await f.provider.getSimilarByGroup(request({excludeContentIds:['3']})),[]);
 const [r]=await f.provider.getSimilarByGroup(request({excludeContentIds:['1']}));assert.equal(r.anchorContentId,'1');
});
test('excludeAnchorContentIds selects next most contributing eligible anchor',async()=>{
 const f=fixture();const [r]=await f.provider.getSimilarByGroup(request({excludeAnchorContentIds:['1']}));
 assert.equal(r.contentId,'3');assert.equal(r.anchorContentId,'2');assert.equal(r.anchorTitle,'Actual anchor 2');assert.equal(r.score,.7);
});
test('anchor exclusion does not exclude that content as a candidate',async()=>{
 const f=fixture();f.model.neighbors=[edge(1,3,.9)];assert.equal((await f.provider.getSimilarByGroup(request({excludeAnchorContentIds:['3']})))[0].contentId,'3');
});
test('all excluded anchors return empty array',async()=>{const f=fixture();assert.deepEqual(await f.provider.getSimilarByGroup(request({excludeAnchorContentIds:['1','2']})),[]);});
test('DROPPED and NOT_INTERESTED anchors are excluded even with records',async()=>{
 const f=fixture();f.context.anchors[0].watchStatus='DROPPED';f.context.anchors[1].watchStatus='NOT_INTERESTED';f.context.anchors.forEach(a=>{a.hasRecord=true;});assert.deepEqual(await f.provider.getSimilarByGroup(request()),[]);
});
test('foreign user records are never anchors',async()=>{
 const f=fixture();f.context.anchors.forEach(a=>{a.userId='2';});assert.deepEqual(await f.provider.getSimilarByGroup(request()),[]);
});
test('STORY explanation uses actual shared metadata keywords and actual anchor title',async()=>{
 const f=fixture();f.model.neighbors=[edge(1,3,.8,'STORY')];f.model.neighbors[0].anchorTitle='Fake';f.model.neighbors[0].reasonDetail={keywords:['invented']};
 const [r]=await f.provider.getSimilarByGroup(request({group:'STORY'}));assert.deepEqual(r.reasonDetail,{keywords:[]});assert.equal(r.anchorTitle,'Actual anchor 1');
});
test('STORY displays only curated Korean keyword labels without changing the source',async()=>{
 const f=fixture();f.model.neighbors=[edge(1,3,.8,'STORY')];
 f.model.rows[0].keywords=[{id:'818',name:'based on novel or book'},{id:'999',name:'unmapped english'}];
 f.model.rows[2].keywords=[...f.model.rows[0].keywords];
 const [r]=await f.provider.getSimilarByGroup(request({group:'STORY'}));
 assert.deepEqual(r.reasonDetail,{keywords:['소설 원작']});
 assert.equal(r.score,.8);
 assert.equal(f.model.rows[0].keywords[0].name,'based on novel or book');
});
test('GENRE displays Drama after specific shared genres, retaining single Drama',async()=>{
 const f=fixture();f.model.neighbors=[edge(1,3,.8,'GENRE')];
 for(const row of f.model.rows)row.genres=[{id:'18',name:'드라마'},{id:'10749',name:'로맨스'},{id:'35',name:'코미디'},{id:'10749',name:'로맨스'}];
 const [display]=await f.provider.getSimilarByGroup(request({group:'GENRE'}));
 assert.deepEqual(display.reasonDetail,{genreNames:['로맨스','코미디','드라마']});
 assert.equal(display.score,.8);
 f.model.rows[0].genres=f.model.rows[2].genres=[{id:'18',name:'드라마'}];
 assert.deepEqual((await f.provider.getSimilarByGroup(request({group:'GENRE'})))[0].reasonDetail,{genreNames:['드라마']});
});
test('confirmed sketch show and Reality/Talk/News are excluded; ordinary Comedy remains',async()=>{
 const f=fixture();f.model.rows.forEach(r=>{r.content_type='DRAMA';});f.context.anchors.forEach(a=>{a.contentType='DRAMA';});f.model.neighbors.forEach(n=>{n.contentType='DRAMA';});
 const args=request({contentType:'DRAMA'});
 assert.equal((await f.provider.getSimilarByGroup(args))[0].contentId,'3');
 f.model.rows[2].keywords=[{id:'156203',name:'sketch comedy'}];
 assert.deepEqual(await f.provider.getSimilarByGroup(args),[]);
 f.model.rows[2].keywords=[];
 for(const id of ['10764','10767','10763']){
  f.model.rows[2].genres=[{id,name:'Non-drama'}];
  assert.deepEqual(await f.provider.getSimilarByGroup(args),[]);
 }
});
test('GENRE score ties sort by STORY score then stable numeric content ID',async()=>{
 const f=fixture();f.model.neighbors=[edge(1,3,.7,'GENRE',.1),edge(1,4,.7,'GENRE',.9)];
 const r=await f.provider.getSimilarByGroup(request({group:'GENRE'}));assert.deepEqual(r.map(x=>x.contentId),['4','3']);assert.deepEqual(r[0].reasonDetail,{genreNames:['Drama']});
 f.model.neighbors[0].storyScore=.9;assert.deepEqual((await f.provider.getSimilarByGroup(request({group:'GENRE'}))).map(x=>x.contentId),['3','4']);
});
test('GENRE ties across anchors choose strongest contribution, then STORY and numeric ID',async()=>{
 const f=fixture();f.model.rows.push(row(5));f.context.activeContentIds.push('5');
 f.model.neighbors=[
  edge(1,3,.8,'GENRE',.1),edge(2,3,.8,'GENRE',.6),
  edge(1,4,.8,'GENRE',.6),edge(2,4,.8,'GENRE',.6),
  edge(2,5,.9,'GENRE',.2),
 ];
 const ranked=await f.provider.getSimilarByGroup(request({group:'GENRE'}));
 assert.deepEqual(ranked.map(r=>[r.contentId,r.anchorContentId,r.score]),[['5','2',.9],['3','2',.8],['4','1',.8]]);
 assert.deepEqual((await f.provider.getSimilarByGroup(request({group:'GENRE',excludeAnchorContentIds:['2']}))).map(r=>[r.contentId,r.anchorContentId]),[['4','1'],['3','1']]);
 f.context.anchors[1].watchStatus='WATCHING';
 const weighted=await f.provider.getSimilarByGroup(request({group:'GENRE'}));
 assert.deepEqual(weighted.map(r=>r.contentId),['4','3','5']);
 assert.equal(weighted[0].anchorContentId,'1');
});
test('all returned scores are finite 0..1; invalid model scores throw',async()=>{
 const f=fixture();f.context.anchors[0].watchStatus='WATCHING';const r=await f.provider.getSimilarByGroup(request());assert.ok(r.every(r=>Number.isFinite(r.score)&&r.score>=0&&r.score<=1));
 f.model.neighbors[0].score=1.01;await assert.rejects(f.provider.getSimilarByGroup(request()),/SCORE_INVALID/);
});
test('model not ready returns [] before any user/DB lookup',async()=>{
 let calls=0;const p=createTasteScores({loadModel:async()=>null,loadUserContext:async()=>{calls++;throw new Error();}});assert.deepEqual(await p.getSimilarByGroup(request()),[]);assert.equal(calls,0);
});
test('no user records returns []',async()=>{const f=fixture();f.context.anchors=[];assert.deepEqual(await f.provider.getSimilarByGroup(request()),[]);});
test('inactive candidates/anchors and cross-type neighbors excluded',async()=>{
 const f=fixture();f.context.activeContentIds=['1','2'];assert.deepEqual(await f.provider.getSimilarByGroup(request()),[]);
 f.context.activeContentIds=['1','2','3'];f.model.rows[2].content_type='DRAMA';assert.deepEqual(await f.provider.getSimilarByGroup(request()),[]);
});
test('missing TMDB person IDs are not invented',async()=>{
 const f=fixture();f.model.rows.forEach(r=>{r.actors=[{name:'Actual fixture actor'}];});const [r]=await f.provider.getSimilarByGroup(request());assert.deepEqual(r.reasonDetail,{personName:'Actual fixture actor'});
});
