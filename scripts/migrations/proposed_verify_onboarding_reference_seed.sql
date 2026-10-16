-- READ ONLY. Run in the same session before deciding COMMIT or ROLLBACK.
SELECT 'genre' AS table_name, COUNT(*) AS actual_rows FROM `genre`
UNION ALL SELECT 'ott_provider', COUNT(*) FROM `ott_provider`
UNION ALL SELECT 'onboarding_mood', COUNT(*) FROM `onboarding_mood`
UNION ALL SELECT 'tmdb_genre_mapping', COUNT(*) FROM `tmdb_genre_mapping`
UNION ALL SELECT 'tmdb_ott_provider_mapping', COUNT(*) FROM `tmdb_ott_provider_mapping`;

SELECT mood_code, display_name, sort_order, is_active
FROM `onboarding_mood` ORDER BY sort_order;

SELECT content_type, tmdb_genre_id, genre_id, source_name
FROM `tmdb_genre_mapping` ORDER BY content_type, tmdb_genre_id, genre_id;

SELECT region_code, tmdb_provider_id, ott_id, source_name, display_name_ko,
       is_onboarding_enabled, sort_order
FROM `tmdb_ott_provider_mapping` ORDER BY region_code, sort_order;
