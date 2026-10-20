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
| `ottProviders[]` | `linkUrl` | string \| null | OTT 이동 링크. 작품 제목 검색 URL → OTT 홈 → TMDB(JustWatch) 시청 정보 페이지 순 |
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

## 영상 열기 방법

1. `appUrlAndroid`(iOS는 `appUrlIos`) 실행을 시도한다.
2. 실패하면(앱 없음) `webUrl`을 연다. `webUrl`은 Android App Link / iOS Universal Link라서, 앱이 있으면 앱으로, 없으면 브라우저로 열린다. 둘 중 하나만 쓴다면 `webUrl`이 기본값이다.
3. iOS 앱을 만들 경우 `Info.plist`의 `LSApplicationQueriesSchemes`에 `youtube`를 추가해야 `canOpenURL`로 앱 설치 여부를 확인할 수 있다. 현재 저장소에는 iOS 앱이 없다.

## 회차 선택

- 회차 목록은 `1..content.totalEpisodes`(통산 번호)로 만든다. 저장하는 `episodeNumber`도 통산 번호이고, 기록 API·DB는 바뀌지 않았다.
- 시즌이 2개 이상이면 `content.seasons[].episodeCount`를 누적해 "시즌 2 · 3화 (통산 19화)"처럼 보여 줄 수 있다.
- `totalEpisodes`가 null이면 회차 정보가 없는 것이다. 16 같은 임의 값으로 대체하지 않는다.

Android 파일·라인별 변경 방법은 `docs/ANDROID_CONTENT_DETAIL_GUIDE.md`에 있다.
