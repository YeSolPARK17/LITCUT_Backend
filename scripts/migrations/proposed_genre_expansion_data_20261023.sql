-- PROPOSAL (genre expansion, step 2 of 2: data). Run in an interactive mysql session
-- (`source <this file>`), check the SELECTs at the end, then type COMMIT;
-- Piping the file (`mysql < file`) ends the session and rolls everything back.
-- Requires proposed_genre_expansion_schema_20261023.sql. Safe to rerun (NOT EXISTS everywhere).
-- Existing genres are found by name; new genres are inserted hidden from onboarding.

START TRANSACTION;

-- 1. New internal genres (not shown in onboarding / my page; used for chips, search, recommendations).
INSERT INTO `genre` (`genre_name`, `is_onboarding_visible`)
SELECT s.genre_name, 0
FROM (
  SELECT '휴먼·드라마' AS genre_name
  UNION ALL SELECT '가족'
  UNION ALL SELECT '역사·시대극'
  UNION ALL SELECT '전쟁'
  UNION ALL SELECT '다큐'
  UNION ALL SELECT '음악'
) AS s
WHERE NOT EXISTS (SELECT 1 FROM `genre` AS g WHERE g.genre_name = s.genre_name);

-- 2. TMDB genre -> internal genre.
--    DRAMA 10768 (War & Politics): requested as 전쟁. On Korean TV it is mostly sageuk (기황후, 주몽,
--    연인, 태조 왕건, 구르미 그린 달빛), see docs/GENRE_EXPANSION_PLAN.md 3절. To map it to 역사·시대극
--    instead, change '전쟁' to '역사·시대극' on the marked line before running.
INSERT INTO `tmdb_genre_mapping` (`content_type`, `tmdb_genre_id`, `genre_id`, `source_name`)
SELECT s.content_type, s.tmdb_genre_id, g.genre_id, s.source_name
FROM (
  SELECT 'MOVIE' AS content_type, 18 AS tmdb_genre_id, 'Drama' AS source_name, '휴먼·드라마' AS canonical_name
  UNION ALL SELECT 'DRAMA', 18, 'Drama', '휴먼·드라마'
  UNION ALL SELECT 'MOVIE', 10751, 'Family', '가족'
  UNION ALL SELECT 'DRAMA', 10751, 'Family', '가족'
  UNION ALL SELECT 'MOVIE', 36, 'History', '역사·시대극'
  UNION ALL SELECT 'MOVIE', 10752, 'War', '전쟁'
  UNION ALL SELECT 'DRAMA', 10768, 'War & Politics', '전쟁'          -- ← decision: 전쟁 or 역사·시대극
  UNION ALL SELECT 'MOVIE', 99, 'Documentary', '다큐'
  UNION ALL SELECT 'DRAMA', 99, 'Documentary', '다큐'
  UNION ALL SELECT 'MOVIE', 10402, 'Music', '음악'
) AS s
JOIN `genre` AS g ON g.genre_name = s.canonical_name
WHERE NOT EXISTS (
  SELECT 1 FROM `tmdb_genre_mapping` AS m
  WHERE m.content_type = s.content_type AND m.tmdb_genre_id = s.tmdb_genre_id AND m.genre_id = g.genre_id
);

-- 3. Adventure -> 액션 only without Family / Animation.
UPDATE `tmdb_genre_mapping` AS m
JOIN `genre` AS g ON g.genre_id = m.genre_id AND g.genre_name = '액션'
SET m.skip_if_tmdb_genre_ids = '10751,16'
WHERE m.content_type = 'MOVIE' AND m.tmdb_genre_id = 12;

-- 4. TMDB keyword -> internal genre (DRAMA).
--    로맨스: the romance keywords checked for the 설렘 emotion (config/emotionMapping.json).
--    역사·시대극: sageuk keywords checked on TMDB 2026-10-23 (strict set; see the plan for the broad set).
INSERT INTO `tmdb_keyword_genre_mapping` (`content_type`, `tmdb_keyword_id`, `genre_id`, `source_name`)
SELECT s.content_type, s.tmdb_keyword_id, g.genre_id, s.source_name
FROM (
  SELECT 'DRAMA' AS content_type, 9840 AS tmdb_keyword_id, 'romance' AS source_name, '로맨스' AS canonical_name
  UNION ALL SELECT 'DRAMA', 157303, 'first love', '로맨스'
  UNION ALL SELECT 'DRAMA', 128, 'love triangle', '로맨스'
  UNION ALL SELECT 'DRAMA', 386551, 'romantic comedy', '로맨스'
  UNION ALL SELECT 'DRAMA', 182325, 'office romance', '로맨스'
  UNION ALL SELECT 'DRAMA', 276158, 'sageuk', '역사·시대극'
  UNION ALL SELECT 'DRAMA', 232421, 'joseon dynasty (1392–1910)', '역사·시대극'
  UNION ALL SELECT 'DRAMA', 250198, 'goryeo dynasty', '역사·시대극'
  UNION ALL SELECT 'DRAMA', 240776, 'korean history', '역사·시대극'
  UNION ALL SELECT 'DRAMA', 192772, 'historical drama', '역사·시대극'
) AS s
JOIN `genre` AS g ON g.genre_name = s.canonical_name
WHERE NOT EXISTS (
  SELECT 1 FROM `tmdb_keyword_genre_mapping` AS k
  WHERE k.content_type = s.content_type AND k.tmdb_keyword_id = s.tmdb_keyword_id AND k.genre_id = g.genre_id
);

-- Checks before COMMIT:
-- a) 15 genres; the six new ones with is_onboarding_visible = 0, the nine old ones = 1.
SELECT genre_id, genre_name, is_onboarding_visible FROM `genre` ORDER BY genre_id;
-- b) the ten new source mappings (DRAMA 10768 to the chosen genre).
SELECT m.content_type, m.tmdb_genre_id, g.genre_name, m.skip_if_tmdb_genre_ids
FROM `tmdb_genre_mapping` AS m JOIN `genre` AS g ON g.genre_id = m.genre_id
WHERE m.tmdb_genre_id IN (18, 10751, 36, 10752, 10768, 99, 10402, 12)
ORDER BY m.content_type, m.tmdb_genre_id;
-- c) MOVIE 12 -> 액션 has skip_if_tmdb_genre_ids = '10751,16' (in b).
-- d) ten keyword mappings: five 로맨스, five 역사·시대극.
SELECT k.content_type, k.tmdb_keyword_id, k.source_name, g.genre_name
FROM `tmdb_keyword_genre_mapping` AS k JOIN `genre` AS g ON g.genre_id = k.genre_id
ORDER BY g.genre_name, k.tmdb_keyword_id;

-- COMMIT;  -- type it by hand after checking a) to d). Otherwise ROLLBACK;
