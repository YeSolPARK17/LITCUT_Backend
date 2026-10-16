-- READ ONLY. Intended for an auth-ready content-only STAGING/target database.
-- Never run migrations as part of this check. Missing auth tables mean not ready.
SELECT DATABASE() AS selected_database, @@lower_case_table_names AS lower_case_table_names;
SELECT 'content' AS table_name, COUNT(*) AS row_count FROM content
UNION ALL SELECT 'genre',COUNT(*) FROM genre
UNION ALL SELECT 'ott_provider',COUNT(*) FROM ott_provider
UNION ALL SELECT 'emotion',COUNT(*) FROM emotion
UNION ALL SELECT 'content_genre',COUNT(*) FROM content_genre
UNION ALL SELECT 'content_ott',COUNT(*) FROM content_ott;
SELECT 'user' AS table_name,COUNT(*) AS must_be_zero FROM `user`
UNION ALL SELECT 'scene_record',COUNT(*) FROM scene_record
UNION ALL SELECT 'overall_review',COUNT(*) FROM overall_review
UNION ALL SELECT 'episode_record',COUNT(*) FROM episode_record
UNION ALL SELECT 'episode_record_emotion',COUNT(*) FROM episode_record_emotion
UNION ALL SELECT 'user_content_status',COUNT(*) FROM user_content_status
UNION ALL SELECT 'recommendation',COUNT(*) FROM recommendation
UNION ALL SELECT 'user_social_account',COUNT(*) FROM user_social_account
UNION ALL SELECT 'auth_session',COUNT(*) FROM auth_session
UNION ALL SELECT 'auth_refresh_token',COUNT(*) FROM auth_refresh_token
UNION ALL SELECT 'auth_phone_challenge',COUNT(*) FROM auth_phone_challenge
UNION ALL SELECT 'auth_proof',COUNT(*) FROM auth_proof
UNION ALL SELECT 'auth_social_grant',COUNT(*) FROM auth_social_grant
UNION ALL SELECT 'auth_rate_limit',COUNT(*) FROM auth_rate_limit;
SELECT 'content_genre' AS table_name,COUNT(*) AS orphan_count
FROM content_genre cg LEFT JOIN content c ON c.content_id=cg.content_id
LEFT JOIN genre g ON g.genre_id=cg.genre_id WHERE c.content_id IS NULL OR g.genre_id IS NULL
UNION ALL SELECT 'content_ott',COUNT(*) FROM content_ott co
LEFT JOIN content c ON c.content_id=co.content_id LEFT JOIN ott_provider o ON o.ott_id=co.ott_id
WHERE c.content_id IS NULL OR o.ott_id IS NULL;
SELECT TABLE_NAME,CONSTRAINT_NAME,COLUMN_NAME,REFERENCED_TABLE_NAME,REFERENCED_COLUMN_NAME
FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=DATABASE()
AND REFERENCED_TABLE_NAME IS NOT NULL ORDER BY TABLE_NAME,CONSTRAINT_NAME,ORDINAL_POSITION;
