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
function validateOrigins(value) {
  if(value?.version!=='chat-origins-v1'||!Number.isFinite(Date.parse(value.generatedAt))||!Array.isArray(value.contents)||value.contents.length>100000) fail(503,'CHAT_ORIGINS_INVALID');
  const result=new Map();
  for(const c of value.contents){
    if(!['MOVIE','DRAMA'].includes(c.contentType)||typeof c.tmdbId!=='string'||! /^[1-9]\d*$/.test(c.tmdbId)
      || !(c.originalLanguage===null||/^[a-z]{2}$/.test(c.originalLanguage))
      || !Array.isArray(c.countryCodes)||c.countryCodes.some(code=>! /^[A-Z]{2}$/.test(code))||result.has(keyOf(c)))fail(503,'CHAT_ORIGINS_INVALID');
    result.set(keyOf(c),{originalLanguage:c.originalLanguage,countryCodes:c.countryCodes});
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
function createChatOriginPolicy({repository=createChatOriginRepository(),origins=createChatOrigins()}={}) {
  // tierOf (optional): higher tiers come first as a whole (e.g. plot-theme matches); Korean-first applies inside each tier.
  const orderTiers=async function(items,options={}){
    const {tierOf,limit=10}=options;
    if(!tierOf||!items.length)return orderOne(items,options);
    const tiers=new Map();
    for(const item of items){const tier=tierOf(item);if(!tiers.has(tier))tiers.set(tier,[]);tiers.get(tier).push(item);}
    const output=[];
    for(const tier of [...tiers.keys()].sort((a,b)=>b-a)){
      if(output.length>=limit)break;
      output.push(...await orderOne(tiers.get(tier),{...options,limit:limit-output.length}));
    }
    return output;
  };
  const orderOne=async function(items,{interestedContentIds=[],contentType,limit=10}={}){
    if(!items.length)return items;
    const mix=list=>contentType==='ANY'?interleaveByType(list,limit):list.slice(0,limit);
    const metadata=await origins.get();
    if(!metadata.size)return mix(items);
    const refs=await repository.getContentRefsByIds(
      [...new Set([...items.map(c=>c.contentId),...interestedContentIds.map(String)])]);
    const byId=new Map(refs.map(r=>[String(r.content_id),metadata.get(`${r.content_type}:${r.tmdb_id}`)]));
    // Only an explicitly selected foreign onboarding work disables the default preference.
    const selectedForeign=interestedContentIds.some(id=>{
      const origin=byId.get(String(id));
      return origin && (origin.originalLanguage ? origin.originalLanguage!=='ko' : origin.countryCodes.length&&!origin.countryCodes.includes('KR'));
    });
    if(selectedForeign)return mix(items);
    return [...mix(items.filter(c=>isKorean(byId.get(c.contentId)||{}))),
      ...mix(items.filter(c=>!isKorean(byId.get(c.contentId)||{})))].slice(0,limit);
  };
  return {order:orderTiers};
}
module.exports={createChatOrigins,createChatOriginPolicy,createChatOriginRepository,validateOrigins};
