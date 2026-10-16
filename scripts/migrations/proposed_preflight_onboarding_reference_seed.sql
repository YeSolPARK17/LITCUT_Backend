-- READ ONLY. Run after the two mapping tables exist and before reference DML.
-- Expected clean baseline for this local QA plan: genre, ott_provider and both
-- mapping tables are empty; onboarding_mood contains exactly the 12 approved
-- rows. Any unexpected result is a stop condition, not an invitation to rerun.

SELECT 'genre' AS table_name, COUNT(*) AS row_count FROM `genre`
UNION ALL SELECT 'ott_provider', COUNT(*) FROM `ott_provider`
UNION ALL SELECT 'onboarding_mood', COUNT(*) FROM `onboarding_mood`
UNION ALL SELECT 'tmdb_genre_mapping', COUNT(*) FROM `tmdb_genre_mapping`
UNION ALL SELECT 'tmdb_ott_provider_mapping', COUNT(*) FROM `tmdb_ott_provider_mapping`;

SELECT genre_name AS conflicting_genre_name
FROM `genre`
WHERE genre_name IN ('액션','로맨스','SF','코미디','애니메이션','스릴러','공포','판타지','히어로')
ORDER BY genre_name;

SELECT ott_name AS conflicting_ott_name
FROM `ott_provider`
WHERE ott_name IN ('Netflix','TVING','Coupang Play','Disney+','WATCHA','Wavve','Laftel','Apple TV+','Amazon Prime Video')
ORDER BY ott_name;

SELECT content_type, tmdb_genre_id, genre_id, source_name
FROM `tmdb_genre_mapping`
WHERE (content_type, tmdb_genre_id) IN (
  ('MOVIE',28),('MOVIE',10749),('MOVIE',878),('MOVIE',35),('MOVIE',16),('MOVIE',53),('MOVIE',27),('MOVIE',14),
  ('DRAMA',10759),('DRAMA',35),('DRAMA',16),('DRAMA',10765),('DRAMA',9648),('DRAMA',80)
)
ORDER BY content_type, tmdb_genre_id, genre_id;

SELECT region_code, tmdb_provider_id, ott_id, source_name
FROM `tmdb_ott_provider_mapping`
WHERE region_code = 'KR' AND tmdb_provider_id IN (8,97,119,337,350,356,1881,1883,1796)
ORDER BY tmdb_provider_id;
