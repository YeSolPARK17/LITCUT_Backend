# 홈 추천 줄별 기준 (2026-10-26)

`GET /api/home?layout=rows`의 홈 5줄이 무엇을 기준으로 작품을 고르는지 정리한 문서다. 코드는 바꾸지 않았다.

- 기준 코드: `feature/qa-1018` **`190fd7b`**. 운영 EC2의 배포 커밋이 이것과 같은지는 서버에서 `git log -1`로 확인한다.
- 파일:줄은 이 커밋 기준이다.
- Android(`login-app-qa-check` `dev` `5325848`)는 `?layout=rows`로 부르고, `rows`가 있으면 `status=OK`인 줄만 그린다. 아래의 "숨김"은 이 처리를 말한다.

## 1. 공통 규칙 (5줄 모두)

| 항목 | 내용 | 근거 |
|---|---|---|
| 후보 수 → 표시 수 | 줄마다 후보를 최대 **10개**(`candidateLimit`) 계산하고, 요청마다 그중 **5개**(`displayLimit`)를 무작위로 고른다. 순서는 원래 순서를 유지한다. 후보가 5개 이하면 전부 보여 준다 | `config/recommendationCopy.json:3-5`, `services/recommendationCopy.js:86-97`, `services/homeRows.js:40` |
| 문구 로테이션 | 줄마다 문구 후보 4개 중 요청마다 하나를 무작위로 고른다(`titleRotation: random`). `prevTitleIds`로 직전 문구를 보내면 다른 후보가 있을 때 그 문구는 피한다 | `config/recommendationCopy.json:3, 6-106`, `services/homeRows.js:183`, `controllers/contentController.js:679` |
| 실패 처리 | 한 줄이 실패하면 그 줄만 `ERROR`이고 나머지는 정상으로 나온다. 5줄 생성 전체가 실패하면 `rows: []` | `services/homeRows.js:192-195, 218-221`, `services/homeService.js:246-247` |
| 대체 채우기 | **없다.** 조건이 안 맞거나 후보가 모자란 줄은 `EMPTY` / `ONBOARDING_REQUIRED` / `ERROR`로 오고, 앱은 숨긴다. OK인 줄이 하나도 없을 때만 앱이 "아직 추천할 작품이 없어요"를 보여 준다 | `services/homeRows.js:118, 128, 152` |
| 카드 제목 필터 | 한국어 제목이 없으면 영어 제목을 쓰고, 둘 다 없는 작품은 뺀다 | `services/recommendationFilter.js:21-25` |
| 애니메이션 필터 | 온보딩에서 애니메이션 장르를 고르지 않은 사용자에게는 **4·5줄에서만** 애니메이션을 뺀다. 1~3줄은 모두에게 같은 목록이라 빼지 않는다 | `services/recommendationFilter.js:17-18, 26-31`, `services/homeRows.js:189-190` |
| 유사도 provider(TF-IDF) | 홈 5줄은 **쓰지 않는다.** 그래서 `similarityProvider: disabled`여도 홈 줄은 바뀌지 않는다(추천 탭과 다름) | `services/homeRows.js` 전체(similarByGroup 사용 없음) |

## 2. 줄별 기준

| 순서·키 | 화면 문구(키) | 보여주는 조건 | 후보 출처 | 근거 작품 | 정렬·후보 수 | 제외 규칙 | 근거 |
|---|---|---|---|---|---|---|---|
| 1 `POPULAR` | "많이 찾는 콘텐츠를 모아봤어요" 외 3개(`home.popular.1~4`), 로테이션 | 모든 사용자. 조건 없음. 후보 0개 → `EMPTY`(숨김) | TMDB: ① 한국어 영화·TV `discover`(인기순, TV는 예능·키즈·뉴스·토크 제외) ② `/movie/popular`, `/tv/popular`. 1페이지씩, ①을 먼저 채움 | 없음 | 위 순서(영화·TV를 번갈아), 10개 → 5개 무작위. 목록은 **6시간 캐시**(모든 사용자 공통) | 제목 없는 작품. 기록·좋아요한 작품도 빼지 않음(공통 목록) | `services/tmdbClient.js:499-509, 561-591`, `services/homeCommonRows.js:12-13, 26-43`, `services/homeRows.js:187-196` |
| 2 `NOW_PLAYING` | "지금 극장에서 만나볼 수 있는 영화" 외 3개(`home.nowPlaying.1~4`), 로테이션 | 모든 사용자. 후보 0개 → 숨김 | TMDB `/movie/now_playing?region=KR`(1페이지). 한국 영화 우선 없음 | 없음 | TMDB 순서, 10 → 5 무작위, 6시간 캐시 | 제목 없는 작품만 | `services/tmdbClient.js:510-512`, `services/homeCommonRows.js` |
| 3 `ON_AIR` | "지금 방영 중인 시리즈" 외 3개(`home.onAir.1~4`), 로테이션 | 모든 사용자. 후보 0개 → 숨김 | TMDB: ① 한국어 TV `discover`, 최근 **7일** 방영(KST), 인기순 ② `/tv/on_the_air`. 예능 등 제외 | 없음 | ① 다음 ②, 10 → 5 무작위, 6시간 캐시 | 제목 없는 작품, 예능·키즈·뉴스·토크 | `services/tmdbClient.js:491, 513-526, 577` |
| 4 `ONBOARDING_GENRE` | "{닉네임}님이 좋아하는 {장르} 작품" 외 3개(`home.onboardingGenre.1~4`), 로테이션 | 온보딩 완료(`COMPLETED`) + 선호 장르 1개 이상. 미완료 → `ONBOARDING_REQUIRED`, 조회 실패 → `ERROR`, 3개 미만 → `EMPTY`. **모두 숨김** | 우리 DB: `content_genre`가 그 장르로 연결된 작품(`getOnboardingCandidates`, 장르만, OTT 조건 없음). 장르가 **로맨스**이고 드라마를 포함하면 TMDB 키워드 `discover`(로맨스 키워드, 한국어 먼저)로 드라마를 보충 | 근거 작품 없음. **선호 장르 중 후보가 가장 많은 장르 하나**(동점이면 `genre_id`가 작은 쪽). 10개가 차는 장르가 나오면 거기서 멈춤 | DB 후보: 장르 일치 점수 → `popularity` → `vote_average` 순. 영화·드라마 모두면 합쳐서 인기순(로맨스는 영화/드라마 번갈아). 선호 유형(영화만/드라마만)이 있으면 그 유형만. 장르당 20개를 읽어 10개 → 5개 무작위 | 기록한 작품(총평·명장면·회차), 상태 행이 있는 작품(시청 상태·좋아요), 온보딩 관심작, 1~3줄에 나온 작품, 애니메이션(필터) | `services/homeRows.js:72-120, 206-212`, `repositories/homeRepository.js:182-243`, `services/genreKeywords.js`, `repositories/onboardingRepository.js:36` |
| 5 `INTERESTED_SIMILAR` | "〈{작품}〉을 좋아한다면 이 작품도" 외 3개(`home.interestedSimilar.1~4`), 로테이션 | 온보딩 완료 + 온보딩 관심작 1개 이상. 관심작 없음 → `EMPTY`, 미완료 → `ONBOARDING_REQUIRED`, 3개 미만 → `EMPTY`. 모두 숨김 | TMDB `/movie/{id}/recommendations` 또는 `/tv/{id}/recommendations`(관심작별, 한국 작품 먼저). 결과는 우리 DB에 저장한 뒤 내부 ID로 사용. 관심작별 목록은 **24시간 캐시** | 온보딩 관심작을 **`content_id` 오름차순**으로 최대 5개까지 차례로 시도해, 처음으로 3개 이상 채워지는 작품(없으면 가장 많이 채운 작품). 화면에서 고른 순서가 아니다 | TMDB 추천 순서(한국 작품 먼저). 최대 20개를 읽어 10개 → 5개 무작위. 근거 작품과 같은 유형(영화/드라마)만 | 4줄과 같은 규칙 + **4줄에 나온 작품** | `services/homeRows.js:122-161, 222`, `services/interestedSimilarContents.js:12-16, 42-62, 67-89`, `services/tmdbClient.js:618-630`, `repositories/onboardingRepository.js:59` |

참고: `INTERESTED_SIMILAR`만 응답에 `anchor`(근거 작품)를 담는다. 카드의 `reason`은 홈 5줄에서 모두 `null`이다(`services/homeRows.js:40`).

## 3. 5줄 외의 홈 응답

| 항목 | 기준 | 근거 |
|---|---|---|
| `recentRecord`(지난 기록 카드) | 총평·명장면·회차 기록 중 가장 최근(`updated_at`) 1건. 기록이 없으면 `null` | `repositories/homeRepository.js:54-119`, `services/homeService.js:35-55` |
| `recommendedMovies` / `recommendedDramas`(예전 앱용) | 단계별로 채움: 기록 기반(**현재 항상 0개**) → 관심작의 TMDB 추천 → 온보딩 장르·OTT 일치 → TMDB 한국 인기 → DB 인기. 각 10개. 지금 Android는 `rows`가 있으면 이 필드를 쓰지 않는다 | `services/homeService.js:57-141, 149-193` |
| `newContents` | DB에 최근 추가된 작품 10개 | `repositories/homeRepository.js:165-178` |

## 4. 기록 수에 따른 홈 줄

홈 5줄은 **기록 수와 관계없이 같은 규칙**이다. 기록은 ① 4·5줄에서 그 작품을 빼는 데와 ② 지난 기록 카드에만 쓰인다. 기록을 근거로 한 줄은 홈에 없다(예전 필드의 기록 기반 단계도 비어 있음).

| 사용자 상태 | 나오는 줄 |
|---|---|
| 기록 0개, 온보딩 완료(장르·관심작 있음) | 1·2·3 + 4(선호 장르) + 5(관심작 유사). 지난 기록 카드 없음 |
| 기록 1~2개 | 위와 같다. 기록한 작품만 4·5줄에서 빠지고, 지난 기록 카드가 생긴다 |
| 기록 많음 | 위와 같다. 기록한 작품이 많을수록 4·5줄 후보가 줄어든다. 3개 미만이 되면 그 줄이 숨겨진다 |
| 온보딩 미완료(기록 수 무관) | 1·2·3만. 4·5줄은 `ONBOARDING_REQUIRED`(숨김) |
| 온보딩 완료, 관심작 없음 | 1·2·3·4. 5줄은 `EMPTY`(숨김) |

**TF-IDF가 꺼져 있어서(`similarityProvider: disabled`) 빠지거나 대체되는 홈 줄: 없다.** 홈은 유사도 provider를 쓰지 않는다. 기록 기반 줄이 비는 문제는 **추천 탭**(`GET /api/recommendations/explore`의 2~4번 섹션)의 이야기다.

## 5. 알아 둘 점 (현재 동작)

- **4줄은 장르 연결이 있는 작품만 후보가 된다.** 백필 이후 앱으로 새로 들어온 작품은 `content_genre`가 없어서 4줄 후보에서 빠진다. 다만 로맨스 드라마는 키워드 검색으로 보충된다. 이 문제는 지금 작업 중인 "새 작품 장르 연결"로 해결된다.
- **4줄의 장르는 "선호 장르 중 후보가 가장 많은 것"이다.** 그래서 사용자가 여러 장르를 골라도 늘 후보가 많은 장르만 나올 수 있다.
- **5줄의 근거 작품은 고른 순서가 아니라 `content_id` 순이다**(`onboardingRepository.js:59`).
- **Android는 `onResume`마다 홈을 다시 부르고 `prevTitleIds`를 보내지 않는다.** 그래서 상세 화면에 갔다 돌아올 때마다 문구와 작품 5개가 바뀐다(서버 설계는 새로고침·탭 재진입 때만 다시 요청하는 것).
- **1~3줄은 기록·좋아요한 작품도 그대로 나온다**(공통 목록). 4·5줄은 1~3줄과 겹치지 않게 뺀다.
- 추천 탭은 홈에 방금 나온 작품을 가능하면 피한다. 홈이 보여 준 ID를 10분 동안 기억한다(`services/homeRows.js:29-31, 227`).
