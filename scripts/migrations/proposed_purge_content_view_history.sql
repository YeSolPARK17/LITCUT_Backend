-- PROPOSAL ONLY: destructive personal-history deletion; approval required before scheduling/execution.
-- Daily bounded batch; repeat per approved maintenance window until affected rows = 0.
-- Run only against the separately verified deployment DB, never as a startup migration.
DELETE FROM user_content_view_history
WHERE last_viewed_at <= DATE_SUB(UTC_TIMESTAMP(6), INTERVAL 30 DAY)
   OR NOT EXISTS (SELECT 1 FROM `user` u WHERE u.user_id=user_content_view_history.user_id
                  AND u.status='ACTIVE' AND u.deleted_at IS NULL)
   OR NOT EXISTS (SELECT 1 FROM content c WHERE c.content_id=user_content_view_history.content_id
                  AND c.deleted_at IS NULL)
LIMIT 1000;
