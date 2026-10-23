-- READ-ONLY. Recorded contents (the archive tab's rule: any overall review, scene record or episode
-- record, all users) that have no internal genre in content_genre. SELECT only.
-- Run: mysql --defaults-extra-file=$HOME/.litcut-deploy.cnf login_db < this file
-- Classifying the genre-less ones (e.g. Korean dramas whose only TMDB genre is Drama 18) needs the
-- TMDB genres, which the DB does not store; see section C (uses today's backfill dry-run report).

START TRANSACTION READ ONLY;

-- A. Ratio by content type.
WITH recorded AS (
  SELECT content_id FROM overall_review WHERE deleted_at IS NULL
  UNION SELECT content_id FROM scene_record WHERE deleted_at IS NULL
  UNION SELECT content_id FROM episode_record WHERE deleted_at IS NULL
)
SELECT
  COALESCE(c.content_type, 'ALL') AS content_type,
  COUNT(*) AS recorded_contents,
  SUM(NOT EXISTS (SELECT 1 FROM content_genre cg WHERE cg.content_id = c.content_id)) AS without_genre,
  ROUND(100 * SUM(NOT EXISTS (SELECT 1 FROM content_genre cg WHERE cg.content_id = c.content_id)) / COUNT(*), 1) AS without_genre_pct
FROM recorded r
JOIN content c ON c.content_id = r.content_id AND c.deleted_at IS NULL
GROUP BY c.content_type WITH ROLLUP;

-- B. Weighted by records: how many archive rows (user x content) would show no genre chip.
WITH recorded_by_user AS (
  SELECT user_id, content_id FROM overall_review WHERE deleted_at IS NULL
  UNION SELECT user_id, content_id FROM scene_record WHERE deleted_at IS NULL
  UNION SELECT user_id, content_id FROM episode_record WHERE deleted_at IS NULL
)
SELECT
  COUNT(*) AS archive_rows,
  SUM(NOT EXISTS (SELECT 1 FROM content_genre cg WHERE cg.content_id = u.content_id)) AS rows_without_genre
FROM recorded_by_user u
JOIN content c ON c.content_id = u.content_id AND c.deleted_at IS NULL;

-- C. IDs of the recorded contents without a genre, for the classification below:
--   mysql --defaults-extra-file=$HOME/.litcut-deploy.cnf login_db -N -e "<this SELECT>" > ~/recorded_no_genre.tsv
--   node -e "
--     const fs=require('fs');const r=require('./artifacts/genre-backfill-dryrun.json');
--     const unmapped=new Map(r.unmappedGenreIds.map(x=>[String(x.contentId),x.ids]));
--     const failed=new Set(r.failed.map(x=>String(x.contentId)));
--     const seen=new Set(r.unmappedGenreIds.map(x=>String(x.contentId)));
--     const out={DRAMA_ONLY:0,DRAMA_AND_OTHER_UNMAPPED:0,OTHER_UNMAPPED:0,TMDB_FAILED:0,NO_TMDB_GENRES_OR_NEW:0};
--     for(const line of fs.readFileSync(process.env.HOME+'/recorded_no_genre.tsv','utf8').trim().split('\n').filter(Boolean)){
--       const [id,type]=line.split('\t');const ids=unmapped.get(id);
--       if(failed.has(id))out.TMDB_FAILED++;else if(!ids)out.NO_TMDB_GENRES_OR_NEW++;
--       else if(ids.length===1&&ids[0]===18)out.DRAMA_ONLY++;else if(ids.includes(18))out.DRAMA_AND_OTHER_UNMAPPED++;else out.OTHER_UNMAPPED++;}
--     console.log(out)"
--   DRAMA_ONLY = TMDB genre is only Drama(18): needs a decision in docs/GENRE_EXPANSION_PROPOSAL.md
--   (no internal genre maps 18). NO_TMDB_GENRES_OR_NEW = TMDB lists no genre, or the content came in
--   after the dry-run (the next backfill covers it).
WITH recorded AS (
  SELECT content_id FROM overall_review WHERE deleted_at IS NULL
  UNION SELECT content_id FROM scene_record WHERE deleted_at IS NULL
  UNION SELECT content_id FROM episode_record WHERE deleted_at IS NULL
)
SELECT c.content_id, c.content_type
FROM recorded r
JOIN content c ON c.content_id = r.content_id AND c.deleted_at IS NULL
WHERE NOT EXISTS (SELECT 1 FROM content_genre cg WHERE cg.content_id = c.content_id)
ORDER BY c.content_id;

ROLLBACK;
