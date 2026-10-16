-- Adds overall-review-specific emotions, separate from episode_record_emotion.
-- Do not execute as part of offline QA. Apply only through the approved DB migration process.
CREATE TABLE `overall_review_emotion` (
  `overall_review_id` bigint unsigned NOT NULL,
  `emotion_id` bigint unsigned NOT NULL,
  PRIMARY KEY (`overall_review_id`, `emotion_id`),
  KEY `idx_overall_review_emotion_emotion_id` (`emotion_id`),
  CONSTRAINT `fk_overall_review_emotion_review`
    FOREIGN KEY (`overall_review_id`) REFERENCES `overall_review` (`overall_review_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_overall_review_emotion_emotion`
    FOREIGN KEY (`emotion_id`) REFERENCES `emotion` (`emotion_id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
