-- PROPOSAL ONLY. Run in the same open reference-data transaction.
-- Netflix ads provider 1796 is excluded; Laftel has no verified KR mapping.
-- No content_ott writes are made. No COMMIT here.
INSERT INTO `tmdb_ott_provider_mapping`
  (`region_code`, `tmdb_provider_id`, `ott_id`, `source_name`, `display_name_ko`, `is_onboarding_enabled`, `sort_order`)
SELECT 'KR', s.tmdb_provider_id, p.ott_id, s.source_name, s.display_name_ko, TRUE, s.sort_order
FROM (
  SELECT 8 AS tmdb_provider_id, 'Netflix' AS source_name, 'Netflix' AS canonical_name, '넷플릭스' AS display_name_ko, 1 AS sort_order
  UNION ALL SELECT 1883,'TVING','TVING','티빙',2
  UNION ALL SELECT 1881,'Coupang Play','Coupang Play','쿠팡플레이',3
  UNION ALL SELECT 337,'Disney Plus','Disney+','디즈니+',4
  UNION ALL SELECT 97,'Watcha','WATCHA','왓챠',5
  UNION ALL SELECT 356,'wavve','Wavve','웨이브',6
  UNION ALL SELECT 350,'Apple TV','Apple TV+','Apple TV',8
  UNION ALL SELECT 119,'Amazon Prime Video','Amazon Prime Video','아마존 프라임',9
) AS s
JOIN `ott_provider` AS p ON p.ott_name = s.canonical_name;
