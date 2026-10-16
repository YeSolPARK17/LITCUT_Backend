-- PROPOSAL ONLY: retention/privacy approval and verified target schema required.
-- Never executed by application startup. No IF NOT EXISTS: existing/drifted objects must stop review.
-- MySQL 8.0.16+, InnoDB, lower-case user/content and BIGINT UNSIGNED parent keys required.
CREATE TABLE user_content_view_history (
  user_id BIGINT UNSIGNED NOT NULL,
  content_id BIGINT UNSIGNED NOT NULL,
  last_viewed_at DATETIME(6) NOT NULL,
  PRIMARY KEY (user_id, content_id),
  KEY idx_ucvh_recent (user_id, last_viewed_at DESC, content_id DESC),
  KEY idx_ucvh_expiry (last_viewed_at),
  KEY idx_ucvh_content (content_id),
  CONSTRAINT fk_ucvh_user FOREIGN KEY (user_id) REFERENCES `user` (user_id) ON DELETE CASCADE,
  CONSTRAINT fk_ucvh_content FOREIGN KEY (content_id) REFERENCES content (content_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
