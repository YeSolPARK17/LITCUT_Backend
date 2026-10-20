# 작품 상세 TMDB 개선: 구현 메모와 검증 기록 (2026-10-20)

응답 계약: `CONTENT_DETAIL_API_SPEC.md`, `docs/OTT_DETAIL_API.md`. 프론트 요약: `docs/FRONT_CONTENT_DETAIL_CHANGES.md`. Android 가이드: `docs/ANDROID_CONTENT_DETAIL_GUIDE.md`.

## 구현 요약

| 항목 | 위치 |
| --- | --- |
| 단일 TMDB 요청(`append_to_response`), 부분 실패 격리, 캐시 TTL(정상 12h / 부분 실패 5분) | `services/tmdbClient.js` `getContentPageDetailFromTmdb` |
| 상세 요청 데드라인 10초(재시도·본문 읽기 포함). 본 요청 타임아웃은 502, 영어 줄거리 요청 타임아웃은 `overview: null`(부분 실패) | `services/tmdbClient.js` `DETAIL_TIMEOUT_MS` |
| 줄거리 ko → en fallback, `overviewLanguage` | `services/tmdbClient.js` `resolveOverview` |
| 시즌(0 제외), `totalEpisodes` | `services/tmdbClient.js` `toRegularSeasons`, `toTotalEpisodes` |
| 연령 등급 매핑 테이블 | `services/ageRating.js` `AGE_RATING_TABLE` |
| 공식 YouTube 영상 필터·정렬·링크 | `services/videoFormat.js` |
| OTT 링크 매핑(기동 시 1회 로드) | `config/ottProviderLinks.json`, `services/ottProviders.js` |
| 부분 실패 경고 로그(`error.log`, `level: warn`, event `tmdb_detail_part_failed`) | `utils/logger.js` `logWarning` |
| YouTube 검색 대체 제거 | `services/youtubeClient.js`, `services/videoService.js` 삭제 |

TMDB 호출 수(상세 1건): 기존 6회(병렬) → 1회. 한국어 줄거리가 비었을 때만 en-US 1회가 추가된다.
영상은 `include_video_language=ko,en`으로 ko·en을 한 번에 받는다. "ko 결과가 없으면 en-US를 다시 조회해 합친다"와 결과가 같고, 추가 호출이 없다.

## 연령 등급 매핑

| 내부 code | KR | US |
| --- | --- | --- |
| ALL | All, ALL, 전체, 7 | G, TV-Y, TV-Y7, TV-G |
| 12 | 12 | PG, PG-13, TV-PG |
| 15 | 15 | TV-14 |
| 19 | 18, 19, Restricted Screening | R, NC-17, TV-MA |
| UNKNOWN | 그 밖의 값(예: Exempt) | 그 밖의 값(예: NR) |

US 매핑은 Android `RatingBadge.kt`의 기존 배지 매핑과 같다.

## OTT 매핑 (2026-10-20)

### provider_id (TMDB `watch/providers/{movie,tv}?watch_region=KR` 실제 조회, KR 39개)

| OTT | providerId | TMDB 이름 | 비고 |
| --- | --- | --- | --- |
| Netflix | 8 | Netflix | |
| Netflix 광고형 | 1796 | Netflix Standard with Ads | Netflix와 같은 링크(홈). `mergeIntoProviderId: 8`이라 같은 작품에 Netflix(8)도 있으면 `ottProviders`에서 빠진다 |
| TVING | 1883 | TVING | |
| Wavve | 356 | wavve | |
| Coupang Play | 1881 | Coupang Play | TMDB에는 tv만 등록 |
| Disney+ | 337 | Disney Plus | |
| Watcha | 97 | Watcha | |
| Apple TV+ | 350 | Apple TV | TMDB 표기가 "Apple TV"로 바뀜 |
| Prime Video | 119 | Amazon Prime Video | |
| Laftel | null | (KR 목록에 없음) | 매핑 비활성. TMDB에 생기면 다시 확인 |

### 링크 확인 결과 (curl, Android Chrome UA)

검색 URL을 쓰는 왓챠·Apple TV·Prime Video는 Android 실기기에서 앱/웹 이동과 검색어 유지까지 확인했다(2026-10-20). 나머지 확인 내용은 curl(Android Chrome UA)로 응답 HTML을 본 결과다.

| OTT | 사용 링크 | homeUrl | searchUrlTemplate | 확인 내용 |
| --- | --- | --- | --- | --- |
| Netflix | 홈 | `https://www.netflix.com/kr/` | null | **앱 설치 시 검색어가 무시돼 홈 URL 사용.** 실제 Android 폰 확인(2026-10-20): 검색 URL이 넷플릭스 앱으로 열리지만 검색어가 무시된 채 홈으로만 감. 그 전 curl 확인에서는 비로그인 시 로그인 화면으로 리다이렉트되고 검색 URL이 `nextpage`에 보존됐음 |
| TVING | 홈 | `https://www.tving.com/` (→ `/onboarding`) | null | 검색 URL(`/search?keyword=`)이 `/onboarding`으로 리다이렉트됨 |
| Wavve | 홈 | `https://www.wavve.com/` | null | 검색 URL(`/search?searchWord=`)이 200이지만 SPA라 결과 확인 불가 |
| Coupang Play | 홈 | `https://www.coupangplay.com/` | null | `?keyword=`, `?q=` 모두 홈으로 리다이렉트 |
| Disney+ | 홈 | `https://www.disneyplus.com/ko-kr` | null | `/search?q=`, `/ko-kr/search?q=` 모두 404 |
| Watcha | 검색 | `https://watcha.com/` | `https://watcha.com/search?query={title}` | **2026-10-20 Android 실기기 확인 완료**: 앱/웹으로 넘어가고 검색어 유지(확인 작품: 피터 팬). curl로도 `/ko/search?query=`에 검색어 반영 |
| Apple TV | 검색 | `https://tv.apple.com/kr` | `https://tv.apple.com/kr/search?term={title}` | **2026-10-20 Android 실기기 확인 완료**: 앱/웹으로 넘어가고 검색어 유지(확인 작품: Matchbox 더 무비). curl로도 결과에 검색어 반영 |
| Prime Video | 검색 | `https://www.primevideo.com/` | `https://www.primevideo.com/search?phrase={title}` | **2026-10-20 Android 실기기 확인 완료**: 앱/웹으로 넘어가고 검색어 유지(확인 작품: 마스터플랜). curl로도 검색 페이지에 검색어 반영 |
| Laftel | (비활성) | `https://laftel.net/` | `https://laftel.net/search?keyword={title}` | 확인(title "'오징어 게임'에 대한 검색 결과"). providerId가 없어 현재 사용 안 됨 |

공식 앱 스킴(`appScheme`)은 확실한 값이 없어서 모두 null이다. 매핑에 없는 provider는 `fallbackUrl`(TMDB/JustWatch)로 이동한다.

## 테스트

`npm test`: 전부 통과(모킹, 실제 네트워크·DB 없음). 개수는 커밋 시점 기준으로 아래 검증 기록에 적는다.
주요 파일: `test/tmdbClient.test.js`, `test/ageRating.test.js`, `test/videos.test.js`, `test/ottProviders.test.js`, `test/helpers/tmdbDetailFixture.js`.
`test/ottIntegration.test.js`(provider 단독 요청의 재시도·5초 데드라인)는 provider를 별도로 요청하지 않게 되어 삭제했다. 부분 실패 격리는 `tmdbClient.test.js`의 partial 케이스가 대신 검증한다.

## 실제 TMDB 검증 (§7, 2026-10-20)

`node scripts/verify_content_detail_live.js`로 실행했다(읽기 전용, DB·서버 없이 `getContentPageDetailFromTmdb` 호출).
한국 드라마와 미드는 제목 검색으로 찾고, 나머지 4개는 TMDB discover(원어 fr/es/de/it, 투표수 순 6페이지) 후보 9개를 스캔해 조건에 맞는 작품을 케이스마다 하나씩 골랐다.

| 케이스 | 작품 (TMDB ID) | 확인한 값 |
| --- | --- | --- |
| 한국 드라마 | 사랑의 불시착 (tv 94796) | `seasons` = [시즌 1: 16화], `totalEpisodes` 16, `ageRating` {15, KR, "15"}, 영상 8개(ko 1개 먼저, 이후 en Trailer → Teaser → Clip, 각 그룹 최신순), OTT Netflix(홈)·TVING(홈). TMDB에는 Netflix 광고형(1796)도 있지만 Netflix(8)로 합쳐짐(`watchProviders`에는 셋 다 남음) |
| 시즌이 여러 개인 미드 | 브레이킹 배드 (tv 1396) | `seasons` 1~5 = 7/13/13/13/16화, `totalEpisodes` 62 = `numberOfEpisodes` 62, `ageRating` {19, KR, "19"}, `videos` [] (TMDB 영상 1개가 `official: false`라 제외. 원본 확인함) |
| 한국어 줄거리가 없는 외국 작품 | 레 투셰 (movie 66129) | `overviewLanguage` "en", 영어 줄거리로 대체, `ageRating` null, OTT EMPTY |
| KR 등급이 없는 해외 영화 | 장난감이 살아있다 (movie 153158) | `ageRating` {12, US, "PG"} (KR 없음 → US), `watchGrade` "PG", OTT wavve(홈)·Watcha(검색 URL) |
| 공식 영상이 없는 작품 | 히어로익 루저스 (movie 596054) | `videos` [], `videosSource`는 컨트롤러에서 NONE |
| KR OTT 정보가 없는 작품 | 인게이지먼트 (movie 2841) | `ottProvidersStatus` EMPTY, `ottProviders` [], 상세는 정상(`ageRating` {15, KR}) |

### 한국 드라마 실제 상세 API 응답

`GET /api/contents/DRAMA/94796/detail`, HTTP 200. 전체 응답 원본: `docs/samples/content-detail-DRAMA-94796.json`.
실제 Express 앱과 라우트·컨트롤러·TMDB로 받았다. 이 폴더에는 DB 접속 정보가 없어서 `config/db`만 "등록된 행 없음"으로 바꿨기 때문에 `content.contentId`(내부 DB ID)만 null이다. 실제 서버에서는 내부 ID가 들어간다.

관찰:
- `similarContents`는 TMDB `/similar` 결과를 그대로 쓴다. 이 작품에서는 태국·중국 드라마 등 관련성이 낮은 결과가 많았다(이번 변경 전과 같은 동작). 아래 TODO 참고.
- 첫 시도마다 일시적인 `fetch failed`가 났다. 서비스(`requestTmdb`)는 네트워크 오류를 2회 재시도하므로 영향이 없었다. 스크립트의 자체 TMDB 호출에도 같은 재시도를 넣었다.

## 남은 TODO

- TVING, Wavve, Coupang Play, Disney+는 검색 URL이 확인되면 `searchUrlTemplate`에 넣는다(지금은 홈). 넣기 전에 Netflix처럼 앱 설치 상태에서 검색어가 유지되는지 실제 폰으로 확인한다.
- Laftel이 TMDB KR 목록에 생기면 providerId를 채운다.
- `similarContents` 품질: TMDB `/recommendations`로 바꿀지 검토.
- 등급 매핑 정책 확인: KR `7`→ALL, US `PG`/`TV-PG`→12, `R`→19가 기획 의도와 맞는지.
- `rentBuyProviders`(대여·구매 분리 필드)는 이번에 만들지 않았다. 지금은 `watchProviders`에 type별로 있다.
- 캐시는 프로세스 메모리(`services/memoryCache.js`)라 재시작 시 사라지고 인스턴스 간 공유되지 않는다.
