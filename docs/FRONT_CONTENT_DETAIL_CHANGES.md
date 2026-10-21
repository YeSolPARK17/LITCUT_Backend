# 프론트 전달: 작품 상세 API 변경 요약 (2026-10-20)

대상 API: `GET /api/contents/{contentType}/{contentId}/detail`, `GET /api/videos`
원칙: **필드는 추가만 했다. 삭제하거나 이름을 바꾼 필드는 없다.** 값이 없으면 `null`(목록은 `[]`)이므로 엠티뷰를 띄운다.
TMDB 부가 데이터(등급, 영상, OTT, 출연진, 유사작, 영어 줄거리) 일부가 실패해도 상세는 200이고 그 필드만 `null`/`[]`이다.

## 추가 필드

| 위치 | 필드 | 타입 | 설명 |
| --- | --- | --- | --- |
| `content` | `overviewLanguage` | `"ko"` \| `"en"` \| null | 한국어 줄거리가 없어 영어로 대체되면 `en`, 둘 다 없으면 null |
| `content` | `ageRating` | object \| null | `{ "code": "15", "source": "KR", "raw": "15" }`. code는 `ALL`/`12`/`15`/`19`/`UNKNOWN`, source는 `KR`/`US`. KR → US 순, 둘 다 없으면 null |
| `content` | `totalEpisodes` | number \| null | 통산 회차 수. 회차 기록 번호는 1..totalEpisodes. 영화·정보 없음은 null |
| `videos[]` | `key` | string | YouTube 영상 ID |
| `videos[]` | `name` | string | 영상 제목 |
| `videos[]` | `language` | `"ko"` \| `"en"` | 영상 언어 |
| `videos[]` | `webUrl` | string | `https://www.youtube.com/watch?v={key}` |
| `videos[]` | `appUrlAndroid` | string | `vnd.youtube:{key}` |
| `videos[]` | `appUrlIos` | string | `youtube://www.youtube.com/watch?v={key}` |
| `ottProviders[]` | `linkUrl` | string \| null | OTT 이동 링크. 작품 제목 검색 URL → OTT 홈 → TMDB(JustWatch) 시청 정보 페이지 순. 검색 URL은 왓챠·Apple TV·Prime Video만(2026-10-20 Android 실기기 확인 완료), 넷플릭스·티빙·웨이브·쿠팡플레이·디즈니+는 홈 |
| `ottProviders[]` | `type` | `"flatrate"` | `availabilityType`과 같은 값 |

## 값이 바뀐 기존 필드

| 필드 | 이전 | 이후 |
| --- | --- | --- |
| `content.overview` | 없으면 `""` | 한국어 → 영어 순, 둘 다 없으면 `null` |
| `content.tagline`, `content.seasons[].overview`, `similarContents[].overview` | 없으면 `""` | `null` |
| `content.seasons` | 스페셜(시즌 0) 포함 | 시즌 0 제외, 시즌 번호순 |
| `content.watchGrade` | KR 항목이 있으면 비어 있어도 US로 안 넘어감 | `ageRating.raw`와 같은 값(KR 비어 있으면 US) |
| `videos` | 비공식 영상 포함, TMDB에 없으면 YouTube 검색 결과로 대체 | **공식 YouTube 영상만**(Trailer/Teaser/Clip/Featurette, ko·en). 없으면 `[]`, 대체하지 않음 |
| `videos[].thumbnailUrl` | `i.ytimg.com/vi/{key}/hqdefault.jpg` | `img.youtube.com/vi/{key}/hqdefault.jpg` (같은 이미지) |
| `videos[].channelTitle` | YouTube 검색 결과일 때 값 있음 | 항상 null |
| `videosSource`, `/api/videos`의 `source` | `TMDB`/`YOUTUBE`/`NONE`/`YOUTUBE_*` | `TMDB`(영상 있음) / `NONE`(없음) |
| `GET /api/videos?query=...`(query만) | YouTube 검색 | 200 `videos: []`, `source: "NONE"` |
| `ottProviders[].watchUrl` | 항상 null | `linkUrl`과 같은 값 |
| `ottProvidersStatus: ERROR` | 캐시 안 함 | 5분 캐시 |

영상 정렬: 한국어 우선 → Trailer > Teaser > 나머지 → `publishedAt` 최신순, `key` 기준 중복 제거.
`ottProviders`는 지금처럼 KR 구독형(flatrate)만이다. 대여·구매는 기존 `watchProviders`에만 있다.
넷플릭스는 앱 설치 시 검색어가 무시돼 홈 URL을 쓴다(실제 Android 폰에서 검색 URL이 넷플릭스 앱 홈으로만 열리는 것을 확인, 2026-10-20).
같은 작품에 넷플릭스(8)와 넷플릭스 광고형(1796)이 함께 있으면 `ottProviders`에는 넷플릭스(8) 하나만 온다. 광고형만 있으면 광고형(1796)이 그대로 온다. `watchProviders`는 TMDB 원본대로 둘 다 온다.
TMDB 상세 조회는 10초 안에 끝나지 않으면 기존과 같이 502 `UPSTREAM_API_ERROR`를 반환한다(재시도 UI로 처리).

## 연령 등급 매핑표

`content.ageRating.code`는 아래 표로 정한다. TMDB 원문 등급은 `ageRating.raw`(= `watchGrade`)에 그대로 온다.
조회 순서: **KR → US → 없으면 `ageRating: null`**. 영화는 KR 항목이 여러 개일 수 있어 비어 있지 않은 첫 값을 쓴다. KR 항목이 있어도 등급이 비어 있으면 US로 넘어간다.

| 내부 code | 배지 | KR 원문 | US 원문 (영화) | US 원문 (TV) |
| --- | --- | --- | --- | --- |
| `ALL` | 전체 | `All`, `ALL`, `전체`, `7` | `G` | `TV-Y`, `TV-Y7`, `TV-G` |
| `12` | 12세 | `12` | `PG`, `PG-13` | `TV-PG` |
| `15` | 15세 | `15` | — | `TV-14` |
| `19` | 청불 | `18`, `19`, `Restricted Screening` | `R`, `NC-17` | `TV-MA` |
| `UNKNOWN` | 숨김 | 표에 없는 값 (예: `Exempt`) | 표에 없는 값 (예: `NR`) | 표에 없는 값 |

- `ageRating`이 `null`이거나 `code`가 `UNKNOWN`이면 등급 배지를 숨긴다.
- 원문 비교는 대소문자를 구분하지 않는다(`all`도 `ALL`).
- 국내에 7세 배지가 없어 KR `7`은 `ALL`로 묶었다. US 매핑은 Android `RatingBadge.kt`의 기존 배지 매핑과 같다(`TV-PG`→12만 새로 추가).
- 매핑을 바꾸려면 백엔드 `services/ageRating.js`의 `AGE_RATING_TABLE`만 고치면 된다.

예시 (2026-10-20 실제 TMDB 응답):

| 작품 | ageRating |
| --- | --- |
| 사랑의 불시착 | `{ "code": "15", "source": "KR", "raw": "15" }` |
| 브레이킹 배드 | `{ "code": "19", "source": "KR", "raw": "19" }` |
| 장난감이 살아있다 (KR 등급 없음) | `{ "code": "12", "source": "US", "raw": "PG" }` |
| 레 투셰 (KR·US 모두 없음) | `null` |

## 유사 콘텐츠 열기 (2026-10-21)

- 목록 기준이 TMDB `/similar`에서 **`/recommendations`**로 바뀌었고, 한국 작품을 먼저 보여 준다. `/similar`는 한국 작품에도 관련 없는 해외 작품이 많았다(사랑의 불시착: 한국 작품 2/20 → 18/20). 응답 형식은 같다.

- `similarContents[].contentId`는 **TMDB ID**다. 내부 ID가 아니므로 **이동에 쓰지 않는다.** 내부 ID 상세 경로에 넣으면, 같은 숫자의 내부 ID를 가진 다른 작품이 열릴 수 있다.
- 각 항목에 `tmdbId`와 `detailPath`가 추가됐다. 항목을 누르면 `detailPath`(`GET /api/contents/tmdb/{contentType}/{tmdbId}/detail`)를 호출한다.
- 그 응답의 `content.contentId`가 내부 ID다. 이후 기록·찜·열람 API에는 이 값을 쓴다.
- `GET /api/contents/{contentType}/{contentId}`(단순 상세, 앱 미사용)의 `contentId`도 경로·응답 모두 TMDB ID다.
- Android는 지금 `similarContents`를 쓰지 않는다(`ContentDetailPageModels.kt`에 선언 없음). 붙일 때 `detailPath`를 쓰면 된다.

## 영상 열기 방법

1. `appUrlAndroid`(iOS는 `appUrlIos`) 실행을 시도한다.
2. 실패하면(앱 없음) `webUrl`을 연다. `webUrl`은 Android App Link / iOS Universal Link라서, 앱이 있으면 앱으로, 없으면 브라우저로 열린다. 둘 중 하나만 쓴다면 `webUrl`이 기본값이다.
3. iOS 앱을 만들 경우 `Info.plist`의 `LSApplicationQueriesSchemes`에 `youtube`를 추가해야 `canOpenURL`로 앱 설치 여부를 확인할 수 있다. 현재 저장소에는 iOS 앱이 없다.

## 회차 선택

- 회차 목록은 `1..content.totalEpisodes`(통산 번호)로 만든다. 저장하는 `episodeNumber`도 통산 번호이고, 기록 API·DB는 바뀌지 않았다.
- 시즌이 2개 이상이면 `content.seasons[].episodeCount`를 누적해 "시즌 2 · 3화 (통산 19화)"처럼 보여 줄 수 있다.
- `totalEpisodes`가 null이면 회차 정보가 없는 것이다. 16 같은 임의 값으로 대체하지 않는다.

Android 파일·라인별 변경 방법은 `docs/ANDROID_CONTENT_DETAIL_GUIDE.md`에 있다.
