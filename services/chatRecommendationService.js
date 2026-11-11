const fs = require('node:fs/promises');
const path = require('node:path');
const { parse } = require('csv-parse/sync');
const homeRepository = require('../repositories/homeRepository');
const pool = require('../config/db');
const { fail } = require('../utils/authError');
const { matchesGenres, displayGenre, isWeakGenre } = require('./chatGenres');
const { ottAliases, ottKeyOf, ottLogoUrl } = require('./chatOtt');
const { createContentSchema } = require('../repositories/contentSchema');
const { genreListSql, genreNameColumn } = require('../repositories/genreListSql');
const onboardingAdapter = require('./homeOnboardingAdapter');
const { createChatOriginPolicy, createChatOrigins } = require('./chatOrigins');
const defaultCsv = path.join(__dirname,'../recommendation/output/user_personalized_recommendations.csv');

const readAlgorithmRows = async filename => {
  try {
    if ((await fs.stat(filename)).size > 5*1024*1024) fail(503,'RECOMMENDATIONS_FILE_TOO_LARGE');
    return parse(await fs.readFile(filename,'utf8'),{columns:true,bom:true,skip_empty_lines:true,max_record_size:16384});
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    fail(503,'RECOMMENDATIONS_UNAVAILABLE');
  }
};
const toItem = (row,source,reason=null) => ({
  contentId:String(row.content_id),title:String(row.title).slice(0,300),contentType:row.content_type,
  genres:row.genres || row.genre || '',posterUrl:row.poster_url || null,
  overview: typeof row.overview === 'string' ? row.overview.slice(0,700) : '',
  detailPath:`/api/contents/${row.content_type}/${row.content_id}/detail`,source,algorithmReason:reason,
});
const queryOptions = sql => ({sql,supportBigNumbers:true,bigNumberStrings:true,timeout:10000});
// Cards the team flagged as unfamiliar: no overview, or no Korean in the title.
const HANGUL = /[가-힣]/u;
const isPresentable = item => item.overview.trim() !== '' && HANGUL.test(item.title);
// TMDB vote count that marks a work as known (when content.vote_count exists).
const MIN_VOTES = 20;
const POPULAR_POOL = 200;
const voteTier = currentSchema => currentSchema.hasColumn('content','vote_count') ? `(COALESCE(c.vote_count,0)>=${MIN_VOTES}) DESC,` : '';
// Chat's own stored/popular queries: they read overview (needed by isPresentable) and rank the
// popular fallback by TMDB votes/popularity instead of in-app watch counts (home keeps its own).
const createChatCandidateRepository = ({db,schema}) => ({
  async getRecommendedContents({userId,contentType,limit}) {
    const currentSchema=await schema.get();
    const [rows]=await db.query(queryOptions(`SELECT c.content_id,c.title,c.content_type,c.poster_url,c.overview,
      ${genreListSql(currentSchema)} AS genres FROM recommendation r JOIN content c ON c.content_id=r.content_id
      WHERE r.user_id=? AND c.content_type=? AND r.deleted_at IS NULL AND c.deleted_at IS NULL
      ORDER BY COALESCE(r.updated_at,r.created_at) DESC,r.recommendation_id DESC LIMIT ?`),[userId,contentType,limit]);
    return rows;
  },
  async getPopularContents({contentType,limit}) {
    const currentSchema=await schema.get();
    const [rows]=await db.query(queryOptions(`SELECT c.content_id,c.title,c.content_type,c.poster_url,c.overview,
      ${genreListSql(currentSchema)} AS genres FROM content c
      WHERE c.deleted_at IS NULL AND c.content_type=? AND c.overview IS NOT NULL AND c.overview<>''
      ORDER BY ${voteTier(currentSchema)}c.popularity DESC,c.vote_average DESC,c.content_id DESC LIMIT ?`),[contentType,limit]);
    return rows;
  },
});
// 19-rated works by age (만 나이 on today's Seoul date). The birth date stays here: it is never logged,
// returned or sent to OpenAI. No/invalid birth date counts as under 19.
const seoulToday = now => new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(now));
function fullAge(birthDate, today) {
  if (typeof birthDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(birthDate) || birthDate > today) return null;
  const age = Number(today.slice(0,4)) - Number(birthDate.slice(0,4));
  return today.slice(5) < birthDate.slice(5) ? age - 1 : age;
}
const ageRuleFor = (age, adultRequested) => (age === null || age < 19 ? 'EXCLUDE_19' : adultRequested ? 'NONE' : 'DEMOTE_19');
const createChatRecommendationService = ({repository,db=pool,clock=Date.now,birthDateFor,readRows=readAlgorithmRows,
  env=process.env,schema=createContentSchema({db}),excludedIds,genreCandidates,ottFor,overviewsFor,
  onboarding=onboardingAdapter,genreRepository=homeRepository,
  originPolicy=createChatOriginPolicy({origins:createChatOrigins({env})})}={}) => {
  repository ||= createChatCandidateRepository({db,schema});
  birthDateFor ||= async userId => {
    const [rows]=await db.query(queryOptions("SELECT DATE_FORMAT(birth_date,'%Y-%m-%d') AS birth_date FROM `user` WHERE user_id=? LIMIT 1"),[userId]);
    return rows[0]?.birth_date ?? null;
  };
  excludedIds ||= async userId => {
    const [rows]=await db.query(queryOptions(`SELECT CAST(content_id AS CHAR) AS content_id FROM user_content_status WHERE user_id=? AND deleted_at IS NULL
      UNION SELECT CAST(content_id AS CHAR) FROM overall_review WHERE user_id=? AND deleted_at IS NULL
      UNION SELECT CAST(content_id AS CHAR) FROM scene_record WHERE user_id=? AND deleted_at IS NULL
      UNION SELECT CAST(content_id AS CHAR) FROM episode_record WHERE user_id=? AND deleted_at IS NULL`),[userId,userId,userId,userId]);
    return rows.map(r=>String(r.content_id));
  };
  // Works with more requested strong genres first (Drama only breaks ties), then popularity.
  // ottNames (normalized, see services/chatOtt.js) keeps works linked to that OTT only.
  genreCandidates ||= async (contentType, genres, limit, {ottNames=[]}={}) => {
    if (!genres.length && !ottNames.length) return [];
    const names=[...new Set(genres.flatMap(g=>[displayGenre(g),g]))];
    const strong=names.filter(n=>!isWeakGenre(n));
    const currentSchema=await schema.get();
    const column=`g.${genreNameColumn(currentSchema)}`;
    const marks=list=>list.map(()=>'?').join(',');
    const genreJoin=names.length?`JOIN content_genre cg ON cg.content_id=c.content_id JOIN genre g ON g.genre_id=cg.genre_id`:'';
    const genreWhere=names.length?`AND ${column} IN (${marks(names)})`:'';
    const ottWhere=ottNames.length?`AND EXISTS (SELECT 1 FROM content_ott co JOIN ott_provider op ON op.ott_id=co.ott_id
      WHERE co.content_id=c.content_id AND LOWER(REPLACE(op.ott_name,' ','')) IN (${marks(ottNames)}))`:'';
    const order=names.length?`${strong.length?`SUM(${column} IN (${marks(strong)})) DESC,`:''}COUNT(DISTINCT g.genre_id) DESC,`:'';
    const [rows]=await db.query(queryOptions(`SELECT c.content_id,c.title,c.content_type,c.poster_url,c.overview,
      ${genreListSql(currentSchema)} AS genres FROM content c ${genreJoin}
      WHERE c.deleted_at IS NULL AND c.content_type=? ${genreWhere} ${ottWhere}
      GROUP BY c.content_id ORDER BY ${order}${voteTier(currentSchema)}c.popularity DESC,c.content_id DESC LIMIT ?`),
    [contentType,...names,...ottNames,...(names.length?strong:[]),limit]);
    return rows;
  };
  ottFor ||= async ids => {
    if (!ids.length) return new Map();
    const [rows]=await db.query(queryOptions(`SELECT CAST(co.content_id AS CHAR) AS content_id,
      op.ott_name AS name,op.ott_icon_url AS logoUrl,co.watch_url AS watchUrl
      FROM content_ott co JOIN ott_provider op ON op.ott_id=co.ott_id
      WHERE co.content_id IN (${ids.map(()=>'?').join(',')}) ORDER BY op.ott_name`),ids);
    const result=new Map();for(const r of rows){const key=String(r.content_id);if(!result.has(key))result.set(key,[]);
      result.get(key).push({name:r.name,logoUrl:r.logoUrl || ottLogoUrl(r.name),watchUrl:r.watchUrl || null});}
    return result;
  };
  overviewsFor ||= async ids => {
    if(!ids.length)return new Map();
    const [rows]=await db.query(queryOptions(`SELECT CAST(content_id AS CHAR) AS content_id,overview FROM content
      WHERE deleted_at IS NULL AND content_id IN (${ids.map(()=>'?').join(',')})`),ids);
    return new Map(rows.map(r=>[String(r.content_id),typeof r.overview==='string'?r.overview.slice(0,700):'']));
  };
  return {async recommend({userId,intent,limit}) {
    const [rows,excluded,preferences,animationIds,birthDate]=await Promise.all([readRows(env.CHAT_RECOMMENDATIONS_CSV || defaultCsv),excludedIds(userId),
      onboarding.getOnboardingPreferences(userId),genreRepository.getAnimationGenreIds(),birthDateFor(userId)]);
    const ageRule=ageRuleFor(fullAge(birthDate,seoulToday(clock())),intent.adultRequested===true);
    const allowAnimation=preferences.genreIds.some(id=>animationIds.map(String).includes(String(id)));
    const excludedSet=new Set(excluded.map(String));
    const types=intent.contentType==='ANY'?['MOVIE','DRAMA']:[intent.contentType];
    // A work must match a requested strong genre when there is one; Drama alone matches only a Drama-only request.
    const strongGenres=intent.genres.filter(g=>!isWeakGenre(g));
    // dramaMatches (RAINY/ALONE situation genres): Drama alone also counts, so quiet human dramas qualify.
    const matchGenres=strongGenres.length&&!intent.dramaMatches?strongGenres:intent.genres;
    const avoid=intent.excludeGenres||[];
    const ott=intent.ott&&intent.ott!=='NONE'?intent.ott:null;
    const ottNames=ott?ottAliases(ott):[];
    const items=[];const seen=new Set();
    const add=(candidates,source,reason=null)=>{
      for(const row of candidates){const item=toItem(row,source,reason||row.algorithmReason||null);
        if(seen.has(item.contentId)||excludedSet.has(item.contentId)||!isPresentable(item))continue;
        const titleMatch=!intent.keywords.length||intent.keywords.some(k=>item.title.toLocaleLowerCase().includes(k.toLocaleLowerCase()));
        if(!titleMatch||!matchesGenres(item.genres,matchGenres,item.contentType)||
          (avoid.length&&matchesGenres(item.genres,avoid,item.contentType))||
          (!allowAnimation&&matchesGenres(item.genres,['Animation'])))continue;
        seen.add(item.contentId);items.push(item);
      }
    };
    for(const contentType of types){
      const countType=()=>items.filter(i=>i.contentType===contentType).length;
      const ranked=rows.filter(r=>r.user_source==='REAL_DB'&&String(r.user_id)===userId&&r.recommended_type===contentType&&/^\d+$/.test(r.recommended_tmdb_id)&&Number.isInteger(Number(r.rank))&&Number(r.rank)>0)
        .sort((a,b)=>Number(a.rank)-Number(b.rank)).slice(0,30);
      for(const candidate of ranked){
        const [found]=await db.query(queryOptions(`SELECT c.content_id,c.title,c.content_type,c.poster_url,c.overview,
          ${genreListSql(await schema.get())} AS genres FROM content c
          WHERE c.tmdb_id=? AND c.content_type=? AND c.deleted_at IS NULL LIMIT 1`),[candidate.recommended_tmdb_id,contentType]);
        if(found[0]) add(found,'TFIDF_PROFILE',String(candidate.recommendation_reason||'').slice(0,300));
      }
      if(ott && countType()<limit) add(await genreCandidates(contentType,intent.genres,100,{ottNames}),'GENRE_MATCH');
      if(intent.genres.length && countType()<limit) add(await genreCandidates(contentType,intent.genres,100),'GENRE_MATCH');
      if(countType()>=limit)continue;
      let stored;
      try{stored=await repository.getRecommendedContents({userId,contentType,limit:30});}
      catch(error){if(!['ER_NO_SUCH_TABLE','ER_BAD_FIELD_ERROR'].includes(error.code))throw error;stored=[];}
      add(stored,'STORED_RECOMMENDATION');
      // A wide pool: TMDB-popular top rows are mostly foreign, so Korean-first (origin policy) needs room to pick from.
      if(countType()<limit) add(await repository.getPopularContents({contentType,limit:POPULAR_POOL}),'POPULAR_FALLBACK');
    }
    // Order: works whose title/overview mentions any theme, then the rest (two tiers only: how many themes
    // match does not matter, so common words like 친구/여행 cannot push Korean works out). Inside each tier:
    // Korean works (origin policy) -> candidate source -> works linked to a known domestic OTT (OTT never
    // filters unless asked for). One-letter themes ('개') would match 개봉/소개 in any overview, so they do not count.
    const themes=(intent.themes||[]).map(t=>t.trim().toLocaleLowerCase()).filter(t=>t.length>=2);
    const matchesTheme=i=>(themes.some(t=>`${i.title} ${i.overview}`.toLocaleLowerCase().includes(t))?1:0);
    const links=await ottFor(items.map(i=>i.contentId));
    const providers=i=>links.get(i.contentId)||[];
    const onKnownOtt=i=>providers(i).some(p=>ottKeyOf(p.name));
    const sourceOrder=new Map();for(const i of items)if(!sourceOrder.has(i.source))sourceOrder.set(i.source,sourceOrder.size);
    items.sort((a,b)=>matchesTheme(b)-matchesTheme(a)||sourceOrder.get(a.source)-sourceOrder.get(b.source)||Number(onKnownOtt(b))-Number(onKnownOtt(a)));
    const tierOf=themes.length?matchesTheme:undefined;
    let candidates=items;
    if(ott){
      // Requested OTT: keep its works; none -> works on any OTT first, then the rest (the reply says so).
      const wanted=items.filter(i=>providers(i).some(p=>ottKeyOf(p.name)===ott));
      candidates=wanted.length?wanted:[...items.filter(i=>providers(i).length),...items.filter(i=>!providers(i).length)];
    }
    const selected=await originPolicy.order(candidates,{interestedContentIds:preferences.interestedContentIds||[],contentType:intent.contentType,limit,tierOf,ageRule});
    const ids=selected.map(i=>i.contentId);
    const overviews=await overviewsFor(ids);
    return selected.map(item=>({...item,overview:overviews.get(item.contentId)||item.overview,
      ottProviders:links.get(item.contentId)||[]}));
  }};
};
module.exports={createChatRecommendationService,createChatCandidateRepository,readAlgorithmRows,isPresentable,fullAge,ageRuleFor};
