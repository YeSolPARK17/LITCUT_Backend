-- REVIEW ONLY; do not execute without separate migration approval.
-- Prerequisite: canonical user schema + 20261004-auth.sql successfully applied.
-- Inspect SHOW CREATE TABLE and auth purpose definitions first. One-shot MySQL 8.
-- Preserve existing purpose enum positions and legacy users/passwords/FKs.
-- DDL auto-commits: use a verified backup and review partial-application recovery.
ALTER TABLE auth_phone_challenge
  MODIFY purpose enum('SIGNUP','RESET','LINK','PHONE_AUTH','PHONE_SIGNUP') NOT NULL;
ALTER TABLE auth_proof
  MODIFY purpose enum('SIGNUP','RESET','LINK','PHONE_AUTH','PHONE_SIGNUP') NOT NULL;
-- PHONE_AUTH proofs authenticate a phone; PHONE_SIGNUP proofs are short-lived
-- single-use signup grants tied to that phone. Hashes only, never raw tokens/OTP.
-- Optional user fields and nullable phone/password/email already exist in the
-- prerequisite migration. Social signup leaves phone and phone_verified_at NULL.
-- Retention: delete expired proofs/challenges separately; do not run here.
