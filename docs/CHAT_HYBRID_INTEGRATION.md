# /api/chat 하이브리드 통합: 리뷰 및 운영 인수인계

기준/PR 대상: `feature/qa-1018` (`1996429`까지 반영). 요청 근거는 팀의 “장르 버그 수정 후 하이브리드를 /api/chat에 연결”이다. 기존 JWT, 입력 검사, 사용자 소유권 검사, 응답 필드 의미를 유지했다. 배포/운영 DB/키 설정은 이 PR에서 수행하지 않는다.

## 리뷰 전에 알아야 할 결정

**기본은 legacy이며, hybrid 활성화는 아래 예외를 리뷰어가 수락한 뒤에만 한다.** `RECOMMENDATION_CONTRACT.md` 4절의 “계산은 배치에서, 요청 경로는 조회만”을 그대로 따르면 새로운 사용자 메시지에 대한 상황 점수를 만들 수 없다. 이 PR은 `/api/chat`에 한해 **메시지 조건 추출, 메시지 1개의 임베딩, 준비된 후보와 코사인/조건/50·30·20 재정렬, 답변 생성**을 요청 중 수행하는 안이다. 합의 완료로 간주하지 않는다. 이 예외가 불가하면 legacy를 유지하고 채팅 점수 방식부터 합의해야 한다.

Python/다른 프로세스 실행, TMDB 조회, 작품 임베딩 생성, 개인화 모델 학습/계산은 운영 요청 중 하지 않는다. 홈/추천 탭의 `getSimilarByGroup` 계약이나 `similarByGroup.js`, `tasteScores.js` 연결을 바꾸지 않는다. 다른 API에 채팅 점수를 전달하지 않는다.

## 무엇을 수정했나

| 문제 | 수정 |
|---|---|
| 영문 Comedy/Drama와 한국어 DB 장르 불일치 | 별칭을 정확한 라벨로 비교. `휴먼·드라마`, `역사·시대극`, `다큐`와 팀의 TV 표시 매핑 반영. 영화/TV 의미를 섞지 않음 |
| 요청마다 Python 및 TMDB 호출 | REAL_DB 개인화 CSV + 오프라인 작품 카탈로그를 읽는 어댑터로 교체 |
| TMDB 제목/장르가 DB 표시값을 덮음 | 제목/ID/포스터는 현재 DB, 장르 문자열은 `genreListSql` 공통 SQL만 사용 |
| 작품 이유가 기존 모델 문자열이고 자유형 답변만 생성 | 구조화된 `{reply,reasons:[{contentId,reason}]}` 검증 후 ID로 연결. 순위 변경 없음 |
| keywords가 항상 빈 배열, null 유형/배열 제한 미검사 | 명시한 제목 검색어 추출/필터, ANY 정규화, 각 5개×80자 검사 |
| OpenAI 오류 일괄 처리 | 429→503 OPENAI_RATE_LIMITED, JSON/스키마/거절/미완료→502 OPENAI_INVALID_RESPONSE, 기타→502 OPENAI_UNAVAILABLE |
| 자료 미준비를 “기록 없음”으로 안내 | 전체 배치 없음/손상은 503. 사용자 점수 대기와 기록 없음은 다른 안내 코드 |
| 호스트 환경에 따라 로그 테스트 실패 | 두 자식 프로세스 테스트에서 호스트의 비밀 환경변수를 격리. 운영 로거/마스킹은 변경 없음 |

## 코드와 문서 읽는 순서

| 분류 | 파일 | 역할 |
|---|---|---|
| API 진입 | `services/chatService.js` | 기존 입력/인증 후 활성화·요청 제한, legacy/hybrid 분기 |
| API 연결 | `services/chatHybridService.js` | 의도 검증, DB/배치 주입, 이유 검증, 기존 DTO/오류 변환 |
| DB 조회 | `repositories/chatHybridRepository.js` | 인증 사용자 기록, 삭제 제외, typed TMDB→내부 ID, 공통 장르 SQL. SELECT만 수행 |
| 배치 조회 | `services/chatPreparedData.js` | REAL_DB 점수/카탈로그 검증, 사용자별 분리, 준비된 작품 벡터 전달 |
| 계산 | `services/hybridRecommendationService.js` | 제외/조건 검사, 결정적 50/30/20 계산·정렬. API에서는 preparedOnly=true |
| OpenAI | `services/openAiChatService.js`, `openAiEmbeddingService.js` | 조건/이유와 메시지 벡터. 원문 로그 없음. Responses store:false |
| 장르 수정 | `services/chatGenres.js`, `chatRecommendationService.js` | 한국어/영문 필터와 기존 공통 장르 SQL 유지 |
| 오프라인 준비 | `scripts/prepare-chat-catalog.js` | DB/TMDB 조회+작품 임베딩, 검증 후 파일 원자 교체. DB 쓰기 없음 |
| 검증 | `test/chat*.test.js`, `test/hybridRecommendationService.test.js`, `test/openAiChatService.test.js` | 인증, 사용자 분리, 조건/점수/설명, 실패 처리, 런타임 child_process 미사용 |
| 명세 | `swagger/chatSwagger.js`, `openapi.json`, `docs/FRONT_CHAT_HYBRID.md` | 응답 추가 필드/오류/앱 표시 규칙 |
| 과거 독립 데모 | `scripts/hybrid-demo.*`, `scripts/lib/demoRecommendationService.js`, `scripts/load_demo_catalog.py`, `scripts/smoke-*.js` | 로컬 실험용. 운영 Express 앱에서 import/등록하지 않음. Python을 쓰는 데모는 운영 요청 규약의 구현 예제가 아님 |

`services/existingRecommendationService.js`는 `scripts/lib/demoRecommendationService.js`로 이동했다. 운영 의존성에서 Python 실행 코드를 제거하기 위한 이동이다. 기존 Python 알고리즘은 수정하지 않았다.

## 점수와 근거

- 취향: 기존 `user_personalized_recommendations.csv`의 `personalized_score`(0~1)×100. `user_source=REAL_DB`만 허용, 사용자 ID 문자열로 분리. 합성 사용자 결과/순위 숫자를 취향 점수로 대신하지 않는다.
- 상황: 메시지와 공개 작품 설명 벡터의 코사인 유사도(음수는 0)×100. 모델명이 같고 작품 텍스트 해시가 일치해야 한다.
- 조건: 확인 가능한 활성 조건의 충족 비율×100. 필수 불일치/정보 누락 후보 제외. 전체 드라마 길이는 미지원, 드라마 길이는 회당 길이의 최대값이다.
- TV 로맨스/역사/스릴러 조건(10749/36/53)은 팀이 백필한 DB 표시 장르로 평가하고 근거를 `DB_CANONICAL_GENRE`로 명시한다. 나머지 원시 장르/국가/시간 근거는 준비된 TMDB 정보다. DB 장르 ID를 TMDB ID로 해석하지 않는다.
- 합산: 취향×0.5 + 상황×0.3 + 조건×0.2. 만족 확률이 아니다. LLM이 점수/순위를 만들지 않는다.
- 기록/상태 작품을 제외하고, 내부 ID가 있는 작품만 반환. DB 후보 중 취향 점수 상위 최대 40개(1~100 설정)를 비교하므로 전체 카탈로그 최적 결과를 보장하지 않는다. 후보 밖에 조건에 맞는 작품이 있을 수 있다.

## 배치 입력과 배포 준비

운영 담당자는 먼저 **운영 DB에 대응하는** 기존 개인화 배치를 준비한다. 기존 `recommendation/algorithm/user_personalized_recommender.py`는 REAL_DB 모드와 합성 검증 모드를 구분한다. 운영은 `--use-synthetic`을 쓰면 안 된다. 해당 배치의 데이터셋/의존성/DB 스냅샷은 기존 담당자가 검증한다. PR만 합쳐서는 사용자 점수가 생성되지 않는다.

점수 CSV 필수 열: `user_source,user_id,recommended_type,recommended_tmdb_id,personalized_score,rank`. 선택 근거 열: `recommendation_reason,raw_profile_similarity,profile_quality,recommended_mapping_confidence`. 최대 5MiB, 사용자당 2,000행. 검증되지 않은 점수/중복 작품은 오류다. 점수 CSV도 작업용 경로에 완성한 뒤 원자 교체하여 이전 정상 파일을 보존한다.

서버 전용 환경 설정 예시(초기 상태):

```dotenv
OPENAI_CHAT_ENABLED=false
CHAT_RECOMMENDATION_MODE=legacy
CHAT_RECOMMENDATIONS_CSV=/srv/litcut/recommendation/output/user_personalized_recommendations.csv
CHAT_HYBRID_CATALOG_PATH=/srv/litcut/recommendation/output/chat_catalog.json
CHAT_HYBRID_CANDIDATE_LIMIT=40
OPENAI_EMBEDDING_MODEL=text-embedding-3-small
OPENAI_REQUEST_TIMEOUT_MS=20000
```

`OPENAI_API_KEY`, `OPENAI_TEXT_MODEL`은 기존 서버 설정을 사용한다. 작품 카탈로그 배치를 실행할 환경에만 `TMDB_API_KEY`가 필요하다. Python은 기존 점수 배치/독립 데모에만 필요하며 운영 채팅 서버 요청에는 필요 없다.

운영 담당자가 데이터/키/비용을 확인한 뒤 별도로 실행:

```sh
node scripts/prepare-chat-catalog.js --confirm-live
```

이 명령은 유료 OpenAI 작품 임베딩 호출과 TMDB 조회를 한다. 현재 DB 제목, typed TMDB ID, 한국어 줄거리, TMDB 장르/국가/길이, 임베딩 모델/벡터/텍스트 해시를 `chat-catalog-v1` JSON으로 저장한다. 최대 2,000작품/64MiB. 모든 준비가 성공한 경우에만 이전 파일을 교체한다. content/genre/content_genre 등 DB에 쓰지 않는다. 장르 연결은 최신 팀 규약의 `contentGenreLinks` 공용 규칙과 백필/저장 linker가 담당한다. 채팅 및 이 배치는 장르 연결을 쓰지 않는다.

읽은 점수/작품 파일은 서버 인스턴스에서 캐시한다. **배치 파일 갱신 또는 임베딩 모델 변경 후 서버 재시작 필수.** 새 기록은 즉시 제외에 반영되지만 취향 점수 반영은 다음 배치+재시작 이후다. 배치와 DB 제목이 다르거나 해당 작품이 없으면 그 후보는 제외한다. 메타데이터는 배치 시점 스냅샷이며 자동 실시간 갱신이 아니다.

리뷰어가 채팅 계산 예외를 수락하고 staging 검증까지 마친 뒤 `OPENAI_CHAT_ENABLED=true`, `CHAT_RECOMMENDATION_MODE=hybrid`로 전환한다. 되돌리기는 모드 legacy + 재시작. 기존 OPENAI_CHAT_ENABLED=false는 외부 호출 전에 503으로 차단한다. 키/CSV/카탈로그/가상환경/로그는 PR에 올리지 않는다.

## API/실패 처리와 검증

[앱 전달 규약](FRONT_CHAT_HYBRID.md)을 먼저 본다. 기본 API 명세 [CHAT_API_SPEC.md](../CHAT_API_SPEC.md)는 legacy 동작을 유지하며 hybrid 추가사항은 이 문서와 FRONT 문서가 설명한다. 대화 저장/conversationId는 구현하지 않았다.

- 사용자당 60초 10회, hybrid 동일 사용자 동시 1개, 인스턴스당 동시 4개. 다중 서버에 공유되는 제한은 아니다.
- 전체 배치 준비 실패: 503 `CHAT_BATCH_NOT_READY`, `CHAT_CATALOG_INVALID`, `CHAT_SCORES_INVALID`.
- 사용자별 결과 없음: `PREFERENCE_PROFILE_REQUIRED`(기록 없음) 또는 `PREFERENCE_BATCH_PENDING`(기록 있음), 추천 배열은 비움.
- 자료/DB/공급자 장애를 임의 점수나 인기 추천으로 숨기지 않는다.
- OpenAI는 통상 조건 추출 1회 + 메시지 임베딩 1회 + 답변 1회. 후보가 없으면 임베딩/답변 생략. 공급자 타임아웃은 각 호출 기준이라 종단 지연은 staging에서 측정해야 한다.

```sh
npm test
npm run docs:openapi
```

자동 테스트는 DB/외부 AI 응답을 모의 처리한다. JWT 검증은 로컬 HTTP로 확인하며 운영 DB나 유료 API 호출을 하지 않는다. 배포 담당자는 staging의 기록 있는 테스트 계정/신규 계정으로 legacy와 hybrid, 제목·장르·러닝타임, 잘못된 토큰/타 사용자 ID, 자료 누락/공급자 오류를 확인한다. 자동 테스트 통과를 운영 데이터/추천 품질 검증 완료로 해석하지 않는다.

## 2026-11-10 팀 테스트 피드백 반영

legacy 추천은 사용자 기록 제외 → 개인화 CSV → DB 장르 일치 후보 → 저장 추천 → 인기 후보 순으로 선별한다. 각 단계에서 장르/제목 조건을 다시 확인하고 부족한 수를 부적합 작품으로 채우지 않는다. DB 줄거리는 LLM 작품별 설명에 포함한다. OTT 응답은 content_ott/ott_provider 연결 근거이며 현재 가용성의 보증은 아니다. 하루 요청 한도는 `CHAT_DAILY_LIMIT`(기본 50, KST, 프로세스 메모리)다. legacy에도 앱의 TMDB 상세 클라이언트를 재사용해 준비한 국적 파일을 연결했다. 아래 준비 절차를 수행한 뒤 서버를 재시작하면 적용된다.


## legacy 한국 작품 우선: TMDB 연결

`legacy`는 `CHAT_RECOMMENDATION_MODE=legacy`라는 서버 설정값이며, 로컬 폴더나 서버 주소 이름이 아니다. 로컬과 배포 서버 모두 같은 코드에서 이 설정으로 동작한다. `OPENAI_TEXT_MODEL`과는 별개다.

앱의 `tmdbClient.getContentDetailsFromTmdb`가 제공하는 `originalLanguage`, `productionCountries`를 그대로 재사용한다. DB 국적 컬럼 추가, 개인화 CSV, 임베딩, OpenAI 호출 없이 준비할 수 있다. 팀의 요청 중 TMDB 호출 금지 규칙을 유지하기 위해 다음 오프라인 명령으로 DB의 활성 작품 전체(MOVIE/DRAMA 구분)에 대한 파일을 만든다.

```dotenv
# 새 서버(저장소 ~/LITCUT_Backend) 기준. recommendation/output/은 Git에서 제외된다.
CHAT_TMDB_ORIGINS_PATH=/home/ubuntu/LITCUT_Backend/recommendation/output/chat_origins.json
```

```sh
cd ~/LITCUT_Backend
node scripts/prepare-chat-origins.js --check          # DB + TMDB 3건만 확인, 파일을 쓰지 않음
node scripts/prepare-chat-origins.js --confirm-tmdb   # 파일 생성(--out=<절대경로>.json으로 경로 지정 가능)
pm2 restart litcut-backend
```

- 읽는 `.env` 변수: `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `TMDB_API_KEY`(백엔드와 같은 이름), `CHAT_TMDB_ORIGINS_PATH`. 실제 환경변수가 `.env`보다 우선한다.
- 출력 경로는 `--out`, 없으면 `CHAT_TMDB_ORIGINS_PATH`이며 `.json`으로 끝나야 한다. 임시 파일에 쓴 뒤 바꿔치기하므로 실패해도 이전 파일이 남는다.
- 실패 시 `stage=CONFIG|DB|TMDB|VALIDATE|WRITE code=...`와 한 줄 안내만 출력한다(키·DB 값·TMDB 응답 본문은 출력하지 않음). 예: `OUTPUT_PATH_MISSING`, `DB_CONFIG_MISSING missing=...`, `ER_ACCESS_DENIED_ERROR`, `ECONNREFUSED`, `TMDB_HTTP_401`, `TMDB_HTTP_429`, `NETWORK_ENOTFOUND`, `EACCES`.
- 파일 형식은 `chat-origins-v2`이며 작품마다 `ageRating`(ALL·12·15·19, 모르면 `null`)을 함께 저장한다. 작품당 TMDB 요청 1번(`append_to_response`로 등급 포함). 예전 v1 파일도 그대로 읽히며(등급 미상 취급) 19 등급 처리를 쓰려면 배치를 한 번 다시 실행한다.
- TMDB에 없는 작품(404)은 원어·국가·등급 미상으로 저장한다(한국 작품으로 추정하지 않음).
- 대량 요청 중 간헐적인 오류(ETIMEDOUT·ECONNRESET·EAI_AGAIN·요청 시간 초과·5xx·429)는 1초→2초→4초 기다렸다가 최대 3번 다시 요청한다(429는 Retry-After 우선). 그래도 실패한 작품은 미상으로 저장하고 계속 진행하며, 끝에 실패 개수와 코드별 개수를 출력한다. 실패가 전체의 5%를 넘으면 파일을 쓰지 않고 `code=TOO_MANY_FAILURES`로 끝난다(이전 파일 유지). 401·403·키 없음은 즉시 중단.
- 동시 요청 2개, 요청당 제한 시간 15초(상세 요청 기준).
- `.env`는 백엔드(`app.js`)와 같은 로더(`config/env.js`)로, 다른 모듈을 불러오기 전에 읽는다.

서버 담당자가 배포 코드/DB/TMDB 키를 확인한 뒤 위 명령을 실행하고 서버를 재시작한다. 환경변수만 추가하면 파일이 자동 생성되는 것은 아니다. 명령은 DB를 읽고 앱 TMDB 클라이언트로 원어/제작국가만 추려 저장한다. DB 쓰기와 OpenAI 호출은 없다. 실패하면 이전 정상 파일을 유지한다. 새 작품 추가 또는 국가 정보 변경 시 재생성+재시작한다. 파일은 `recommendation/output` 아래에 두어 Git에서 제외한다.

선택 규칙:
- 온보딩 관심작에 원어가 외국어인 것으로 확인된 작품이 있으면 기존 후보 순위를 유지한다. 원어 누락 시 알려진 제작국가에 KR이 없을 때 외국 작품으로 본다. 정보 누락은 외국 취향으로 추정하지 않는다.
- 그 밖에는 원어 ko 작품, 원어가 없으면 제작국가 KR 작품을 먼저 배치한다. 한국 후보 안에서 ANY 영화/드라마를 섞고 나머지 자리는 다른 후보로 채운다. 점수/DB ID/장르 조건은 그대로다.
- 경로 미설정: 이전 추천 기능 유지, 국가 우선순위는 미적용. 경로 설정 후 파일이 없거나 손상됐으면 안전한 503 `RECOMMENDATIONS_UNAVAILABLE`로 반환한다. 자료 오류를 숨기고 성공으로 처리하지 않는다.

테스트는 모의 TMDB 응답과 국가 파일을 사용한다. 실제 새 서버의 DB/TMDB 키/국가 파일 생성은 배포 담당자가 수행해야 한다.
