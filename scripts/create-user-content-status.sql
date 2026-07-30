CREATE TABLE IF NOT EXISTS user_content_status (
  user_content_status_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  content_id BIGINT UNSIGNED NOT NULL,
  watch_status ENUM(
    'WANT_TO_WATCH',
    'WATCHING',
    'WATCHED',
    'DROPPED',
    'NOT_INTERESTED'
  ) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (user_content_status_id),
  UNIQUE KEY uq_user_content_status_user_content (user_id, content_id),
  KEY idx_user_content_status_content (content_id),
  CONSTRAINT fk_user_content_status_content
    FOREIGN KEY (content_id) REFERENCES content (content_id)
    ON DELETE CASCADE
);
tj