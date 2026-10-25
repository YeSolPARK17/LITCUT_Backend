# 내부 장르 확장 계획 (2026-10-23)

**결정(2026-10-23) 후 구현 완료.** 1. DRAMA 10768 → 역사·시대극(MOVIE 10752는 전쟁) 2. TV 사극 키워드는 좁은 묶음 3. 휴먼·드라마는 대표 장르 정렬에서 맨 뒤 4. 온보딩 저장에 숨긴 장르 id는 400(저장된 값은 그대로) 5. Codex writer는 장르 연결을 하지 않고 백필이 유일한 경로. 운영 적용: `docs/DEPLOY_GENRE_EXPANSION.md`, 앱 전달: `docs/FRONT_GENRE_CHIPS.md`.

확정 사항: 새 장르는 온보딩·마이페이지 선택에 노출하지 않고, 장르 칩·검색 필터·추천 계산에만 쓴다. 운영 DB 실행은 담당자가 한다.
SQL 세 파일은 로컬에서 별도 테스트 DB를 만들어 실행·재실행·되돌리기까지 확인했다(아래 6절). 코드는 아직 바꾸지 않았다.

| 파일 | 내용 | 커밋 방식 |
|---|---|---|
| `scripts/migrations/proposed_genre_expansion_schema_20261023.sql` | 컬럼 3개 + 키워드 매핑 테이블 | DDL 자동 커밋 |
| `scripts/migrations/proposed_genre_expansion_data_20261023.sql` | 새 장르 6개, 매핑 10개, Adventure 조건, 키워드 10개 | 대화형 세션 + 직접 `COMMIT;` |
| `scripts/migrations/proposed_rollback_genre_expansion_20261023.sql` | 백업 테이블 기준 데이터 원복(+선택: 스키마 원복) | 직접 `COMMIT;` |
| `scripts/migrations/proposed_verify_recorded_contents_genres_20261023.sql` | 기록 작품 중 장르 없는 비율(읽기 전용) | — |

## 1. 스키마

| 변경 | 이유 |
|---|---|
| `genre.is_onboarding_visible tinyint(1) NOT NULL` — 추가 시 DEFAULT 1(기존 9개가 바로 1), 직후 DEFAULT 0 | 온보딩 비노출. 기존 장르가 0인 순간이 없음 |
| `content_genre.sort_order smallint unsigned NULL` | TMDB 장르 순서(0부터). NULL은 모름 → 뒤로 |
| `tmdb_genre_mapping.skip_if_tmdb_genre_ids varchar(64) NULL` | 조건부 매핑. MOVIE 12 Adventure→액션에 `'10751,16'` |
| 새 테이블 `tmdb_keyword_genre_mapping(content_type, tmdb_keyword_id, genre_id, source_name)` | TV 로맨스·사극처럼 장르로는 못 찾는 분류 |

모든 새 컬럼은 NULL 허용이거나 기본값이 있어, 옛 컬럼만 쓰는 INSERT(앱, Codex writer)가 그대로 동작한다.

## 2. 새 장르와 매핑 (데이터 SQL)

| 내부 장르(온보딩 비노출) | TMDB 장르 | TMDB 키워드(DRAMA) |
|---|---|---|
| 휴먼·드라마 | MOVIE 18, DRAMA 18 | — |
| 가족 | MOVIE 10751, DRAMA 10751 | — |
| 역사·시대극 | MOVIE 36 | sageuk 276158, joseon dynasty (1392–1910) 232421, goryeo dynasty 250198, korean history 240776, historical drama 192772 |
| 전쟁 | MOVIE 10752, DRAMA 10768(결정 필요, 3절) | — |
| 다큐 | MOVIE 99, DRAMA 99 | — |
| 음악 | MOVIE 10402 | — |
| 로맨스(기존 2) | (기존 MOVIE 10749) | romance 9840, first love 157303, love triangle 128, romantic comedy 386551, office romance 182325 (`config/emotionMapping.json` 설렘과 같은 ID) |

범죄·미스터리는 지금처럼 스릴러다. 키워드 ID는 모두 TMDB `/search/keyword` 정확 일치로 확인했다.

## 3. 데이터 확인 결과와 결정 필요 사항

**DRAMA 10768 War & Politics**: 한국 TV에서는 대부분 사극이다. 한국어 원작 인기순 상위가 설강화, 기황후, 주몽, 연인, 달의 연인, 태조 왕건, 구르미 그린 달빛, 천추태후, 용의 눈물, 고려 거란 전쟁이다(전체 54편). 전체 언어로는 홈랜드·바이킹스 같은 정치·군사물이다. 요청대로 "전쟁"에 연결하면 한국 사극이 "전쟁" 칩으로 보인다. **권장: DRAMA 10768 → 역사·시대극**(데이터 SQL에 표시한 한 줄만 바꾸면 됨). 해외 정치 드라마가 역사·시대극으로 보이는 쪽이 덜 어색하다고 판단했다. 영화 War 10752·History 36은 한국 작품도 의도대로다(모가디슈, 서울의 봄, 명량, 택시운전사).

**TV 사극 키워드**: 장르만으로는 대장금·킹덤·이산·동이·육룡이 나르샤·철인왕후 등에 10768이 없다. 키워드로 보완할 수 있다.

| 묶음 | 키워드 | 한국 TV 결과 | 10768 없이 키워드로만 더해지는 작품(상위 20 중) |
|---|---|---:|---|
| 좁은 묶음(데이터 SQL 기본) | sageuk, joseon dynasty, goryeo dynasty, korean history, historical drama | 172편 | 스캔들, 도깨비, 대장금, 이산, 동이, 폭군의 셰프, 푸른 바다의 전설, 멋진 신세계, 킹덤, 육룡이 나르샤, 명성황후, 화랑, 조선로코-녹두전, 철인왕후, 대왕 세종 |
| 넓은 묶음 | + historical fiction 12995, period drama 15060 | 204편 | 위에 더해 환혼, 미스터 션샤인, 제왕의 딸 수백향 |

좁은 묶음에도 판타지 사극물(도깨비, 푸른 바다의 전설)이 들어오지만, 모두 조선·고려 시대 장면이 있는 작품이다. 해를 품은 달처럼 키워드도 10768도 없는 작품은 여전히 빠진다.

**휴먼·드라마(18)의 대표 장르 문제**: 한국어 TV 8,493편 중 3,154편(37%)에 Drama(18)가 붙고, 보통 첫 번째 장르다. TMDB 순서만 따르면 한국 드라마 칩 대부분이 "휴먼·드라마"가 된다. **권장 정렬: 애니메이션 → 휴먼·드라마를 뺀 장르(TMDB 순서) → 키워드로 붙은 장르 → 휴먼·드라마**. 휴먼·드라마는 다른 장르가 없을 때만 대표가 된다.

## 4. 코드 변경 계획

### 백필(`scripts/backfill_tmdb_content_relations.cjs`) — 한 번 실행으로 전부

- 작품당 TMDB **1회**: 상세에 `append_to_response=keywords,watch/providers`(지금은 상세+OTT 2회). 시간이 절반으로 준다.
- 조건부 매핑: `skip_if_tmdb_genre_ids`에 있는 TMDB 장르가 하나라도 있으면 그 행을 쓰지 않는다.
- 키워드 매핑: TV는 `keywords.results`, 영화는 `keywords.keywords`에서 `tmdb_keyword_genre_mapping`과 일치하는 내부 장르를 붙인다.
- 순서: TMDB 장르 위치를 `sort_order`로 쓰고, 키워드로 붙은 장르는 100+순번. `INSERT ... ON DUPLICATE KEY UPDATE sort_order = VALUES(sort_order)`로 기존 연결의 순서도 채운다(컬럼이 없으면 지금처럼 `INSERT IGNORE`).
- Adventure 정리(reconcile): 조건부 매핑이 있는 장르(지금은 액션)에 한해, 현재 규칙으로 근거가 없는 연결을 지운다. MOVIE 액션은 TMDB 28이 있거나, 12가 있고 10751·16이 모두 없을 때만 남긴다. 보고서에 `removedGenreLinks`와 장르별 수를 남기고, dry-run이 기본이다. 되돌리기는 배포 0단계의 `content_genre_bak_ge`.
- `vote_count`도 같은 실행에서 갱신된다(이미 있는 기능).

### 서버

| 대상 | 변경 |
|---|---|
| 온보딩 options(온보딩·마이페이지 목록) | `WHERE is_onboarding_visible = 1`. 컬럼이 없으면 지금처럼 전체(스키마 감지) |
| 온보딩 저장 | 비노출 장르 id는 400. 이미 저장된 선호 장르는 손대지 않는다(조회는 그대로) |
| 장르 목록 문자열 | 공통 SQL 조각 하나로 통일: 정렬은 3절 권장안, `sort_order`가 없으면 이름순. 적용 대상은 검색(`contentController`), 홈·추천 탭 카드(`homeRepository`), 기록 탭(`recordController`), 챗봇 |
| `genre` / `genres` | `genres` = 정렬된 목록, `genre` = 첫 항목(대표 1개). 지금은 둘 다 목록이다. Android는 `genres`를 먼저 읽으므로 영향 없음 |
| 기록 탭 `GET /api/records/contents` | `genre`, `genres` 추가(검색과 같은 형식·기준) |
| 추천 탭 1번 discover | 액션 영화: 28은 그대로, 12는 `without_genres=10751,16`을 붙인 별도 요청 |
| 검색 장르 필터 | 이름 기준이라 `?genre=가족` 등이 그대로 동작 |
| 스키마 감지 | `repositories/contentSchema.js`를 홈·기록·온보딩 쿼리에도 써서 컬럼 유무로 SQL을 고른다(배포 순서가 꼬여도 지금처럼 동작) |
| Swagger | 기록 탭 응답에 `genre`/`genres`, `genre`=대표 1개 설명, 온보딩 options는 노출 장르만이라는 설명. `openapi.json` 재생성 |

테스트: 백필(조건부·키워드·순서·reconcile, dry-run/apply), 정렬 SQL(애니 우선·휴먼·드라마 후순위·컬럼 없음), 온보딩 노출 필터(컬럼 유무), 저장 검증, 기록 탭 응답, 추천 탭 discover 분리, 라우트-Swagger.

## 5. 기록 탭(아카이빙) 조사 결과 (Android는 읽기만, `dev` `a2f3d2d`)

- API: `GET /api/records/contents`(`RecordRepository.kt:323`). 서버 응답(`recordController.js` 기록 콘텐츠 목록)에 **장르 필드가 없다.**
- Android도 장르를 받지도 그리지도 않는다.
  - `network/RecordModels.kt:148-162` `RecordedContentDto`: genre 필드 없음
  - `archive/MainActivity.kt:80-90` `toArchiveItem()`: genre를 채우지 않음
  - `common/ArchiveModels.kt:21` `ArchiveItem.genre`: 기본값이 **더미 "사극"**이다. 나중에 이 필드를 그리면 모든 작품에 "사극"이 뜨므로, 응답 값으로 채우거나 기본값을 ""로 바꿔야 한다
  - `archive/ArchiveWatchingView.kt:126-131`: 유형·연도 칩만 그림
  - `archive/ArchiveCompletedView.kt`: 포스터 그리드라 칩이 없음
- 서버에 필드를 추가한 뒤 Android에서 DTO 필드, `toArchiveItem`, Watching 화면 칩을 추가한다(검색과 같은 칩 규칙, `GENRE_DISPLAY_PROPOSAL.md` 3절).
- 운영 비율 확인: `proposed_verify_recorded_contents_genres_20261023.sql`. C절의 분류에서 `DRAMA_ONLY`(TMDB 장르가 Drama 18뿐인 작품)가 많으면 이번 휴먼·드라마 추가로 해결되는 부분이다. 로컬 결과는 기록된 5편 중 2편(영화)이 장르 없음이었다.

## 6. 운영 적용 순서 (구현 후 `docs/DEPLOY_GENRE_EXPANSION.md`로 작성)

요청 순서에서 **재시작을 컬럼 추가 직후로 앞당긴다.**
- 이유: 장르 INSERT 뒤에 옛 코드가 돌고 있으면, 옛 온보딩 목록 쿼리가 새 장르 6개를 그대로 노출한다.
- 새 코드는 컬럼이 있어도 데이터가 없으면 지금처럼 동작하므로, 먼저 재시작해도 안전하다.

0. 백업: RDS 스냅샷, `genre_bak_ge`·`tmdb_genre_mapping_bak_ge`·`content_genre_bak_ge`
1. `git pull`(재시작 안 함)
2. 스키마 SQL(자동 커밋)
3. `pm2 restart`: 온보딩 필터·스키마 감지가 새 컬럼을 인식
4. 데이터 SQL(대화형 + 🟥 COMMIT)
5. 백필 dry-run(새 연결 수·장르별·삭제될 액션 연결 수 확인)
6. 백필 apply — **한 번**(새 매핑 + 키워드 + 순서 + Adventure 정리 + vote_count)
7. `pm2 restart`: 홈 공통 줄 캐시(6시간)에 남은 옛 장르 문자열을 비우기 위해
8. 확인: 온보딩 장르 9개 그대로, 검색 칩(모아나 2026이 판타지/코미디), 기록 탭 장르, `?genre=가족`

백필은 dry-run 1회 + apply 1회다. TMDB 호출은 작품당 1회로, 692편이면 회당 약 3~4분이다. 문서는 오늘 문서처럼 블록별 명령, 🟥 COMMIT 표시, 단계별 확인·되돌리기로 쓴다.

## 7. Codex(feat/tfidf-pipeline) 영향 (읽기만 확인, `LITCUT_Backend_tfidf` `0aeca6a`)

- **TF-IDF GENRE 그룹: 영향 없음.** `recommendation/algorithm/preview_tmdb_features.py`의 genres 문서가 TMDB 원본 장르 ID(`genreid_<id>`)로 만들어지고 내부 장르를 쓰지 않는다.
- **writer(`recommendation/writers/plans.js:115,150`): 영향 있음.** 시드 작품의 `content_genre`를 `tmdb_genre_mapping`으로 직접 INSERT한다(로컬 시험 전용, loopback만 허용).
  - 새 매핑은 자동으로 반영된다.
  - `skip_if_tmdb_genre_ids`를 모르므로 가족·애니 모험물에 액션을 다시 붙인다.
  - 키워드 매핑(TV 로맨스·사극)과 `sort_order`는 적용되지 않는다. `sort_order`가 NULL이면 이름순 뒤로 간다.
  - 운영에 쓰기 전에 조건 컬럼을 따르거나, 장르 연결은 백필에 맡기도록 Codex와 맞춰야 한다.
- **스키마 점검(`recommendation/writers/schema.js`):** 필요한 컬럼이 있는지만 확인하므로 컬럼 추가로 실패하지 않는다. 새 컬럼은 NULL 허용이나 기본값이라 Codex INSERT도 그대로 된다. `genre` 행은 Codex가 넣지 않는다.
- **`recommendation/integration/preparedRecommendationRead.js:36`:** 장르 문자열을 정렬 없이 만든다(표시용). 대표 장르 규칙과 맞추려면 4절의 공통 SQL 조각을 쓰도록 Codex에 알린다.

## 8. 정할 것

1. DRAMA 10768: 전쟁(요청) / **역사·시대극(권장)**
2. TV 사극 키워드: **좁은 묶음(권장, 기본)** / 넓은 묶음
3. 휴먼·드라마 후순위 정렬(권장) 적용 여부
4. 온보딩 저장 시 비노출 장르 id를 400으로 막을지(권장) 무시할지
5. Codex writer의 장르 연결 처리 방식(조건 컬럼 지원 / 백필에 맡김)
