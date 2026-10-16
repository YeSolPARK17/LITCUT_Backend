# OTT 상세 응답 계약

기존 GET /api/contents/{contentType}/{contentId}/detail 경로와 인증 정책을 유지한다.
원본의 공개 상세 응답에서 myRecord와 userState는 null이며 개인 정보는 인증된 /me에서 조회한다.

ottProviders는 TMDB results.KR.flatrate만 변환한다. providerId 중복은 첫 항목을 유지하며 순서는 보존한다.
각 항목은 providerId, name, logoUrl, availabilityType, watchUrl, fallbackUrl을 포함한다.
availabilityType은 flatrate, watchUrl은 항상 null이다. logoUrl과 fallbackUrl도 null일 수 있다.
providerId는 TMDB ID이며 내부 ott_id가 아니다. 공식 링크 DB 연동은 제외한다.

상태는 AVAILABLE, EMPTY, ERROR이다. 제공자 요청 실패는 상세 전체 실패로 전파하지 않는다.
기존 watchProviders의 flatrate/rent/buy 구조와 watchRegion 동작은 유지한다.
제공자 요청은 원본의 최대 2회 재시도를 유지하되 단일 AbortSignal로 모든 시도와 응답 본문 읽기에 총 5초를 적용한다.
정상 결과는 기존 12시간 캐시를 사용하며 실패 결과는 캐시하지 않는다. 캐시 키는 v2이다.
다른 필수 상세 요청의 실패 처리와 timeout 정책은 변경하지 않는다.

fallback은 정확한 themoviedb.org 또는 www.themoviedb.org HTTPS 호스트, 사용자 정보 없음, 기본 HTTPS 포트만 허용한다.
fallback은 OTT 직접 링크가 아닌 TMDB 시청 정보 페이지다. Android도 독립적으로 URL을 검증해야 한다.

TMDB 승인 로고와 출처/비보증 안내는 About/Credits에 표시한다.
This product uses the TMDB API but is not endorsed or certified by TMDB.
시청 정보 출처는 JustWatch (via TMDB)로 표시하고 정보가 변경될 수 있음을 안내한다.
OTT 제휴 또는 앱 내부 재생으로 오인되는 표현을 피한다. UI 변경은 별도 협의한다.
https://developer.themoviedb.org/docs/faq
https://developer.themoviedb.org/reference/movie-watch-providers
https://developer.themoviedb.org/reference/tv-series-watch-providers

검증 작업공간의 .verification/network-guard.cjs를 preload하여 Mock 테스트만 실행한다.
실제 DB, TMDB, AWS 연결과 배포는 별도 승인 대상이다.
