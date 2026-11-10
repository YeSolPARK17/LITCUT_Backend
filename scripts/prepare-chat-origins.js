// Offline DB read + existing app TMDB client. No OpenAI calls or DB writes.
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {validateOrigins}=require('../services/chatOrigins');
async function prepareOrigins(contents,getDetails){
  const output=[];
  for(const c of contents){
    const value=await getDetails({contentId:c.tmdbId,contentType:c.contentType});
    const detail=value?.content;
    if(!['TMDB','TMDB_CACHE'].includes(value?.source)||String(detail?.contentId)!==c.tmdbId||detail.contentType!==c.contentType)throw Error('TMDB_ORIGIN_MISMATCH');
    output.push({...c,originalLanguage:detail.originalLanguage||null,
      countryCodes:(detail.productionCountries||[]).map(c=>c.iso_3166_1)});
  }
  const artifact={version:'chat-origins-v1',generatedAt:new Date().toISOString(),contents:output};
  validateOrigins(artifact);return artifact;
}
async function main(){
  require('../config/env').loadEnv();
  if(!process.argv.includes('--confirm-tmdb')||!process.env.CHAT_TMDB_ORIGINS_PATH)throw Error('ORIGIN_BATCH_CONFIG');
  const db=require('../config/db');
  const {getContentDetailsFromTmdb}=require('../services/tmdbClient');
  let temporary;
  try{
    const [rows]=await db.query({sql:`SELECT CAST(tmdb_id AS CHAR) AS tmdbId,content_type AS contentType
      FROM content WHERE deleted_at IS NULL ORDER BY content_id LIMIT 100001`,timeout:30000});
    if(!rows.length||rows.length>100000)throw Error('ORIGIN_BATCH_SIZE');
    const result=await prepareOrigins(rows,getContentDetailsFromTmdb);
    const serialized=JSON.stringify(result);
    if(Buffer.byteLength(serialized)>16*1024*1024)throw Error('ORIGIN_BATCH_SIZE');
    const destination=path.resolve(process.env.CHAT_TMDB_ORIGINS_PATH);
    if(!destination.endsWith('.json'))throw Error('ORIGIN_BATCH_JSON_REQUIRED');
    await fs.mkdir(path.dirname(destination),{recursive:true});
    temporary=`${destination}.${randomUUID()}.tmp`;
    await fs.writeFile(temporary,serialized,{mode:0o600,flag:'wx'});
    await fs.rename(temporary,destination);
    console.log(`Prepared TMDB origins: ${rows.length} works. Restart server to load.`);
  }finally{if(temporary)await fs.rm(temporary,{force:true});await db.end();}
}
if(require.main===module)main().catch(()=>{console.error('TMDB origin preparation failed; previous file retained. Check configuration and TMDB availability.');process.exitCode=1;});
module.exports={prepareOrigins};
