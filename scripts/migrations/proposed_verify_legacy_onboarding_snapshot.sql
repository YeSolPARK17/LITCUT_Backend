-- READ ONLY. Run in the same session before COMMIT; reports aggregates only.
SELECT onboarding_status, COUNT(*) AS profile_count
FROM `user_onboarding_profile`
GROUP BY onboarding_status ORDER BY onboarding_status;

SELECT COUNT(*) AS active_users_missing_legacy_profile
FROM `user` AS u
LEFT JOIN `user_onboarding_profile` AS p ON p.user_id = u.user_id
WHERE u.status = 'ACTIVE' AND u.deleted_at IS NULL AND p.user_id IS NULL;

SELECT COUNT(*) AS nonlegacy_profiles_for_existing_active_users
FROM `user` AS u
JOIN `user_onboarding_profile` AS p ON p.user_id = u.user_id
WHERE u.status = 'ACTIVE' AND u.deleted_at IS NULL
  AND p.onboarding_status <> 'LEGACY_SKIPPED';
