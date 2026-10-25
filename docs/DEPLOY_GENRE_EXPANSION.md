# 운영 적용 절차: 내부 장르 확장 (2026-10-23 작성)

EC2에서 위에서부터 그대로 따라 하는 순서다. 모든 명령은 `/home/ubuntu/LITCUT_Backend`에서 실행한다. DB 접속 정보는 `.env`에서 읽는다. 명령 블록은 **한 블록씩** 붙여 넣고, ✅ 확인 후 다음 블록으로 넘어간다.

적용 내용(계획: `docs/GENRE_EXPANSION_PLAN.md`)

- 새 내부 장르 6개(온보딩·마이페이지에는 비노출): 휴먼·드라마, 가족, 역사·시대극, 전쟁, 다큐, 음악
- 매핑: MOVIE 18·DRAMA 18→휴먼·드라마, MOVIE·DRAMA 10751→가족, MOVIE 36·DRAMA 10768→역사·시대극, MOVIE 10752→전쟁, MOVIE·DRAMA 99→다큐, MOVIE 10402→음악
- 키워드: TV 로맨스(5개)→로맨스, TV 사극(5개)→역사·시대극
- Adventure→액션은 Family·Animation이 없을 때만(이미 붙은 연결은 백필이 정리)
- 장르 순서 저장(`content_genre.sort_order`), 칩 대표 장르 = 애니메이션 → TMDB 순서 → 휴먼·드라마 맨 뒤
- 기록 탭 API에 `genre`/`genres` 추가

표시: 🟥 **COMMIT** 직접 입력 / ✅ 확인 / ↩ 되돌리기

순서(요청 순서에서 재시작을 컬럼 추가 직후로 당김): 백업 → pull → **컬럼 추가 → 재시작** → 장르·매핑 INSERT → 백필 dry-run → apply(한 번) → 재시작 → 확인.
재시작을 당기는 이유: 장르 INSERT 뒤에 옛 코드가 돌고 있으면 온보딩 목록에 새 장르 6개가 보인다. 새 코드는 컬럼만 있고 데이터가 없어도 지금처럼 동작한다.

---

## 0. 준비

### 0-1. 상태 확인

```bash
cd /home/ubuntu/LITCUT_Backend
git branch --show-current
git status --short
PREV=$(git rev-parse HEAD); echo "$PREV"
```

✅ `git status --short`가 비어 있다. `PREV` 값을 적어 둔다(되돌릴 때 사용).

### 0-2. MySQL 접속 파일과 백필 명령 준비

```bash
node scripts/write_mysql_client_config.cjs ~/.litcut-deploy.cnf
alias litsql='mysql --defaults-extra-file=$HOME/.litcut-deploy.cnf login_db'
litsql -N -e "SELECT @@hostname, DATABASE(), @@port"
```

✅ `login_db`, `3306`.

```bash
DBHOST=$(node -e "require('./config/env').loadEnv(); process.stdout.write(process.env.DB_HOST)")
DBSERVER=$(litsql -N -e "SELECT @@hostname")
BACKFILL="node scripts/backfill_tmdb_content_relations.cjs --target deployment --confirm-host $DBHOST --confirm-server $DBSERVER --confirm-db login_db"
PORT=$(grep -E '^PORT=' .env | cut -d= -f2); PORT=${PORT:-3000}
echo "server=$DBSERVER port=$PORT"
```

### 0-3. RDS 스냅샷

AWS 콘솔 → RDS → 해당 DB → Actions → Take snapshot(예: `login-db-before-genre-expansion`). 완료까지 기다린다.

### 0-4. 백업 테이블

```bash
litsql -e "CREATE TABLE genre_bak_ge AS SELECT * FROM genre;
           CREATE TABLE tmdb_genre_mapping_bak_ge AS SELECT * FROM tmdb_genre_mapping;
           CREATE TABLE content_genre_bak_ge AS SELECT * FROM content_genre;
           CREATE TABLE content_ott_bak_ge AS SELECT * FROM content_ott;"
litsql -e "SELECT (SELECT COUNT(*) FROM genre_bak_ge) genre, (SELECT COUNT(*) FROM tmdb_genre_mapping_bak_ge) mapping,
                  (SELECT COUNT(*) FROM content_genre_bak_ge) content_genre, (SELECT COUNT(*) FROM content_ott_bak_ge) content_ott;"
```

✅ genre 9, 나머지는 현재 건수와 같다.

### 0-5. 배포 전 상태 기록

```bash
litsql -e "SELECT COUNT(*) AS active_contents FROM content WHERE deleted_at IS NULL;"
curl -s "http://127.0.0.1:$PORT/api/contents?sort=latest&size=20" \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{for(const c of JSON.parse(s).contents)console.log((c.genre||'-')+' | '+(c.genres||'-')+' | '+c.title)})" \
  | tee ~/before_genre_chips.txt
```

`active_contents`가 백필 시간 계산에 쓰는 N이다.

---

## 1. git pull (재시작하지 않음)

```bash
git fetch origin
git log --oneline HEAD..origin/$(git branch --show-current)
git pull --ff-only
```

```bash
git diff --stat "$PREV" HEAD -- package.json package-lock.json
```

출력이 있으면만:

```bash
npm ci --omit=dev
```

```bash
ls scripts/migrations/proposed_genre_expansion_schema_20261023.sql \
   scripts/migrations/proposed_genre_expansion_data_20261023.sql \
   scripts/migrations/proposed_rollback_genre_expansion_20261023.sql
```

↩ `git reset --hard "$PREV"`(아직 재시작 전이라 앱 영향 없음).

---

## 2. 컬럼 추가 (자동 커밋, COMMIT 입력 없음)

```bash
litsql < scripts/migrations/proposed_genre_expansion_schema_20261023.sql
```

✅ 첫 결과 `0 0 0 0`, 두 번째 결과 `1 1 1 1`, 마지막 목록에 기존 9개 장르가 모두 `is_onboarding_visible = 1`.

↩ 롤백 파일의 B절(DROP 4줄)을 실행하고 재시작한다.

---

## 3. 재시작 (새 컬럼 인식)

```bash
pm2 restart litcut-backend --update-env
sleep 3
pm2 logs litcut-backend --lines 30 --nostream | grep -E "Database connection verified|Content schema columns|content_schema_detection"
```

✅ `Content schema columns: content=14, genre=3, content_genre=3, ... tmdb_genre_mapping=5, tmdb_keyword_genre_mapping=4` (genre·content_genre가 3, 매핑 5, 키워드 테이블 4). `content_schema_detection_*` 경고가 없다.

```bash
litsql -e "SELECT COUNT(*) AS onboarding_visible FROM genre WHERE is_onboarding_visible = 1;"
```

✅ 9.

↩ 코드 되돌리기: `git reset --hard "$PREV"` 후 `pm2 restart litcut-backend --update-env`(컬럼이 있어도 옛 코드는 그대로 동작).

---

## 4. 장르·매핑 INSERT (대화형, 🟥 COMMIT)

`litsql < 파일`로 넣지 않는다(세션이 끝나며 롤백된다).

```bash
litsql
```

mysql 프롬프트에서:

```sql
source scripts/migrations/proposed_genre_expansion_data_20261023.sql
```

✅ 마지막 SELECT 네 개를 확인한다.

- a) 장르 15개: 새 6개는 `is_onboarding_visible = 0`, 기존 9개는 1
- b) 새 매핑 10개. DRAMA 10768은 역사·시대극, MOVIE 10752는 전쟁
- c) MOVIE 12 → 액션 행의 `skip_if_tmdb_genre_ids`가 `10751,16`
- d) 키워드 매핑 10개(로맨스 5, 역사·시대극 5)

🟥 **COMMIT** — 모두 맞으면 같은 세션에서:

```sql
COMMIT;
exit
```

하나라도 다르면 `ROLLBACK;` 후 `exit`하고 멈춘다.

✅ 커밋 확인:

```bash
litsql -e "SELECT COUNT(*) genres, SUM(is_onboarding_visible) visible FROM genre;
           SELECT COUNT(*) keyword_rules FROM tmdb_keyword_genre_mapping;"
```

✅ genres 15, visible 9, keyword_rules 10.

이 시점에는 `content_genre`가 바뀌지 않았으므로 화면 변화가 없다.

↩ `content_genre`는 아직 그대로이므로 매핑·장르만 되돌린다. `litsql` 세션에서:

```sql
START TRANSACTION;
DELETE FROM tmdb_keyword_genre_mapping;
DELETE m FROM tmdb_genre_mapping m LEFT JOIN tmdb_genre_mapping_bak_ge b
  ON b.content_type = m.content_type AND b.tmdb_genre_id = m.tmdb_genre_id AND b.genre_id = m.genre_id
WHERE b.content_type IS NULL;
UPDATE tmdb_genre_mapping SET skip_if_tmdb_genre_ids = NULL WHERE skip_if_tmdb_genre_ids IS NOT NULL;
DELETE g FROM genre g LEFT JOIN genre_bak_ge b ON b.genre_id = g.genre_id WHERE b.genre_id IS NULL;
SELECT (SELECT COUNT(*) FROM genre) genre, (SELECT COUNT(*) FROM tmdb_genre_mapping) mapping;
```

✅ genre 9, mapping은 0-4의 mapping 건수와 같으면 🟥 `COMMIT;`, 아니면 `ROLLBACK;`.

---

## 5. 백필 dry-run (쓰기 없음)

### 5-1. 실행

TMDB 호출은 작품당 1회(상세+키워드+OTT 한 번에), 최소 0.25초 간격이다. N=692이면 692회, 약 3~4분.

```bash
mkdir -p artifacts
$BACKFILL --report artifacts/genre-expansion-dryrun.json
```

### 5-2. 결과 요약

```bash
node -e "const r=require('./artifacts/genre-expansion-dryrun.json');console.log({mode:r.mode,contents:r.contentCount,ok:r.successful,failed:r.failed.length,tmdbRequests:r.requests,sortOrderColumn:r.sortOrderColumn,conditionalMappings:r.conditionalMappings,keywordMappings:r.keywordMappings,newGenreLinks:r.newGenreLinks,contentsWithNewGenres:r.contentsWithNewGenres,removedGenreLinks:r.removedGenreLinks,contentsWithRemovedGenres:r.contentsWithRemovedGenres})"
```

✅ `mode: 'DRY_RUN'`, `tmdbRequests`가 `contents`와 같다, `sortOrderColumn`·`conditionalMappings` true, `keywordMappings: 10`, `failed`가 0이거나 아주 적다.

### 5-3. 장르별 새 연결·정리될 연결

```bash
node -e "const r=require('./artifacts/genre-expansion-dryrun.json');console.log('new', JSON.stringify(r.newGenreLinksByGenreId));console.log('removed', JSON.stringify(r.removedGenreLinksByGenreId))"
litsql -e "SELECT genre_id, genre_name FROM genre ORDER BY genre_id;"
```

✅ new에 새 장르 id(10~15)와 로맨스(2, 키워드)가 보인다. removed에는 액션(1)만 있다(가족·애니 모험물에 Adventure로 붙었던 액션).

이 단계는 되돌릴 것이 없다.

---

## 6. 백필 apply (한 번에: 새 매핑·키워드·순서·Adventure 정리·vote_count)

```bash
$BACKFILL --apply --report artifacts/genre-expansion-apply.json
```

```bash
node -e "const r=require('./artifacts/genre-expansion-apply.json');console.log({mode:r.mode,ok:r.successful,failed:r.failed.length,insertedGenreLinks:r.insertedGenreLinks,deletedGenreLinks:r.deletedGenreLinks,insertedOttLinks:r.insertedOttLinks,updatedVoteCounts:r.updatedVoteCounts})"
```

✅ `insertedGenreLinks` ≈ dry-run `newGenreLinks`, `deletedGenreLinks` ≈ dry-run `removedGenreLinks`(그 사이 들어온 작품만큼 차이 가능). 작품마다 자동 커밋된다(COMMIT 입력 없음).

```bash
litsql -e "SELECT g.genre_name, COUNT(*) links FROM content_genre cg JOIN genre g ON g.genre_id=cg.genre_id GROUP BY g.genre_name ORDER BY links DESC;
           SELECT COUNT(*) AS without_sort_order FROM content_genre WHERE sort_order IS NULL;
           SELECT (SELECT COUNT(*) FROM content_genre) - (SELECT COUNT(*) FROM content_genre_bak_ge) AS net_genre_links;"
```

✅ 새 장르에 연결이 생겼고, `without_sort_order`가 0에 가깝다(TMDB 조회 실패 작품만 남음).

↩ 롤백 파일 A절 전체(🟥 COMMIT 포함). `content_genre`가 백업과 같아진다.

---

## 7. 재시작 (홈 공통 줄 캐시 비우기)

홈 1~3줄은 카드(장르 문자열 포함)를 6시간 캐시하므로, 바뀐 장르를 바로 보이게 재시작한다.

```bash
pm2 restart litcut-backend --update-env
sleep 3
pm2 logs litcut-backend --lines 20 --nostream | grep -E "Database connection verified|Content schema columns"
```

---

## 8. 확인

### 8-1. 검색 칩(검색 화면 "추천 콘텐츠"와 같은 API)

```bash
curl -s "http://127.0.0.1:$PORT/api/contents?sort=latest&size=20" \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{for(const c of JSON.parse(s).contents)console.log((c.genre||'-')+' | '+(c.genres||'-')+' | '+c.title)})" \
  | tee ~/after_genre_chips.txt
diff ~/before_genre_chips.txt ~/after_genre_chips.txt | head -40
```

✅ 첫 칸(`genre`)이 대표 장르 하나다. 애니가 있으면 애니메이션이 맨 앞이고, 휴먼·드라마는 다른 장르가 없을 때만 앞에 온다.

```bash
curl -s "http://127.0.0.1:$PORT/api/contents?query=%EB%AA%A8%EC%95%84%EB%82%98&size=5" \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{for(const c of JSON.parse(s).contents)console.log(c.releaseYear, c.genres, c.title)})"
```

✅ 2026년 모아나(실사)에 액션이 없다(가족, 판타지, 코미디).

### 8-2. 장르 필터

```bash
for g in 가족 역사·시대극 휴먼·드라마; do
  printf '%s ' "$g"; curl -s -G "http://127.0.0.1:$PORT/api/contents" --data-urlencode "genre=$g" --data-urlencode "size=1" \
    | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).totalElements))"
done
```

✅ 0보다 크다.

### 8-3. 온보딩 노출

```bash
litsql -e "SELECT genre_name FROM genre WHERE is_onboarding_visible = 1 ORDER BY genre_name;"
```

✅ 기존 9개만. 앱에서 온보딩 장르 화면·마이페이지 장르 선택에 새 장르가 보이지 않는지 확인한다.

### 8-4. 기록 탭

앱 테스트 계정으로 기록 탭을 연다(현재 앱은 장르를 그리지 않으므로 화면 변화는 Android 수정 후). API는 아래로 확인한다(토큰 필요, 앱 로그인 후 Charles/Logcat 등에서 확인하거나 생략).

```bash
litsql < scripts/migrations/proposed_verify_recorded_contents_genres_20261023.sql
```

✅ 배포 전보다 `without_genre_pct`가 줄었다(특히 DRAMA).

### 8-5. 정리

```bash
rm ~/.litcut-deploy.cnf
unalias litsql
```

문제가 없으면 며칠 뒤 백업 테이블 삭제:

```sql
DROP TABLE genre_bak_ge, tmdb_genre_mapping_bak_ge, content_genre_bak_ge, content_ott_bak_ge;
```

---

## 전체 되돌리기

1. 데이터: `litsql` 대화형 세션에서 `source scripts/migrations/proposed_rollback_genre_expansion_20261023.sql` → 확인 → 🟥 `COMMIT;`
   - `content_ott`도 되돌리려면(대개 불필요, 새 OTT 연결은 정확한 데이터): `DELETE co FROM content_ott co LEFT JOIN content_ott_bak_ge b ON b.content_id=co.content_id AND b.ott_id=co.ott_id WHERE b.content_id IS NULL;`
2. 코드: `git reset --hard "$PREV"` → `pm2 restart litcut-backend --update-env`
3. 스키마(선택): 롤백 파일 B절 → 재시작
4. 최후 수단: 0-3 RDS 스냅샷 복원
