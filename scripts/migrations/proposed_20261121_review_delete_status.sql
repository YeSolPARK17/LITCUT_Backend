-- 2026-11-21: records tab, overall review deleted BEFORE the fix (a8eabd0) was deployed.
-- REVIEW ONLY. Never executed by the application. MySQL 8 / InnoDB, database login_db.
-- No schema change.
--
-- Since a8eabd0, deleting the last overall review clears a completion that came from an overall
-- review (completed_at within 5 seconds after the creation of one of that user's overall reviews of
-- that content), so the content is IN_PROGRESS again. A completion marked earlier by swipe
-- (PUT .../archive-status) is older than every review and stays. Reviews deleted before the deploy
-- left completed_at behind; this file clears exactly those rows (expected: 1).
--
-- Only completed_at is written (last_recorded_at is kept). watch_status is never touched.
-- Prints counts only.

-- 1. Read-only, BEFORE: rows the rule would clear, by content type, and the completions that stay.
--    Expected now: revert_target 1 in total.
SELECT c.content_type,
       SUM(t.review_caused)     AS revert_target,
       SUM(1 - t.review_caused) AS manual_keep
FROM (
  SELECT ucs.content_id,
         EXISTS (SELECT 1 FROM overall_review r
                  WHERE r.user_id = ucs.user_id AND r.content_id = ucs.content_id
                    AND r.deleted_at IS NOT NULL
                    AND ucs.completed_at BETWEEN r.created_at AND r.created_at + INTERVAL 5 SECOND) AS review_caused
  FROM user_content_status ucs
  WHERE ucs.deleted_at IS NULL AND ucs.completed_at IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM overall_review r WHERE r.user_id = ucs.user_id AND r.content_id = ucs.content_id AND r.deleted_at IS NULL)
    AND (EXISTS (SELECT 1 FROM scene_record s WHERE s.user_id = ucs.user_id AND s.content_id = ucs.content_id AND s.deleted_at IS NULL)
      OR EXISTS (SELECT 1 FROM episode_record e WHERE e.user_id = ucs.user_id AND e.content_id = ucs.content_id AND e.deleted_at IS NULL))
) t
JOIN content c ON c.content_id = t.content_id
GROUP BY c.content_type;

-- 2. Clear them. Run the block as one piece; check the affected row count before COMMIT.
START TRANSACTION;

UPDATE user_content_status ucs
SET ucs.completed_at = NULL, ucs.last_recorded_at = ucs.last_recorded_at
WHERE ucs.deleted_at IS NULL
  AND ucs.completed_at IS NOT NULL
  -- no overall review left
  AND NOT EXISTS (SELECT 1 FROM overall_review r
                   WHERE r.user_id = ucs.user_id AND r.content_id = ucs.content_id AND r.deleted_at IS NULL)
  -- the completion came from an overall review (same 5-second rule as the server)
  AND EXISTS (SELECT 1 FROM overall_review r
               WHERE r.user_id = ucs.user_id AND r.content_id = ucs.content_id AND r.deleted_at IS NOT NULL
                 AND ucs.completed_at BETWEEN r.created_at AND r.created_at + INTERVAL 5 SECOND)
  -- still in the records tab (scene or episode records left)
  AND (EXISTS (SELECT 1 FROM scene_record s WHERE s.user_id = ucs.user_id AND s.content_id = ucs.content_id AND s.deleted_at IS NULL)
    OR EXISTS (SELECT 1 FROM episode_record e WHERE e.user_id = ucs.user_id AND e.content_id = ucs.content_id AND e.deleted_at IS NULL));

-- Must be 1 (the revert_target of step 1). Anything else: ROLLBACK; and stop.
SELECT ROW_COUNT() AS cleared;

-- COMMIT;     -- when cleared = revert_target
-- ROLLBACK;   -- otherwise

-- 3. Read-only, AFTER the COMMIT: the same count must be 0; manual_keep must not change.
SELECT c.content_type,
       SUM(t.review_caused)     AS revert_target,
       SUM(1 - t.review_caused) AS manual_keep
FROM (
  SELECT ucs.content_id,
         EXISTS (SELECT 1 FROM overall_review r
                  WHERE r.user_id = ucs.user_id AND r.content_id = ucs.content_id
                    AND r.deleted_at IS NOT NULL
                    AND ucs.completed_at BETWEEN r.created_at AND r.created_at + INTERVAL 5 SECOND) AS review_caused
  FROM user_content_status ucs
  WHERE ucs.deleted_at IS NULL AND ucs.completed_at IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM overall_review r WHERE r.user_id = ucs.user_id AND r.content_id = ucs.content_id AND r.deleted_at IS NULL)
    AND (EXISTS (SELECT 1 FROM scene_record s WHERE s.user_id = ucs.user_id AND s.content_id = ucs.content_id AND s.deleted_at IS NULL)
      OR EXISTS (SELECT 1 FROM episode_record e WHERE e.user_id = ucs.user_id AND e.content_id = ucs.content_id AND e.deleted_at IS NULL))
) t
JOIN content c ON c.content_id = t.content_id
GROUP BY c.content_type;
