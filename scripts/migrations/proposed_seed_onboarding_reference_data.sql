/* SUPERSEDED ARCHIVE — intentionally non-executable.
-- SUPERSEDED COMBINED PREFLIGHT/APPLY DRAFT — DO NOT EXECUTE.
-- Use proposed_preflight_onboarding_reference_seed.sql, the four
-- proposed_apply_onboarding_* files, and proposed_verify_onboarding_reference_seed.sql.
-- PROPOSAL ONLY. Requires proposed_add_tmdb_reference_mappings.sql first.
-- Run only after a reviewed snapshot of the official TMDB genre/provider catalogs.
-- Internal IDs are resolved by canonical names and are never hard-coded.
-- This file intentionally contains no guessed KR provider IDs. ottProviders.js
-- did not contain a mapping. The rows below were added from the read-only
-- TMDB KR movie+TV catalog snapshot saved outside the repository on 2026-10-16.
-- TMDB watch-provider data is powered by JustWatch; include required attribution.

CREATE TEMPORARY TABLE `tmp_onboarding_genre_seed` (
  `content_type` enum('MOVIE','DRAMA') NOT NULL,
  `tmdb_genre_id` int unsigned NOT NULL,
  `source_name` varchar(100) NOT NULL,
  `canonical_name` varchar(100) NOT NULL,
  PRIMARY KEY (`content_type`, `tmdb_genre_id`, `canonical_name`)
) ENGINE=InnoDB;

INSERT INTO `tmp_onboarding_genre_seed` VALUES
  ('MOVIE', 28, 'Action', '액션'),
  ('MOVIE', 10749, 'Romance', '로맨스'),
  ('MOVIE', 878, 'Science Fiction', 'SF'),
  ('MOVIE', 35, 'Comedy', '코미디'),
  ('MOVIE', 16, 'Animation', '애니메이션'),
  ('MOVIE', 53, 'Thriller', '스릴러'),
  ('MOVIE', 27, 'Horror', '공포'),
  ('MOVIE', 14, 'Fantasy', '판타지'),
  ('DRAMA', 10759, 'Action & Adventure', '액션'),
  ('DRAMA', 35, 'Comedy', '코미디'),
  ('DRAMA', 16, 'Animation', '애니메이션'),
  ('DRAMA', 10765, 'Sci-Fi & Fantasy', 'SF'),
  ('DRAMA', 10765, 'Sci-Fi & Fantasy', '판타지'),
  ('DRAMA', 9648, 'Mystery', '스릴러'),
  ('DRAMA', 80, 'Crime', '스릴러');

-- Hero has no dedicated TMDB genre. Keep the product option without a source mapping.
-- TV mappings below are intentionally broad for recommendations, not exact taxonomy:
-- Action & Adventure (10759) -> 액션; Sci-Fi & Fantasy (10765) -> both SF and 판타지;
-- Mystery (9648) and Crime (80) -> 스릴러. TV has no separate Romance or Horror IDs.

-- STOP if this returns rows: a source ID is already assigned inconsistently.
SELECT m.content_type, m.tmdb_genre_id, m.genre_id AS existing_genre_id,
       m.source_name AS existing_source_name
FROM `tmdb_genre_mapping` m
WHERE EXISTS (
  SELECT 1 FROM `tmp_onboarding_genre_seed` s
  WHERE s.content_type = m.content_type AND s.tmdb_genre_id = m.tmdb_genre_id
)
AND NOT EXISTS (
  SELECT 1 FROM `tmp_onboarding_genre_seed` s
  JOIN `genre` g ON g.genre_name = s.canonical_name
  WHERE s.content_type = m.content_type AND s.tmdb_genre_id = m.tmdb_genre_id
    AND s.source_name = m.source_name AND g.genre_id = m.genre_id
);

START TRANSACTION;

INSERT IGNORE INTO `genre` (`genre_name`) VALUES
  ('액션'), ('로맨스'), ('SF'), ('코미디'), ('애니메이션'),
  ('스릴러'), ('공포'), ('판타지'), ('히어로');

INSERT INTO `tmdb_genre_mapping` (`content_type`, `tmdb_genre_id`, `genre_id`, `source_name`)
SELECT s.content_type, s.tmdb_genre_id, g.genre_id, s.source_name
FROM `tmp_onboarding_genre_seed` s
JOIN `genre` g ON g.genre_name = s.canonical_name
LEFT JOIN `tmdb_genre_mapping` m
  ON m.content_type = s.content_type AND m.tmdb_genre_id = s.tmdb_genre_id AND m.genre_id = g.genre_id
WHERE m.genre_id IS NULL;

-- Onboarding option rows. Netflix Standard with Ads (TMDB provider 1796) is
-- intentionally omitted pending confirmation that it should collapse to Netflix.
INSERT IGNORE INTO `ott_provider` (`ott_name`) VALUES
  ('Netflix'), ('TVING'), ('Coupang Play'), ('Disney+'), ('WATCHA'),
  ('Wavve'), ('Laftel'), ('Apple TV+'), ('Amazon Prime Video');

-- STOP if any existing source key points to a different internal service/name.
SELECT m.region_code, m.tmdb_provider_id, m.ott_id, p.ott_name,
       s.canonical_name AS proposed_name, m.source_name, s.source_name AS proposed_source_name
FROM (
  SELECT 'KR' AS region_code, 8 AS tmdb_provider_id, 'Netflix' AS source_name, 'Netflix' AS canonical_name
  UNION ALL SELECT 'KR', 1883, 'TVING', 'TVING'
  UNION ALL SELECT 'KR', 1881, 'Coupang Play', 'Coupang Play'
  UNION ALL SELECT 'KR', 337, 'Disney Plus', 'Disney+'
  UNION ALL SELECT 'KR', 97, 'Watcha', 'WATCHA'
  UNION ALL SELECT 'KR', 356, 'wavve', 'Wavve'
  UNION ALL SELECT 'KR', 350, 'Apple TV', 'Apple TV+'
  UNION ALL SELECT 'KR', 119, 'Amazon Prime Video', 'Amazon Prime Video'
) s
JOIN `tmdb_ott_provider_mapping` m
  ON m.region_code = s.region_code AND m.tmdb_provider_id = s.tmdb_provider_id
JOIN `ott_provider` p ON p.ott_id = m.ott_id
LEFT JOIN `ott_provider` target ON target.ott_name = s.canonical_name
WHERE target.ott_id IS NULL OR target.ott_id <> m.ott_id OR m.source_name <> s.source_name;

-- Internal ott_id values are resolved by canonical name; provider IDs never
-- enter the Android API's ottIds field. Laftel remains a canonical option but
-- has no matching KR provider row in this catalog snapshot.
INSERT INTO `tmdb_ott_provider_mapping`
  (`region_code`, `tmdb_provider_id`, `ott_id`, `source_name`, `display_name_ko`, `is_onboarding_enabled`, `sort_order`)
SELECT s.region_code, s.tmdb_provider_id, p.ott_id, s.source_name,
       s.display_name_ko, TRUE, s.sort_order
FROM (
  SELECT 'KR' AS region_code, 8 AS tmdb_provider_id, 'Netflix' AS source_name, 'Netflix' AS canonical_name, '넷플릭스' AS display_name_ko, 1 AS sort_order
  UNION ALL SELECT 'KR', 1883, 'TVING', 'TVING', '티빙', 2
  UNION ALL SELECT 'KR', 1881, 'Coupang Play', 'Coupang Play', '쿠팡플레이', 3
  UNION ALL SELECT 'KR', 337, 'Disney Plus', 'Disney+', '디즈니+', 4
  UNION ALL SELECT 'KR', 97, 'Watcha', 'WATCHA', '왓챠', 5
  UNION ALL SELECT 'KR', 356, 'wavve', 'Wavve', '웨이브', 6
  UNION ALL SELECT 'KR', 350, 'Apple TV', 'Apple TV+', 'Apple TV', 8
  UNION ALL SELECT 'KR', 119, 'Amazon Prime Video', 'Amazon Prime Video', '아마존 프라임', 9
) s
JOIN `ott_provider` p ON p.ott_name = s.canonical_name
LEFT JOIN `tmdb_ott_provider_mapping` m
  ON m.region_code = s.region_code AND m.tmdb_provider_id = s.tmdb_provider_id
WHERE m.tmdb_provider_id IS NULL;

-- Review counts and source mappings, then COMMIT manually in the approved run.
SELECT COUNT(*) AS canonical_genres FROM `genre`;
SELECT COUNT(*) AS canonical_ott_providers FROM `ott_provider`;
SELECT content_type, tmdb_genre_id, source_name, genre_id
FROM `tmdb_genre_mapping` ORDER BY content_type, tmdb_genre_id;
-- COMMIT intentionally omitted. On any unexpected result, ROLLBACK and stop.
*/
