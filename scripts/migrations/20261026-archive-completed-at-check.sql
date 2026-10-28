-- 2026-10-26: archive completion without an overall review (PUT /api/contents/{id}/archive-status).
-- REVIEW ONLY. Never executed by the application. MySQL 8 / InnoDB, database login_db.
-- No schema change: the code uses the existing user_content_status.completed_at column.
--
-- Why run this BEFORE deploying: from this release, a content whose completed_at is set counts as
-- COMPLETED in the records tab. Until now no code wrote completed_at, so any value there is
-- leftover data (an older backend or a manual edit). Such rows would turn those contents COMPLETED
-- at once. Step 1 shows whether any exist; step 2 (optional) clears them.

-- 0. The column must exist (Type datetime, Null YES). If it returns no row, stop: the release needs it.
SHOW COLUMNS FROM user_content_status LIKE 'completed_at';

-- 1. Read-only: active status rows that already have completed_at.
SELECT COUNT(*) AS rows_with_completed_at,
       COUNT(DISTINCT user_id) AS users
FROM user_content_status
WHERE deleted_at IS NULL AND completed_at IS NOT NULL;

-- 1-1. Their contents and whether they would change state (no overall review = would become COMPLETED).
SELECT ucs.user_id, ucs.content_id, ucs.watch_status, ucs.completed_at,
       (SELECT COUNT(*) FROM overall_review r WHERE r.user_id = ucs.user_id AND r.content_id = ucs.content_id AND r.deleted_at IS NULL) AS overall_reviews,
       (SELECT COUNT(*) FROM scene_record s WHERE s.user_id = ucs.user_id AND s.content_id = ucs.content_id AND s.deleted_at IS NULL)
     + (SELECT COUNT(*) FROM episode_record e WHERE e.user_id = ucs.user_id AND e.content_id = ucs.content_id AND e.deleted_at IS NULL) AS other_records
FROM user_content_status ucs
WHERE ucs.deleted_at IS NULL AND ucs.completed_at IS NOT NULL
ORDER BY ucs.user_id, ucs.content_id;
-- Rows with overall_reviews = 0 and other_records > 0 would move from IN_PROGRESS to COMPLETED.

-- 2. OPTIONAL, only if step 1 found leftover values and they should not count as completion.
--    Run BEFORE the deploy (after the deploy, values may be real completions). Writes only completed_at.
-- START TRANSACTION;
-- UPDATE user_content_status
--   SET completed_at = NULL, last_recorded_at = last_recorded_at
--   WHERE deleted_at IS NULL AND completed_at IS NOT NULL;
-- -- Check the affected row count equals step 1, then:
-- COMMIT;
