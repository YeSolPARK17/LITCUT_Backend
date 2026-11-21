# 프론트 전달: 홈 5줄 + 추천 탭 (2026-10-23)

대상 API

- `GET /api/home?layout=rows` (기존 홈에 `rows` 필드 추가)
- `GET /api/recommendations/explore` (신규, 추천 탭 "나를 위한 추천")

둘 다 Bearer 인증이 필요하다. 전체 계약은 Swagger(`/api-docs`)의 `HomeRow`, `ExploreSection`이고, 서버 설계는 `HOME_ROWS_EXPLORE_DESIGN.md`에 있다. 아래 예시는 로컬 실행에서 받은 실제 응답을 줄인 것이다(닉네임은 치환).

## 1. 하위 호환

- `GET /api/home`(파라미터 없음) 응답은 **이전과 똑같다.** 지금 배포된 앱은 수정 없이 동작한다.
- `?layout=rows`를 붙이면 기존 필드는 그대로 두고 `rows`만 추가된다. 새 앱은 `rows`가 있으면 줄 화면으로 그리고, 없으면(이전 서버) 지금 화면으로 그린다.
- 기존 필드(`recommendedMovies`, `recommendedDramas`, `newContents`, `recentRecord` 등)는 구버전 앱 비율이 줄어들면 서버에서 제거한다. 제거 전에 따로 공지한다.
- 추천 탭은 새 API다. 지금 쓰는 `GET /api/contents?sort=popularity|rating` 두 번 호출을 이 API 하나로 바꾼다. `/api/contents`는 검색용으로 그대로 남는다.

## 2. 홈: `GET /api/home?layout=rows`

`rows`는 항상 5개이고 순서가 고정이다.

| 순서 | key | 제목(서버가 줌) | 내용 |
|---|---|---|---|
| 1 | `POPULAR` | 많이 찾는 콘텐츠를 모아봤어요 | TMDB 인기 영화·TV. 한국 작품을 먼저 채움 |
| 2 | `NOW_PLAYING` | 지금 극장에서 만나볼 수 있는 영화 | 국내 상영 중 영화 |
| 3 | `ON_AIR` | 지금 방영 중인 시리즈 | 최근 7일 방영 시리즈. 한국 작품을 먼저 채움 |
| 4 | `ONBOARDING_GENRE` | {닉네임}님이 좋아하는 {장르} 작품 | 온보딩 선호 장르. 로맨스 드라마는 TMDB 키워드로 찾음(한국 작품 우선) |
| 5 | `INTERESTED_SIMILAR` | 〈{작품}〉을 좋아한다면, 이 작품도 | 온보딩에서 고른 좋아하는 작품과 비슷한 작품 |

```json
{
  "key": "INTERESTED_SIMILAR",
  "title": "〈굿 와이프〉를 좋아한다면, 이 작품도",
  "titleId": "home.interestedSimilar.1",
  "status": "OK",
  "anchor": { "contentId": 36, "title": "굿 와이프" },
  "items": [{
    "contentId": 116, "title": "Judging Amy", "contentType": "DRAMA",
    "posterUrl": "https://image.tmdb.org/t/p/w500/5Znl8HNStdoHHy0hqdljpDZnVRn.jpg",
    "releaseYear": 1999, "genre": null, "genres": null,
    "detailPath": "/api/contents/DRAMA/116/detail",
    "tmdbId": 2026, "releaseDate": "1999-09-19", "overview": "...", "popularity": 61.373, "voteAverage": 7.5,
    "reason": null
  }]
}
```

**화면 처리**

- 줄 제목은 `title`을 **그대로** 표시한다. 앱에서 닉네임·조사를 붙이지 않는다. 문구는 서버 설정이라 앱 배포 없이 바뀔 수 있다.
- `status`가 `OK`인 줄만 그리고, 나머지(`ONBOARDING_REQUIRED`, `EMPTY`, `ERROR`)는 줄을 숨긴다. 홈 줄에는 엠티뷰가 없다.
- 카드 필드는 기존 `recommendedMovies` 항목과 같고, `recommendationSource`만 없다. 상세 이동은 지금처럼 `contentId`·`contentType`(또는 `detailPath`)을 쓴다. 모두 내부 contentId다.
- 한 줄은 최대 10개다(2026-11-21부터, 이전 5개). 서버가 줄마다 후보를 최대 20개 계산하고 요청마다 그중 10개를 무작위로 고른다(순서는 원래 순서). 후보가 10개 이하면 전부 온다.
- `reason`은 홈 줄에서 현재 모두 `null`이다.
- `genre`/`genres`는 TMDB에서 새로 들어온 작품이면 `null`일 수 있다.
- 1~3줄은 모든 사용자 공통이고, 서버가 6시간 캐시한다. 4·5줄은 1~3줄에 나온 작품, 이미 기록·좋아요한 작품, 온보딩 관심 작품을 뺀 결과다.
- 카드 `title`은 서버가 고른 표시 제목이다. 한국어 제목이 없으면 영어 제목으로 오고, 둘 다 없는 작품은 오지 않는다(홈 5줄·추천 탭 공통). 앱에서 제목을 다시 가공하지 않는다.
- 온보딩에서 애니메이션 장르를 고르지 않은 사용자에게는 홈 4·5줄과 추천 탭에서 애니메이션이 빠진다. 홈 1~3줄은 공통 목록이라 그대로다.

### 문구·작품 로테이션과 `prevTitleIds` (홈 5줄·추천 탭 공통)

- 키(줄·섹션)에 문구 후보가 여러 개면 서버가 **요청마다 무작위로** 하나를 고른다. 작품도 요청마다 고른다: 홈 줄과 추천 탭 섹션 모두 후보 20개 중 10개(2026-11-21부터, 이전 10개 중 5개). 같은 응답 안에서는 바뀌지 않는다.
- **새로고침(당겨서 새로고침)·탭 재진입 때만 다시 요청한다.** 같은 화면을 보는 동안(스크롤, 상세 갔다 돌아오기 등)은 재요청하지 않고 받은 응답을 그대로 쓴다. 다시 요청하면 제목과 작품이 바뀐다.
- 다시 요청할 때 직전 응답에서 표시한 `titleId`들을 `prevTitleIds`로 보낸다(쉼표 구분). 그 문구는 다른 후보가 있으면 고르지 않으므로, 연속으로 같은 제목이 나오지 않는다. 후보가 1개뿐인 키는 그대로 나온다.
  - 홈: `GET /api/home?layout=rows&prevTitleIds=home.popular.1,home.nowPlaying.1,...`(각 줄의 `titleId`, null 제외)
  - 추천 탭: `GET /api/recommendations/explore?prevTitleIds=explore.header.1,explore.recordStory.1,...`(`header.titleId`와 OK 섹션의 `titleId`)
  - 선택 파라미터다. 안 보내도 되고, 형식이 틀린 값은 무시된다(400 아님). 첫 진입에는 보내지 않는다.
- 기록 필요 엠티 문구(`emptyMessage`)는 하나로 고정이다.

## 3. 추천 탭: `GET /api/recommendations/explore`

```json
{
  "success": true,
  "data": {
    "header": {
      "ottFilterApplied": true,
      "ottNames": ["왓챠"],
      "title": "왓챠에서 바로 볼 수 있는 작품만 골랐어요",
      "titleId": "explore.header.1"
    },
    "recordStatus": "HAS_RECORDS",
    "sections": [
      {
        "key": "RECORD_EMOTION",
        "title": "〈더 보이즈〉에서 느낀 설렘을 다시",
        "titleId": "explore.recordEmotion.1",
        "status": "OK",
        "anchor": { "contentId": 4, "title": "더 보이즈" },
        "items": [{
          "contentId": 267, "title": "그 시절, 우리가 좋아했던 소녀", "contentType": "MOVIE",
          "detailPath": "/api/contents/MOVIE/267/detail", "...": "홈 카드와 같은 필드",
          "reason": null,
          "ottStatus": "AVAILABLE",
          "ottNames": ["왓챠"]
        }],
        "emptyMessage": null
      },
      {
        "key": "RECORD_PEOPLE", "title": null, "titleId": null, "status": "RECORD_REQUIRED",
        "anchor": null, "items": [],
        "emptyMessage": "작품을 기록하면 예솔님만을 위한 추천이 열려요"
      }
    ]
  }
}
```

`sections`는 항상 5개이고 순서가 고정이다. 섹션 하나의 `items`는 최대 10개다(서버가 후보를 최대 20개 계산하고 요청마다 그중 10개를 무작위로 고름, 순서는 원래 순서. 2026-11-21 이전에는 10개 중 5개). 홈 줄도 최대 10개다.

| 순서 | key | 제목 예시 | 카드 `reason` |
|---|---|---|---|
| 1 | `ONBOARDING_GENRE` | 예솔님 취향의 스릴러 | 작품 장르("SF, 액션"). 키워드로 찾은 로맨스 드라마는 "로맨스". 없으면 null |
| 2 | `RECORD_PEOPLE` | 〈무빙〉 속 류승룡의 다른 작품 | "류승룡 출연" |
| 3 | `RECORD_STORY` | 〈무빙〉과 이야기가 닮은 작품 | "#초능력 #가족 #비밀"(한글 키워드만). 없으면 "비슷한 이야기" |
| 4 | `RECORD_GENRE` | 〈무빙〉처럼 스릴러가 끌린다면 | "스릴러 · 액션" |
| 5 | `RECORD_EMOTION` | 〈더 보이즈〉에서 느낀 설렘을 다시 / 〈X〉처럼 속이 뻥 뚫리는 작품 | null |

### 3-1. 섹션 상태별 처리

| `status` | 의미 | 화면 |
|---|---|---|
| `OK` | 3~10개 (2026-11-21부터 최대 10개, 이전 5개) | 제목 + 가로 카드 줄 |
| `RECORD_REQUIRED` | 기록이 없음(2~5번) | **엠티뷰**: `emptyMessage` 문구 + 기록하러 가기 CTA(검색 또는 아카이브 탭) |
| `ONBOARDING_REQUIRED` | 온보딩 미완료 또는 장르 미선택(1번) | 섹션 숨김(온보딩 유도는 기존 흐름 사용) |
| `INSUFFICIENT` | OTT 필터 후 3개 미만 | 섹션 숨김 |
| `EMPTY` | 결과 없음 | 섹션 숨김 |
| `ERROR` | 그 섹션만 실패 | 섹션 숨김(다른 섹션은 정상) |

- 2·3번(출연진·줄거리)은 TF-IDF 연결 전까지 기록이 있는 사용자에게도 `EMPTY`다. 숨김으로 처리하면 연결 후 앱 수정 없이 나타난다.
- 4번(장르, `RECORD_GENRE`)은 TF-IDF 연결 전에는 대체 경로로 채운다(2026-10-26): 기록한 작품 하나를 근거로, 그 작품의 장르를 공유하는 DB 작품을 보여 준다. 형식(제목 "〈X〉처럼 {장르}가 끌린다면", 카드 `reason` "로맨스" 같은 공유 장르, `anchor`)은 TF-IDF 때와 같아서 앱 수정은 필요 없다. 근거 작품은 가능하면 감정 섹션의 근거 작품과 다르게 고른다. 3개 미만이면 `INSUFFICIENT`(숨김).
- 기록이 없는 사용자는 2~5번 네 섹션이 모두 같은 `RECORD_REQUIRED` 엠티뷰다. 디자인에 따라 엠티뷰를 하나로 합쳐 보여 줘도 된다(`recordStatus: "RECORD_REQUIRED"`로 판단).
- `recordStatus`: `HAS_RECORDS` / `RECORD_REQUIRED` / `UNKNOWN`(기록 조회 실패, 2~5번은 `ERROR`).
- 제목·엠티 문구는 서버 문자열을 그대로 표시한다. OK가 아닌 섹션의 `title`은 null이다.

### 3-2. 헤더와 OTT 배지

- 헤더 문구는 `header.title`을 그대로 표시한다. OTT가 4개 이상이면 서버가 "넷플릭스, 티빙, 왓챠 외 1곳"처럼 줄여 준다.
- `ottFilterApplied: false`(온보딩에서 OTT를 고르지 않음)면 필터 없이 추천하고, 헤더는 "예솔님을 위해 골랐어요"다.
- 카드 `ottStatus`
  - `AVAILABLE`: 사용자가 고른 OTT에서 볼 수 있다. `ottNames`에 그 OTT 이름이 오는데, 확인 경로에 따라 빈 배열일 수 있다(OTT를 여러 개 고른 사용자). 이때는 OTT 배지를 생략한다.
  - `UNKNOWN`: OTT 정보를 아직 확인하지 못했다. AVAILABLE이 3개 미만일 때만 보충으로 들어온다. 헤더 문구("바로 볼 수 있는")와 어긋나므로 **"OTT 확인 중" 같은 배지**를 붙인다. 다음 요청에서는 대부분 AVAILABLE이 되거나 빠진다.
  - `null`: OTT 필터 미적용(`ottFilterApplied: false`). 배지 없음.
- 실제 시청 링크는 지금처럼 상세 화면의 `ottProviders`를 쓴다. 추천 탭 카드에는 링크가 없다.

### 3-3. "나를 위한 추천 / 타인 기반 추천" 토글

- 이 API는 "나를 위한 추천"이다. "타인 기반 추천"은 백엔드가 없으므로 **토글을 숨긴다.**
- 현재 코드에서는 메뉴(`ExploreActivity.kt:501` `showRecommendMenu`, `:544` "타인 기반 추천" 옵션)와 헤더 제목 클릭 동작을 제거하고, 헤더는 "나를 위한 추천" 고정 텍스트로 둔다.

## 4. Android 변경 위치 (`login-app-qa-check` `dev` `a2f3d2d` 기준, 코드는 수정하지 않음)

| 위치 | 현재 | 변경 |
|---|---|---|
| `network/ApiService.kt:51` `getHome()` | 파라미터 없음 | `@Query("layout") layout: String? = null` 추가, 홈에서 `"rows"`로 호출 |
| `network/ApiService.kt` | — | `@GET("recommendations/explore") suspend fun getExploreRecommendations(): Response<ExploreResponse>` 추가 |
| `network/HomeModels.kt` | — | `HomeRow`, `ExploreResponse`, `ExploreHeader`, `ExploreSection`, `ExploreItem`(카드 + `reason`, `ottStatus`, `ottNames`) 추가. 모르는 `status`·`key` 값은 숨김으로 처리 |
| `home/HomeActivity.kt:124-142` | 영화+드라마를 합쳐 "추천 콘텐츠"로 5개씩 | `rows`가 있으면 OK인 줄마다 `title` + 카드. 없으면 지금 처리 유지 |
| `home/HomeActivity.kt:493` | "아직 추천할 작품이 없어요" | rows 화면에서는 OK인 줄이 하나도 없을 때만 표시 |
| `explore/ExploreActivity.kt:223` `loadRecommendedContents()` | `getContents` 2회(인기순 드라마, 평점순) | 신규 API 1회. 섹션을 순서대로 그림. 1번이 OK면 기존 hero 캐러셀, 나머지는 가로 줄. 1번이 OK가 아니면 첫 OK 섹션을 hero로 사용(디자인 확인) |
| `explore/ExploreActivity.kt:145-150` 더미 포스터 | API가 비거나 실패하면 표시 | 네트워크 실패에만 사용(또는 제거). 섹션별 상태는 위 3-1 표를 따름 |
| `explore/ExploreActivity.kt` 섹션 제목 | "{닉네임}님이 좋아할 색감 예쁜 콘텐츠", "서브병 유발" 하드코딩 | 서버 `title` 사용 |
| `explore/ExploreActivity.kt:168, 485, 501-582` 토글 | 두 모드 전환 메뉴 | 메뉴 숨김(3-3) |
| 카드 UI | 포스터만 | 카드 아래 `reason` 한 줄(있을 때), `ottStatus` 배지 |
| `common/RecordRepository.kt:30` `EMOTION_IDS = [1,3,4,2,5]` | 주석에 "추정 매핑" | 디자인 기준으로 확정 필요. 감정 섹션은 서버 감정 ID(1 설레요, 2 인상적이에요, 3 흥미로워요, 4 화나요, 5 슬퍼요)로 동작하므로, 아이콘이 다른 ID로 저장되면 엉뚱한 감정의 추천이 나온다 |

## 5. 응답 시간과 캐시 (로컬 실행 기준)

- 서버 시작 직후 첫 요청: 홈 약 0.6초, 추천 탭 약 1.6초. 두 번째부터 약 0.02초.
- 추천 탭 첫 요청은 OTT 확인 때문에 느릴 수 있다. 서버가 요청당 TMDB 확인을 10건으로 제한하고, 나머지는 응답 후 확인한다. 그래서 같은 화면을 다시 열면 `UNKNOWN`이 줄어든다.
- 당겨서 새로고침은 같은 API를 다시 호출하면 된다. 별도 캐시 무효화 파라미터는 없다.
