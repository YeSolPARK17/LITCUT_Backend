# 배포 전 확인: content (tmdb_id, content_type) 유니크 인덱스 (2026-10-21)

**실행은 담당자가 직접 한다. 애플리케이션은 이 SQL을 실행하지 않는다.**
대상: MySQL 8.0 이상, InnoDB.

## 왜 필요한가

- TMDB 콘텐츠 저장은 `INSERT ... ON DUPLICATE KEY UPDATE`를 쓴다. 같은 작품을 다시 저장하면 새 행 대신 기존 행이 갱신되는데, 이 동작은 `content`의 유니크 인덱스 `uk_content_tmdb_type (tmdb_id, content_type)`가 있어야만 된다.
  - 이 방식을 쓰는 곳: 검색 저장(`contentController.saveTmdbContentsToDb`), 찜 등록(`favoriteController`), **홈 국내 인기작(`homeRepository.upsertTmdbContents`, 이번 추가)**.
- 인덱스는 `scripts/schema.sql:38`에만 정의돼 있다. 이 인덱스를 추가하는 마이그레이션 파일은 따로 없다.
  - 운영 DB를 `schema.sql`로 새로 만들었다면 인덱스가 있다.
  - 기존 dump를 복원해서 만들었다면(`docs/AWS_MIGRATION.md` 198·381행의 경로) 없을 수 있다.
- **인덱스가 없으면** 홈 국내 인기작이 24시간마다 영화·드라마 약 200건을 새 행으로 넣는다. 그러면 같은 작품의 중복 행이 계속 쌓인다(기존 검색·찜도 같은 이유로 중복을 만든다).

## 순서

1. DB 백업을 받는다.
2. **0단계(읽기 전용)** 로 인덱스와 중복 행을 확인한다.
   - 인덱스가 있으면 → 끝. 할 일 없음.
   - 인덱스가 없고 중복도 0건이면 → 3단계(인덱스 추가)만 한다.
   - 인덱스가 없고 중복이 있으면 → 앱을 멈추고(쓰기 중지) 1 → 2 → 3 → 4단계를 순서대로 한다.
3. 끝나면 서버를 재시작한다. 메모리 캐시에 지워진 `content_id`가 남아 있을 수 있다.

## 0단계: 확인 (읽기 전용)

```sql
-- 0-1. content의 인덱스. (tmdb_id, content_type) 조합의 NON_UNIQUE=0 인덱스가 있으면 끝(이름은 달라도 됨).
SELECT INDEX_NAME, NON_UNIQUE, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS cols
FROM information_schema.STATISTICS
WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'content'
GROUP BY INDEX_NAME, NON_UNIQUE;

-- 0-2. 중복 행. 0행이면 3단계만 하면 된다. soft delete된 행도 유니크 인덱스에 포함되므로 함께 센다.
SELECT tmdb_id, content_type, COUNT(*) AS cnt,
       GROUP_CONCAT(content_id ORDER BY (deleted_at IS NOT NULL), content_id) AS content_ids
FROM content
GROUP BY tmdb_id, content_type
HAVING COUNT(*) > 1
ORDER BY cnt DESC;

-- 0-3. content를 참조하는 FK 전체. 아래 2단계에서 다루는 테이블 밖의 것이 나오면 멈추고 검토한다.
-- 2단계에서 다루는 테이블: scene_record, overall_review, episode_record, recommendation,
-- content_genre, content_ott, user_content_status, user_interested_content, user_content_view_history
SELECT TABLE_NAME, CONSTRAINT_NAME, COLUMN_NAME
FROM information_schema.KEY_COLUMN_USAGE
WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME = 'content'
ORDER BY TABLE_NAME;
```

## 1단계: 중복 → 대표 행 매핑 (트랜잭션 밖)

대표 행 규칙: 같은 `(tmdb_id, content_type)` 중 삭제되지 않은 행의 가장 작은 `content_id`다. 모두 삭제된 상태면 가장 작은 `content_id`를 쓴다.
`CREATE TABLE ... SELECT`는 DDL이라 트랜잭션을 자동 커밋하므로, 반드시 2단계(트랜잭션) **전에** 만든다. 앱이 멈춘 상태여야 매핑이 바뀌지 않는다.

```sql
CREATE TABLE tmp_content_dup_map AS
SELECT c.content_id AS dup_id, k.keep_id
FROM content c
JOIN (
  SELECT tmdb_id, content_type,
         CAST(SUBSTRING_INDEX(GROUP_CONCAT(content_id ORDER BY (deleted_at IS NOT NULL), content_id), ',', 1) AS UNSIGNED) AS keep_id
  FROM content
  GROUP BY tmdb_id, content_type
  HAVING COUNT(*) > 1
) k ON k.tmdb_id = c.tmdb_id AND k.content_type = c.content_type
WHERE c.content_id <> k.keep_id;
ALTER TABLE tmp_content_dup_map ADD PRIMARY KEY (dup_id), ADD KEY (keep_id);

-- 시청 상태: 같은 사용자의 활성 행이 대표·중복 작품에 함께 있으면 하나만 남긴다.
-- 남길 행은 대표 작품의 행이 우선이고, 없으면 user_content_id가 가장 작은 행이다. 좋아요는 하나라도 true면 true.
CREATE TABLE tmp_ucs_rank AS
SELECT a.user_content_id,
       ROW_NUMBER() OVER (PARTITION BY a.user_id, a.keep_id ORDER BY a.on_keeper DESC, a.user_content_id) AS rn,
       MAX(a.is_favorite) OVER (PARTITION BY a.user_id, a.keep_id) AS any_favorite
FROM (
  SELECT u.user_content_id, u.user_id, u.is_favorite,
         COALESCE(m.keep_id, u.content_id) AS keep_id,
         (m.dup_id IS NULL) AS on_keeper
  FROM user_content_status u
  LEFT JOIN tmp_content_dup_map m ON m.dup_id = u.content_id
  WHERE u.deleted_at IS NULL
    AND (m.dup_id IS NOT NULL OR u.content_id IN (SELECT keep_id FROM tmp_content_dup_map))
) a;

-- 확인: 옮길 참조 행 수 (테이블이 없으면 그 줄은 지운다)
SELECT 'scene_record' AS t, COUNT(*) FROM scene_record WHERE content_id IN (SELECT dup_id FROM tmp_content_dup_map)
UNION ALL SELECT 'overall_review', COUNT(*) FROM overall_review WHERE content_id IN (SELECT dup_id FROM tmp_content_dup_map)
UNION ALL SELECT 'episode_record', COUNT(*) FROM episode_record WHERE content_id IN (SELECT dup_id FROM tmp_content_dup_map)
UNION ALL SELECT 'recommendation', COUNT(*) FROM recommendation WHERE content_id IN (SELECT dup_id FROM tmp_content_dup_map)
UNION ALL SELECT 'content_genre', COUNT(*) FROM content_genre WHERE content_id IN (SELECT dup_id FROM tmp_content_dup_map)
UNION ALL SELECT 'content_ott', COUNT(*) FROM content_ott WHERE content_id IN (SELECT dup_id FROM tmp_content_dup_map)
UNION ALL SELECT 'user_content_status', COUNT(*) FROM user_content_status WHERE content_id IN (SELECT dup_id FROM tmp_content_dup_map)
UNION ALL SELECT 'user_content_status 비활성화 예정', COUNT(*) FROM tmp_ucs_rank WHERE rn > 1;
```

## 2단계: 참조 이동 + 중복 삭제 (한 트랜잭션)

중간에 오류가 나면 `ROLLBACK;` 한다. `user_interested_content`, `user_content_view_history`는 테이블이 있을 때만 실행한다(0-3 결과로 확인).

```sql
START TRANSACTION;

-- 기록·추천: content_id에 유니크 제약이 없으므로 그대로 옮긴다.
UPDATE scene_record t   JOIN tmp_content_dup_map m ON t.content_id = m.dup_id SET t.content_id = m.keep_id;
UPDATE overall_review t JOIN tmp_content_dup_map m ON t.content_id = m.dup_id SET t.content_id = m.keep_id;
UPDATE episode_record t JOIN tmp_content_dup_map m ON t.content_id = m.dup_id SET t.content_id = m.keep_id;
UPDATE recommendation t JOIN tmp_content_dup_map m ON t.content_id = m.dup_id SET t.content_id = m.keep_id;

-- 장르·OTT: PK가 (content_id, x)라 대표 행에 없는 것만 옮기고 중복 쪽은 지운다.
INSERT INTO content_genre (content_id, genre_id)
SELECT DISTINCT m.keep_id, cg.genre_id
FROM content_genre cg JOIN tmp_content_dup_map m ON cg.content_id = m.dup_id
WHERE NOT EXISTS (SELECT 1 FROM content_genre k WHERE k.content_id = m.keep_id AND k.genre_id = cg.genre_id);
DELETE cg FROM content_genre cg JOIN tmp_content_dup_map m ON cg.content_id = m.dup_id;

INSERT INTO content_ott (content_id, ott_id, watch_url)
SELECT m.keep_id, co.ott_id, MAX(co.watch_url)
FROM content_ott co JOIN tmp_content_dup_map m ON co.content_id = m.dup_id
WHERE NOT EXISTS (SELECT 1 FROM content_ott k WHERE k.content_id = m.keep_id AND k.ott_id = co.ott_id)
GROUP BY m.keep_id, co.ott_id;
DELETE co FROM content_ott co JOIN tmp_content_dup_map m ON co.content_id = m.dup_id;

-- 시청 상태: 남길 행에 좋아요를 합치고, 나머지 활성 행은 soft delete한 뒤, 모든 행(삭제된 행 포함)을 대표로 옮긴다.
-- 유니크 키 uk_active_user_content는 활성 행에만 걸리므로, 이 순서면 충돌하지 않는다.
UPDATE user_content_status u JOIN tmp_ucs_rank r ON r.user_content_id = u.user_content_id
SET u.is_favorite = r.any_favorite WHERE r.rn = 1;
UPDATE user_content_status u JOIN tmp_ucs_rank r ON r.user_content_id = u.user_content_id
SET u.deleted_at = UTC_TIMESTAMP() WHERE r.rn > 1;
UPDATE user_content_status u JOIN tmp_content_dup_map m ON u.content_id = m.dup_id SET u.content_id = m.keep_id;

-- (테이블이 있을 때만) 온보딩 관심 작품: PK (user_id, content_id)
INSERT INTO user_interested_content (user_id, content_id)
SELECT DISTINCT i.user_id, m.keep_id
FROM user_interested_content i JOIN tmp_content_dup_map m ON i.content_id = m.dup_id
WHERE NOT EXISTS (SELECT 1 FROM user_interested_content k WHERE k.user_id = i.user_id AND k.content_id = m.keep_id);
DELETE i FROM user_interested_content i JOIN tmp_content_dup_map m ON i.content_id = m.dup_id;

-- (테이블이 있을 때만) 최근 열람: PK (user_id, content_id), 더 최근 시각을 남긴다.
INSERT INTO user_content_view_history (user_id, content_id, last_viewed_at)
SELECT v.user_id, m.keep_id, MAX(v.last_viewed_at)
FROM user_content_view_history v JOIN tmp_content_dup_map m ON v.content_id = m.dup_id
GROUP BY v.user_id, m.keep_id
ON DUPLICATE KEY UPDATE last_viewed_at = GREATEST(user_content_view_history.last_viewed_at, VALUES(last_viewed_at));
DELETE v FROM user_content_view_history v JOIN tmp_content_dup_map m ON v.content_id = m.dup_id;

-- 중복 content 행 삭제. FK가 RESTRICT라서, 옮기지 못한 참조가 남아 있으면 여기서 오류가 난다(그때는 ROLLBACK).
-- 유니크 인덱스는 soft delete된 행도 포함하므로 물리 삭제해야 한다.
DELETE c FROM content c JOIN tmp_content_dup_map m ON c.content_id = m.dup_id;

-- 확인: 0행이어야 한다.
SELECT tmdb_id, content_type, COUNT(*) FROM content GROUP BY tmdb_id, content_type HAVING COUNT(*) > 1;

COMMIT;
```

## 3단계: 인덱스 추가

```sql
ALTER TABLE content ADD UNIQUE KEY uk_content_tmdb_type (tmdb_id, content_type);

-- 확인: NON_UNIQUE = 0, cols = tmdb_id,content_type
SELECT INDEX_NAME, NON_UNIQUE, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS cols
FROM information_schema.STATISTICS
WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'content' AND INDEX_NAME = 'uk_content_tmdb_type'
GROUP BY INDEX_NAME, NON_UNIQUE;
```

## 4단계: 정리

```sql
DROP TABLE IF EXISTS tmp_ucs_rank;
DROP TABLE IF EXISTS tmp_content_dup_map;
```

그 다음 서버를 재시작한다.

## 참고

- 중복 정리로 사라지는 것: 중복 `content` 행 자체와, 같은 사용자가 같은 작품에 중복으로 가진 활성 시청 상태 행이다. 시청 상태 행은 soft delete되고, 남은 행의 `watch_status`가 유지되며 좋아요는 합쳐진다. 기록(총평·명장면·회차)은 지워지지 않고 대표 작품으로 옮겨진다.
- 이 문서의 SQL은 실제 DB에서 실행해 보지 않았다. 운영 DB 스키마가 `schema.sql`과 다르면(0-3 결과) 실행 전에 맞춰 고친다.
