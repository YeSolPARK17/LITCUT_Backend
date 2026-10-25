# 프론트 전달: 홈 추천 콜드스타트 (2026-10-21)

대상 API: `GET /api/home` (변경 없음, 필드 추가만). 상세 계약은 `HOME_API_SPEC.md` 4절과 Swagger(`/api-docs`).

## 무엇이 바뀌었나

- 기록이 없거나 온보딩 정보가 없어도 **추천 영화·드라마가 각각 최대 10개까지 채워진다.** 지금까지는 DB에 저장된 콘텐츠에서만 골라서 줄이 비거나 몇 개만 나올 수 있었다.
- 추천 채우는 순서(줄마다):
  1. 기록 기반 (`RECORD`): 기준 확정 전이라 **현재 0개**
  2. **선호 작품 기반** (`INTERESTED_SIMILAR`, 2026-10-21 추가): 온보딩에서 고른 좋아하는 작품(그 줄의 종류, 최대 5개)마다 TMDB 추천을 받아 한국 작품부터 채운다. 카드 `reason`은 "좋아하신 OO와 비슷해요"
  3. 온보딩 선호 장르·OTT (`ONBOARDING_PREFERENCE`)
  4. **국내 인기작** (`POPULAR_FALLBACK`): TMDB 한국 인기순, 한국어 원작 우선
  5. DB 인기순 (`POPULAR_FALLBACK`): TMDB가 실패하거나 모자랄 때만
- 추천 조회 일부가 실패해도 홈은 **항상 200**이다. 실패한 부분은 다음 단계로 채우거나 빈 값이 된다.
- 온보딩 조회 실패는 `onboardingStatus: "UNAVAILABLE"`이다(`REQUIRED`가 아니므로 온보딩 화면으로 보내지 않는다).

## 추가 필드

```json
"recommendationSections": {
  "recommendedMovies": {
    "source": "ONBOARDING_PREFERENCE",
    "sources": ["ONBOARDING_PREFERENCE", "POPULAR_FALLBACK"],
    "origins": ["ONBOARDING", "TMDB_KR_POPULAR"],
    "count": 10,
    "limit": 10
  },
  "recommendedDramas": {
    "source": "POPULAR_FALLBACK",
    "sources": ["POPULAR_FALLBACK"],
    "origins": ["TMDB_KR_POPULAR"],
    "count": 10,
    "limit": 10
  }
}
```

| 필드 | 의미 |
| --- | --- |
| `source` | 기존 `recommendationSources`와 같은 값(첫 카드 출처, 비면 `EMPTY`) |
| `sources` | 줄에 들어간 출처를 채운 순서대로 |
| `origins` | 실제로 채운 단계. `RECORD` / `INTERESTED_SIMILAR`(좋아한 작품과 비슷한 작품) / `ONBOARDING` / `TMDB_KR_POPULAR`(국내 인기작) / `DB_POPULAR` |
| `count`, `limit` | 들어간 개수 / 최대 개수(10) |

- 출처 값에 `RECORD`(현재는 오지 않음)와 `INTERESTED_SIMILAR`가 추가됐다. 선호 작품 자신은 지금처럼 추천에서 빠진다. 모르는 값은 지금처럼 인기 추천으로 처리한다.
- 기존 필드(`recommendedMovies`, `recommendedDramas`, `recommendationSources`, 카드의 `recommendationSource`·`reason` 등)는 그대로다.

## 줄별 안내 문구용 매핑 (제안, 확정 아님)

| 조건 | 예시 문구 |
| --- | --- |
| `origins`에 `INTERESTED_SIMILAR` 포함 | "좋아하신 작품과 비슷한 작품" (카드별로는 `reason` 표시) |
| `origins`에 `ONBOARDING` 포함 | "취향에 맞는 작품" |
| `origins`가 `TMDB_KR_POPULAR` / `DB_POPULAR`만 | "지금 인기 있는 작품" |
| `count == 0` (`source: EMPTY`) | 추천 영역 숨김 또는 엠티뷰 |

## Android에서 확인할 점 (코드 수정 없음, `dev` `0c02e38` 기준)

- `HomeActivity.kt:226-229`: 추천이 비면 이전 값을 그대로 두는데, 처음 들어왔을 때 이전 값은 **하드코딩 더미 작품**(`fallbackRecommendRows`, `HomeActivity.kt:69`, "웰컴투 삼달리" 등)이다. 이번 변경으로 정상 상황에서는 비지 않지만, TMDB와 DB가 모두 실패하면 `count: 0`으로 올 수 있다. 그때 더미 대신 엠티뷰를 보여 주도록 바꾸는 것을 권장한다.
- 홈은 영화·드라마 목록을 합쳐 5개씩 끊어 "추천 콘텐츠" 줄로 그린다(`HomeActivity.kt:226-228`). 서버 기준으로는 줄이 영화 10개·드라마 10개다. 줄별 문구를 바꾸려면 영화·드라마를 따로 그려야 `recommendationSections`와 맞출 수 있다.
- 국내 인기작 카드도 `contentId`가 **내부 콘텐츠 ID**다(서버가 DB에 저장한 뒤 내려줌). 상세 이동 방식은 그대로다.
- 국내 인기작 카드는 장르 정보가 없을 수 있다(`genre`, `genres`가 null).

## 남은 TODO

- (배포 전, 백엔드) 운영 DB `content`에 `(tmdb_id, content_type)` 유니크 인덱스가 있는지 확인. 없으면 `docs/DB_CONTENT_UNIQUE_KEY.md` 순서대로 정리 후 추가.
- 기록 기반 추천(`RECORD`) 기준 확정 후 구현.
- 드라마 줄의 국내 인기작에 "아이돌 라디오", "코미디빅리그"처럼 예능성 프로그램이 일부 섞인다(TMDB 장르 분류 한계). TMDB 드라마 장르(18)로만 좁히면 시트콤(논스톱, 순풍산부인과 등)도 빠진다. 줄별 기준을 정할 때 함께 결정한다.
- 줄별 안내 문구 확정.
