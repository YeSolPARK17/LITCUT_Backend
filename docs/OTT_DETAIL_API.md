# 콘텐츠 상세 API의 한국 OTT 제공자 계약

## 개요 및 상세 API

기준 main 커밋은 `d3de4af6171c67101bfc2d490f63fff13ea0220a`이다. 기존 상세 응답에 한국 구독형 OTT 목록 `ottProviders`와 조회 상태 `ottProvidersStatus`를 추가한다.

`GET /api/contents/{contentType}/{contentId}/detail`을 사용한다. 영화는 `MOVIE`, 드라마는 `DRAMA`이다. 기존 콘텐츠 식별 처리, 선택적 `userId`와 `myRecord` 계약을 유지한다. 응답의 `content.contentId`는 기존 DB 식별 계약을 따르며 `content.tmdbId`는 TMDB 식별자이다.

기존 `content`, `watchProviders`, `casts`, `videos`, `similarContents`, `source`, `myRecord` 필드는 유지한다. `userState`를 새로 추가하지 않으며 공식 예고편 정렬도 변경하지 않는다. 인증·카카오·챗봇·추천 알고리즘·DB 스키마·Android 코드 변경은 포함하지 않는다.

## ottProviders 응답 구조

아래는 형식을 설명하는 합성 예시이며 실제 제공 여부를 보장하지 않는다.

```json
{
  "ottProviders": [
    {
      "providerId": 8,
      "name": "예시 제공자",
      "logoUrl": "https://image.tmdb.org/t/p/w500/example.png",
      "availabilityType": "flatrate",
      "watchUrl": null,
      "fallbackUrl": "https://www.themoviedb.org/movie/101/watch"
    }
  ],
  "ottProvidersStatus": "AVAILABLE"
}
```

| 필드 | 계약 |
| --- | --- |
| `providerId` | 양의 안전한 정수인 TMDB `provider_id`. 내부 DB의 `ott_id`가 아니다. |
| `name` | TMDB의 `provider_name` 문자열. |
| `logoUrl` | `logo_path`가 있으면 TMDB HTTPS w500 이미지 주소를 붙이고, 없으면 `null`. |
| `availabilityType` | 항상 `flatrate`. |
| `watchUrl` | 현재 항상 `null`. 공식 콘텐츠 링크와 제공자 매핑이 검증되기 전에는 생성하거나 DB에서 조회하지 않는다. |
| `fallbackUrl` | TMDB 한국 지역 응답의 `link`가 URL 검증을 통과하면 원문을 사용하고, 아니면 `null`. |

`results.KR.flatrate`만 변환한다. 한국 데이터가 없어도 다른 지역으로 대체하지 않는다. 대여 `rent`와 구매 `buy`는 새 구독형 목록에서 제외한다. 같은 `providerId`가 반복되면 첫 항목만 남기고 입력 순서를 유지한다.

`fallbackUrl`은 HTTPS이며 호스트가 정확히 `www.themoviedb.org` 또는 `themoviedb.org`인 경우만 허용한다. 사용자 정보, 비표준 포트, 공백, 역슬래시 및 제어 문자는 거부한다. 경로나 쿼리는 재구성하지 않으며 OTT 직접 재생 링크를 추정하지 않는다. 호스트 검증이 특정 경로의 의미까지 보장하지는 않는다.

## ottProvidersStatus 상태 정의

| 상태 | 의미 |
| --- | --- |
| `AVAILABLE` | 한국 구독형 제공자가 하나 이상 있다. |
| `EMPTY` | 제공자 조회는 성공했으나 한국 구독형 제공자가 없다. `ottProviders`는 빈 배열이다. |
| `ERROR` | 제공자 조회의 네트워크·HTTP·JSON 처리·응답 구조 검증·timeout 오류이다. `ottProviders`와 `watchProviders`는 빈 배열이다. 나머지 상세 조회가 성공하면 상세 응답은 유지한다. |

`ERROR`는 작품의 OTT 미제공을 확정하는 상태가 아니다. 콘텐츠 본체 등 다른 필수 상세 요청의 실패까지 성공 응답으로 바꾸지는 않는다.

## 단일 요청 정책, 5초 timeout 및 캐시

기준 HEAD의 단일 요청 정책을 유지한다. 상세 캐시 미스에서 제공자 엔드포인트는 한 번 호출하며 자동 재시도하지 않는다. 영화는 `/movie/{tmdbId}/watch/providers`, 드라마는 `/tv/{tmdbId}/watch/providers`를 사용한다. 다른 상세 요청과 병렬 실행된다.

제공자 요청에 `AbortSignal.timeout(5000)`을 적용하여 응답 본문 처리까지 5초 제한을 사용한다. 다른 상세 요청에는 이번 변경으로 timeout을 추가하지 않는다. OTT 요청 실패는 해당 부분만 격리한다.

정상 `AVAILABLE` 및 `EMPTY` 상세 결과는 기존 12시간 캐시를 사용하며 캐시 키에 `v2`를 포함한다. `ERROR` 결과는 상세 캐시에 저장하지 않는다. 이후 별도의 상세 요청은 다시 조회할 수 있으며 동일 요청 안의 재시도는 아니다. 캐시 적중 시 기존 `source: TMDB_CACHE` 동작을 유지한다.

## 기존 watchProviders 보존

기존 `watchProviders`는 `watchRegion`의 `flatrate`, `rent`, `buy`와 `providerName`, `type` 등 기존 구조를 유지한다. 기존 목록의 중복도 임의로 제거하지 않는다. 새 `ottProviders`는 `watchRegion`을 바꾸어도 한국 지역만 사용한다. 제공자 조회 실패 시 두 목록은 빈 배열이다.

## Android 연동 계약

새 필드를 기존 상세 모델에 추가하여 사용한다. `providerId`를 내부 `ott_id`로 저장하거나 간주하지 않는다. 로고가 `null`이면 기본 이미지를 사용하고 `watchUrl`이 `null`이면 직접 시청 버튼을 활성화하지 않는다. `fallbackUrl`은 TMDB 시청 정보 페이지로 안내하며 OTT 직접 재생으로 표시하지 않는다.

`EMPTY`와 `ERROR`를 구분하여 표시한다. OTT 오류가 있어도 콘텐츠·출연진·영상·유사 콘텐츠·기록 영역은 기존 계약에 따라 표시한다. `myRecord`가 `null`인 경우와 기존 콘텐츠 식별 방식을 유지한다. 이 문서는 연동 계약이며 Android 코드 변경은 포함하지 않는다.

## TMDB 및 JustWatch 출처 표기

앱의 About 또는 Credits 등 적절한 위치에 TMDB 출처와 다음 고지를 표시하도록 안내한다.

> This product uses the TMDB API but is not endorsed or certified by TMDB.

OTT 시청 정보에는 `JustWatch (via TMDB)` 등으로 제공 출처를 표시하고 출시 전 아래 공식 문서의 최신 표기 요구사항을 확인한다. 이 구현은 앱 UI에 출처를 자동 삽입하지 않는다.

- https://developer.themoviedb.org/docs/faq
- https://developer.themoviedb.org/reference/movie-watch-providers
- https://developer.themoviedb.org/reference/tv-series-watch-providers

## 독립 검증

OTT 변환, 한국 구독형 필터링, 중복 제거, URL 검증, timeout, 실패 격리, 영화·드라마 상세 상태 및 기존 HEAD 회귀 동작을 Mock 테스트로 검증한다. 실제 DB·TMDB·AWS·OpenAI는 사용하지 않는다. 외부 연결을 차단하고 테스트가 생성한 loopback Mock 서버만 허용한다.
