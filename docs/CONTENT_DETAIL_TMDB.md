# 작품 상세 TMDB 개선: 구현 메모와 검증 기록 (2026-10-20)

응답 계약: `CONTENT_DETAIL_API_SPEC.md`, `docs/OTT_DETAIL_API.md`. 프론트 요약: `docs/FRONT_CONTENT_DETAIL_CHANGES.md`. Android 가이드: `docs/ANDROID_CONTENT_DETAIL_GUIDE.md`.

## 구현 요약

| 항목 | 위치 |
| --- | --- |
| 단일 TMDB 요청(`append_to_response`), 부분 실패 격리, 캐시 TTL(정상 12h / 부분 실패 5분) | `services/tmdbClient.js` `getContentPageDetailFromTmdb` |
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

## OTT URL 확인 결과 (2026-10-20, curl, Android Chrome UA)

"확인"은 실제로 요청해서 응답 HTML에 검색어나 결과가 들어 있는지까지 본 경우다. 확인하지 못한 검색 URL은 `null`로 두었다.

| OTT | homeUrl | 확인 | searchUrlTemplate | 확인 |
| --- | --- | --- | --- | --- |
| Netflix | `https://www.netflix.com/kr/` | 200 | null (후보 `https://www.netflix.com/search?q={title}`) | **미확인**: 로그인 페이지로 리다이렉트(`nextpage`에 검색 URL 보존). 로그인 후 결과 화면은 확인 못 함 |
| TVING | `https://www.tving.com/` | 200 → `/onboarding` | null (후보 `https://www.tving.com/search?keyword={title}`) | **미확인**: `/onboarding`으로 리다이렉트 |
| Wavve | `https://www.wavve.com/` | 200 | null (후보 `https://www.wavve.com/search?searchWord={title}`) | **미확인**: 200이지만 SPA라 서버 HTML에 결과 없음 |
| Coupang Play | `https://www.coupangplay.com/` | 200 | null (`?keyword=`, `?q=` 모두 홈으로 리다이렉트) | **미확인** |
| Disney+ | `https://www.disneyplus.com/ko-kr` | 200 | null (`/search?q=`, `/ko-kr/search?q=` 모두 404) | **미확인** |
| Watcha | `https://watcha.com/` | 200 → `/ko/browse/all` | `https://watcha.com/search?query={title}` | 확인(→ `/ko/search?query=`, 검색어 반영) |
| Apple TV+ | `https://tv.apple.com/kr` | 200 | `https://tv.apple.com/kr/search?term={title}` | 확인(결과에 검색어 28회) |
| Prime Video | `https://www.primevideo.com/` | 200 → 비회원 홈 | `https://www.primevideo.com/search?phrase={title}` | 확인("Prime Video: Search", 검색어 반영) |
| Laftel | `https://laftel.net/` | 200 | `https://laftel.net/search?keyword={title}` | 확인(title "'오징어 게임'에 대한 검색 결과") |

공식 앱 스킴(`appScheme`)은 확실한 값이 없어서 모두 null로 두었다.
`providerId`는 `scripts/fetch_kr_watch_providers.js`로 실제 TMDB KR 목록을 확인한 뒤 채운다. 그 전까지는 모든 항목이 비활성이고, 모든 OTT가 `fallbackUrl`(TMDB/JustWatch)로 이동한다.

## 테스트

`npm test`: 337개 통과(모킹, 실제 네트워크·DB 없음).
주요 파일: `test/tmdbClient.test.js`, `test/ageRating.test.js`, `test/videos.test.js`, `test/ottProviders.test.js`, `test/helpers/tmdbDetailFixture.js`.
`test/ottIntegration.test.js`(provider 단독 요청의 재시도·5초 데드라인)는 provider를 별도로 요청하지 않게 되어 삭제했다. 부분 실패 격리는 `tmdbClient.test.js`의 partial 케이스가 대신 검증한다.

## 실제 TMDB 검증 (§7)

`node scripts/verify_content_detail_live.js` 결과를 여기에 기록한다. (TMDB 키 입력 후 실행 예정)

## 남은 TODO

- `config/ottProviderLinks.json`의 `providerId` 채우기(실제 TMDB 호출 필요).
- 미확인 검색 URL(Netflix, TVING, Wavve, Coupang Play, Disney+): 로그인한 실제 기기에서 확인한 뒤 `searchUrlTemplate`에 넣는다.
- 등급 매핑 정책 확인: KR `7`→ALL, US `PG`/`TV-PG`→12, `R`→19가 기획 의도와 맞는지.
- 상세 본 요청에는 타임아웃이 없다(기존 정책 유지). 예전에는 provider 요청에만 5초 타임아웃이 있었다. 필요하면 본 요청에 타임아웃을 추가한다.
- `rentBuyProviders`(대여·구매 분리 필드)는 이번에 만들지 않았다. 지금은 `watchProviders`에 type별로 있다.
- 캐시는 프로세스 메모리(`services/memoryCache.js`)라 재시작 시 사라지고 인스턴스 간 공유되지 않는다.
