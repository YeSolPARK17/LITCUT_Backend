const fs = require('node:fs/promises');
const db = require('../config/db');
const { isKorean, interleaveByType } = require('./chatRanking');
const { fail } = require('../utils/authError');
const keyOf = c => `${c.contentType}:${c.tmdbId}`;
const createChatOriginRepository = (pool=db) => ({async getContentRefsByIds(ids){
  const output=[];
  for(let offset=0;offset<ids.length;offset+=200){
    const batch=ids.slice(offset,offset+200);
    const [rows]=await pool.query({sql:`SELECT CAST(content_id AS CHAR) AS content_id,
      CAST(tmdb_id AS CHAR) AS tmdb_id,content_type FROM content
      WHERE deleted_at IS NULL AND content_id IN (${batch.map(()=>'?').join(',')})`,
      timeout:10000,supportBigNumbers:true,bigNumberStrings:true},batch);
    output.push(...rows);
  }
  return output;
}});
// chat-origins-v1: language and countries. v2 adds ageRating (services/ageRating.js code: ALL, 12, 15, 19,
// or null when unknown). A v1 file still loads; its works have ageRating null (unknown, never treated as 19).
const AGE_RATINGS=['ALL','12','15','19'];
function validateOrigins(value) {
  if(!['chat-origins-v1','chat-origins-v2'].includes(value?.version)||!Number.isFinite(Date.parse(value.generatedAt))||!Array.isArray(value.contents)||value.contents.length>100000) fail(503,'CHAT_ORIGINS_INVALID');
  const result=new Map();
  for(const c of value.contents){
    if(!['MOVIE','DRAMA'].includes(c.contentType)||typeof c.tmdbId!=='string'||! /^[1-9]\d*$/.test(c.tmdbId)
      || !(c.originalLanguage===null||/^[a-z]{2}$/.test(c.originalLanguage))
      || !(c.ageRating===undefined||c.ageRating===null||AGE_RATINGS.includes(c.ageRating))
      || !Array.isArray(c.countryCodes)||c.countryCodes.some(code=>! /^[A-Z]{2}$/.test(code))||result.has(keyOf(c)))fail(503,'CHAT_ORIGINS_INVALID');
    result.set(keyOf(c),{originalLanguage:c.originalLanguage,countryCodes:c.countryCodes,ageRating:c.ageRating??null});
  }
  return result;
}
function createChatOrigins({env=process.env,readFile=async filename=>{
  if((await fs.stat(filename)).size>16*1024*1024)fail(503,'CHAT_ORIGINS_INVALID');
  return fs.readFile(filename,'utf8');
}}={}) {
  let pending;
  return {async get(){
    if(!env.CHAT_TMDB_ORIGINS_PATH)return new Map();
    pending ||= readFile(env.CHAT_TMDB_ORIGINS_PATH).then(text=>validateOrigins(JSON.parse(text))).catch(()=>{
      pending=null;fail(503,'CHAT_ORIGINS_INVALID');
    });
    return pending;
  }};
}
// order(items, options):
//   tierOf (optional): higher tiers come first as a whole (plot-theme matches); Korean-first applies inside each tier.
//   ageRule: 'EXCLUDE_19' drops works rated 19, 'DEMOTE_19' puts them after everything else, 'NONE' keeps them.
//   Ratings come from the origins file; works with no rating are kept as they are.
function createChatOriginPolicy({repository=createChatOriginRepository(),origins=createChatOrigins()}={}) {
  return {async order(items,{interestedContentIds=[],contentType,limit=10,tierOf,ageRule='NONE'}={}){
    if(!items.length)return items;
    const mix=(list,n)=>contentType==='ANY'?interleaveByType(list,n):list.slice(0,n);
    const metadata=await origins.get();
    let byId=new Map();
    if(metadata.size){
      const refs=await repository.getContentRefsByIds(
        [...new Set([...items.map(c=>c.contentId),...interestedContentIds.map(String)])]);
      byId=new Map(refs.map(r=>[String(r.content_id),metadata.get(`${r.content_type}:${r.tmdb_id}`)]));
    }
    // Only an explicitly selected foreign onboarding work disables the default preference.
    const selectedForeign=interestedContentIds.some(id=>{
      const origin=byId.get(String(id));
      return origin && (origin.originalLanguage ? origin.originalLanguage!=='ko' : origin.countryCodes.length&&!origin.countryCodes.includes('KR'));
    });
    const koreanFirst=metadata.size>0&&!selectedForeign;
    const orderOne=(list,n)=>koreanFirst
      ?[...mix(list.filter(c=>isKorean(byId.get(c.contentId)||{})),n),...mix(list.filter(c=>!isKorean(byId.get(c.contentId)||{})),n)].slice(0,n)
      :mix(list,n);
    const adult=c=>byId.get(c.contentId)?.ageRating==='19';
    const list=ageRule==='EXCLUDE_19'?items.filter(c=>!adult(c)):items;
    const tier=c=>(ageRule==='DEMOTE_19'&&adult(c)?-1:(tierOf?tierOf(c):0));
    const tiers=new Map();
    for(const item of list){const key=tier(item);if(!tiers.has(key))tiers.set(key,[]);tiers.get(key).push(item);}
    const output=[];
    for(const key of [...tiers.keys()].sort((a,b)=>b-a)){
      if(output.length>=limit)break;
      output.push(...orderOne(tiers.get(key),limit-output.length));
    }
    return output;
  }};
}
module.exports={createChatOrigins,createChatOriginPolicy,createChatOriginRepository,validateOrigins};
