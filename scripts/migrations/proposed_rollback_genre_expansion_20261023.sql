-- PROPOSAL rollback for the genre expansion. Run by hand, in an interactive session, only when needed.
-- Needs the backup tables made in docs/DEPLOY_GENRE_EXPANSION.md step 0:
--   genre_bak_ge, tmdb_genre_mapping_bak_ge, content_genre_bak_ge
-- Part A (data) is one transaction with a manual COMMIT. Part B (schema) is optional and auto-commits.

-- ===== A. Data back to the backup =====
START TRANSACTION;

-- A1. content_genre exactly as backed up: drop links added by the backfill (new genres, keyword
--     links, links from the new mappings) and put back links removed by the Adventure cleanup.
DELETE cg FROM `content_genre` AS cg
LEFT JOIN `content_genre_bak_ge` AS b ON b.content_id = cg.content_id AND b.genre_id = cg.genre_id
WHERE b.content_id IS NULL;

INSERT IGNORE INTO `content_genre` (`content_id`, `genre_id`)
SELECT b.content_id, b.genre_id FROM `content_genre_bak_ge` AS b
JOIN `content` AS c ON c.content_id = b.content_id;

-- A2. Mappings: remove rows that were not in the backup, clear the Adventure condition.
DELETE m FROM `tmdb_genre_mapping` AS m
LEFT JOIN `tmdb_genre_mapping_bak_ge` AS b
  ON b.content_type = m.content_type AND b.tmdb_genre_id = m.tmdb_genre_id AND b.genre_id = m.genre_id
WHERE b.content_type IS NULL;
UPDATE `tmdb_genre_mapping` SET skip_if_tmdb_genre_ids = NULL WHERE skip_if_tmdb_genre_ids IS NOT NULL;
DELETE FROM `tmdb_keyword_genre_mapping`;

-- A3. Genres that were not in the backup (no links or mappings point to them after A1/A2).
DELETE g FROM `genre` AS g
LEFT JOIN `genre_bak_ge` AS b ON b.genre_id = g.genre_id
WHERE b.genre_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM `content_genre` cg WHERE cg.genre_id = g.genre_id)
  AND NOT EXISTS (SELECT 1 FROM `user_preferred_genre` up WHERE up.genre_id = g.genre_id);

-- Checks: counts equal to the backup.
SELECT
  (SELECT COUNT(*) FROM `content_genre`) AS content_genre_now, (SELECT COUNT(*) FROM `content_genre_bak_ge`) AS content_genre_backup,
  (SELECT COUNT(*) FROM `tmdb_genre_mapping`) AS mapping_now, (SELECT COUNT(*) FROM `tmdb_genre_mapping_bak_ge`) AS mapping_backup,
  (SELECT COUNT(*) FROM `genre`) AS genre_now, (SELECT COUNT(*) FROM `genre_bak_ge`) AS genre_backup;

-- COMMIT;  -- type it by hand after the check. Otherwise ROLLBACK;

-- ===== B. Schema (optional; the app works with or without these) =====
-- Restart the app after B: the content column list is read once per process.
-- DROP TABLE `tmdb_keyword_genre_mapping`;
-- ALTER TABLE `tmdb_genre_mapping` DROP COLUMN `skip_if_tmdb_genre_ids`;
-- ALTER TABLE `content_genre` DROP COLUMN `sort_order`;
-- ALTER TABLE `genre` DROP COLUMN `is_onboarding_visible`;
