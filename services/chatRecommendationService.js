const fs = require('node:fs/promises');
const path = require('node:path');
const { parse } = require('csv-parse/sync');
const homeRepository = require('../repositories/homeRepository');
const pool = require('../config/db');
const { fail } = require('../utils/authError');
const { createContentSchema } = require('../repositories/contentSchema');
const { genreListSql } = require('../repositories/genreListSql');
const defaultCsv = path.join(__dirname,'../recommendation/output/user_personalized_recommendations.csv');

const readAlgorithmRows = async (filename) => {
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
  detailPath:`/api/contents/${row.content_type}/${row.content_id}/detail`,source,algorithmReason:reason,
});
const createChatRecommendationService = ({repository=homeRepository,db=pool,readRows=readAlgorithmRows,env=process.env,schema=createContentSchema({db})}={}) => ({
  async recommend({userId,intent,limit}) {
    const rows = await readRows(env.CHAT_RECOMMENDATIONS_CSV || defaultCsv);
    const types = intent.contentType === 'ANY' ? ['MOVIE','DRAMA'] : [intent.contentType];
    const items=[];
    for (const contentType of types) {
      // Synthetic evaluation identities are never eligible for live users.
      const ranked=rows.filter(r=>r.user_source==='REAL_DB'&&String(r.user_id)===userId&&r.recommended_type===contentType&&/^\d+$/.test(r.recommended_tmdb_id)&&Number.isInteger(Number(r.rank))&&Number(r.rank)>0)
        .sort((a,b)=>Number(a.rank)-Number(b.rank)).slice(0,30);
      const mapped=[];
      for (const candidate of ranked) {
        const [found]=await db.query({sql:`SELECT c.content_id,c.title,c.content_type,c.poster_url,
          ${genreListSql(await schema.get())} AS genres
          FROM content c WHERE c.tmdb_id=? AND c.content_type=? AND c.deleted_at IS NULL LIMIT 1`,supportBigNumbers:true,bigNumberStrings:true},[candidate.recommended_tmdb_id,contentType]);
        if (found[0]) mapped.push(toItem(found[0],'TFIDF_PROFILE',String(candidate.recommendation_reason || '').slice(0,300)));
      }
      if (mapped.length) items.push(...mapped);
      else {
        let stored;
        try {stored=await repository.getRecommendedContents({userId,contentType,limit:30});}
        catch(error){if(!['ER_NO_SUCH_TABLE','ER_BAD_FIELD_ERROR'].includes(error.code))throw error;stored=[];}
        const source=stored.length?'STORED_RECOMMENDATION':'POPULAR_FALLBACK';
        const candidates=stored.length?stored:await repository.getPopularContents({contentType,limit:30});
        items.push(...candidates.map(r=>toItem(r,source)));
      }
    }
    const seen=new Set();
    return items.filter(item=>{
      if(seen.has(item.contentId))return false;seen.add(item.contentId);
      const text=`${item.title} ${item.genres}`.toLocaleLowerCase();
      return (!intent.genres.length||intent.genres.some(g=>String(item.genres).toLocaleLowerCase().includes(g.toLocaleLowerCase()))) &&
        (!intent.keywords.length||intent.keywords.some(k=>text.includes(k.toLocaleLowerCase())));
    }).slice(0,limit);
  },
});
module.exports = {createChatRecommendationService,readAlgorithmRows};
