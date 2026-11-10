-- 2026-10-28: social (Kakao/Naver) profile images.
-- Never executed by the application. MySQL 8 / InnoDB, database login_db.
-- Run manually BEFORE deploying the backend that contains this change: signup, social login,
-- withdrawal and PATCH /api/auth/me write user.profile_image_source, and social login writes
-- auth_social_grant.profile_image_url. Without the columns those APIs fail.
--
-- Columns:
--   user.profile_image_source  ENUM('USER','KAKAO','NAVER') NULL. Who set profile_image_url.
--     USER: set or cleared with PATCH /api/auth/me (a social login never overwrites it).
--     KAKAO/NAVER: copied from that provider at signup/login (the same provider may refresh it).
--     NULL: no image, or an image of unknown origin (kept; a social login fills only an empty one).
--   auth_social_grant.profile_image_url  VARCHAR(500) NULL. Provider image carried from social
--     login to POST /api/auth/social/signup.
--
-- Effect on existing data: both columns are added with DEFAULT NULL. No row is updated or deleted.
-- Requires auth_social_grant.email (20261021-social-email-and-scene-end-time.sql).
--
-- Safe to re-run: each column is added only when information_schema does not list it. A column
-- that already exists is left as it is, so step 0 shows its type: a different type is schema drift
-- to fix by hand, not by re-running this file. DDL auto-commits; there is no transaction.

-- 0. Read-only checks.
-- 0-1. Columns that already exist (0 rows on a database without this migration).
SELECT table_name, column_name, column_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = DATABASE()
  AND ((table_name = 'user' AND column_name IN ('profile_image_url', 'profile_image_source'))
    OR (table_name = 'auth_social_grant' AND column_name IN ('email', 'profile_image_url')))
ORDER BY table_name, column_name;
-- 0-2. Prerequisites: expect 2 (user.profile_image_url, auth_social_grant.email).
SELECT COUNT(*) AS prerequisites
FROM information_schema.columns
WHERE table_schema = DATABASE()
  AND ((table_name = 'user' AND column_name = 'profile_image_url')
    OR (table_name = 'auth_social_grant' AND column_name = 'email'));

-- 1. user.profile_image_source, only when missing.
SET @ddl = IF(
  (SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema = DATABASE() AND table_name = 'user' AND column_name = 'profile_image_source') = 0,
  'ALTER TABLE `user` ADD COLUMN `profile_image_source` ENUM(''USER'',''KAKAO'',''NAVER'') NULL DEFAULT NULL AFTER `profile_image_url`',
  'SELECT ''user.profile_image_source already exists, skipped'' AS note');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. auth_social_grant.profile_image_url, only when missing.
SET @ddl = IF(
  (SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema = DATABASE() AND table_name = 'auth_social_grant' AND column_name = 'profile_image_url') = 0,
  'ALTER TABLE `auth_social_grant` ADD COLUMN `profile_image_url` VARCHAR(500) NULL DEFAULT NULL AFTER `email`',
  'SELECT ''auth_social_grant.profile_image_url already exists, skipped'' AS note');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3. Verify. Expect 2 rows:
--   auth_social_grant.profile_image_url  varchar(500)                   YES  NULL
--   user.profile_image_source            enum('USER','KAKAO','NAVER')   YES  NULL
SELECT table_name, column_name, column_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = DATABASE()
  AND ((table_name = 'user' AND column_name = 'profile_image_source')
    OR (table_name = 'auth_social_grant' AND column_name = 'profile_image_url'))
ORDER BY table_name, column_name;
-- Existing users keep their image; every source starts NULL.
SELECT COUNT(*) AS users, SUM(profile_image_url IS NOT NULL) AS with_image, SUM(profile_image_source IS NOT NULL) AS with_source
FROM `user`;

-- ROLLBACK (not run). Roll the backend back to a version without this change FIRST: the new code
-- writes these columns. Dropping them loses which images came from Kakao/Naver/the user; the
-- image URLs themselves stay in user.profile_image_url.
-- ALTER TABLE `auth_social_grant` DROP COLUMN `profile_image_url`;
-- ALTER TABLE `user` DROP COLUMN `profile_image_source`;
