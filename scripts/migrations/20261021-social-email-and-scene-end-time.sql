-- 2026-10-21: Kakao email via the social signup grant, scene record end time.
-- Run manually BEFORE deploying the backend that contains this change: the code inserts
-- auth_social_grant.email (every new social login) and reads/writes scene_record.scene_end_time
-- (every scene record API). Without these columns those APIs fail.
-- Both columns are nullable and have no default data to backfill. Not run by the application.

-- 0. Check first (each must return 0 rows; if a column already exists, skip that ALTER).
SHOW COLUMNS FROM auth_social_grant LIKE 'email';
SHOW COLUMNS FROM scene_record LIKE 'scene_end_time';
-- user.email must already be nullable (scripts/migrations/20261004-auth.sql). Expect Null = YES.
SHOW COLUMNS FROM `user` LIKE 'email';

-- 1. Verified Kakao email carried from POST /api/auth/social/kakao to /social/signup.
ALTER TABLE auth_social_grant
  ADD COLUMN email varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL DEFAULT NULL AFTER provider_user_id;

-- 2. Scene end time in seconds (sceneEndTime). NULL = no end time.
ALTER TABLE scene_record
  ADD COLUMN scene_end_time int DEFAULT NULL AFTER scene_time;

-- 3. Verify.
SHOW COLUMNS FROM auth_social_grant LIKE 'email';
SHOW COLUMNS FROM scene_record LIKE 'scene_end_time';

-- Rollback (only if the deploy is reverted; drops stored end times and pending signup emails):
-- ALTER TABLE scene_record DROP COLUMN scene_end_time;
-- ALTER TABLE auth_social_grant DROP COLUMN email;
