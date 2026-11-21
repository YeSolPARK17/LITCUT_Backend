'use strict';
// TF-IDF provider for the record-based explore sections (services/similarByGroup.js, SIMILARITY_PROVIDER=tfidf).
// Ported from LITCUT_Backend_tfidf (feat/tfidf-pipeline); the scoring and reasons are unchanged.
// Model: recommendation/output/tfidf (scripts/build-tfidf-model.js); user records: the app DB pool.
// Positive integer ID as a decimal string (BIGINT UNSIGNED range); throws otherwise.
const id=v=>{
 const s=String(v??'');
 if(!/^[1-9]\d*$/.test(s)||BigInt(s)>18446744073709551615n||(typeof v==='number'&&!Number.isSafeInteger(v)))throw new Error('INVALID_ID');
 return s;
};
const {keywordLabel}=require('../recommendation/integration/keywordLabels');
const {isKnownNonDrama}=require('../recommendation/integration/contentEligibility');
const GROUPS=new Set(['PEOPLE','STORY','GENRE']);
const WEIGHTS={WATCHED:1,WATCHING:.75,WANT_TO_WATCH:.35};
const compareId=(a,b)=>BigInt(a)<BigInt(b)?-1:BigInt(a)>BigInt(b)?1:0;
function common(left=[],right=[]){
 return left.filter(a=>typeof a.name==='string'&&a.name.trim()&&right.some(b=>typeof b.name==='string'&&b.name.trim()
  &&(a.id&&b.id?String(a.id)===String(b.id):!a.id&&!b.id&&a.name.trim()===b.name.trim())));
}
function reason(group,a,b){
 if(group==='PEOPLE'){
  const people=common(a.actors,b.actors).sort((x,y)=>x.id&&y.id?compareId(String(x.id),String(y.id)):Number(!x.id)-Number(!y.id)||x.name.localeCompare(y.name));
  if(!people.length)return null;const p=people[0];return {...(p.id?{personId:id(p.id)}:{}),personName:p.name.trim()};
 }
 const names=group==='GENRE'?common(a.genres,b.genres):common(a.keywords,b.keywords);
 if(group==='GENRE'){
  const values=[...new Set(names.map(p=>p.name.trim()))].sort((a,b)=>Number(a==='드라마')-Number(b==='드라마')||a.localeCompare(b,'ko'));
  return values.length?{genreNames:values}:null;
 }
 const values=[...new Set(names.map(keywordLabel).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'ko'));
 return {keywords:values};
}
// group:contentType:anchorContentId -> neighbors, built once per loaded neighbor list (a production
// model has ~290k neighbors; a full scan per request took ~30 ms).
const neighborIndexes=new WeakMap();
function neighborIndex(neighbors){
 let index=neighborIndexes.get(neighbors);
 if(!index){
  index=new Map();
  for(const n of neighbors){const key=`${n?.group}:${n?.contentType}:${String(n?.anchorContentId)}`;if(!index.has(key))index.set(key,[]);index.get(key).push(n);}
  neighborIndexes.set(neighbors,index);
 }
 return index;
}
function createTasteScores({loadModel,loadUserContext}){
 return {async getSimilarByGroup({userId,contentType,group,limit=10,excludeContentIds=[],excludeAnchorContentIds=[]}){
  userId=id(userId);
  if(!['MOVIE','DRAMA'].includes(contentType)||!GROUPS.has(group)||!Number.isInteger(limit)||limit<1||limit>100||!Array.isArray(excludeContentIds)||!Array.isArray(excludeAnchorContentIds))throw new TypeError('INVALID_GROUP_REQUEST');
  const excluded=new Set(excludeContentIds.map(id)),excludedAnchors=new Set(excludeAnchorContentIds.map(id));
  const model=await loadModel();if(!model||!Array.isArray(model.rows)||!Array.isArray(model.neighbors))return [];
  const context=await loadUserContext(userId,model);if(!context?.anchors?.length)return [];
  const active=new Set((context.activeContentIds||[]).map(id));
  const rows=new Map(model.rows.filter(r=>r.content_type===contentType&&!r.deleted_at&&!isKnownNonDrama(r)).map(r=>[id(r.content_id),r]));
  const anchors=new Map(context.anchors.filter(a=>String(a.userId)===userId&&a.contentType===contentType&&WEIGHTS[a.watchStatus]&&active.has(String(a.contentId))&&!excludedAnchors.has(String(a.contentId))&&rows.has(String(a.contentId))&&typeof a.title==='string'&&a.title.trim()).map(a=>[String(a.contentId),a]));
  if(!anchors.size)return [];
  const best=new Map();
  // Only the neighbor lists of this request's anchors (same rules and tie-breaks as a full scan).
  const byAnchor=neighborIndex(model.neighbors);
  for(const neighbor of [...anchors.keys()].flatMap(anchorId=>byAnchor.get(`${group}:${contentType}:${anchorId}`)||[])){
   const anchorId=id(neighbor.anchorContentId),candidateId=id(neighbor.contentId);
   const anchor=anchors.get(anchorId),candidate=rows.get(candidateId);
   if(!anchor||!candidate||candidateId===anchorId||!active.has(candidateId)||excluded.has(candidateId))continue;
   if(!Number.isFinite(neighbor.score)||neighbor.score<=0||neighbor.score>1||!Number.isFinite(neighbor.storyScore)||neighbor.storyScore<0||neighbor.storyScore>1)throw new Error('TFIDF_NEIGHBOR_SCORE_INVALID');
   const detail=reason(group,rows.get(anchorId),candidate);if(!detail)continue;
   const score=Math.max(0,Math.min(1,neighbor.score*WEIGHTS[anchor.watchStatus]));
   const entry={contentId:candidateId,score,anchorContentId:anchorId,anchorTitle:anchor.title,reasonDetail:detail,storyScore:neighbor.storyScore};
   const previous=best.get(candidateId);
   if(!previous||entry.score>previous.score||(entry.score===previous.score&&(group==='GENRE'&&entry.storyScore!==previous.storyScore?entry.storyScore>previous.storyScore:compareId(anchorId,previous.anchorContentId)<0)))best.set(candidateId,entry);
  }
  return [...best.values()].sort((a,b)=>b.score-a.score||(group==='GENRE'?b.storyScore-a.storyScore:0)||compareId(a.contentId,b.contentId)).slice(0,limit).map(({storyScore,...result})=>result);
 }};
}
let provider;
async function getSimilarByGroup({userId,contentType,group,limit,excludeContentIds,excludeAnchorContentIds}){
 if(!provider){
  const store=require('../recommendation/integration/groupRecommendationStore');
  provider=createTasteScores({loadModel:store.loadCachedModel,loadUserContext:store.loadUserContext});
 }
 return provider.getSimilarByGroup({userId,contentType,group,limit,excludeContentIds,excludeAnchorContentIds});
}
function initializeProvider(){return require('../recommendation/integration/groupRecommendationStore').initializeProvider();}
function refreshModel(){return require('../recommendation/integration/groupRecommendationStore').refreshModel();}
function closeProvider(){return require('../recommendation/integration/groupRecommendationStore').closeProvider();}
function getProviderStatus(){return require('../recommendation/integration/groupRecommendationStore').getProviderStatus();}
module.exports={getSimilarByGroup,createTasteScores,initializeProvider,refreshModel,closeProvider,getProviderStatus};
