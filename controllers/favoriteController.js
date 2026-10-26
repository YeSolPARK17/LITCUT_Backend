const pool = require('../config/db');
const { getContentDetailsFromTmdb } = require('../services/tmdbClient');
const { getCurrentUserId } = require('../utils/currentUser');
const errorResponse = require('../utils/errorResponse');
const databaseError = require('../utils/databaseError');
const contentGenreLinker = require('../services/contentGenreLinker');
const identity = req => ({ type: req.params.contentType, id: Number(req.params.tmdbId) });
const valid = ({type,id}) => ['MOVIE','DRAMA'].includes(type) && Number.isSafeInteger(id) && id > 0;
const lookup = async (db,type,id) => (await db.execute('SELECT content_id, deleted_at FROM content WHERE content_type=? AND tmdb_id=? LIMIT 1',[type,id]))[0][0];
const getTmdbState = async (req,res) => {
  const uid=getCurrentUserId(req,res); if(uid===null)return;
  const {type,id}=identity(req);if(!valid({type,id}))return errorResponse(res,400,'INVALID_REQUEST','Invalid content identity.');
  try {
    const content=await lookup(pool,type,id);
    if(content?.deleted_at)return errorResponse(res,404,'NOT_FOUND','Content unavailable.');
    const row=content ? (await pool.execute('SELECT is_favorite FROM user_content_status WHERE user_id=? AND content_id=? AND deleted_at IS NULL',[uid,content.content_id]))[0][0] : null;
    return res.json({success:true,contentId:content?.content_id ?? null,isFavorite:Boolean(row?.is_favorite)});
  } catch(e){return databaseError(res,e,req);}
};
const putTmdbState = async (req,res) => {
  const uid=getCurrentUserId(req,res);if(uid===null)return;
  const {type,id}=identity(req);
  if(!valid({type,id}) || typeof req.body.isFavorite!=='boolean')return errorResponse(res,400,'INVALID_REQUEST','Valid identity and Boolean isFavorite required.');
  let db;
  try {
    const existing=await lookup(pool,type,id);
    if(existing?.deleted_at)return errorResponse(res,404,'NOT_FOUND','Content unavailable.');
    if(!existing && !req.body.isFavorite)return res.json({success:true,contentId:null,isFavorite:false});
    let detail;
    if(!existing){
      try { detail=(await getContentDetailsFromTmdb({contentId:id,contentType:type})).content; }
      catch {return errorResponse(res,502,'UPSTREAM_API_ERROR','Content could not be verified.');}
      if(!detail || Number(detail.contentId)!==id || detail.contentType!==type || !detail.title)return errorResponse(res,502,'UPSTREAM_API_ERROR','Invalid content response.');
    }
    db=await pool.getConnection();await db.beginTransaction();
    if(!existing)await db.execute(`INSERT INTO content (tmdb_id,title,content_type,release_year,release_date,overview,poster_url,popularity,vote_average)
      VALUES (?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE content_id=content_id`,[id,detail.title,type,detail.releaseYear||null,detail.releaseDate||null,detail.overview||null,detail.posterUrl||null,detail.popularity??null,detail.voteAverage??null]);
    const content=await lookup(db,type,id);
    if(!content || content.deleted_at){await db.rollback();return errorResponse(res,404,'NOT_FOUND','Content unavailable.');}
    await db.execute(`INSERT INTO user_content_status (user_id,content_id,watch_status,is_favorite)
      VALUES (?,?,'WANT_TO_WATCH',?) ON DUPLICATE KEY UPDATE is_favorite=VALUES(is_favorite),last_recorded_at=last_recorded_at`,[uid,content.content_id,req.body.isFavorite]);
    await db.commit();
    // A content saved here gets its genre links in the background (services/contentGenreLinker.js).
    if(!existing)contentGenreLinker.enqueue([{tmdbId:id,contentType:type,tmdbGenreIds:detail.genres}]);
    return res.json({success:true,contentId:content.content_id,isFavorite:req.body.isFavorite});
  }catch(e){if(db)await db.rollback();return databaseError(res,e,req);}
  finally{if(db)db.release();}
};
const listFavorites=async(req,res)=>{
  const uid=getCurrentUserId(req,res);if(uid===null)return;
  try {
    const [contents]=await pool.execute(`SELECT c.content_id AS contentId,c.tmdb_id AS tmdbId,c.content_type AS contentType,c.title,c.poster_url AS posterUrl
      FROM user_content_status u JOIN content c ON c.content_id=u.content_id
      WHERE u.user_id=? AND u.is_favorite=1 AND u.deleted_at IS NULL AND c.deleted_at IS NULL ORDER BY u.user_content_id DESC`,[uid]);
    return res.json({success:true,contents});
  }catch(e){return databaseError(res,e,req);}
};
module.exports={getTmdbState,putTmdbState,listFavorites};
