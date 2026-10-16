/* SUPERSEDED ARCHIVE — intentionally non-executable.
-- SUPERSEDED COMBINED DRAFT — DO NOT EXECUTE.
-- Use proposed_create_user_onboarding_tables.sql,
-- proposed_seed_onboarding_moods.sql, and the separately gated
-- proposed_snapshot_legacy_onboarding_users.sql instead. This archived draft
-- is retained for review history; it is not an apply source.
-- PROPOSAL ONLY. Do not execute without a separately approved migration window.
-- Requires the canonical user, content, genre, and ott_provider tables.
-- This is a one-shot migration; MySQL DDL statements auto-commit individually.
-- Back up first, verify all target names are absent, and stop on any partial state.
-- The first data INSERT immediately after profile creation is the legacy cutoff.
-- Users created afterward have no profile row and are returned as REQUIRED.

CREATE TABLE `user_onboarding_profile` (
  `user_id` bigint unsigned NOT NULL,
  `preferred_content_type` enum('MOVIE','DRAMA','BOTH') COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `onboarding_status` enum('COMPLETED','LEGACY_SKIPPED') COLLATE utf8mb4_unicode_ci NOT NULL,
  `completed_at` datetime(3) DEFAULT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`user_id`),
  KEY `idx_user_onboarding_status` (`onboarding_status`),
  CONSTRAINT `fk_user_onboarding_profile_user`
    FOREIGN KEY (`user_id`) REFERENCES `user` (`user_id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_user_onboarding_profile_state` CHECK (
    (`onboarding_status` = 'COMPLETED' AND `preferred_content_type` IS NOT NULL AND `completed_at` IS NOT NULL)
    OR
    (`onboarding_status` = 'LEGACY_SKIPPED' AND `preferred_content_type` IS NULL AND `completed_at` IS NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- This statement is the exact account-cohort cutoff; schedule it with signups paused
-- or record its start time before execution. Do not rerun on partial application.
INSERT INTO `user_onboarding_profile` (`user_id`, `onboarding_status`)
SELECT `user_id`, 'LEGACY_SKIPPED' FROM `user`;

CREATE TABLE `user_preferred_genre` (
  `user_id` bigint unsigned NOT NULL,
  `genre_id` bigint unsigned NOT NULL,
  PRIMARY KEY (`user_id`, `genre_id`),
  KEY `idx_user_preferred_genre_genre_id` (`genre_id`),
  CONSTRAINT `fk_user_preferred_genre_profile`
    FOREIGN KEY (`user_id`) REFERENCES `user_onboarding_profile` (`user_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_user_preferred_genre_genre`
    FOREIGN KEY (`genre_id`) REFERENCES `genre` (`genre_id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `user_interested_content` (
  `user_id` bigint unsigned NOT NULL,
  `content_id` bigint unsigned NOT NULL,
  PRIMARY KEY (`user_id`, `content_id`),
  KEY `idx_user_interested_content_content_id` (`content_id`),
  CONSTRAINT `fk_user_interested_content_profile`
    FOREIGN KEY (`user_id`) REFERENCES `user_onboarding_profile` (`user_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_user_interested_content_content`
    FOREIGN KEY (`content_id`) REFERENCES `content` (`content_id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `onboarding_mood` (
  `mood_code` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `display_name` varchar(100) COLLATE utf8mb4_unicode_ci NOT NULL,
  `sort_order` smallint unsigned NOT NULL,
  `is_active` boolean NOT NULL DEFAULT TRUE,
  PRIMARY KEY (`mood_code`),
  UNIQUE KEY `uk_onboarding_mood_sort_order` (`sort_order`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `user_preferred_mood` (
  `user_id` bigint unsigned NOT NULL,
  `mood_code` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  PRIMARY KEY (`user_id`, `mood_code`),
  KEY `idx_user_preferred_mood_code` (`mood_code`),
  CONSTRAINT `fk_user_preferred_mood_profile`
    FOREIGN KEY (`user_id`) REFERENCES `user_onboarding_profile` (`user_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_user_preferred_mood_mood`
    FOREIGN KEY (`mood_code`) REFERENCES `onboarding_mood` (`mood_code`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `user_preferred_ott` (
  `user_id` bigint unsigned NOT NULL,
  `ott_id` bigint unsigned NOT NULL,
  PRIMARY KEY (`user_id`, `ott_id`),
  KEY `idx_user_preferred_ott_ott_id` (`ott_id`),
  CONSTRAINT `fk_user_preferred_ott_profile`
    FOREIGN KEY (`user_id`) REFERENCES `user_onboarding_profile` (`user_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_user_preferred_ott_provider`
    FOREIGN KEY (`ott_id`) REFERENCES `ott_provider` (`ott_id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO `onboarding_mood` (`mood_code`, `display_name`, `sort_order`) VALUES
  ('IMMERSIVE', '몰입감 있는', 1),
  ('MOVING', '감동적인', 2),
  ('CHEERFUL', '유쾌한', 3),
  ('SUSPENSEFUL', '긴장감 넘치는', 4),
  ('CALM', '잔잔한', 5),
  ('EXCITING', '설레는', 6),
  ('THOUGHT_PROVOKING', '생각할 거리가 있는', 7),
  ('WARM', '따뜻한', 8),
  ('SATISFYING', '통쾌한', 9),
  ('LINGERING', '여운이 남는', 10),
  ('SPOOKY', '오싹한', 11),
  ('UNPREDICTABLE', '예측할 수 없는', 12);
*/
