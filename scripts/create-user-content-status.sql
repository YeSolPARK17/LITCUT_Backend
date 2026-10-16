-- Compatibility entry point for creating a MISSING user_content_status table only.
-- Prefer schema.sql for a new database. NOT a conversion of the old table.
-- Existing tables intentionally cause an error; inspect PK/columns/FKs before migration.
-- The previous definition used user_content_status_id, lacked soft-delete/favorite fields,
-- used a different cascade policy, and contained a stray tj token. No script calls it.
-- This definition now matches the canonical base schema. Parent user/content must exist.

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
