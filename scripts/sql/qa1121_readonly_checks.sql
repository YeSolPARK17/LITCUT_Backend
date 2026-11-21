-- QA 2026-11-21: read-only checks. SELECT only, nothing is changed. MySQL 8 / InnoDB, database login_db.
-- Run on the server, e.g.: mysql -h "$DB_HOST" -u "$DB_USER" -p "$DB_NAME" < scripts/sql/qa1121_readonly_checks.sql

-- 1. Records tab: contents still COMPLETED only because of completed_at, with no overall review
--    left but scene/episode records left.
--    revert_target: completed_at lies within 5 seconds after an (now deleted) overall review of the
--      same user/content was created -> completed by that review (to be returned to IN_PROGRESS).
--    manual_keep: completed without an overall review (swipe, PUT .../archive-status) -> stays.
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

-- 4-1. Chatbot OTT: share of active contents without any content_ott row.
SELECT c.content_type, COUNT(*) AS total,
       SUM(NOT EXISTS (SELECT 1 FROM content_ott co WHERE co.content_id = c.content_id)) AS no_ott,
       ROUND(100 * SUM(NOT EXISTS (SELECT 1 FROM content_ott co WHERE co.content_id = c.content_id)) / COUNT(*), 1) AS no_ott_pct
FROM content c
WHERE c.deleted_at IS NULL
GROUP BY c.content_type;

-- 4-2. Chatbot OTT: provider names (to compare with services/chatOtt.js aliases and the app's
--      OttLogos), whether the stored icon is empty, and how many contents link to each.
SELECT op.ott_name,
       (op.ott_icon_url IS NULL OR op.ott_icon_url = '') AS icon_empty,
       COUNT(co.content_id) AS links
FROM ott_provider op
LEFT JOIN content_ott co ON co.ott_id = op.ott_id
GROUP BY op.ott_id, op.ott_name, icon_empty
ORDER BY links DESC;
