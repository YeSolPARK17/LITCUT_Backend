-- OPTIONAL existing-schema delta; NOT for a database built from current schema.sql.
-- Review SHOW CREATE TABLE recommendation first. Apply only if updated_at is absent.
-- Run only on an approved restored target after backup/rehearsal; never auto-run.
-- NULL preserves COALESCE(updated_at, created_at) ordering for historical rows.
ALTER TABLE `recommendation`
  ADD COLUMN `updated_at` datetime DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP AFTER `created_at`;
