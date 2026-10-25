# 운영 적용 절차: 영화 장르 매핑 + vote_count (2026-10-23)

EC2에서 위에서부터 그대로 따라 하는 순서다. 모든 명령은 `/home/ubuntu/LITCUT_Backend`에서 실행한다. DB 접속 정보(RDS 호스트 포함)는 `.env`에서 읽고, 화면이나 명령줄에 비밀번호를 쓰지 않는다.

적용 내용

- `tmdb_genre_mapping`: MOVIE 12 Adventure→액션(1), 80 Crime→스릴러(6), 9648 Mystery→스릴러(6)
- 기존 작품의 `content_genre` 채우기(백필)
- `content.vote_count` 컬럼 추가와 채우기 → `GET /api/contents?sort=rating`이 50표 미만 작품을 뺀다

표시

- 🟥 **COMMIT** : 직접 `COMMIT;`을 입력해야 반영되는 곳
- ✅ 확인 : 다음 단계로 넘어가기 전에 볼 것
- ↩ 되돌리기 : 그 단계를 취소하는 방법

---

## 0. 준비 (5분)

```bash
cd /home/ubuntu/LITCUT_Backend
git branch --show-current          # 배포 브랜치 확인
git status --short                 # 비어 있어야 함(서버에서 직접 고친 파일 없음)
git log --oneline -1               # 지금 커밋 기록(되돌릴 때 씀) → 아래 PREV에 적어 둔다
PREV=$(git rev-parse HEAD); echo "$PREV"
mysql --version                    # 없으면: sudo apt-get update && sudo apt-get install -y mysql-client
```

배포 브랜치가 `feature/qa-1018`이 아니면, 이 작업 커밋(`9831cac` 이후)이 그 브랜치에 merge돼 있어야 한다.

RDS 스냅샷: AWS 콘솔 → RDS → 해당 DB → Actions → Take snapshot(이름 예: `login-db-before-20261023`). 완료될 때까지 기다린다.

---

## 1. git pull

```bash
git fetch origin
git log --oneline HEAD..origin/$(git branch --show-current)   # 들어올 커밋 확인
git pull --ff-only
git diff --stat "$PREV" HEAD -- package.json package-lock.json   # 출력이 있으면 다음 줄 실행
# npm ci --omit=dev
ls scripts/migrations/proposed_add_movie_genre_mappings_20261023.sql \
   scripts/migrations/proposed_add_content_vote_count.sql \
   scripts/write_mysql_client_config.cjs
```

이 단계에서는 앱을 재시작하지 않는다. 실행 중인 앱은 7단계 전까지 이전 코드로 동작한다.

MySQL 접속 파일을 만든다(`.env`에서 읽음, 권한 600, 작업 끝나면 지운다):

```bash
node scripts/write_mysql_client_config.cjs ~/.litcut-deploy.cnf
alias litsql='mysql --defaults-extra-file=$HOME/.litcut-deploy.cnf login_db'
litsql -N -e "SELECT @@hostname, DATABASE(), @@port"
```

✅ 확인: `login_db`, `3306`이 나온다. 첫 번째 값(@@hostname, 예: `ip-10-...`)을 적어 둔다. 백필의 `--confirm-server` 값이다.

```bash
DBHOST=$(node -e "require('./config/env').loadEnv(); process.stdout.write(process.env.DB_HOST)")
DBSERVER=$(litsql -N -e "SELECT @@hostname")
echo "$DBSERVER"     # 호스트 이름은 비밀값이 아니지만 공유하지는 않는다
BACKFILL="node scripts/backfill_tmdb_content_relations.cjs --target deployment --confirm-host $DBHOST --confirm-server $DBSERVER --confirm-db login_db"
```

작품 수(백필 시간 계산용)와 배포 전 상태를 기록한다:

```bash
litsql -e "SELECT COUNT(*) AS active_contents FROM content WHERE deleted_at IS NULL;"
PORT=$(grep -E '^PORT=' .env | cut -d= -f2); PORT=${PORT:-3000}   # .env에 PORT가 없으면 3000
curl -s "http://127.0.0.1:$PORT/api/contents?sort=rating&size=10" \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{for(const c of JSON.parse(s).contents)console.log(c.voteAverage, c.title)})" \
  | tee ~/before_rating_top10.txt
```

### 백필 TMDB 호출 수와 시간

백필 한 번은 활성 작품마다 TMDB를 **2회**(상세 1 + 시청 OTT 1, KR OTT 매핑이 있으므로) 순서대로 부르고, 호출 간격은 최소 0.25초다. 작품당 DB 조회 1~3회가 더해진다.

| 활성 작품 수 N | TMDB 호출 | 예상 시간(한 번) |
|---|---:|---:|
| 300 | 600 | 약 2.5~4분 |
| 500 | 1,000 | 약 4~6분 |
| 1,000 | 2,000 | 약 8~12분 |

계산식: 호출 = 2 × N, 시간 ≈ N × 0.5~0.7초. 이 절차에서 백필은 4번 돈다(장르 dry-run, 장르 apply, vote_count dry-run, vote_count apply). TMDB 호출 제한(초당 약 40~50회)보다 훨씬 느리게 보내므로 429는 예상하지 않는다. 실패한 작품은 보고서의 `failed`에 남고 나머지는 계속 진행된다.

선택: 3단계(장르 apply)를 5단계(컬럼 추가) 뒤로 미루면 apply 한 번으로 장르와 vote_count를 함께 채울 수 있다(백필 4번 → 3번). 아래는 요청한 순서대로 적었다.

---

## 2. 장르 매핑 INSERT

사전 확인(읽기 전용, 파일 끝이 ROLLBACK이라 아무것도 바뀌지 않음):

```bash
litsql < scripts/migrations/proposed_verify_movie_genre_mappings_20261023.sql
```

✅ 확인

- `액션`=1, `스릴러`=6
- MOVIE 12/80/9648 매핑이 아직 없다(두 번째 결과가 빈 목록). 이미 있으면 이 단계는 건너뛰어도 된다(INSERT가 0행).

백업 테이블(되돌리기용):

```bash
litsql -e "CREATE TABLE tmdb_genre_mapping_bak_20261023 AS SELECT * FROM tmdb_genre_mapping;
           CREATE TABLE content_genre_bak_20261023 AS SELECT * FROM content_genre;
           CREATE TABLE content_ott_bak_20261023 AS SELECT * FROM content_ott;"
```

INSERT는 **대화형으로** 실행한다(`litsql < 파일`로 넣으면 세션이 끝나며 롤백된다):

```bash
litsql
```

```sql
source scripts/migrations/proposed_add_movie_genre_mappings_20261023.sql
-- 마지막 SELECT 결과가 아래 3행인지 확인:
--   MOVIE | 12   | 1 | Adventure
--   MOVIE | 80   | 6 | Crime
--   MOVIE | 9648 | 6 | Mystery
```

🟥 **COMMIT** — 3행이 맞으면 같은 mysql 세션에서:

```sql
COMMIT;
exit
```

3행이 아니면 `ROLLBACK;` 후 `exit`, 진행을 멈춘다.

✅ 확인

```bash
litsql -e "SELECT content_type, tmdb_genre_id, genre_id FROM tmdb_genre_mapping WHERE content_type='MOVIE' AND tmdb_genre_id IN (12,80,9648);"
```

↩ 되돌리기

```bash
litsql -e "DELETE FROM tmdb_genre_mapping WHERE content_type='MOVIE' AND tmdb_genre_id IN (12,80,9648) AND genre_id IN (1,6)
           AND (content_type, tmdb_genre_id, genre_id) NOT IN (SELECT content_type, tmdb_genre_id, genre_id FROM tmdb_genre_mapping_bak_20261023);"
```

(`NOT IN` 조건 때문에 백업 테이블에 있던 원래 행은 지우지 않는다.)

---

## 3. 장르 백필 dry-run (영향 작품 수 확인, 쓰기 없음)

```bash
mkdir -p artifacts
$BACKFILL --report artifacts/genre-backfill-dryrun.json
node -e "const r=require('./artifacts/genre-backfill-dryrun.json');console.log({mode:r.mode,contents:r.contentCount,ok:r.successful,failed:r.failed.length,tmdbRequests:r.requests,newGenreLinks:r.newGenreLinks,contentsWithNewGenres:r.contentsWithNewGenres,byGenreId:r.newGenreLinksByGenreId,voteCountColumn:r.voteCountColumn})"
```

✅ 확인

- `mode: 'DRY_RUN'`, `failed`가 0이거나 아주 적다(실패 사유는 `r.failed`).
- `contentsWithNewGenres` = **이번에 장르가 새로 붙을 작품 수**, `newGenreLinks` = 새로 생길 연결 수, `byGenreId`의 `1`(액션)·`6`(스릴러)가 이번 매핑의 효과다. 다른 장르 id도 보이면, 지금까지 백필이 안 된 작품의 기존 매핑분이 함께 채워지는 것이다(정상).
- `voteCountColumn: false`(아직 컬럼 없음).

이 단계는 되돌릴 것이 없다(쓰기 없음).

---

## 4. 장르 백필 apply

```bash
$BACKFILL --apply --report artifacts/genre-backfill-apply.json
node -e "const r=require('./artifacts/genre-backfill-apply.json');console.log({mode:r.mode,ok:r.successful,failed:r.failed.length,insertedGenreLinks:r.insertedGenreLinks,insertedOttLinks:r.insertedOttLinks})"
```

작품마다 자동 커밋된다(이 스크립트는 COMMIT을 직접 할 필요가 없다). `content_ott`의 빠진 연결도 같은 실행에서 `INSERT IGNORE`로 채워진다.

✅ 확인

```bash
litsql -e "SELECT g.genre_name, COUNT(DISTINCT cg.content_id) AS movies
           FROM content_genre cg JOIN content c ON c.content_id=cg.content_id AND c.content_type='MOVIE' AND c.deleted_at IS NULL
           JOIN genre g ON g.genre_id=cg.genre_id WHERE g.genre_id IN (1,6) GROUP BY g.genre_name;
           SELECT (SELECT COUNT(*) FROM content_genre) - (SELECT COUNT(*) FROM content_genre_bak_20261023) AS added_genre_links,
                  (SELECT COUNT(*) FROM content_ott) - (SELECT COUNT(*) FROM content_ott_bak_20261023) AS added_ott_links;"
```

`added_genre_links`가 3단계의 `newGenreLinks`와 같거나 비슷하면 정상이다(그 사이 새 작품이 들어오면 약간 다를 수 있음).

↩ 되돌리기(이번에 추가된 연결만 지움)

```bash
litsql -e "DELETE cg FROM content_genre cg LEFT JOIN content_genre_bak_20261023 b ON b.content_id=cg.content_id AND b.genre_id=cg.genre_id WHERE b.content_id IS NULL;
           DELETE co FROM content_ott co LEFT JOIN content_ott_bak_20261023 b ON b.content_id=co.content_id AND b.ott_id=co.ott_id WHERE b.content_id IS NULL;"
```

---

## 5. vote_count 컬럼 추가

이 파일은 `ALTER TABLE`이라 **자동 커밋**된다(COMMIT 입력 없음). 파일로 넣어도 된다.

```bash
litsql < scripts/migrations/proposed_add_content_vote_count.sql
```

✅ 확인: 첫 결과 `vote_count_column` = 0(추가 전), 마지막 `without_vote_count` = 활성 작품 수(아직 비어 있음).

```bash
litsql -e "SHOW COLUMNS FROM content LIKE 'vote_count';"
```

실행 중인 앱(이전 코드)은 이 컬럼을 쓰지 않으므로 영향이 없다.

↩ 되돌리기

```bash
litsql -e "ALTER TABLE content DROP COLUMN vote_count;"
```

7단계(재시작) 뒤에 되돌리면 앱을 한 번 더 재시작해야 한다(새 코드가 시작할 때 컬럼 목록을 읽어 둔다).

---

## 6. vote_count 백필

dry-run:

```bash
$BACKFILL --report artifacts/votecount-dryrun.json
node -e "const r=require('./artifacts/votecount-dryrun.json');console.log({mode:r.mode,voteCountColumn:r.voteCountColumn,proposedVoteCounts:r.proposedVoteCounts,contents:r.contentCount,failed:r.failed.length,newGenreLinks:r.newGenreLinks})"
```

✅ 확인: `voteCountColumn: true`, `proposedVoteCounts`가 `contents`와 거의 같다. `newGenreLinks`는 0에 가깝다(4단계에서 채움).

apply:

```bash
$BACKFILL --apply --report artifacts/votecount-apply.json
node -e "const r=require('./artifacts/votecount-apply.json');console.log({mode:r.mode,updatedVoteCounts:r.updatedVoteCounts,failed:r.failed.length})"
litsql -e "SELECT COUNT(*) AS without_vote_count FROM content WHERE deleted_at IS NULL AND vote_count IS NULL;
           SELECT COUNT(*) AS rating_candidates FROM content WHERE deleted_at IS NULL AND vote_count >= 50;"
```

✅ 확인: `without_vote_count`가 0에 가깝다(실패한 작품만 남음). `rating_candidates`가 평점순에 나올 수 있는 작품 수다.

↩ 되돌리기

```bash
litsql -e "UPDATE content SET vote_count = NULL;"
```

---

## 7. pm2 restart

```bash
pm2 restart litcut-backend --update-env
sleep 3
pm2 logs litcut-backend --lines 30 --nostream
```

✅ 확인: `Database connection verified.` 다음 줄에 `Content schema columns: content=14, genre=2, content_genre=2, ...`가 보이고 오류가 없다. `content`가 14보다 작거나 `none`이면, 또는 `content_schema_detection_empty`/`content_schema_detection_failed` 경고가 있으면 `GET /api/contents`의 정렬·필터·평점 값이 빠진다(2026-10-23 수정 전 버그와 같은 증상).

참고(2026-10-23 배포 후 수정): `GET /api/contents`의 스키마 감지가 MySQL 8의 대문자 information_schema 키(`TABLE_NAME`, `COLUMN_NAME`)를 읽지 못해, 모든 선택 컬럼을 없다고 판단하고 있었다(평점·인기 값 null, 평점·인기순이 최신순으로, 장르·플랫폼 필터 무시, vote_count 하한 미적용). `repositories/contentSchema.js`로 고쳤고, 이 커밋이 들어간 뒤 `git pull` → `pm2 restart`만 하면 된다(DB 작업 없음).

↩ 되돌리기(코드)

```bash
git reset --hard "$PREV"
# package.json이 바뀌었었다면: npm ci --omit=dev
pm2 restart litcut-backend --update-env
```

DB 변경(2~6단계)은 이전 코드에서도 문제없다(이전 코드는 vote_count와 새 매핑을 읽지 않거나 무시한다). DB까지 되돌리려면 각 단계의 ↩를 6→2 순서로 실행한다. 최후 수단은 0단계의 RDS 스냅샷 복원이다.

---

## 8. 배포 후 확인

### 8-1. 평점순 1위가 투표 수 적은 작품이 아닌지

```bash
PORT=$(grep -E '^PORT=' .env | cut -d= -f2); PORT=${PORT:-3000}   # 0단계와 같은 값
curl -s "http://127.0.0.1:$PORT/api/contents?sort=rating&size=10" \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{for(const c of JSON.parse(s).contents)console.log(c.voteAverage, c.title)})" \
  | tee ~/after_rating_top10.txt
diff ~/before_rating_top10.txt ~/after_rating_top10.txt
litsql -e "SELECT title, vote_average, vote_count FROM content WHERE deleted_at IS NULL AND vote_count >= 50 ORDER BY vote_average DESC, release_year DESC LIMIT 5;
           SELECT title, vote_average, vote_count FROM content WHERE deleted_at IS NULL AND vote_count < 50 ORDER BY vote_average DESC LIMIT 5;"
```

✅ 확인: API 상위 10개가 첫 번째 SQL(50표 이상) 순서와 같고, 두 번째 SQL(50표 미만 고평점, 예: 10.0)의 작품은 API에 없다.

### 8-2. 온보딩 장르 줄에 작품이 늘었는지

DB 기준(4단계 확인 쿼리와 같음, 배포 전 값은 2단계 verify 파일의 C 결과):

```bash
litsql -e "SELECT g.genre_name, c.content_type, COUNT(DISTINCT cg.content_id) AS contents
           FROM content_genre cg JOIN content c ON c.content_id=cg.content_id AND c.deleted_at IS NULL
           JOIN genre g ON g.genre_id=cg.genre_id GROUP BY g.genre_name, c.content_type ORDER BY g.genre_name, c.content_type;"
```

앱 기준: 온보딩에서 액션 또는 스릴러를 고른 테스트 계정으로 로그인 → 홈 "{닉네임}님이 좋아하는 액션/스릴러 작품" 줄과 추천 탭 첫 섹션 "{닉네임}님 취향의 액션/스릴러"에 작품이 채워지는지 본다(배포 전 비어 있었거나 적었던 계정이면 차이가 잘 보인다).

### 8-3. 그 밖의 확인

```bash
curl -s "http://127.0.0.1:$PORT/health"; echo
curl -s -o /dev/null -w "%{http_code}\n" "http://127.0.0.1:$PORT/api-docs/"
```

Android: 로그인 → 홈 → 추천 탭 → 검색(평점순 정렬 화면이 있으면) → 상세.

### 8-4. 정리

```bash
rm ~/.litcut-deploy.cnf
unalias litsql
# 문제가 없으면 며칠 뒤 백업 테이블 삭제:
#   DROP TABLE tmdb_genre_mapping_bak_20261023, content_genre_bak_20261023, content_ott_bak_20261023;
```

`artifacts/*.json` 보고서에는 content_id와 TMDB id가 들어 있다(개인정보 없음). 기록용으로 두거나 지운다.

---

## TODO (이번 배포 범위 밖)

- [ ] **장르 백필 정기 실행(cron)**: 서버 이전 후 설정한다. TMDB에서 새로 들어온 작품은 백필 전까지 `content_genre`·`vote_count`가 비어 있어 장르 줄·평점순에 나오지 않는다. 예: 매일 새벽 `$BACKFILL --apply --report artifacts/backfill-$(date +%F).json`(`.env`는 스크립트가 읽고, `--confirm-*` 값은 crontab에 고정). 실행 시간은 작품 수 × 0.5~0.7초.
- [ ] **`contentController.createContent`의 장르 자동 생성 코드 제거 또는 차단**: TMDB 장르 이름으로 `genre` 행을 만드는 `INSERT IGNORE INTO genre`가 남아 있다. 지금은 라우트에 연결되지 않아 동작하지 않지만(`POST /contents`는 항상 403), 연결되면 영문 장르가 온보딩에 바로 노출된다(`docs/GENRE_EXPANSION_PROPOSAL.md` 4절).
