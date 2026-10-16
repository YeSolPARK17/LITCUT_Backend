-- READ ONLY. Run before any onboarding DDL. Review every result set manually.
-- No user identifiers, emails, tokens, or personal profile fields are selected.

SELECT VERSION() AS mysql_version, @@hostname AS server_host,
       @@port AS server_port, DATABASE() AS database_name,
       @@lower_case_table_names AS lower_case_table_names;

SELECT table_name
FROM information_schema.tables
WHERE table_schema = DATABASE()
  AND table_name IN (
    'user_onboarding_profile', 'user_preferred_genre', 'user_interested_content',
    'onboarding_mood', 'user_preferred_mood', 'user_preferred_ott',
    'tmdb_genre_mapping', 'tmdb_ott_provider_mapping'
  )
ORDER BY table_name;

SELECT COUNT(*) AS total_users,
       SUM(status = 'ACTIVE' AND deleted_at IS NULL) AS active_users,
       SUM(status <> 'ACTIVE' OR deleted_at IS NOT NULL) AS inactive_or_deleted_users
FROM `user`;

SELECT 'content' AS table_name, COUNT(*) AS row_count FROM `content`
UNION ALL SELECT 'genre', COUNT(*) FROM `genre`
UNION ALL SELECT 'ott_provider', COUNT(*) FROM `ott_provider`
UNION ALL SELECT 'content_genre', COUNT(*) FROM `content_genre`
UNION ALL SELECT 'content_ott', COUNT(*) FROM `content_ott`;

SELECT table_name, engine
FROM information_schema.tables
WHERE table_schema = DATABASE()
  AND table_name IN ('user', 'content', 'genre', 'ott_provider', 'content_genre', 'content_ott')
ORDER BY table_name;

SELECT table_name, column_name, column_type, is_nullable
FROM information_schema.columns
WHERE table_schema = DATABASE()
  AND ((table_name = 'user' AND column_name = 'user_id')
    OR (table_name = 'content' AND column_name = 'content_id')
    OR (table_name = 'genre' AND column_name = 'genre_id')
    OR (table_name = 'ott_provider' AND column_name = 'ott_id'))
ORDER BY table_name, ordinal_position;

SELECT table_name, constraint_name, constraint_type
FROM information_schema.table_constraints
WHERE constraint_schema = DATABASE()
  AND constraint_name IN (
    'fk_user_onboarding_profile_user', 'chk_user_onboarding_profile_state',
    'fk_user_preferred_genre_profile', 'fk_user_preferred_genre_genre',
    'fk_user_interested_content_profile', 'fk_user_interested_content_content',
    'uk_onboarding_mood_sort_order', 'fk_user_preferred_mood_profile',
    'fk_user_preferred_mood_mood', 'fk_user_preferred_ott_profile',
    'fk_user_preferred_ott_provider', 'fk_tmdb_genre_mapping_genre',
    'fk_tmdb_ott_provider_mapping_provider'
  )
ORDER BY table_name, constraint_name;
