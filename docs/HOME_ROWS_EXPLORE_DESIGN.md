# 홈 5줄 + 추천 탭 5카테고리 설계

상태: 2026-10-23 설계 확정. 문서는 feature/qa-1018, 구현은 feat/home-explore(feature/qa-1018에서 분기).

역할 분담: 홈·추천 탭 API는 이 브랜치(LITCUT_Backend_qa)에서, TF-IDF 유사도는 Codex(feat/tfidf-pipeline)에서 구현한다.
이 브랜치는 `recommendation/`, `scripts/tmdb_*`, `services/tasteScores.js`를 수정하지 않는다. 두 작업의 접점은 4절의 `getSimilarByGroup` 계약 하나다.

## 1. 확인된 전제

| 항목 | 현재 | 설계 반영 |
|---|---|---|
| 작품별 OTT | `content_ott(content_id, ott_id)`는 있으나 채우는 코드 없음. 상세 API의 watch/providers는 12시간 메모리 캐시만 함 | 5절의 요청 시점 확인 + write-through |
| TMDB↔내부 OTT 매핑 | `tmdb_ott_provider_mapping` 제안 seed에 넷플릭스 광고형(1796) 없음 | 코드에서 `ottProviderLinks.json`의 mergeIntoProviderId(1796→8)를 먼저 적용 |
| 내부 장르 | 9개. DRAMA에는 로맨스 매핑 없음(TMDB TV에 Romance 장르 없음) | 홈 4줄·탭 1번은 결과가 있는 장르를 고름. 드라마 로맨스 키워드 보완은 후속 |
| 감정 | 1 설레요, 2 놀랐어요, 3 애매해요, 4 화나요, 5 슬퍼요(2026-10-26 이름 변경, 화면 순서 1·2·4·3·5). 회차·총평에 단일 선택 | Android 아이콘→ID 매핑(RecordRepository.kt `EMOTION_IDS` = [1,2,4,3,5]) 확정. [FRONT_EMOTION_RENAME.md](FRONT_EMOTION_RENAME.md) |
| 조사 | homeService `withParticle`(과/와)만 있음 | `utils/koreanParticle.js`로 옮겨 을/를·이/가·은/는 추가, 기존 결과 동일 |
| 기록 제외 | 기존 `buildExclusion`은 user_content_status만 | 새 경로는 총평·회차·명장면까지 제외. 기존 홈 필드 동작은 바꾸지 않음 |

## 2. 홈 5줄 (`GET /home?layout=rows`)

파라미터가 없으면 기존 응답을 그대로 낸다(구버전 앱 영향 없음). `layout=rows`면 기존 필드에 `rows`를 추가한다. 구버전 비율이 줄면 기존 필드 계산을 제거한다.

| # | key | 소스 | 캐시 |
|---|---|---|---|
| 1 | POPULAR | 한국 작품 먼저: `/discover/movie`·`/discover/tv`(`with_original_language=ko`, 인기순, TV는 예능·토크 제외)를 영화·TV 교차로 채움 → 모자라면 `/movie/popular`·`/tv/popular` 교차로 보충 | 공통 6시간, 실패 5분 |
| 2 | NOW_PLAYING | `/movie/now_playing?region=KR` | 공통 6시간 |
| 3 | ON_AIR | 한국 작품 먼저: `/discover/tv` 최근 7일 방영, `with_original_language=ko`, 인기순(예능·토크 제외) → 모자라면 `/tv/on_the_air`로 보충 | 공통 6시간 |
| 4 | ONBOARDING_GENRE | 기존 `getOnboardingCandidates`를 장르 1개로 호출, MOVIE+DRAMA 점수순 병합. 선호 장르 중 결과가 가장 많은 장르 선택 | 사용자별, 없음 |
| 5 | INTERESTED_SIMILAR | 기존 `interestedSimilarContents`의 작품별 목록 중 **근거 작품 1개**(관심작 순서상 결과가 3개 이상인 첫 작품) | 작품별 24시간(기존) |

- TMDB 결과는 기존처럼 content에 upsert한 뒤 내부 contentId로 응답한다.
- 공통 줄(1~3)은 사용자별로 거르지 않는다. 개인 줄(4·5)은 1~3에 나온 작품, 기록·상태·관심작을 제외한다.
- 각 줄은 후보를 최대 10개까지 계산한다. 온보딩이 없으면 4·5줄은 `ONBOARDING_REQUIRED`, 결과가 없으면 `EMPTY`. 앱은 OK가 아닌 줄을 숨긴다.

```json
"rows": [{
  "key": "INTERESTED_SIMILAR",
  "title": "〈사랑의 불시착〉을 좋아한다면, 이 작품도",
  "titleId": "interested.1",
  "status": "OK",
  "anchor": { "contentId": 12, "title": "사랑의 불시착" },
  "items": [{ "contentId": 88, "title": "...", "posterUrl": "...", "contentType": "DRAMA", "detailPath": "...", "reason": null }]
}]
```

## 3. 추천 탭 (`GET /api/recommendations/explore`, 인증 필요)

```json
{ "success": true, "data": {
  "header": { "ottFilterApplied": true, "ottNames": ["넷플릭스", "티빙"], "title": "넷플릭스, 티빙에서 바로 볼 수 있는 작품만 골랐어요" },
  "recordStatus": "HAS_RECORDS",
  "sections": [{
    "key": "RECORD_PEOPLE", "title": "〈무빙〉 속 류승룡의 다른 작품", "titleId": "people.1", "status": "OK",
    "anchor": { "contentId": 31, "title": "무빙" },
    "items": [{ "contentId": 77, "...": "카드 필드", "reason": "류승룡 출연", "ottStatus": "AVAILABLE", "ottNames": ["넷플릭스"] }],
    "emptyMessage": null
  }]
}}
```

`recordStatus`: HAS_RECORDS | RECORD_REQUIRED | UNKNOWN(기록 조회 실패, RECORD_* 섹션은 ERROR). 섹션 `status`: OK | RECORD_REQUIRED | ONBOARDING_REQUIRED | INSUFFICIENT | EMPTY | ERROR.
카드 `ottStatus`: AVAILABLE | UNKNOWN | null(OTT 필터 미적용). 카드 `reason`: ONBOARDING_GENRE=작품 장르, RECORD_PEOPLE="{배우} 출연", RECORD_STORY="#키워드" 최대 3개, RECORD_GENRE="장르 · 장르", RECORD_EMOTION=null.
RECORD_REQUIRED 섹션은 `items: []`와 `emptyMessage`("작품을 기록하면 {닉네임}님만을 위한 추천이 열려요")를 준다. 섹션 하나의 실패는 그 섹션만 ERROR다.

| # | key | 구현 | 근거 |
|---|---|---|---|
| 1 | ONBOARDING_GENRE | 이 브랜치. TMDB discover(`with_genres`, `with_watch_providers`, `watch_region=KR`, flatrate) + DB 장르 매칭 | 선호 장르 1개 |
| 2 | RECORD_PEOPLE | `getSimilarByGroup(PEOPLE)` | Codex 결과의 anchor |
| 3 | RECORD_STORY | `getSimilarByGroup(STORY)` | 〃 |
| 4 | RECORD_GENRE | `getSimilarByGroup(GENRE)` | 〃 |
| 5 | RECORD_EMOTION | 이 브랜치. 감정 매핑(6절) 기반 discover, 근거 작품과 장르가 겹치는 순 | 감정이 붙은 가장 최근 기록 작품 |

공통 필터 순서: 활성 작품 → 기록·상태·좋아요·관심작 제외 → OTT(5절) → 섹션 간 중복 제거(앞 섹션 우선) → 홈 노출 작품 soft 제외.
soft 제외는 사용자별로 10분 캐시한 홈 rows의 contentId를 쓰며, 빼서 3개 미만이 되면 다시 넣는다. 캐시가 없으면 건너뛴다.

헤더: OTT 이름은 온보딩 선택 순서, 3개 초과면 "넷플릭스, 티빙 외 2곳". OTT 미선택이면 `ottFilterApplied: false`, 필터 없이 "{닉네임}님을 위해 골랐어요"(문구 설정).

토글: 이 API는 "나를 위한 추천"이다. "타인 기반 추천"은 백엔드가 없으므로 Android에서 토글을 숨긴다.

## 4. Codex 계약: getSimilarByGroup

- `services/similarByGroup.js`: 이 브랜치가 관리하는 stub이자 호출 지점. 추천 탭은 이 모듈만 import한다.
- `services/tasteScores.js`: Codex가 `getSimilarByGroup` 실제 구현을 export한다.
- 통합: `similarByGroup.js`의 provider 한 줄을 `require('./tasteScores')`로 바꾼다. 인자·결과 검증은 similarByGroup.js에 남아 두 구현에 똑같이 적용된다.

```js
getSimilarByGroup({ userId, contentType, group, limit, excludeContentIds, excludeAnchorContentIds })
// group: 'PEOPLE' | 'STORY' | 'GENRE', contentType: 'MOVIE' | 'DRAMA'
// excludeContentIds: 결과에 넣지 않을 contentId 배열
// excludeAnchorContentIds: 근거(anchor)로 쓰지 않을 contentId 배열. 앞 섹션이 쓴 근거 작품을 넘겨 섹션마다 다른 근거가 나오게 한다.
// → Promise<[{ contentId, score, anchorContentId, anchorTitle, reasonDetail }]>
```

호출 측(이 브랜치)이 가정하는 의미. Codex와 합의가 필요하다.

1. 결과는 score 내림차순, score는 0~1이며 같은 호출 안에서만 비교한다. contentId·anchorContentId는 내부 content_id(문자열 또는 숫자 모두 허용).
2. anchorContentId는 그 사용자가 기록한 활성 작품이다. 어떤 기록을 근거로 고를지는 Codex 쪽 정책이다.
3. reasonDetail: PEOPLE `{ personId, personName }`, STORY `{ keywords: string[] } | null`, GENRE `{ genreNames: string[] }`.
4. excludeContentIds와 그 사용자의 기록 작품은 결과에 넣지 않는다. 호출 측도 한 번 더 거른다.
5. 기록이 없거나 모델이 준비되지 않았으면 `[]`. 예상하지 못한 오류만 throw한다(섹션 ERROR).
6. 호출 측은 MOVIE·DRAMA를 각각 `limit: 30`으로 호출해 score순으로 합친 뒤 OTT 필터 후 10개를 고른다.

7. excludeAnchorContentIds에 있는 작품은 anchor로 쓰지 않는다. 다른 근거가 없으면 `[]`.

섹션 제목에는 근거 작품이 하나여야 하므로, 호출 측은 **score 1위 결과의 anchor**(PEOPLE은 anchor+personId)를 섹션 근거로 정하고 같은 근거의 결과만 쓴다. 3개 미만이면 INSUFFICIENT.
호출 순서는 PEOPLE → STORY → GENRE이며, 앞 섹션이 쓴 anchor를 다음 호출의 excludeAnchorContentIds로 넘긴다. 결과가 `[]`이면 excludeAnchorContentIds 없이 한 번 더 호출해 같은 근거라도 섹션을 채운다.

stub 동작: 항상 `[]`. 기록이 있는 사용자도 2~4번은 EMPTY로 나가고 앱은 숨긴다. 테스트는 의존성 주입으로 fixture 구현을 넣는다.

## 5. OTT 필터

- 출처: TMDB watch/providers `results.KR.flatrate`만. provider ID → 내부 ott_id는 `tmdb_ott_provider_mapping`(없으면 `ott_provider.ott_name` 정규화 비교), 1796은 8로 합친다.
- 저장: 확인한 결과를 `content_ott`에 upsert한다(상세 API·discover·요청 시점 확인 결과 모두). "확인했는데 OTT 없음"을 구분하는 `content_ott_sync`는 마이그레이션 제안 SQL만 만들고, 테이블이 없으면 메모리 캐시(12시간)로 대신한다.
- 요청 시점: 후보 중 OTT 정보가 없는 작품은 TMDB watch/providers를 요청당 최대 10건(동시 4건, 작품당 3초)만 조회한다. 나머지는 그 응답에서 UNKNOWN이고, 응답 후 백그라운드 큐(동시 2건, 최대 500건)가 조회해 content_ott에 저장한다.
- 같은 작품은 요청·백그라운드를 통틀어 한 번에 한 건만 조회한다. TMDB 429는 요청 안에서는 기다리지 않고 UNKNOWN 후 백그라운드로 넘기며, 백그라운드는 Retry-After(없으면 2초, 최대 10초)만큼 기다렸다가 최대 2회 재시도한다. 실패는 5분 캐시한다.
- 판정: AVAILABLE(사용자 OTT에 있음) / NOT_ON_USER_OTT(다른 OTT에만 있거나 없음, 항상 제외) / UNKNOWN(조회 실패).
- 부족 정책: AVAILABLE만으로 채운다 → 3개 미만이면 UNKNOWN으로 보충하고 카드에 `ottStatus: "UNKNOWN"` → 그래도 3개 미만이면 INSUFFICIENT.

## 6. 감정 매핑 (config/emotionMapping.json 초안)

문구용 명사형을 따로 둔다("설레요을 다시" 방지). 키워드 ID는 `scripts/check_emotion_keywords.js`(TMDB GET만)로 `/search/keyword` 정확 일치를 확인한 값만 넣었다(2026-10-23). discover는 장르 OR + 키워드 OR이며, 한국어 작품(`with_original_language=ko`)을 먼저 채우고 모자라면 전체 언어로 채운다.

확인 결과(드라마, 넷플릭스 KR 필터, discover 인기순 상위): 키워드 없이 "설렘"(장르 18|35)은 브레이킹 배드·로 앤 오더 등 해외 범죄극이 상위였고, 로맨스 키워드를 넣어도 언어 제한이 없으면 뱀파이어 다이어리·베터 콜 사울 등 해외작이 상위였다. 한국어 우선 + 키워드면 여신강림·환혼·폭싹 속았수다·도깨비·사랑의 불시착 순으로 나왔다. 같은 조건에서 "통쾌함"은 모범택시·빈센조·더 글로리, "먹먹함"은 폭싹 속았수다·도깨비·동백꽃 필 무렵이었다. "love"(9673)는 범위가 너무 넓어 넣지 않았다.

| ID | 감정 | 명사형 | MOVIE 장르 | DRAMA 장르 | 키워드(TMDB ID) |
|---|---|---|---|---|---|
| 1 | 설레요 | 설렘 | 10749, 35 | 18, 35 | romance 9840, first love 157303, love triangle 128, romantic comedy 386551, office romance 182325 |
| 2 | 놀랐어요 | 놀라움 | 9648, 53, 80 | 9648, 80 | plot twist 275311, conspiracy 10410, investigation 5340 |
| 3 | 애매해요 | — | — | — | 매핑 없음: 감정 섹션의 근거 감정으로 쓰지 않는다 |
| 4 | 화나요 | 통쾌함 | 80, 53, 28 | 80, 10759 | revenge 9748, corruption 417, injustice 163119 |
| 5 | 슬퍼요 | 먹먹함 | 18, 10751, 10749 | 18, 10751 | tearjerker 156924, grief 9872, terminal illness 6564, family relationships 10235 |

2026-12-01 추가: 감정 아이콘이 없는 총평·회차 기록은 감상평 텍스트 감정 분석 결과(POS·NEG·MIXED, 신뢰도 0.7 이상)를 기준작 규칙에 쓴다(`REVIEW_SENTIMENT_USE_IN_RECO=true`일 때만). 효과는 주로 부정적인 감상을 남긴 작품이 기준작에서 빠지는 것이다. `REVIEW_SENTIMENT_OVERRIDE_ICON=true`이면 긍정 아이콘(설레요·놀랐어요)에 텍스트가 확실히 부정(NEG, 신뢰도 0.85 이상)인 기록도 MIXED로 본다. 그 총평이 결정하는 작품, 또는 회차 비율이 0.6 미만으로 떨어진 작품은 기준작에서 빠진다. 아이콘이 있는 기록은 아이콘만 본다. 텍스트는 감정 섹션 제목(위 표)을 만들지 않는다. [REVIEW_TEXT_SENTIMENT.md](REVIEW_TEXT_SENTIMENT.md)

2026-10-26 변경: 2번은 "인상적이에요(깊은 여운, 실화·전기 키워드, vote_average ≥ 7.5)"에서 "놀랐어요(놀라움)"로 바뀌어, 이전 3번(흥미로워요)의 미스터리·스릴러·범죄 설정을 SF·time travel 없이 쓴다. 3번은 "애매해요"가 되어 매핑에서 뺐다. 감정이 여러 개인 기록은 매핑이 있는 감정으로 근거가 된다.

## 7. 문구·후보 구조

- `config/recommendationCopy.json`: 키별 `titles: [{ id, template }]`, `emptyMessage`, `displayLimit`(지금 10). 지금은 첫 템플릿만 쓰고 응답에 `titleId`를 준다. 서버 기동 시 1회 읽고 검증한다.
- 템플릿 문법: `{nickname}`, `{genre|이가}`, `{work|을를}` 등. 〈〉 안 제목은 제목 마지막 글자로 조사를 판정한다. 조사·띄어쓰기 규칙은 `docs/HOME_RECOMMENDATION_LOGIC.md` 6절.
- 후보는 섹션마다 최대 10개 계산하고 `selectItems(candidates, policy)`로 노출분을 고른다. 지금 정책은 앞에서 displayLimit개. 나중의 "10개 중 5개 랜덤"은 seed `userId+날짜`로 이 함수만 바꾼다.

| key | 템플릿 |
|---|---|
| home.POPULAR | 많이 찾는 콘텐츠를 모아봤어요 |
| home.NOW_PLAYING | 지금 극장에서 만나볼 수 있는 영화 |
| home.ON_AIR | 지금 방영 중인 시리즈 |
| home.ONBOARDING_GENRE | {nickname}님이 좋아하는 {genre} 작품 |
| home.INTERESTED_SIMILAR | 〈{work}〉{work\|을를} 좋아한다면, 이 작품도 |
| explore.header | {ottNames}에서 바로 볼 수 있는 작품만 골랐어요 |
| explore.ONBOARDING_GENRE | {nickname}님 취향의 {genre} |
| explore.RECORD_PEOPLE | 〈{work}〉 속 {person}의 다른 작품 |
| explore.RECORD_STORY | 〈{work}〉{work\|과와} 이야기가 닮은 작품 |
| explore.RECORD_GENRE | 〈{work}〉처럼 {genre}{genre\|이가} 끌린다면 |
| explore.RECORD_EMOTION | 〈{work}〉에서 느낀 {emotion}{emotion\|을를} 다시 |
| explore.RECORD_EMOTION.byEmotion.2 | 〈{work}〉처럼 반전에 놀라게 될 작품 |
| explore.RECORD_EMOTION.byEmotion.4 | 〈{work}〉처럼 속이 뻥 뚫리는 작품 |

감정별 템플릿(`byEmotion`)이 있으면 기본 템플릿 대신 쓴다. 지금은 놀랐어요(2)와 화나요(4)에 있다.

## 8. 배치 전후

| 섹션 | 배치 전(stub) | Codex 구현 연결 후 |
|---|---|---|
| 홈 1~5 | 2절 그대로 | 같음 |
| 탭 1, 5 | 이 브랜치 구현 | 같음(5번은 후속으로 STORY 혼합 검토) |
| 탭 2~4 | EMPTY(앱에서 숨김) | getSimilarByGroup 결과 |

## 9. Android 변경

- ApiService: `getHome(layout)`, `getExploreRecommendations()`, rows·sections DTO.
- HomeActivity: `rows`가 있으면 줄별 제목·카드, 없으면 기존 화면. OK가 아닌 줄은 숨김.
- ExploreActivity: `getContents` 2회 호출을 신규 API로 교체. 1번 섹션은 hero 캐러셀, 나머지는 가로 줄. 카드 reason, 헤더 OTT 문구, UNKNOWN 배지, RECORD_REQUIRED 엠티뷰(+기록/검색 CTA). 더미 포스터는 네트워크 실패에만.
- 토글: "타인 기반 추천" 토글 숨김.
- 감정 아이콘→ID 매핑 확정(2026-10-26, [FRONT_EMOTION_RENAME.md](FRONT_EMOTION_RENAME.md)).

## 10. 구현 순서

1. 공통: koreanParticle, recommendationCopy 로더, 기록 전체 제외 쿼리(새 경로 전용).
2. 홈 5줄: tmdbClient 함수(popular, now_playing, on_air), 공통 줄 캐시, `layout=rows`. 기존 응답 회귀 테스트.
3. 추천 탭: similarByGroup stub, OTT 판정·write-through, 섹션 1~5, 라우트·Swagger.
4. Android(별도 저장소).

운영 DB·AWS 접속, migration 실행, merge는 하지 않는다. push는 확인 후.

## 11. 로컬 실행 확인 (2026-10-23)

로컬 MySQL(127.0.0.1)과 실제 TMDB 키로, 실제 `createContentRouter`·서비스를 띄워 확인했다. 인증만 loopback 전용 로컬 헤더로 대체했다(저장소 밖 임시 스크립트). 운영 DB·AWS는 쓰지 않았다.
사용자: 9(온보딩 장르 2·OTT Apple TV/아마존 프라임·관심작 1·기록 2), 4(온보딩 있음·기록 없음), 10(OTT 왓챠·기록 있음).

| 확인 | 결과 |
|---|---|
| 홈 1~5줄 | 사용자 9 기준 모두 OK·10개씩. 기존 필드 유지 |
| 1·3줄 한국 작품 우선 | TMDB original_language 확인: POPULAR 10/10 ko, ON_AIR 10/10 ko |
| 추천 탭 상태 | 9·10: ONBOARDING_GENRE OK, RECORD_PEOPLE/STORY/GENRE EMPTY(stub), RECORD_EMOTION OK. 4: RECORD_* 4개 RECORD_REQUIRED + emptyMessage |
| OTT 필터 | 섹션 카드 모두 AVAILABLE(OTT 필터 discover로 확정). 개별 조회 경로: 후보 15편 중 10건만 요청 중 조회(955ms), 5건 UNKNOWN → 백그라운드 완료 후 모두 판정. OTT 있는 드라마 7편은 TMDB 결과 12행이 content_ott에 저장되고 다음 판정은 DB에서 읽음 |
| 응답 시간(서버 시작 직후) | 홈 0.57s → 0.02s, 추천 탭 1.57s → 0.02s(사용자 9), 1.59s → 0.02s(사용자 10) |

관찰: 홈 4줄 "SF"에 일본 애니(건담 등)가 섞인다(DB content_genre 기준). 관심작이 해외 드라마면 5줄이 번역 제목 없는 해외작으로 채워진다. 이용 OTT가 해외작 위주(Apple TV·아마존 프라임)면 감정 섹션도 한국 작품이 없어 해외작으로 채워진다.

## 12. 카드 공통 필터 (2026-10-23 추가)

`services/recommendationFilter.js`가 홈 5줄과 추천 탭 전 섹션의 카드에 적용된다.

- 제목: 한글이 들어간 제목은 그대로, 아니면 TMDB 영어 제목(원어가 영어면 original_title, 아니면 같은 목록의 en-US 요청 결과), 그것도 없으면 라틴 문자 제목은 그대로, 나머지(일본어·중국어 원제만 있는 작품 등)는 결과에서 뺀다. en-US 목록은 한글 제목도 영어 원제도 없는 항목이 있을 때만 한 번 더 요청한다.
- 애니메이션: 온보딩에서 애니메이션 장르를 고르지 않았으면 홈 4·5줄과 추천 탭 전 섹션에서 뺀다. 판정은 DB content_genre(TMDB 16에 매핑된 내부 장르, 매핑 테이블이 없으면 이름 '애니메이션')와 TMDB 목록의 genre_ids 16. 영화 discover에는 without_genres=16을 붙인다(TV discover는 원래 16을 뺀다). 홈 1~3줄은 모든 사용자 공통이라 제목만 거른다.
- TMDB 목록에서 본 판정 정보(표시 제목, 애니 여부)는 내부 content_id 기준으로 7일 메모리 캐시한다(`services/contentFacts.js`). TMDB 목록을 거치지 않은 작품은 저장된 제목과 content_genre로만 판정하므로, 장르 정보가 없는 작품의 애니 여부는 알 수 없다.
- 줄·섹션은 필터로 빠질 몫을 고려해 후보를 2배(홈 4·5줄) 또는 20개(추천 탭)까지 받은 뒤 거른다.

## 13. 운영 매핑 대조와 재확인 (2026-10-23)

운영 DB 읽기 전용 결과(사용자 제공): tmdb_genre_mapping·tmdb_ott_provider_mapping·overall_review_emotion 있음, content_ott 222행, ott_provider 1~9(7 Laftel).

- TMDB 1796(넷플릭스 광고형): 매핑 행이 없어도 `getWatchProviderIdsFromTmdb`가 `config/ottProviderLinks.json`의 mergeIntoProviderId로 8로 바꾼 뒤 매핑(8→1)을 보므로 넷플릭스로 처리된다. 매핑 행 추가는 필요 없다. 온보딩 OTT 목록은 ott_provider에서 읽으므로(onboardingRepository) 매핑 행을 추가해도 온보딩에는 영향이 없다.
- 라프텔(7)은 TMDB KR 목록에 없어 매핑이 없다. 확인할 수 없는 OTT는 필터에서 빼고, 남는 OTT가 없으면 필터 없이 추천한다(헤더도 미적용 문구).
- display_name_ko가 비어 있으면 TMDB provider ID로 코드의 한국어 이름(넷플릭스 등)을 쓴다.
- 애니메이션: MOVIE·DRAMA 16→5(애니메이션)으로 매핑되어 있어 content_genre 5인 작품이 빠진다. 매핑에 16 행이 없으면 genre_name '애니메이션'으로 찾는다.
- 드라마 로맨스: DRAMA에 로맨스(2) 매핑이 없다(TMDB TV에 Romance 장르 없음). 감정 섹션 "설렘"은 config/emotionMapping.json의 TMDB 장르·키워드를 직접 쓰므로 영향이 없다. 장르 기반 줄(홈 4줄, 추천 탭 1번)에서 로맨스를 고른 사용자는 드라마 없이 영화만 나온다(후속: 로맨스 키워드로 드라마 보충).

보완 후 로컬 재확인(사용자 9·4·10, 실제 TMDB): 개인 줄·섹션 애니 0편(TMDB 상세 장르 대조), 한글 없는 제목은 모두 영어 원작 원제. 중국어·일본어·태국어 원작은 영어 제목으로 대체되고 영어 제목도 없으면 빠짐(예: 断片→Blackout, 広重ぶるう 제외). 첫 요청 홈 0.74s·추천 탭 1.3~1.8s, 두 번째부터 0.01~0.03s로 이전과 비슷.

## 14. 드라마 로맨스 키워드 보완 (2026-10-23)

TMDB TV에 Romance 장르가 없어 DRAMA 로맨스 매핑이 없고, content_genre에도 로맨스 드라마가 생기지 않는다. 홈 4줄과 추천 탭 1번은 로맨스를 고른 사용자의 드라마를 `services/genreKeywords.js`의 키워드 discover로 찾는다.

- 키워드: config/emotionMapping.json 설렘(1)의 DRAMA keywordIds를 그대로 쓴다(romance 9840, first love 157303, love triangle 128, romantic comedy 386551, office romance 182325).
- 한국어 작품 먼저(`with_original_language=ko`), 모자라면 전체 언어. 예능·애니 등은 TV 기본 제외 장르로 뺀다. 결과는 content에 upsert되고 내부 contentId로 나간다(`services/discoverCards.js`, 6시간 캐시).
- 홈 4줄: 로맨스 영화(DB)와 키워드 드라마 목록을 번갈아 채운다. 다른 장르는 기존처럼 인기순 하나로 정렬한다. 선호 타입이 영화면 키워드 조회를 하지 않는다.
- 추천 탭 1번: 영화·드라마 목록을 번갈아 채운다. 키워드 드라마는 사용자 OTT 필터를 붙여 조회하고(OTT 미선택이면 필터 없이), 카드 reason은 "로맨스"다.
- 로컬 확인(실제 TMDB, 사용자 5의 온보딩에서 선호 타입만 메모리에서 BOTH로): 홈 4줄 10편 중 드라마 5편(환혼, 폭싹 속았수다, 낭만닥터 김사부, 21세기 대군부인, 이런 엿같은 사랑). 넷플릭스 기준 추천 탭 1번에 미스터 션샤인·도깨비·사랑의 불시착. 쿠팡플레이 단독 사용자는 TMDB상 로맨스 드라마 1편·로맨스 영화 0편이라 INSUFFICIENT(섹션 숨김)가 맞다.
