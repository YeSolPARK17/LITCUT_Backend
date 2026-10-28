-- Canonical base schema for a NEW EMPTY database only (MySQL 8.0.16+).
-- Select the intended database explicitly before running. Never use on an existing DB.
-- Foreign keys stay enabled; parent tables are created before children.
-- Then apply seeds/reference-data.sql. Do not run incremental ALTER files afterward.

CREATE TABLE `user` (
  `user_id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `email` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL,
  `password` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL,
  `nickname` varchar(100) COLLATE utf8mb4_unicode_ci NOT NULL,
  `profile_image_url` varchar(500) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `status` enum('ACTIVE','DELETED') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'ACTIVE',
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `deleted_at` datetime DEFAULT NULL,
  `active_email` varchar(255) COLLATE utf8mb4_unicode_ci GENERATED ALWAYS AS ((case when (`deleted_at` is null) then `email` else NULL end)) STORED,
  PRIMARY KEY (`user_id`),
  UNIQUE KEY `uk_user_active_email` (`active_email`),
  KEY `idx_user_status` (`status`),
  KEY `idx_user_deleted_at` (`deleted_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `content` (
  `content_id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `tmdb_id` bigint NOT NULL,
  `title` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL,
  `content_type` enum('MOVIE','DRAMA') COLLATE utf8mb4_unicode_ci NOT NULL,
  `release_year` year DEFAULT NULL,
  `release_date` date DEFAULT NULL,
  `overview` text COLLATE utf8mb4_unicode_ci,
  `poster_url` varchar(500) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `popularity` decimal(10,3) DEFAULT NULL,
  `vote_average` decimal(4,2) DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `deleted_at` datetime DEFAULT NULL,
  PRIMARY KEY (`content_id`),
  UNIQUE KEY `uk_content_tmdb_type` (`tmdb_id`,`content_type`),
  KEY `idx_content_title` (`title`),
  KEY `idx_content_type` (`content_type`),
  KEY `idx_content_release_year` (`release_year`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `genre` (
  `genre_id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `genre_name` varchar(100) COLLATE utf8mb4_unicode_ci NOT NULL,
  PRIMARY KEY (`genre_id`),
  UNIQUE KEY `genre_name` (`genre_name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `ott_provider` (
  `ott_id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `ott_name` varchar(100) COLLATE utf8mb4_unicode_ci NOT NULL,
  `ott_icon_url` varchar(500) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `ott_url` varchar(500) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  PRIMARY KEY (`ott_id`),
  UNIQUE KEY `uk_ott_provider_name` (`ott_name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `emotion` (
  `emotion_id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `emotion_name` varchar(100) COLLATE utf8mb4_unicode_ci NOT NULL,
  `chip_image_url` varchar(500) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  PRIMARY KEY (`emotion_id`),
  UNIQUE KEY `emotion_name` (`emotion_name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `content_genre` (
  `content_id` bigint unsigned NOT NULL,
  `genre_id` bigint unsigned NOT NULL,
  PRIMARY KEY (`content_id`,`genre_id`),
  KEY `idx_content_genre_genre_id` (`genre_id`),
  CONSTRAINT `fk_content_genre_content` FOREIGN KEY (`content_id`) REFERENCES `content` (`content_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_content_genre_genre` FOREIGN KEY (`genre_id`) REFERENCES `genre` (`genre_id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `content_ott` (
  `content_id` bigint unsigned NOT NULL,
  `ott_id` bigint unsigned NOT NULL,
  `watch_url` varchar(500) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  PRIMARY KEY (`content_id`,`ott_id`),
  KEY `idx_content_ott_ott_id` (`ott_id`),
  CONSTRAINT `fk_content_ott_content` FOREIGN KEY (`content_id`) REFERENCES `content` (`content_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_content_ott_provider` FOREIGN KEY (`ott_id`) REFERENCES `ott_provider` (`ott_id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `scene_record` (
  `scene_record_id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `content_id` bigint unsigned NOT NULL,
  `episode_number` int DEFAULT NULL,
  `scene_title` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL,
  `scene_time` int DEFAULT NULL,
  `scene_end_time` int DEFAULT NULL,
  `image_url` varchar(500) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `one_line_review` varchar(500) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `display_order` int DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `deleted_at` datetime DEFAULT NULL,
  PRIMARY KEY (`scene_record_id`),
  KEY `idx_scene_record_user_content` (`user_id`,`content_id`),
  KEY `idx_scene_record_content_id` (`content_id`),
  KEY `idx_scene_record_episode_number` (`episode_number`),
  KEY `idx_scene_record_deleted_at` (`deleted_at`),
  CONSTRAINT `fk_scene_record_content` FOREIGN KEY (`content_id`) REFERENCES `content` (`content_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_scene_record_user` FOREIGN KEY (`user_id`) REFERENCES `user` (`user_id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `overall_review` (
  `overall_review_id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `content_id` bigint unsigned NOT NULL,
  `review_text` text COLLATE utf8mb4_unicode_ci NOT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `deleted_at` datetime DEFAULT NULL,
  PRIMARY KEY (`overall_review_id`),
  KEY `idx_overall_review_user_content` (`user_id`,`content_id`),
  KEY `idx_overall_review_content_id` (`content_id`),
  KEY `idx_overall_review_deleted_at` (`deleted_at`),
  CONSTRAINT `fk_overall_review_content` FOREIGN KEY (`content_id`) REFERENCES `content` (`content_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_overall_review_user` FOREIGN KEY (`user_id`) REFERENCES `user` (`user_id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `episode_record` (
  `episode_record_id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `content_id` bigint unsigned NOT NULL,
  `episode_number` int NOT NULL,
  `review_text` text COLLATE utf8mb4_unicode_ci,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `deleted_at` datetime DEFAULT NULL,
  PRIMARY KEY (`episode_record_id`),
  KEY `idx_episode_record_user_content` (`user_id`,`content_id`),
  KEY `idx_episode_record_content_id` (`content_id`),
  KEY `idx_episode_record_episode_number` (`episode_number`),
  KEY `idx_episode_record_deleted_at` (`deleted_at`),
  CONSTRAINT `fk_episode_record_content` FOREIGN KEY (`content_id`) REFERENCES `content` (`content_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_episode_record_user` FOREIGN KEY (`user_id`) REFERENCES `user` (`user_id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `episode_record_emotion` (
  `episode_record_id` bigint unsigned NOT NULL,
  `emotion_id` bigint unsigned NOT NULL,
  PRIMARY KEY (`episode_record_id`,`emotion_id`),
  KEY `idx_episode_record_emotion_emotion_id` (`emotion_id`),
  CONSTRAINT `fk_episode_record_emotion_emotion` FOREIGN KEY (`emotion_id`) REFERENCES `emotion` (`emotion_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_episode_record_emotion_episode_record` FOREIGN KEY (`episode_record_id`) REFERENCES `episode_record` (`episode_record_id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `recommendation` (
  `recommendation_id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `content_id` bigint unsigned NOT NULL,
  `recommendation_type` enum('TMDB','PERSONAL','OTHERS') COLLATE utf8mb4_unicode_ci NOT NULL,
  `reason` text COLLATE utf8mb4_unicode_ci,
  `score` decimal(5,2) DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
  `deleted_at` datetime DEFAULT NULL,
  PRIMARY KEY (`recommendation_id`),
  KEY `idx_recommendation_user_id` (`user_id`),
  KEY `idx_recommendation_content_id` (`content_id`),
  KEY `idx_recommendation_type` (`recommendation_type`),
  KEY `idx_recommendation_score` (`score`),
  KEY `idx_recommendation_deleted_at` (`deleted_at`),
  CONSTRAINT `fk_recommendation_content` FOREIGN KEY (`content_id`) REFERENCES `content` (`content_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_recommendation_user` FOREIGN KEY (`user_id`) REFERENCES `user` (`user_id`) ON DELETE RESTRICT,
  CONSTRAINT `chk_recommendation_score` CHECK (((`score` is null) or ((`score` >= 0.00) and (`score` <= 100.00))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `user_content_status` (
  `user_content_id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `content_id` bigint unsigned NOT NULL,
  `watch_status` enum('WANT_TO_WATCH','WATCHING','WATCHED','DROPPED','NOT_INTERESTED') COLLATE utf8mb4_unicode_ci NOT NULL,
  `is_favorite` boolean NOT NULL DEFAULT FALSE,
  `first_recorded_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `last_recorded_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `completed_at` datetime DEFAULT NULL,
  `deleted_at` datetime DEFAULT NULL,
  `active_user_id` bigint unsigned GENERATED ALWAYS AS ((case when (`deleted_at` is null) then `user_id` else NULL end)) STORED,
  `active_content_id` bigint unsigned GENERATED ALWAYS AS ((case when (`deleted_at` is null) then `content_id` else NULL end)) STORED,
  PRIMARY KEY (`user_content_id`),
  UNIQUE KEY `uk_active_user_content` (`active_user_id`,`active_content_id`),
  KEY `fk_user_content_status_user` (`user_id`),
  KEY `idx_user_content_status_content_id` (`content_id`),
  KEY `idx_user_content_status_watch_status` (`watch_status`),
  KEY `idx_user_content_status_deleted_at` (`deleted_at`),
  CONSTRAINT `fk_user_content_status_content` FOREIGN KEY (`content_id`) REFERENCES `content` (`content_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_user_content_status_user` FOREIGN KEY (`user_id`) REFERENCES `user` (`user_id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
