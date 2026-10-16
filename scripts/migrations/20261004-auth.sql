-- REVIEW ONLY. Never executed by the application. MySQL 8 / InnoDB.
-- Canonical schema uses lowercase `user`; on case-sensitive installations confirm
-- actual table names first. Back up locally and audit duplicate nicknames before DDL.
-- Preflight: SELECT nickname, COUNT(*) FROM `user` GROUP BY nickname HAVING COUNT(*) > 1;
-- Resolve collisions manually before adding the unique index. DDL auto-commits.
-- Run scripts/preflight/check-auth-migration.sql first. This is ONE-SHOT, not
-- idempotent: existing target columns/indexes/tables or partial application must
-- stop the rollout. Do not use --force or IF NOT EXISTS to hide schema drift.
-- MODIFY assumes the exact base column definitions in scripts/schema.sql;
-- compare SHOW CREATE TABLE before running (length, collation, defaults/comments).
-- MySQL 8 atomic DDL covers each statement, NOT this entire file. Rollback requires
-- a verified local backup/restore plan; no destructive down migration is supplied.
ALTER TABLE `user`
  MODIFY email varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL DEFAULT NULL,
  MODIFY password varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL DEFAULT NULL,
  ADD name varchar(100) NULL,
  ADD phone varchar(11) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD phone_verified_at datetime(3) NULL,
  ADD birth_date date NULL,
  ADD gender enum('MALE','FEMALE','OTHER','UNSPECIFIED') NULL,
  ADD UNIQUE KEY uk_user_phone (phone),
  ADD UNIQUE KEY uk_user_nickname (nickname);
-- Existing IDs, email generated column, passwords and demo records are preserved.
-- Existing passwords are NOT assumed to be safe hashes. No automatic conversion.

CREATE TABLE auth_phone_challenge (
  phone varchar(11) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  purpose enum('SIGNUP','RESET','LINK') NOT NULL,
  code_hash char(64) CHARACTER SET ascii NOT NULL,
  expires_at datetime(3) NOT NULL,
  sent_at datetime(3) NOT NULL,
  attempts int unsigned NOT NULL DEFAULT 0,
  used boolean NOT NULL DEFAULT false,
  PRIMARY KEY (phone, purpose)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE auth_proof (
  token_hash char(64) CHARACTER SET ascii PRIMARY KEY,
  phone varchar(11) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  purpose enum('SIGNUP','RESET','LINK') NOT NULL,
  expires_at datetime(3) NOT NULL,
  consumed boolean NOT NULL DEFAULT false,
  KEY idx_auth_proof_expiry (expires_at), KEY idx_auth_proof_phone (phone,purpose)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE user_social_account (
  social_account_id bigint unsigned AUTO_INCREMENT PRIMARY KEY,
  user_id bigint unsigned NOT NULL,
  provider enum('KAKAO','NAVER','GOOGLE') NOT NULL,
  provider_user_id varchar(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_social_identity (provider,provider_user_id),
  UNIQUE KEY uk_social_user_provider (user_id,provider),
  FOREIGN KEY (user_id) REFERENCES `user`(user_id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE auth_social_grant (
  token_hash char(64) CHARACTER SET ascii PRIMARY KEY,
  provider enum('KAKAO','NAVER','GOOGLE') NOT NULL,
  provider_user_id varchar(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  expires_at datetime(3) NOT NULL,
  consumed boolean NOT NULL DEFAULT false,
  KEY idx_social_grant_expiry (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE auth_session (
  session_id char(36) CHARACTER SET ascii PRIMARY KEY,
  user_id bigint unsigned NOT NULL,
  expires_at datetime(3) NOT NULL,
  revoked boolean NOT NULL DEFAULT false,
  created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_session_user (user_id), KEY idx_session_expiry (expires_at),
  FOREIGN KEY (user_id) REFERENCES `user`(user_id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE auth_refresh_token (
  token_hash char(64) CHARACTER SET ascii PRIMARY KEY,
  session_id char(36) CHARACTER SET ascii NOT NULL,
  expires_at datetime(3) NOT NULL,
  used boolean NOT NULL DEFAULT false,
  KEY idx_refresh_expiry (expires_at),
  FOREIGN KEY (session_id) REFERENCES auth_session(session_id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE auth_rate_limit (
  bucket_hash char(64) CHARACTER SET ascii PRIMARY KEY,
  hits int unsigned NOT NULL DEFAULT 1,
  expires_at datetime(3) NOT NULL,
  KEY idx_rate_expiry (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
-- Schedule retention separately: keep refresh-token replay records until their
-- session expires; delete refresh children before expired session parents.
