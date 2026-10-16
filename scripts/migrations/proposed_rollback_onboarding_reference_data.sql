-- PROPOSAL ONLY. Review exact counts and dependencies before execution.
-- Never run as a blanket cleanup. This removes only these proposed source mappings
-- and canonical rows that have no content/user/mapping references.
START TRANSACTION;

DELETE FROM `tmdb_genre_mapping`
WHERE (`content_type`, `tmdb_genre_id`) IN (
  ('MOVIE', 28), ('MOVIE', 10749), ('MOVIE', 878), ('MOVIE', 35),
  ('MOVIE', 16), ('MOVIE', 53), ('MOVIE', 27), ('MOVIE', 14),
  ('DRAMA', 10759), ('DRAMA', 35), ('DRAMA', 16), ('DRAMA', 10765), ('DRAMA', 9648), ('DRAMA', 80)
);

DELETE FROM `tmdb_ott_provider_mapping`
WHERE region_code = 'KR' AND tmdb_provider_id IN (8, 97, 119, 337, 350, 356, 1881, 1883);

-- This DELETE is deliberately guarded against content, onboarding, and mapping use.
DELETE g FROM `genre` g
LEFT JOIN `content_genre` cg ON cg.genre_id = g.genre_id
LEFT JOIN `user_preferred_genre` upg ON upg.genre_id = g.genre_id
LEFT JOIN `tmdb_genre_mapping` gm ON gm.genre_id = g.genre_id
WHERE g.genre_name IN ('액션','로맨스','SF','코미디','애니메이션','스릴러','공포','판타지','히어로')
  AND cg.genre_id IS NULL AND upg.genre_id IS NULL AND gm.genre_id IS NULL;

DELETE p FROM `ott_provider` p
LEFT JOIN `content_ott` co ON co.ott_id = p.ott_id
LEFT JOIN `user_preferred_ott` upo ON upo.ott_id = p.ott_id
LEFT JOIN `tmdb_ott_provider_mapping` om ON om.ott_id = p.ott_id
WHERE p.ott_name IN ('Netflix','TVING','Coupang Play','Disney+','WATCHA','Wavve','Laftel','Apple TV+','Amazon Prime Video')
  AND co.ott_id IS NULL AND upo.ott_id IS NULL AND om.ott_id IS NULL;

-- Inspect affected rows before COMMIT. Rollback any unexpected result.
-- COMMIT intentionally omitted.
