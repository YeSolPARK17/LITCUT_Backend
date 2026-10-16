/* SUPERSEDED ARCHIVE — intentionally non-executable.
-- SUPERSEDED DRAFT — DO NOT EXECUTE.
-- The canonical DDL for this worktree is
-- proposed_create_tmdb_reference_mapping_tables.sql.
-- PROPOSAL ONLY. Do not execute without a separately approved migration.
-- Internal genre_id/ott_id remain independent from TMDB IDs.
-- MySQL DDL auto-commits; inspect for partial state before any retry.

CREATE TABLE `tmdb_genre_mapping` (
  `content_type` enum('MOVIE','DRAMA') COLLATE utf8mb4_unicode_ci NOT NULL,
  `tmdb_genre_id` int unsigned NOT NULL,
  `genre_id` bigint unsigned NOT NULL,
  `source_name` varchar(100) COLLATE utf8mb4_unicode_ci NOT NULL,
  PRIMARY KEY (`content_type`, `tmdb_genre_id`, `genre_id`),
  KEY `idx_tmdb_genre_mapping_source` (`content_type`, `tmdb_genre_id`),
  KEY `idx_tmdb_genre_mapping_genre_id` (`genre_id`),
  CONSTRAINT `fk_tmdb_genre_mapping_genre`
    FOREIGN KEY (`genre_id`) REFERENCES `genre` (`genre_id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `tmdb_ott_provider_mapping` (
  `region_code` char(2) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `tmdb_provider_id` int unsigned NOT NULL,
  `ott_id` bigint unsigned NOT NULL,
  `source_name` varchar(100) COLLATE utf8mb4_unicode_ci NOT NULL,
  `display_name_ko` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `is_onboarding_enabled` boolean NOT NULL DEFAULT FALSE,
  `sort_order` smallint unsigned NOT NULL DEFAULT 0,
  PRIMARY KEY (`region_code`, `tmdb_provider_id`),
  KEY `idx_tmdb_ott_mapping_ott_id` (`ott_id`),
  KEY `idx_tmdb_ott_mapping_options` (`region_code`, `is_onboarding_enabled`, `sort_order`, `ott_id`),
  CONSTRAINT `fk_tmdb_ott_provider_mapping_provider`
    FOREIGN KEY (`ott_id`) REFERENCES `ott_provider` (`ott_id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
*/
