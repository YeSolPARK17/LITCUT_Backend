-- 2026-10-26: scene record manual order (drag-to-reorder in the Android scene list).
-- REVIEW ONLY. Never executed by the application. MySQL 8 / InnoDB, database login_db.
-- Run manually BEFORE deploying the backend that contains this change: the scene list
-- (GET /api/contents/{contentId}/scene-records), content records (GET /api/contents/{contentId}/records)
-- and single record (GET /api/scene-records/{id}) read scene_record.display_order, and
-- PATCH /api/scene-records/{id} writes it. Without the column those APIs fail.
--
-- Effect on existing data: one NULL-able INT column with DEFAULT NULL. Existing rows get NULL
-- (no manual order: listed newest first, as before). No row is updated or deleted, nothing is
-- backfilled. updated_at is not touched by the ALTER. No index: the lists already filter by
-- (user_id, content_id) via idx_scene_record_user_content and sort a few rows per content.
--
-- ONE-SHOT, like scripts/migrations/20261021-social-email-and-scene-end-time.sql: if the column
-- already exists, the ALTER fails with error 1060 (Duplicate column name) and changes nothing.
-- Check step 0 first. Do not use --force or IF NOT EXISTS to hide schema drift.
-- DDL auto-commits; there is no transaction around this file.

-- 0. Read-only checks.
-- 0-1. Must return 0 rows. If it returns a row, skip step 1.
SHOW COLUMNS FROM scene_record LIKE 'display_order';
-- 0-2. updated_at must be ON UPDATE CURRENT_TIMESTAMP (Extra: DEFAULT_GENERATED on update CURRENT_TIMESTAMP).
--      The code assigns updated_at = updated_at for order-only updates; this only confirms the setup.
SHOW COLUMNS FROM scene_record LIKE 'updated_at';

-- 1. Add the column.
ALTER TABLE scene_record
  ADD COLUMN display_order INT NULL DEFAULT NULL AFTER one_line_review;

-- 2. Verify. Expect Type int, Null YES, Default NULL; the count equals the row count (all NULL).
SHOW COLUMNS FROM scene_record LIKE 'display_order';
SELECT COUNT(*) AS rows_total, SUM(display_order IS NULL) AS rows_without_order FROM scene_record;

-- Rollback (only if needed, before any app has saved an order; drops saved orders):
-- ALTER TABLE scene_record DROP COLUMN display_order;
