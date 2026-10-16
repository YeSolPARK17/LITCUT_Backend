'use strict';

const RETENTION_DAYS = 30;
const MAX_STORED = 100;
const options = sql => ({ sql, timezone: 'Z', supportBigNumbers: true, bigNumberStrings: true });
const createRecentContentRepository = pool => ({
  async list(userId, limit) {
    const [rows] = await pool.execute(options(`SELECT CAST(c.content_id AS CHAR) AS contentId,
      CAST(c.tmdb_id AS CHAR) AS tmdbId, c.content_type AS contentType, c.title,
      c.poster_url AS posterUrl, h.last_viewed_at AS lastViewedAt
      FROM user_content_view_history h
      INNER JOIN content c ON c.content_id=h.content_id AND c.deleted_at IS NULL
      INNER JOIN \`user\` u ON u.user_id=h.user_id AND u.status='ACTIVE' AND u.deleted_at IS NULL
      WHERE h.user_id=? AND h.last_viewed_at > DATE_SUB(UTC_TIMESTAMP(6), INTERVAL 30 DAY)
      ORDER BY h.last_viewed_at DESC, h.content_id DESC LIMIT ?`), [userId, limit]);
    return rows;
  },
  async record(userId, contentId) {
    const db = await pool.getConnection();
    try {
      await db.beginTransaction();
      // Serialize a user's upsert/prune and withdrawal using the same user lock.
      const [[user]] = await db.execute(options("SELECT user_id FROM `user` WHERE user_id=? AND status='ACTIVE' AND deleted_at IS NULL FOR UPDATE"), [userId]);
      if (!user) { await db.rollback(); return { status: 'INACTIVE_USER' }; }
      const [[content]] = await db.execute(options('SELECT content_id FROM content WHERE content_id=? AND deleted_at IS NULL FOR SHARE'), [contentId]);
      if (!content) { await db.rollback(); return { status: 'CONTENT_NOT_FOUND' }; }
      await db.execute(options(`INSERT INTO user_content_view_history (user_id,content_id,last_viewed_at)
        VALUES (?,?,UTC_TIMESTAMP(6)) ON DUPLICATE KEY UPDATE
        last_viewed_at=GREATEST(UTC_TIMESTAMP(6), TIMESTAMPADD(MICROSECOND,1,last_viewed_at))`), [userId, contentId]);
      await db.execute(options('DELETE FROM user_content_view_history WHERE user_id=? AND last_viewed_at <= DATE_SUB(UTC_TIMESTAMP(6), INTERVAL 30 DAY)'), [userId]);
      const [keep] = await db.execute(options('SELECT content_id FROM user_content_view_history WHERE user_id=? ORDER BY last_viewed_at DESC,content_id DESC LIMIT 100'), [userId]);
      if (!keep.length) throw new Error('Recent content postcondition failed');
      await db.execute(options(`DELETE FROM user_content_view_history WHERE user_id=? AND content_id NOT IN (${keep.map(() => '?').join(',')})`), [userId, ...keep.map(row => row.content_id)]);
      const [[row]] = await db.execute(options('SELECT CAST(content_id AS CHAR) AS contentId,last_viewed_at AS lastViewedAt FROM user_content_view_history WHERE user_id=? AND content_id=?'), [userId, contentId]);
      await db.commit();
      return { status: 'RECORDED', ...row };
    } catch (error) {
      await db.rollback();
      throw error;
    } finally { db.release(); }
  },
});

module.exports = { createRecentContentRepository, RETENTION_DAYS, MAX_STORED };
