-- 2026-12-01: review text sentiment (services/reviewSentiment.js).
-- REVIEW ONLY. Never executed by the application. MySQL 8 / InnoDB, database login_db.
-- Adds ONE new table. No existing table, column, index or row is changed.
--
-- One row per record text: OVERALL = overall_review.review_text, EPISODE = episode_record.review_text,
-- SCENE = scene_record.one_line_review. The review text itself is NOT stored here, only:
--   text_hash  SHA-256 hex of the stored text (NULL as ''); readers compare it with
--              SHA2(COALESCE(text, ''), 256), so a result of an older text is ignored.
--   label      POS / NEG / MIXED / NONE (NONE also for texts of 2 characters or fewer, no API call)
--   confidence 0.000-1.000 from the model; NULL for the no-call NONE rows
--   model      model ID, or 'rule:short-text' for the no-call rows
-- No foreign keys: records are soft-deleted (deleted_at) and readers join on deleted_at IS NULL, so
-- a deleted record's row is ignored without touching this table.
--
-- Safe order: 1 (read-only) -> 2 -> 3 (read-only). The server works without this table: with the
-- flags off nothing reads or writes it; with the flags on a missing table is logged once and the
-- recommendation works as before.
-- Rollback: 4.

-- 1. Read-only, BEFORE: the table must not exist yet (expected 0) and the records that a backfill
--    would analyze (texts longer than 2 characters, not deleted).
SELECT COUNT(*) AS table_exists
FROM information_schema.tables
WHERE table_schema = DATABASE() AND table_name = 'review_text_sentiment';

SELECT 'OVERALL' AS record_type, COUNT(*) AS records, SUM(CHAR_LENGTH(TRIM(review_text)) > 2) AS with_text
FROM overall_review WHERE deleted_at IS NULL
UNION ALL
SELECT 'EPISODE', COUNT(*), SUM(CHAR_LENGTH(TRIM(COALESCE(review_text, ''))) > 2)
FROM episode_record WHERE deleted_at IS NULL
UNION ALL
SELECT 'SCENE', COUNT(*), SUM(CHAR_LENGTH(TRIM(COALESCE(one_line_review, ''))) > 2)
FROM scene_record WHERE deleted_at IS NULL;

-- 2. Create.
CREATE TABLE IF NOT EXISTS review_text_sentiment (
  review_text_sentiment_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  record_type ENUM('OVERALL', 'EPISODE', 'SCENE') NOT NULL,
  record_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  text_hash CHAR(64) NOT NULL,
  label ENUM('POS', 'NEG', 'MIXED', 'NONE') NOT NULL,
  confidence DECIMAL(4, 3) NULL,
  model VARCHAR(100) NOT NULL,
  analyzed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (review_text_sentiment_id),
  UNIQUE KEY uq_review_text_sentiment_record (record_type, record_id),
  KEY idx_review_text_sentiment_user (user_id, record_type)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- 3. Read-only, AFTER: expected table_exists 1, rows 0 (filled by the server and the backfill).
SELECT COUNT(*) AS table_exists
FROM information_schema.tables
WHERE table_schema = DATABASE() AND table_name = 'review_text_sentiment';
SELECT COUNT(*) AS sentiment_rows FROM review_text_sentiment;

-- 4. Rollback (only when needed; turn both flags off first):
-- DROP TABLE IF EXISTS review_text_sentiment;
