# 대표 장르·장르 칩·Adventure 매핑 제안 (2026-10-23)

검색 화면 "추천 콘텐츠"(`GET /api/contents?sort=latest&size=20`)의 장르 칩이 하나만, 그것도 엉뚱한 장르로 보이는 문제의 조사와 수정안이다. 코드·DB는 바꾸지 않았다. 결정할 것은 6절.

## 1. 지금 동작

### Android (`login-app-qa-check` `dev` `a2f3d2d`, 읽기만)

- `SearchActivity.kt:141` → `ContentModels.kt:88` `toDisplayGenre()`: `(genres ?: genre)`를 쉼표로 나눠 **첫 항목 하나만** 칩으로 쓴다. 주석에 "피그마: 콘텐츠 유형/연도 칩 옆에 장르 칩 1개"라고 되어 있어 의도된 구현이다.
- `toTypeLabel()`: 장르 문자열 전체에 "animation/애니메이션/애니"가 있으면 유형 칩을 "애니"로 바꾼다.
- 칩 너비는 `sdp(40)` 고정이다(`SearchActivity.kt:335`).
- `genre`/`genres`를 화면에 쓰는 곳은 검색뿐이다. 홈·추천 탭 모델에도 필드는 있지만 표시하지 않는다.

### 서버

- `toApiContent`(`controllers/contentController.js`)에서 `genre`와 `genres`는 **같은 문자열**이다. 대표 장르 하나가 아니라 목록 전체다.
- 그 문자열은 `GROUP_CONCAT(g.genre_name ORDER BY g.genre_name SEPARATOR ', ')`, 즉 **장르 이름의 가나다순**이다(genre_id 최솟값이 아님). 정렬 결과는 `SF` < `공포` < `로맨스` < `스릴러` < `애니메이션` < `액션` < `코미디` < `판타지` < `히어로`.
- 같은 이름순 정렬을 홈 카드(`repositories/homeRepository.js` `HOME_CONTENT_SELECT`)도 쓴다. 챗봇(`services/chatRecommendationService.js:35`)은 정렬이 없다(순서 불정).
- `content_genre`에는 순서 정보가 없다(`content_id`, `genre_id`만).

### 예: 모아나(2026, 실사판)

TMDB 장르(상세 응답 순서): Family, Fantasy, Comedy, Adventure. 매핑 후 Fantasy→판타지, Comedy→코미디, Adventure→액션(오늘 추가한 MOVIE 12 매핑), Family는 매핑 없음.
지금 응답: `"액션, 코미디, 판타지"` → 칩 "액션". TMDB 순서를 따르면 "판타지"가 대표이고, 아래 Adventure 규칙을 쓰면 액션이 붙지 않는다.

## 2. 수정안 A: 대표 장르는 TMDB 순서, 애니메이션이 있으면 애니메이션

### 순서 저장

`content_genre`에 순서 컬럼을 추가한다(MySQL 8.0.29+ INSTANT):

```sql
ALTER TABLE `content_genre` ADD COLUMN `sort_order` smallint unsigned DEFAULT NULL;
```

- 값은 TMDB 상세 `genres` 배열에서의 위치(0부터). 여러 TMDB 장르가 같은 내부 장르로 가면 가장 앞 위치(예: DRAMA 80·9648 → 스릴러).
- NULL은 순서를 모름(백필 전)이고 맨 뒤로 보낸다.
- 대안으로 `content.primary_genre_id` 하나만 저장하는 방법도 있다. 다만 칩 2개(3절)에 쓸 순서가 없으므로 권하지 않는다.

### 백필

`scripts/backfill_tmdb_content_relations.cjs`는 이미 작품마다 TMDB 상세를 읽는다. `sort_order` 컬럼이 있으면 `INSERT IGNORE` 대신 `INSERT ... ON DUPLICATE KEY UPDATE sort_order = VALUES(sort_order)`로 기존 연결의 순서도 채운다(`vote_count`와 같은 방식). 호출 수는 기존과 같다(작품당 2회). 새로 들어오는 작품은 다음 백필 때 채워진다.

### 정렬 규칙(모든 GROUP_CONCAT 공통)

```sql
GROUP_CONCAT(g.genre_name
  ORDER BY (cg.genre_id IN (SELECT m.genre_id FROM tmdb_genre_mapping m WHERE m.tmdb_genre_id = 16)) DESC,
           cg.sort_order IS NULL, cg.sort_order, g.genre_name
  SEPARATOR ', ')
```

1. 애니메이션(TMDB 16에 매핑된 내부 장르)이 있으면 맨 앞에 둔다.
2. 그다음 TMDB 순서(`sort_order`)대로.
3. 순서를 모르면 지금처럼 이름순으로.

### 응답

- `genres`: 위 순서의 목록(형식은 지금과 같은 쉼표 문자열)
- `genre`: `genres`의 첫 항목 하나(대표 장르). 지금은 목록과 같은 값이므로 의미가 바뀐다. Android는 `genres`를 먼저 읽어 영향이 없다. Swagger에 "대표 장르 1개"로 명시한다.
- 적용 위치: `contentController.genreColumnOrNull`, `homeRepository.HOME_CONTENT_SELECT`(홈 줄·추천 탭 카드), `services/homeCards.js`의 `genre`, `chatRecommendationService`.

### 배포 순서

`homeRepository`는 고정 SQL이라 `cg.sort_order`를 쓰는 코드가 컬럼보다 먼저 배포되면 홈 쿼리가 실패한다. **컬럼 추가 → 코드 배포 → 백필** 순서로 한다. 또는 `repositories/contentSchema.js` 감지를 홈에도 써서 컬럼이 없으면 이름순으로 내려가게 한다(코드는 조금 늘지만 순서 제약이 없어짐). 후자를 권장한다.

## 3. 수정안 B: Android 장르 칩 최대 2개

- `genres`를 쉼표로 나눠 **앞 2개까지** 칩으로 보여준다. 서버가 A안 순서로 내려주므로 앱은 순서를 다시 정하지 않는다.
- 유형 칩이 "애니"이고 첫 장르가 "애니메이션"이면, 같은 말이 두 번 나오지 않도록 장르 칩에서 애니메이션을 빼고 다음 장르부터 2개를 쓴다.
- 칩 너비: "애니메이션"(5자)·"코미디" 등이 8sp·40dp에 맞지 않을 수 있다. 장르 칩은 `wrap_content`와 좌우 패딩으로 바꾸고, 한 줄에 다 안 들어가면 두 번째 장르 칩을 생략한다.
- 변경 위치: `ContentModels.kt`의 `toDisplayGenre()` → 목록을 돌려주는 `toDisplayGenres(limit = 2)`로 바꾸고, `SearchItem.genre`를 리스트로 바꾼 뒤 `SearchActivity.chipRow`에서 반복해 그린다.
- 서버 A안 없이 B안만 하면 이름순 앞 2개(예: "SF, 액션")가 나오므로, A안과 함께 적용한다.

## 4. 수정안 C: Adventure는 Family·Animation이 없을 때만 액션

### 근거(TMDB discover, 인기순 Adventure 영화 상위 100편, 2026-10-23)

| 범위 | Family 또는 Animation도 있음 | 그중 Action(28)도 있음 | 규칙 적용 시 액션이 빠지는 작품 |
|---|---:|---:|---:|
| 전체 언어 | 37편 | 8편 | 29편 |
| 한국 원작 | 41편 | 9편 | 32편 |

Adventure 영화의 3분의 1 정도가 가족·애니 모험물이다(모아나, 겨울왕국류). 이 작품들이 온보딩 "액션"을 고른 사용자의 홈 4줄·추천 탭 1번과 검색 칩에 "액션"으로 나온다.

### 표현 방법

`tmdb_genre_mapping`에 조건 컬럼을 추가하는 안을 권장한다(조건이 DB에 보여서 운영자가 확인할 수 있음):

```sql
ALTER TABLE `tmdb_genre_mapping` ADD COLUMN `skip_if_tmdb_genre_ids` varchar(64) DEFAULT NULL;
UPDATE `tmdb_genre_mapping` SET skip_if_tmdb_genre_ids = '10751,16'
WHERE content_type = 'MOVIE' AND tmdb_genre_id = 12 AND genre_id = 1;
```

- 백필: 그 작품의 TMDB 장르에 skip 목록이 하나라도 있으면 그 매핑 행을 쓰지 않는다. Action(28)이 있으면 28→액션으로 여전히 붙는다.
- 추천 탭 1번 discover(`exploreService`): 조건 없는 TMDB 장르(28)와 조건 있는 장르(12)를 나눠, 12는 `without_genres=10751,16`을 붙인 별도 요청으로 받는다(요청 1회 추가, 6시간 캐시).
- 대안: 코드 상수(백필·exploreService 두 곳)로 두는 방법. DDL이 없지만 규칙이 코드에 숨는다.
- 같은 문제가 TV에도 있을 수 있다: DRAMA 10759 Action & Adventure→액션. 가족 모험 시리즈(Family 10751)에도 액션이 붙는다. TV 애니는 TV 기본 제외 장르라 영향이 적다. 같은 규칙(`10751`)을 적용할지 함께 정한다.

### 오늘 이미 들어간 연결 정리

운영에는 오늘 MOVIE 12→액션 매핑과 백필이 적용됐다. 영화의 액션은 TMDB 28 또는 12에서만 오므로 아래 규칙으로 정확히 가릴 수 있다.

- 남길 것: TMDB 장르에 28이 있거나, 12가 있고 10751·16이 모두 없는 영화
- 지울 것: 그 밖의 영화의 액션(genre_id 1) 연결 중 `content_genre_bak_20261023`(배포 때 만든 백업)에 없는 것(오늘 추가분만)

TMDB 장르 확인이 필요하므로, 백필 스크립트에 `--reconcile-genre 1` 같은 dry-run 기본 모드를 추가해 지울 목록을 보고서로 먼저 내고, 확인 후 `--apply`로 지우는 방식을 제안한다(작품당 TMDB 1회).

## 5. 적용 순서(결정 후)

1. C안 조건 컬럼과 MOVIE 12 행 갱신(SQL 제안 파일) → 백필 스크립트 조건 지원 → 오늘 추가분 정리(dry-run → apply)
2. A안 `content_genre.sort_order` 컬럼 → 서버 정렬·`genre` 대표 장르(스키마 감지로 컬럼 유무 대응) → 백필로 순서 채우기
3. B안 Android 칩 2개(A안 배포 후)
4. Swagger: `genre`(대표 1개)·`genres`(정렬 규칙) 설명 갱신, `openapi.json` 재생성

## 6. 정할 것

1. 대표 장르 규칙: TMDB 순서 우선 + 애니메이션 우선(A안) 확정 여부
2. 순서 저장: `content_genre.sort_order`(권장) / `content.primary_genre_id`
3. `genre` 필드를 대표 1개로 바꾸는 것(Android 영향 없음, Swagger 변경)
4. Adventure 조건: DB 컬럼(권장) / 코드 상수. TV 10759에도 Family 조건을 적용할지
5. 오늘 추가된 Adventure 유래 액션 연결 정리 여부
6. Android 칩 2개와 칩 너비 변경(디자인 확인)
