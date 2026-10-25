-- PROPOSAL. Run by hand on the target DB after a backup; not run by any tool in this repository.
-- Adds three MOVIE source mappings to tmdb_genre_mapping:
--   TMDB 12 Adventure -> 액션 (genre_id 1), TMDB 80 Crime -> 스릴러 (6), TMDB 9648 Mystery -> 스릴러 (6).
-- DRAMA already maps 80/9648 to 스릴러; this makes movies match. These are recommendation groupings,
-- not an exact taxonomy (docs/ONBOARDING_REFERENCE_DATA_SEED_AND_BACKFILL.md).
--
-- Safe to rerun: NOT EXISTS skips rows that are already there. The genre row must match both the
-- name and the expected id, so a different catalogue inserts nothing instead of a wrong mapping.
--
-- Run it in an interactive mysql session (`source <this file>`), check the SELECT, then type COMMIT;
-- Piping the file into mysql (`mysql < file`) ends the session and rolls the insert back.
-- Step-by-step production order: docs/DEPLOY_20261023_GENRE_VOTECOUNT.md.
--   1. Read-only checks: proposed_verify_movie_genre_mappings_20261023.sql (sections A and B).
--   2. This file, then COMMIT.
--   3. Backfill dry-run: the report's newGenreLinks / contentsWithNewGenres / newGenreLinksByGenreId
--      are the links not in content_genre yet, i.e. the affected contents.
--   4. Backfill --apply fills content_genre (section D). New contents are linked when it runs again.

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
