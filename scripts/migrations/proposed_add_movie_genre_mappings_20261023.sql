-- PROPOSAL. Run by hand on the target DB after a backup; not run by any tool in this repository.
-- Adds three MOVIE source mappings to tmdb_genre_mapping:
--   TMDB 12 Adventure -> 액션 (genre_id 1), TMDB 80 Crime -> 스릴러 (6), TMDB 9648 Mystery -> 스릴러 (6).
-- DRAMA already maps 80/9648 to 스릴러; this makes movies match. These are recommendation groupings,
-- not an exact taxonomy (docs/ONBOARDING_REFERENCE_DATA_SEED_AND_BACKFILL.md).
--
-- Safe to rerun: NOT EXISTS skips rows that are already there. The genre row must match both the
-- name and the expected id, so a different catalogue inserts nothing instead of a wrong mapping.
--
-- Order:
--   1. Read-only checks: proposed_verify_movie_genre_mappings_20261023.sql (sections A and B).
--   2. Affected contents, before this insert: run the backfill in dry-run mode on the target and count
--      movies whose unmapped TMDB genres include 12, 80 or 9648 (section C of the verify file).
--   3. Run this file in a transaction and check the result (0..3 inserted, then the verify query).
--   4. Fill content_genre for existing contents with the same backfill, --apply (section D).
--      New contents are linked by the same mapping when that backfill runs again.

START TRANSACTION;

INSERT INTO `tmdb_genre_mapping` (`content_type`, `tmdb_genre_id`, `genre_id`, `source_name`)
SELECT s.content_type, s.tmdb_genre_id, g.genre_id, s.source_name
FROM (
  SELECT 'MOVIE' AS content_type, 12 AS tmdb_genre_id, 'Adventure' AS source_name, '액션' AS canonical_name, 1 AS expected_genre_id
  UNION ALL SELECT 'MOVIE', 80, 'Crime', '스릴러', 6
  UNION ALL SELECT 'MOVIE', 9648, 'Mystery', '스릴러', 6
) AS s
JOIN `genre` AS g ON g.genre_name = s.canonical_name AND g.genre_id = s.expected_genre_id
WHERE NOT EXISTS (
  SELECT 1 FROM `tmdb_genre_mapping` AS m
  WHERE m.content_type = s.content_type AND m.tmdb_genre_id = s.tmdb_genre_id AND m.genre_id = g.genre_id
);

-- Expect exactly these three rows (whether inserted now or already present). Fewer rows: stop,
-- ROLLBACK and check the genre catalogue (section A of the verify file).
SELECT content_type, tmdb_genre_id, genre_id, source_name
FROM `tmdb_genre_mapping`
WHERE content_type = 'MOVIE' AND tmdb_genre_id IN (12, 80, 9648)
ORDER BY tmdb_genre_id, genre_id;

-- COMMIT;  -- run by hand after checking the SELECT above
