const pool = require('../config/db');
const { fail } = require('../utils/authError');
const { createContentSchema } = require('./contentSchema');
const { genreListSql } = require('./genreListSql');
const queryOptions = sql => ({ sql, supportBigNumbers: true, bigNumberStrings: true, timeout: 10000 });
function createChatHybridRepository({ db = pool, schema = createContentSchema({ db }) } = {}) {
  return {
    async interactions(userId) {
      const [rows] = await db.query(queryOptions(`SELECT CAST(s.user_id AS CHAR) AS user_id,
        CAST(c.tmdb_id AS CHAR) AS tmdb_id, c.content_type, s.watch_status AS interaction_status
        FROM user_content_status s JOIN content c ON c.content_id=s.content_id
        WHERE s.user_id=? AND s.deleted_at IS NULL AND c.deleted_at IS NULL
        ORDER BY s.user_content_id LIMIT 10001`), [userId]);
      if (rows.length > 10000) fail(503, 'CHAT_HISTORY_TOO_LARGE');
      return rows;
    },
    async catalog(keys) {
      const output = [];
      if (!keys.length) return output;
      const genres = genreListSql(await schema.get());
      for (let offset = 0; offset < keys.length; offset += 100) {
        const batch = keys.slice(offset, offset + 100);
        const where = batch.map(() => '(c.content_type=? AND c.tmdb_id=?)').join(' OR ');
        const [rows] = await db.query(queryOptions(`SELECT CAST(c.content_id AS CHAR) AS contentId,
          CAST(c.tmdb_id AS CHAR) AS tmdbId, c.content_type AS contentType,
          c.title, c.overview, c.poster_url AS posterUrl, ${genres} AS genres FROM content c
          WHERE c.deleted_at IS NULL AND (${where})`), batch.flatMap(k => [k.contentType, k.tmdbId]));
        output.push(...rows);
      }
      return output;
    },
  };
}
module.exports = { createChatHybridRepository };
