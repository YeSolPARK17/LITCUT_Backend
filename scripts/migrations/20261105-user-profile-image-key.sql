-- 2026-11-05: S3 key of an uploaded profile image.
-- Never executed by the application. MySQL 8 / InnoDB.
-- Run manually BEFORE deploying the backend that contains this change: PATCH /api/auth/me with
-- profileImageUrl, DELETE /api/auth/me (withdrawal) and POST/DELETE /api/auth/me/profile-image write
-- user.profile_image_key. Without the column those APIs fail, withdrawal included.
--
-- Column:
--   user.profile_image_key  VARCHAR(255) NULL. Set only by the upload API, never from a request
--     value. Old images are deleted from S3 by this key, never by parsing profile_image_url.
--     NULL: no uploaded image (no image, a Kakao/Naver image, or an older external URL).
--
-- Effect on existing data: the column is added with DEFAULT NULL. No row is updated or deleted.
-- Requires user.profile_image_source (20261028-social-profile-image.sql).
--
-- Safe to re-run: the column is added only when information_schema does not list it. A column that
-- already exists is left as it is, so step 0 shows its type: a different type is schema drift to
-- fix by hand, not by re-running this file. DDL auto-commits; there is no transaction.

-- 0. Read-only checks.
-- 0-1. The column if it already exists (0 rows on a database without this migration).
SELECT table_name, column_name, column_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = DATABASE() AND table_name = 'user' AND column_name = 'profile_image_key';
-- 0-2. Prerequisites: expect 2 (user.profile_image_url, user.profile_image_source).
SELECT COUNT(*) AS prerequisites
FROM information_schema.columns
WHERE table_schema = DATABASE() AND table_name = 'user'
  AND column_name IN ('profile_image_url', 'profile_image_source');

-- 1. user.profile_image_key, only when missing.
SET @ddl = IF(
  (SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema = DATABASE() AND table_name = 'user' AND column_name = 'profile_image_key') = 0,
  'ALTER TABLE `user` ADD COLUMN `profile_image_key` VARCHAR(255) NULL DEFAULT NULL AFTER `profile_image_source`',
  'SELECT ''user.profile_image_key already exists, skipped'' AS note');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. Verify. Expect 1 row:
--   user  profile_image_key  varchar(255)  YES  NULL
SELECT table_name, column_name, column_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = DATABASE() AND table_name = 'user' AND column_name = 'profile_image_key';
-- Right after the first run with_key is 0; existing images keep their URL and source.
SELECT COUNT(*) AS users, SUM(profile_image_url IS NOT NULL) AS with_image, SUM(profile_image_key IS NOT NULL) AS with_key
FROM `user`;

-- ROLLBACK (not run). Roll the backend back to a version without this change FIRST: the new code
-- writes this column. Dropping it loses which S3 object belongs to which user, so those objects can
-- no longer be deleted by the application; the image URLs stay in user.profile_image_url.
-- ALTER TABLE `user` DROP COLUMN `profile_image_key`;
