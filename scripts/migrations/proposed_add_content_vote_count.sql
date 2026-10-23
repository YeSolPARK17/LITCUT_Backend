-- PROPOSAL. Run by hand on the target DB after a backup; not run by any tool in this repository.
-- Adds content.vote_count (TMDB vote count) for GET /contents?sort=rating, which then leaves out
-- titles with fewer than 50 votes (controllers/contentController.js RATING_MIN_VOTE_COUNT).
--
-- Before this runs the code writes no vote_count and sort=rating behaves as today.
-- After it runs:
--   - every TMDB upsert (search, detail, home rows, explore) fills vote_count (repositories/contentUpsert.js);
--   - sort=rating needs vote_count >= 50, so rows with NULL are left out until they are filled.
--     Fill existing rows with the backfill right after this migration (it UPDATEs only vote_count in
--     content, and also adds any missing content_genre/content_ott links with INSERT IGNORE):
--       node scripts/backfill_tmdb_content_relations.cjs --target deployment \
--         --confirm-host <DB_HOST> --confirm-server <@@hostname> --confirm-db login_db --report artifacts/vote-count.json
--       (review proposedVoteCounts, then add --apply)
--   - restart the app (pm2 restart litcut-backend): the content column list is read once per process.
--
-- ALTER TABLE auto-commits. MySQL 8.0.29+ (8.4 included) adds a column with ALGORITHM=INSTANT at any position.

-- Read-only preflight: expect 0 (column absent).
SELECT COUNT(*) AS vote_count_column
FROM information_schema.columns
WHERE table_schema = DATABASE() AND table_name = 'content' AND column_name = 'vote_count';

ALTER TABLE `content`
  ADD COLUMN `vote_count` int unsigned DEFAULT NULL AFTER `vote_average`;

-- Afterwards: rows still without a count (should go to ~0 after the backfill --apply).
SELECT COUNT(*) AS without_vote_count FROM `content` WHERE deleted_at IS NULL AND vote_count IS NULL;
