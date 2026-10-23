-- READ-ONLY checks for proposed_add_movie_genre_mappings_20261023.sql. SELECT only.

START TRANSACTION READ ONLY;

-- A. Genre catalogue: 액션 must be 1 and 스릴러 6 (the insert requires both name and id).
SELECT genre_id, genre_name FROM `genre` WHERE genre_name IN ('액션', '스릴러') ORDER BY genre_id;

-- B. Current MOVIE mappings, and whether the three new source IDs are already mapped (and where).
SELECT content_type, tmdb_genre_id, genre_id, source_name
FROM `tmdb_genre_mapping`
WHERE content_type = 'MOVIE'
ORDER BY tmdb_genre_id, genre_id;

SELECT tmdb_genre_id, GROUP_CONCAT(genre_id ORDER BY genre_id) AS mapped_to
FROM `tmdb_genre_mapping`
WHERE content_type = 'MOVIE' AND tmdb_genre_id IN (12, 80, 9648)
GROUP BY tmdb_genre_id;

-- C. Size of the change. content stores no TMDB genre IDs, so the exact number of affected movies
-- comes from the backfill dry-run (TMDB detail per content, no writes), run BEFORE the insert:
--   node scripts/backfill_tmdb_content_relations.cjs --target deployment \
--     --confirm-host <DB_HOST> --confirm-server <@@hostname> --confirm-db login_db \
--     --report artifacts/genre-backfill-before.json
-- then count movies whose unmapped genres include 12/80/9648:
--   node -e "const r=require('./artifacts/genre-backfill-before.json');const ids=[12,80,9648];console.log('affected movies',r.unmappedGenreIds.filter(x=>x.contentType==='MOVIE'&&x.ids.some(i=>ids.includes(i))).length)"
-- Upper bound and current state from the DB alone:
SELECT COUNT(*) AS active_movies FROM `content` WHERE content_type = 'MOVIE' AND deleted_at IS NULL;

SELECT g.genre_name, COUNT(DISTINCT cg.content_id) AS movies_now
FROM `content_genre` AS cg
JOIN `content` AS c ON c.content_id = cg.content_id AND c.content_type = 'MOVIE' AND c.deleted_at IS NULL
JOIN `genre` AS g ON g.genre_id = cg.genre_id
WHERE g.genre_id IN (1, 6)
GROUP BY g.genre_name;

SELECT COUNT(*) AS movies_without_any_genre
FROM `content` AS c
WHERE c.content_type = 'MOVIE' AND c.deleted_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM `content_genre` AS cg WHERE cg.content_id = c.content_id);

-- D. After the insert: fill content_genre for existing contents (INSERT IGNORE, existing links kept;
-- the same run also adds missing content_ott links). Dry-run first, then --apply:
--   node scripts/backfill_tmdb_content_relations.cjs --target deployment \
--     --confirm-host <DB_HOST> --confirm-server <@@hostname> --confirm-db login_db \
--     --report artifacts/genre-backfill-after.json
--   (add --apply after reviewing proposedGenreLinks in the report)
-- Then rerun the two content_genre counts in C to see the change.

ROLLBACK;
