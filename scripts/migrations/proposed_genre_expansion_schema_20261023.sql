-- PROPOSAL (genre expansion, step 1 of 2: schema). Run by hand after a backup. DDL auto-commits;
-- no COMMIT needed. Order and checks: docs/DEPLOY_GENRE_EXPANSION.md. Plan: docs/GENRE_EXPANSION_PLAN.md.
-- Every new column is NULL-able or has a default, so writers that list only the old columns
-- (the app, recommendation/writers on feat/tfidf-pipeline) keep working.

-- Preflight (read-only): expect 0 for all four.
SELECT
  (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'genre' AND column_name = 'is_onboarding_visible') AS genre_visible_column,
  (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'content_genre' AND column_name = 'sort_order') AS content_genre_sort_order,
  (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tmdb_genre_mapping' AND column_name = 'skip_if_tmdb_genre_ids') AS mapping_skip_column,
  (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'tmdb_keyword_genre_mapping') AS keyword_mapping_table;

-- 1. Onboarding visibility. Added with DEFAULT 1 so the existing nine genres are visible at once
--    (no window with an empty onboarding list), then the default becomes 0 for new genres.
ALTER TABLE `genre`
  ADD COLUMN `is_onboarding_visible` tinyint(1) NOT NULL DEFAULT 1;
ALTER TABLE `genre`
  ALTER COLUMN `is_onboarding_visible` SET DEFAULT 0;

-- 2. TMDB genre order per link (0 = first genre in the TMDB detail). NULL = unknown (sorted last).
ALTER TABLE `content_genre`
  ADD COLUMN `sort_order` smallint unsigned DEFAULT NULL;

-- 3. Conditional source mapping: the row is not used when the title has any of these TMDB genres
--    (comma-separated IDs). Used for MOVIE 12 Adventure -> 액션 (skip with Family 10751 / Animation 16).
ALTER TABLE `tmdb_genre_mapping`
  ADD COLUMN `skip_if_tmdb_genre_ids` varchar(64) DEFAULT NULL;

-- 4. TMDB keyword -> internal genre (TV has no Romance genre; Korean historical dramas are partly
--    found only by keywords).
CREATE TABLE `tmdb_keyword_genre_mapping` (
  `content_type` enum('MOVIE','DRAMA') COLLATE utf8mb4_unicode_ci NOT NULL,
  `tmdb_keyword_id` int unsigned NOT NULL,
  `genre_id` bigint unsigned NOT NULL,
  `source_name` varchar(100) COLLATE utf8mb4_unicode_ci NOT NULL,
  PRIMARY KEY (`content_type`, `tmdb_keyword_id`, `genre_id`),
  KEY `idx_tmdb_keyword_genre_mapping_genre_id` (`genre_id`),
  CONSTRAINT `fk_tmdb_keyword_genre_mapping_genre`
    FOREIGN KEY (`genre_id`) REFERENCES `genre` (`genre_id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- After: expect 1, 1, 1, 1 and the nine existing genres visible.
SELECT
  (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'genre' AND column_name = 'is_onboarding_visible') AS genre_visible_column,
  (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'content_genre' AND column_name = 'sort_order') AS content_genre_sort_order,
  (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tmdb_genre_mapping' AND column_name = 'skip_if_tmdb_genre_ids') AS mapping_skip_column,
  (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'tmdb_keyword_genre_mapping') AS keyword_mapping_table;
SELECT genre_id, genre_name, is_onboarding_visible FROM `genre` ORDER BY genre_id;
