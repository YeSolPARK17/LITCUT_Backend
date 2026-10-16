-- PROPOSAL ONLY. Run once after all schema/seed validation, with sign-up
-- paused and preflight counts reviewed. This snapshots active, non-deleted
-- accounts present at the cutoff. Keep the transaction open for row-count
-- verification; COMMIT manually only on an exact count match.
-- No upsert/ignore: a repeat must fail on the profile PK and be investigated.
START TRANSACTION;
INSERT INTO `user_onboarding_profile` (`user_id`, `onboarding_status`)
SELECT `user_id`, 'LEGACY_SKIPPED'
FROM `user`
WHERE `status` = 'ACTIVE' AND `deleted_at` IS NULL;
