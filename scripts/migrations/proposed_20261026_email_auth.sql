-- 2026-10-26: email sign-in (POST /api/auth/email/*). PROPOSED, REVIEW ONLY. Never executed by the
-- application. MySQL 8 / InnoDB, database login_db. Run by hand BEFORE deploying the backend with
-- email sign-in (docs/DEPLOY_AUTH_EXPANSION.md):
--   * /api/auth/email/* need auth_email_challenge, auth_email_proof and user.email_verified_at.
--   * Google/Naver login works without this file (EMAIL is then never listed in
--     existingLoginMethods), so Kakao/Google/Naver keep working if this is applied later.
--
-- Effect on existing data: one NULL-able column added (existing rows NULL), two new empty tables.
-- No row is updated or deleted; existing emails are NOT marked verified.
-- ONE-SHOT like the earlier auth migrations: check step 0 first and skip any statement whose
-- object already exists. Do not use --force or IF NOT EXISTS to hide schema drift.
-- DDL auto-commits; there is no transaction around this file. Take a backup first
-- (scripts/ops/backup_all.sh).

-- 0. Read-only checks.
-- 0-1. Each must return 0 rows; if one returns a row, skip that step below.
SHOW COLUMNS FROM `user` LIKE 'email_verified_at';
SHOW TABLES LIKE 'auth_email_challenge';
SHOW TABLES LIKE 'auth_email_proof';
-- 0-2. Prerequisites: user.email and user.password NULL-able (20261004-auth.sql). Expect Null = YES.
SHOW COLUMNS FROM `user` LIKE 'email';
SHOW COLUMNS FROM `user` LIKE 'password';
-- 0-3. Active members sharing an email (informational). The backend refuses a new email signup on an
--      address an active member uses, but existing duplicates are not resolved by this file.
SELECT LOWER(email) AS email, COUNT(*) AS cnt, GROUP_CONCAT(user_id ORDER BY user_id) AS user_ids
FROM `user`
WHERE deleted_at IS NULL AND email IS NOT NULL AND email <> ''
GROUP BY LOWER(email)
HAVING COUNT(*) > 1;
-- 0-4. Is there a unique key on the active email (schema.sql: active_email + uk_user_active_email)?
--      Informational: without it two concurrent signups with the same verified email could both
--      succeed (rare: each needs its own mailed code). See the optional step 4.
SELECT INDEX_NAME, NON_UNIQUE, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS cols
FROM information_schema.STATISTICS
WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user' AND COLUMN_NAME IN ('email', 'active_email')
GROUP BY INDEX_NAME, NON_UNIQUE;

-- 1. When the email was proven (email signup sets it; NULL for everyone else).
ALTER TABLE `user`
  ADD COLUMN email_verified_at datetime(3) NULL DEFAULT NULL AFTER email;

-- 2. Mailed 6-digit codes (HMAC hash only), one row per address and purpose.
CREATE TABLE auth_email_challenge (
  email varchar(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  purpose enum('SIGNUP','RESET') NOT NULL,
  code_hash char(64) CHARACTER SET ascii NOT NULL,
  expires_at datetime(3) NOT NULL,
  sent_at datetime(3) NOT NULL,
  attempts int unsigned NOT NULL DEFAULT 0,
  used boolean NOT NULL DEFAULT false,
  PRIMARY KEY (email, purpose)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Single-use proof after a correct code (SHA-256 of the token only).
CREATE TABLE auth_email_proof (
  token_hash char(64) CHARACTER SET ascii PRIMARY KEY,
  email varchar(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  purpose enum('SIGNUP','RESET') NOT NULL,
  expires_at datetime(3) NOT NULL,
  consumed boolean NOT NULL DEFAULT false,
  KEY idx_auth_email_proof_expiry (expires_at),
  KEY idx_auth_email_proof_email (email, purpose)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. OPTIONAL, only if 0-4 shows no unique key on active_email AND 0-3 returned 0 rows.
--    Same definition as scripts/schema.sql. Withdrawn members (deleted_at set) do not block reuse.
-- ALTER TABLE `user`
--   ADD COLUMN active_email varchar(255) COLLATE utf8mb4_unicode_ci
--     GENERATED ALWAYS AS ((CASE WHEN (`deleted_at` IS NULL) THEN `email` ELSE NULL END)) STORED,
--   ADD UNIQUE KEY uk_user_active_email (active_email);

-- 5. Verify.
SHOW COLUMNS FROM `user` LIKE 'email_verified_at';            -- one row, Null = YES
SHOW CREATE TABLE auth_email_challenge;
SHOW CREATE TABLE auth_email_proof;
SELECT COUNT(*) AS verified_now FROM `user` WHERE email_verified_at IS NOT NULL;  -- expect 0 right after

-- Retention (separate, not here): delete auth_email_proof rows past expires_at and
-- auth_email_challenge rows whose expires_at is older than a day.

-- Rollback. Revert the backend deploy FIRST (the email routes need these objects), then:
--   DROP TABLE auth_email_proof;
--   DROP TABLE auth_email_challenge;
--   ALTER TABLE `user` DROP COLUMN email_verified_at;   -- email accounts then can no longer log in
