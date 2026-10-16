-- PROPOSAL ONLY. Creates the six onboarding tables; does not seed moods or
-- snapshot users. Run only after read-only preflight confirms all six names
-- are absent and parent FK definitions match. No IF NOT EXISTS by design:
-- a duplicate/partial state must fail and be inspected, never silently reused.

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
