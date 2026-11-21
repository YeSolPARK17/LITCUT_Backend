# 추천 계약 (팀 공유, 하이브리드 작업용, 2026-10-23)

추천 관련 작업을 여러 사람이 동시에 할 때 지켜야 할 경계다. 설계 상세는 `HOME_ROWS_EXPLORE_DESIGN.md`, 앱 연동은 `FRONT_HOME_EXPLORE.md`에 있다.

## 1. 역할 분담

| 영역 | 담당 | 브랜치 | 파일 |
|---|---|---|---|
| 홈 5줄, 추천 탭 API, 카드 필터(OTT·애니·제목·기록 제외), 문구 | 백엔드(이 저장소 주 담당) | `feature/qa-1018` | `services/homeRows.js`, `homeCommonRows.js`, `exploreService.js`, `exploreOtt.js`, `recommendationFilter.js`, `contentFacts.js`, `discoverCards.js`, `genreKeywords.js`, `config/recommendationCopy.json`, `config/emotionMapping.json` |
| 계약 지점(stub) | 백엔드 | `feature/qa-1018` | `services/similarByGroup.js` — 인자·결과 검증과 provider 한 줄. 다른 담당은 수정하지 않는다 |
| TF-IDF 특징·유사도 배치 | Codex | `feat/tfidf-pipeline` | `recommendation/`, `scripts/tmdb_*`, `services/tasteScores.js` |
| 하이브리드 추천 | 팀원 | `feat/hybrid-recommendation` | 2절 계약을 지키는 provider(새 파일). 연결 방식은 4절 |
| 챗봇 추천 | 백엔드 | `feature/qa-1018` | `services/chatService.js`, `chatRecommendationService.js`, `openaiChatClient.js` |

다른 담당의 파일을 고쳐야 하면 직접 고치지 말고 그 담당에게 요청한다.

## 2. getSimilarByGroup 계약

추천 탭의 기록 기반 섹션(RECORD_PEOPLE, RECORD_STORY, RECORD_GENRE)은 `services/similarByGroup.js`만 호출한다. 실제 구현은 `services/tasteScores.js`(Codex)가 export하고, 통합할 때 similarByGroup.js의 provider 한 줄만 바꾼다.

```js
getSimilarByGroup({ userId, contentType, group, limit, excludeContentIds, excludeAnchorContentIds })
// userId: 내부 사용자 ID(문자열 또는 숫자)
// contentType: 'MOVIE' | 'DRAMA'
// group: 'PEOPLE' | 'STORY' | 'GENRE'
// limit: 1..100 (어댑터가 잘라서 넘김. 호출 측: PEOPLE 50, GENRE 30~50, STORY EXPLORE_STORY_SIMILAR_LIMIT 기본 100. 2026-11-21 이전 1..50)
// excludeContentIds: 결과에 넣지 않을 contentId 배열
// excludeAnchorContentIds: 근거(anchor)로 쓰지 않을 contentId 배열(앞 섹션이 쓴 근거)
// → Promise<[{ contentId, score, anchorContentId, anchorTitle, reasonDetail }]>
```

| 규칙 | 내용 |
|---|---|
| 정렬·점수 | score 내림차순, 0~1. 같은 호출 안에서만 비교한다 |
| anchor | 그 사용자가 기록한 활성 작품. 어떤 기록을 근거로 고를지는 구현 쪽 정책. excludeAnchorContentIds에 있는 작품은 anchor로 쓰지 않는다 |
| reasonDetail | PEOPLE `{ personId, personName }`(personName 필수), STORY `{ keywords: string[] }` 또는 null, GENRE `{ genreNames: string[] }`(1개 이상 필수) |
| 제외 | excludeContentIds와 그 사용자의 기록·상태 작품은 넣지 않는다(호출 측도 다시 거른다) |
| 빈 결과 | 기록이 없거나 모델이 준비되지 않았으면 `[]`. 예상하지 못한 오류만 throw(그 섹션만 ERROR) |
| 성능 | 요청 경로에서 실행되므로 미리 계산한 결과를 DB/메모리에서 읽기만 한다. 목표 200ms 이내. TMDB 등 외부 호출 금지 |

### Provider 선택과 어댑터 규칙 (2026-10-24)

- `SIMILARITY_PROVIDER=stub|tfidf`(기본 `stub`). 모르는 값은 `stub`(경고 로그). `stub`이면 TF-IDF 모듈(`services/tasteScores.js`)을 로드하지도 초기화하지도 않는다.
- 수명주기(2026-10-25, Provider `feat/tfidf-pipeline` `2332b09` 기준):
  - 시작: `app.js`가 DB 확인 뒤, **listen 전에** `initializeSimilarityProvider()`를 await한다. `tfidf`면 `require('./tasteScores')` 후 `initializeProvider()`를 한 번 호출한다(최대 30초).
  - **tfidf ready 판단은 `getProviderStatus().ready` 기준**(2026-10-25, Provider `34376a8`). `initializeProvider()`가 성공해도 `ready !== true`면 준비 안 됨으로 보고 초기화 실패와 똑같이 stub처럼 동작한다(모델 누락을 정상 준비로 표시하지 않기 위해). 상태 코드: `READY`, `NOT_INITIALIZED`, `MODEL_NOT_FOUND`, `MODEL_INVALID`, `DB_UNAVAILABLE`(형식이 다른 값은 `UNKNOWN`). 상태 확인은 시작 시 1회, 재시도 없음.
  - `getProviderStatus`가 없는 옛 Provider는 `initializeProvider()` 성공만으로 ready로 보고 경고 로그(`similarity_provider_status_unavailable`)를 남긴다.
  - 시작 로그 한 줄: `Similarity provider: stub` / `tfidf ready` / `tfidf not ready (상태 코드)` / `tfidf failed(오류 코드)`.
  - `/health` 응답의 `similarityProvider`: `available`(준비됨) / `unavailable`(준비 안 됨·초기화 실패·초기화 전) / `disabled`(stub). `/health`는 인증 없이 열려 있으므로 엔진 이름과 상태 코드는 내리지 않는다. 원인 코드는 시작 로그(`Similarity provider: tfidf not ready (MODEL_NOT_FOUND)` 등)와 경고 로그에서 본다. 서버 자체는 정상이므로 `status`는 항상 `ok`.
  - 준비 전(초기화 중) 요청: 어댑터가 stub처럼 `[]`를 돌려 기록 기반 섹션이 EMPTY. listen 전에 await하므로 정상 기동에서는 생기지 않는다.
  - **초기화 실패(시간 초과 포함): 서버는 정상 기동한다.** 경고 로그(`similarity_provider_init_failed`, 오류 코드만)를 남기고 어댑터는 stub처럼 동작(기록 기반 섹션 EMPTY, ERROR 아님). 다른 API는 영향 없음.
  - **실패 후 재시도는 하지 않는다. 복구는 서버 재시작.**
  - 종료: SIGTERM/SIGINT에서 새 연결을 받지 않고 진행 중 요청을 마친 뒤(최대 10초) Provider의 `closeProvider()`(DB Pool 종료)를 호출한다.
  - 준비된 뒤 Provider 호출이 throw하면(DB 끊김 등) 지금처럼 그 섹션만 ERROR.
- **운영은 모델 준비 전까지 `stub` 유지.** 운영에서 `tfidf`로 바꾸려면 litcut 운영 DB용 메타데이터·이웃 테이블과 모델 아티팩트 배포가 먼저 필요하다. 연결만으로 운영 추천을 켜지 않는다.
- limit: 어댑터가 1~100으로 잘라서 넘긴다(Provider는 101 이상을 DB·모델 접근 전에 거부. 2026-11-21 이전 50). 모델은 기준작·그룹마다 이웃을 최대 50개(`TOP_N`) 저장하므로, 기준작 하나에서 나오는 결과는 50개를 넘지 않는다.
- ID: Provider가 준 `contentId`·`anchorContentId`(문자열)를 `Number.isSafeInteger`로 확인해 숫자로 바꾼다. 범위를 넘거나 숫자가 아닌 항목은 버리고 개수만 경고 로그로 남긴다. 제외·중복 판정은 숫자 기준.
- Provider 결과: 모델 파일 없음·유효 기록 없음 → `[]`(섹션 EMPTY, 기록이 없는 사용자는 호출 없이 RECORD_REQUIRED). 체크섬 불일치·JSON 손상·DB 연결 실패 → throw(그 섹션만 ERROR, 오류 코드만 로그).

- 표시 방어(2026-10-24): STORY 카드 reason은 한글이 있는 키워드만 쓰고, 없으면 "비슷한 이야기". GENRE 제목은 genreNames에서 "휴먼·드라마"/"드라마"를 건너뛰고 다음 장르를 쓴다(그것뿐이면 그대로).
- 시간 제한: 섹션 하나의 Provider 단계(재호출 포함)가 3초를 넘으면 그 섹션만 ERROR(`SIMILARITY_SECTION_TIMEOUT`). Provider 호출 자체는 취소되지 않고 백그라운드에서 끝나며, Provider가 동기 작업(`execFileSync` 등)으로 이벤트 루프를 막으면 타이머도 그만큼 늦게 발동한다. 목표는 여전히 200ms다.

호출 측이 하는 일: MOVIE·DRAMA를 각각 호출해 score순으로 합친다. STORY·GENRE는 1위 결과의 anchor를 섹션 근거로 정해 같은 근거 결과만 쓴다. PEOPLE은 limit 50으로 받아 (anchorContentId, personId) 묶음으로 모으고, 3개 이상인 묶음 중 score 합이 가장 큰 묶음(같으면 더 높은 첫 결과)을 쓴다. 필터 뒤 3개 미만이면 다음 묶음(최대 3묶음)을 시도하고, 3개 이상 묶음이 없을 때만 INSUFFICIENT다(2026-10-25, Provider 정렬 계약은 그대로).

근거 작품 배분(2026-10-25): 섹션마다 앞 섹션이 쓰지 않은 근거 작품을 우선하고, 그런 근거의 결과가 없을 때만 앞 섹션 근거를 다시 쓴다(기본 동작). `EXPLORE_ANCHOR_REUSE_RATIO`(0~1)를 설정하면 **RECORD_STORY에만** 추가 규칙이 켜진다: 앞 섹션 근거를 뺀 호출과 빼지 않은 호출을 함께 해서, 뺀 쪽 1위 점수가 빼지 않은 쪽 1위 점수의 그 비율 미만이면 앞 섹션 근거를 그대로 쓴다. 같은 근거를 다시 쓴 섹션 수만 경고 로그(`explore_anchor_reused`, count)로 남긴다.
- **기본은 꺼짐(값 없음).** STORY 흔한 키워드("대한민국", "서울", "소설 원작" 등) 문제가 해결된 뒤 켠다. 시험(2026-10-25)에서 0.7은 17번은 나아졌지만 19번은 흔한 키워드로 점수가 높은 〈기생충〉으로 바뀌어 나빠졌다.
- 계약상 score는 같은 호출 안에서만 비교하는데 이 규칙은 **서로 다른 호출의 점수를 비교**한다. 기준값은 시험 후 정한다.
- 잘못된 값은 꺼짐으로 처리하고 경고 로그(`explore_anchor_reuse_ratio_invalid`)를 남긴다.

similarByGroup.js가 계약을 어긴 행(점수 범위 밖, anchor 누락, 자기 자신, 중복)은 버리고 경고 로그를 남긴다. 테스트: `test/explore.test.js`의 contract 테스트.

## 3. 내부 contentId 원칙

- API 응답, 계약 함수의 입출력, 추천 결과 저장은 모두 **내부 `content.content_id`** 를 쓴다. TMDB ID는 TMDB 조회와 upsert 매칭에만 쓴다.
- 같은 TMDB 숫자라도 MOVIE와 DRAMA는 다른 작품이다(`uk_content_tmdb_type(tmdb_id, content_type)`).
- 아직 DB에 없는 TMDB 작품을 추천하려면 먼저 `content`에 upsert하고 그 content_id를 쓴다(`repositories/contentUpsert.js`). content_id를 미리 만들거나 TMDB ID로 대신하지 않는다.
- 삭제된 작품(`deleted_at` 있음)은 내보내지 않는다. BIGINT는 문자열로 다뤄도 된다(정수로 바꿀 때 정밀도 주의).
- 앱의 상세 이동은 `detailPath`(`/api/contents/{contentType}/{contentId}/detail`)를 쓴다.

## 3-1. 장르 연결은 백필만 쓴다 (2026-10-23)

- `content_genre`는 공용 규칙 모듈 `services/contentGenreLinks.js`를 통해서만 쓴다. 매핑(`tmdb_genre_mapping`, 조건 `skip_if_tmdb_genre_ids`), 키워드 매핑(`tmdb_keyword_genre_mapping`), 장르 순서(`sort_order`)를 한 곳에서 적용하기 위해서다. 이 모듈을 쓰는 곳은 둘이다: 백필(`scripts/backfill_tmdb_content_relations.cjs`, 전체 재계산·조건 장르 정리, `--only-missing-genres`로 연결 없는 작품만)과 앱 저장 경로(`services/contentGenreLinker.js`, 2026-10-26부터; 저장한 작품에 연결이 하나도 없을 때만 백그라운드로 추가하고, 이미 연결이 있는 작품은 건드리지 않는다). 그 밖의 앱·추천 배치 코드는 쓰지 않는다(`test/genreWriters.test.js`).
- `genre` 행은 검토된 마이그레이션 SQL로만 추가한다(새 장르는 `is_onboarding_visible = 0`).
- 앱 런타임 코드는 두 테이블에 쓰지 않는다(`test/genreWriters.test.js`가 검사). Codex writer(`recommendation/writers/`)도 장르 연결을 하지 않기로 했다. 시드 작품의 장르는 다음 백필에서 붙는다.
- 화면에 내보내는 장르 문자열은 `repositories/genreListSql.js` 하나로 만든다(애니메이션 → TMDB 순서 → 휴먼·드라마 맨 뒤). 다른 곳에서 GROUP_CONCAT을 새로 만들지 않는다.

## 4. 요청 중 Python 금지

- Python(`recommendation/`)은 오프라인 배치 전용이다. 수동 실행 또는 cron/systemd timer로 돌리고, 결과는 DB 테이블이나 배치 산출물로 남긴다.
- Express 요청 처리 중에 Python이나 다른 프로세스를 띄우지 않는다(`child_process` 사용 금지). 지금 런타임 코드에는 없다.
- 요청 경로는 배치 결과를 읽기만 한다. 배치가 실패하면 이전 결과를 유지하고, 결과가 없으면 계약대로 `[]`를 돌려 섹션이 숨겨지게 한다.
- 하이브리드 추천도 같은 원칙이다. 계산은 배치에서, 요청 경로에는 2절 계약을 지키는 조회 함수만 둔다. 하이브리드 결과를 어디에 연결할지(추천 탭 섹션 교체·추가, 홈 RECORD 단계, 별도 API)는 팀이 정한 뒤 연결한다. 정하기 전에는 API에 연결하지 않는다.

## 5. 챗봇: OPENAI_CHAT_ENABLED, store:false 유지

- 챗봇은 `OPENAI_CHAT_ENABLED=true`일 때만 동작한다(아니면 503 CHAT_DISABLED). 기본은 꺼져 있다.
- OpenAI 요청은 `store: false`로 보낸다(`services/openaiChatClient.js`). 대화 내용을 OpenAI 쪽에 저장하지 않기 위한 설정이므로 바꾸지 않는다.
- 프롬프트·응답 원문을 로그에 남기지 않는다. 추천 후보를 프롬프트에 넣을 때도 내부 contentId와 제목 등 필요한 필드만 넣는다.
- 모델 이름은 `OPENAI_TEXT_MODEL` 환경 변수로만 정한다(코드에 고정하지 않는다).

## 6. 브랜치·PR 흐름

1. 기준 브랜치는 `feature/qa-1018`이다. 작업 브랜치는 여기서 만든다(`feat/<주제>`).
2. `feat/hybrid-recommendation`처럼 이미 있는 브랜치는 작업 전에 `feature/qa-1018`을 먼저 merge해 최신 계약과 맞춘다.
3. PR 대상은 `feature/qa-1018`. PR 본문에 바뀐 API·환경 변수·마이그레이션을 적는다.
4. PR 전에 확인:
   - `npm test` 전부 통과(라우트-Swagger 비교 `test/routeSwagger.test.js` 포함)
   - 새 라우트는 Swagger에 문서화하고 `npm run docs:openapi`로 `openapi.json` 갱신
   - Android 응답 형태는 바꾸지 않는다. 필드 추가만 허용하고, 바꿔야 하면 `FRONT_*.md`에 먼저 적고 합의
   - 운영 DB 변경은 `scripts/migrations/proposed_*.sql`로만 제안하고, 실행은 담당자가 백업 후 한다
5. merge와 push는 리뷰어(저장소 관리자) 확인 후. 다른 담당의 파일(1절)이 diff에 있으면 그 담당의 확인을 받는다.
