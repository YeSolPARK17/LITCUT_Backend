-- PROPOSAL ONLY. Run only after both canonical catalogs insert successfully,
-- in the same open transaction. The TV assignments are broad recommendation
-- mappings, not confirmed content genres. No content_genre writes are made.
INSERT INTO `tmdb_genre_mapping` (`content_type`, `tmdb_genre_id`, `genre_id`, `source_name`)
SELECT s.content_type, s.tmdb_genre_id, g.genre_id, s.source_name
FROM (
  SELECT 'MOVIE' AS content_type, 28 AS tmdb_genre_id, 'Action' AS source_name, '액션' AS canonical_name
  UNION ALL SELECT 'MOVIE',10749,'Romance','로맨스'
  UNION ALL SELECT 'MOVIE',878,'Science Fiction','SF'
  UNION ALL SELECT 'MOVIE',35,'Comedy','코미디'
  UNION ALL SELECT 'MOVIE',16,'Animation','애니메이션'
  UNION ALL SELECT 'MOVIE',53,'Thriller','스릴러'
  UNION ALL SELECT 'MOVIE',27,'Horror','공포'
  UNION ALL SELECT 'MOVIE',14,'Fantasy','판타지'
  UNION ALL SELECT 'DRAMA',10759,'Action & Adventure','액션'
  UNION ALL SELECT 'DRAMA',35,'Comedy','코미디'
  UNION ALL SELECT 'DRAMA',16,'Animation','애니메이션'
  UNION ALL SELECT 'DRAMA',10765,'Sci-Fi & Fantasy','SF'
  UNION ALL SELECT 'DRAMA',10765,'Sci-Fi & Fantasy','판타지'
  UNION ALL SELECT 'DRAMA',9648,'Mystery','스릴러'
  UNION ALL SELECT 'DRAMA',80,'Crime','스릴러'
) AS s
JOIN `genre` AS g ON g.genre_name = s.canonical_name;
