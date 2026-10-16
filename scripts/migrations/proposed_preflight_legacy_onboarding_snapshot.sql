-- READ ONLY. Run immediately before the approved legacy snapshot while local
-- sign-up is paused. Review counts only; do not select personal fields/IDs.
SELECT COUNT(*) AS total_users,
       SUM(status = 'ACTIVE' AND deleted_at IS NULL) AS active_snapshot_candidates,
       SUM(status <> 'ACTIVE' OR deleted_at IS NOT NULL) AS inactive_or_deleted_users,
       MAX(user_id) AS cutoff_max_user_id
FROM `user`;

SELECT COUNT(*) AS existing_onboarding_profiles FROM `user_onboarding_profile`;

SELECT COUNT(*) AS active_users_without_profile
FROM `user` AS u
LEFT JOIN `user_onboarding_profile` AS p ON p.user_id = u.user_id
WHERE u.status = 'ACTIVE' AND u.deleted_at IS NULL AND p.user_id IS NULL;
