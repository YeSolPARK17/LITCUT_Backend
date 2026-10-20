# OTT 상세 응답 계약

기존 GET /api/contents/{contentType}/{contentId}/detail 경로와 인증 정책을 유지한다.
원본의 공개 상세 응답에서 myRecord와 userState는 null이며 개인 정보는 인증된 /me에서 조회한다.

ottProviders는 TMDB results.KR.flatrate만 변환한다. rent/buy는 섞지 않는다(기존 watchProviders에만 있음).
providerId 중복은 첫 항목을 유지하며 순서는 보존한다.
각 항목은 providerId, name, logoUrl, availabilityType, type, linkUrl, watchUrl, fallbackUrl을 포함한다.
availabilityType과 type은 flatrate이다. logoUrl, linkUrl, watchUrl, fallbackUrl은 null일 수 있다.
providerId는 TMDB ID이며 내부 ott_id가 아니다.

## 링크 (2026-10-20)

TMDB는 작품별 OTT 딥링크를 주지 않는다. provider별 링크는 config/ottProviderLinks.json에서 관리하고 서버 기동 시 한 번 읽는다.
linkUrl 우선순위: 작품 제목 검색 URL(searchUrlTemplate의 {title}에 URL 인코딩한 한국어 제목) → OTT 홈(homeUrl) → TMDB 시청 정보 페이지(fallbackUrl, JustWatch 데이터) → null.
watchUrl은 linkUrl과 같은 값이다. 기존 Android의 `watchUrl ?: fallbackUrl`이 수정 없이 동작하게 하기 위함이다.
매핑에 없는 provider와 providerId가 null(미확인)인 매핑 항목은 fallbackUrl로 이동한다.
같은 OTT의 다른 요금제는 mergeIntoProviderId로 합친다. 넷플릭스 광고형(1796)은 mergeIntoProviderId 8이라, 같은 작품에 넷플릭스(8)가 있으면 ottProviders에서 빠지고 광고형만 있으면 그대로 남는다. watchProviders는 합치지 않는다.
매핑의 URL은 https만 허용하고, 잘못된 항목은 경고 로그를 남기고 건너뛴다(서버는 정상 기동).
providerId는 scripts/fetch_kr_watch_providers.js로 실제 TMDB 목록을 확인한 값만 넣는다. 검증 결과는 docs/CONTENT_DETAIL_TMDB.md에 있다.
넷플릭스(8, 1796)는 앱 설치 시 검색어가 무시돼 홈 URL을 쓴다. 실제 Android 폰에서 검색 URL이 넷플릭스 앱으로 열리지만 검색어가 무시된 채 홈으로만 가는 것을 확인했다(2026-10-20).
티빙, 웨이브, 쿠팡플레이, 디즈니+는 검색 URL을 확인하지 못해 searchUrlTemplate을 null로 두고 홈으로 이동한다.
검색 URL을 쓰는 OTT는 왓챠, Apple TV, Prime Video뿐이며, 세 곳 모두 2026-10-20 Android 실기기 확인 완료(앱/웹으로 넘어가고 검색어 유지).

## 상태와 실패 처리

상태는 AVAILABLE, EMPTY, ERROR이다. 제공자 데이터 실패는 상세 전체 실패로 전파하지 않는다.
제공자 데이터는 상세 본 요청의 append_to_response=watch/providers로 함께 받는다(별도 요청 없음).
상세 본 요청은 재시도와 응답 본문 읽기를 포함해 10초 데드라인이 있고, 넘으면 502 UPSTREAM_API_ERROR이다.
watch/providers 부분이 없거나 형식이 잘못되면 ERROR, ottProviders와 watchProviders는 []이다.
정상 결과는 12시간, ERROR 등 부분 실패 결과는 5분 캐시한다(TMDB 장애 시 요청 폭주 방지). 캐시 키는 v4이다.
본 요청 자체가 실패하면 기존처럼 502이며 캐시하지 않는다.
기존 watchProviders의 flatrate/rent/buy 구조와 watchRegion 동작은 유지한다.

fallback은 정확한 themoviedb.org 또는 www.themoviedb.org HTTPS 호스트, 사용자 정보 없음, 기본 HTTPS 포트만 허용한다.
fallback은 OTT 직접 링크가 아닌 TMDB 시청 정보 페이지다. Android도 독립적으로 URL을 검증해야 한다.

## 출처 표기

TMDB 승인 로고와 출처/비보증 안내는 About/Credits에 표시한다.
This product uses the TMDB API but is not endorsed or certified by TMDB.
시청 정보 출처는 JustWatch (via TMDB)로 표시하고 정보가 변경될 수 있음을 안내한다.
OTT 제휴 또는 앱 내부 재생으로 오인되는 표현을 피한다. UI 변경은 별도 협의한다.
https://developer.themoviedb.org/docs/faq
https://developer.themoviedb.org/reference/movie-watch-providers
https://developer.themoviedb.org/reference/tv-series-watch-providers

자동 테스트(npm test)는 fetch를 모킹하며 실제 TMDB·DB에 연결하지 않는다.
실제 TMDB 확인은 읽기 전용 스크립트(scripts/fetch_kr_watch_providers.js, scripts/verify_content_detail_live.js)로만 하고, 실제 DB·AWS 연결과 배포는 별도 승인 대상이다.
