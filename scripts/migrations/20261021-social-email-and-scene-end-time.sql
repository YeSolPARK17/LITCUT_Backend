-- 2026-10-21: Kakao email via the social signup grant, scene record end time.
-- REVIEW ONLY. Never executed by the application. MySQL 8 / InnoDB, database login_db.
-- Run manually BEFORE deploying the backend that contains this change: the code inserts
-- auth_social_grant.email (every new social login) and reads/writes scene_record.scene_end_time
-- (every scene record API). Without these columns those APIs fail.
--
-- Effect on existing data: both new columns are NULL-able with DEFAULT NULL. Existing rows get NULL;
-- no row is updated or deleted, nothing is backfilled. No index (unique or otherwise) is added.
--
-- ONE-SHOT, like scripts/migrations/20261004-auth.sql: if a column already exists, its ALTER fails
-- with error 1060 (Duplicate column name) and changes nothing (MySQL 8 DDL is atomic per statement).
-- Check step 0 first and skip any ALTER whose column is already present. Do not use --force or
-- IF NOT EXISTS to hide schema drift. DDL auto-commits; there is no transaction around this file.

-- 0. Read-only checks.
-- 0-1. Each must return 0 rows. If one returns a row, skip that ALTER below.
SHOW COLUMNS FROM auth_social_grant LIKE 'email';
SHOW COLUMNS FROM scene_record LIKE 'scene_end_time';
-- 0-2. user.email must already be NULL-able (scripts/migrations/20261004-auth.sql). Expect Null = YES.
SHOW COLUMNS FROM `user` LIKE 'email';
-- 0-3. Email uniqueness among active members (informational; this file adds no index).
--      The backend checks ownership itself (email = ? AND deleted_at IS NULL) and skips a taken address.
--      Duplicates listed here are not created by this change; review them separately if any.
SELECT email, COUNT(*) AS cnt, GROUP_CONCAT(user_id ORDER BY user_id) AS user_ids
FROM `user`
WHERE deleted_at IS NULL AND email IS NOT NULL AND email <> ''
GROUP BY email
HAVING COUNT(*) > 1;
-- 0-4. Existing email unique key (from schema.sql: active_email + uk_user_active_email). Informational only;
--      the backend no longer depends on active_email.
SELECT INDEX_NAME, NON_UNIQUE, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS cols
FROM information_schema.STATISTICS
WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user' AND COLUMN_NAME IN ('email', 'active_email')
GROUP BY INDEX_NAME, NON_UNIQUE;

-- 1. Verified Kakao email carried from POST /api/auth/social/kakao to /social/signup.
ALTER TABLE auth_social_grant
  ADD COLUMN email varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL DEFAULT NULL AFTER provider_user_id;

-- 2. Scene end time in seconds (sceneEndTime). NULL = no end time.
ALTER TABLE scene_record
  ADD COLUMN scene_end_time int NULL DEFAULT NULL AFTER scene_time;

-- 3. Verify: each returns one row, Null = YES, Default = NULL.
SHOW COLUMNS FROM auth_social_grant LIKE 'email';
SHOW COLUMNS FROM scene_record LIKE 'scene_end_time';
SELECT COUNT(*) AS rows_with_end_time FROM scene_record WHERE scene_end_time IS NOT NULL; -- expect 0 right after

-- Rollback. Revert the backend deploy FIRST (the new code needs these columns), then:
--   ALTER TABLE scene_record DROP COLUMN scene_end_time;      -- loses any end times saved since
--   ALTER TABLE auth_social_grant DROP COLUMN email;          -- loses emails of pending signups only
-- user.email values already stored at signup/login are kept (the column predates this change).
