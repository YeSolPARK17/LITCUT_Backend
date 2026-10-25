# 추천·LLM 모듈: 팀원 및 AI 에이전트 인수인계

> 백엔드 저장소에서 `/api/chat`에 연결한 후속 변경과 배포 전 확인은 [CHAT_HYBRID_INTEGRATION.md](CHAT_HYBRID_INTEGRATION.md)를 먼저 참고한다. 아래는 원래 독립 모듈의 범위/준비 안내이며 이 저장소에서는 `cd binge-backend` 단계를 생략한다.

> 백엔드 저장소로 옮긴 문서입니다(원본: Android 저장소 `login-app-team/login-app` 커밋 `cc83b42`, `binge-backend/`). 본문의 `binge-backend/` 경로와 `cd binge-backend`는 이 저장소의 루트를 뜻합니다. 이 모듈은 아직 어떤 API에도 연결되지 않았습니다.

## 목적과 현재 상태

기존 개인화 추천 결과에 현재 상황 임베딩 유사도와 조건 점수를 합산하고, 그 결과를 OpenAI가 한국어로 설명한다. 가중치는 취향 50%, 상황 30%, 조건 20%다. 채팅 API 담당자는 이 모듈을 서버 내부에서 호출하면 된다.

이 변경은 **서버 내부 모듈과 개발용 테스트 도구**다. 채팅 API, 인증, 대화 저장, 앱 UI, DB 마이그레이션을 구현한 PR이 아니다. 기존 추천 모델 구현도 그대로 재사용한다. 상세 입력·출력 계약과 계산 규칙은 [HYBRID_RECOMMENDATION_HANDOFF.md](../HYBRID_RECOMMENDATION_HANDOFF.md)에 있다.

## 파일 분류와 읽는 순서

아래 경로는 `binge-backend/` 기준이다. 기존 프로젝트 디렉터리 관례를 유지했으며 파일을 이동하지 않았다.

| 분류 | 파일 | 역할 |
|---|---|---|
| 통합 진입점 | `services/hybridRecommendationService.js` | 조건 추출 → 기존 추천 → DB 후보 연결 → 조건 검사 → 임베딩 → 합산/정렬 → 답변 생성 |
| 기존 모델 연결 | `services/existingRecommendationService.js` | 한 사용자의 기록을 Python JSON stdin으로 전달, 제한 시간/오류 처리 |
| 기존 모델 연결 | `recommendation/algorithm/chat_recommendation_bridge.py` | 기존 TF-IDF 및 프로필 추천 함수를 호출하고 JSON 반환. DB 접근 없음 |
| LLM | `services/openAiChatService.js` | 조건 JSON 추출과 근거 기반 한국어 답변 생성 |
| 임베딩 | `services/openAiEmbeddingService.js` | OpenAI 임베딩 호출, 응답 벡터 검사, 코사인 계산 |
| TMDB 변환 | `services/recommendationMetadata.js` | 기존 TMDB 클라이언트 결과를 조건 평가용 입력으로 변환 |
| 브라우저 데모 | `scripts/hybrid-demo.js`, `scripts/hybrid-demo.html` | loopback 전용 테스트 서버와 입력/결과 화면. 운영 앱 API가 아님 |
| 데모 데이터 | `scripts/load_demo_catalog.py` | 검증 CSV로 한국어 제목을 연결. 실제 DB PK 대신 테스트 ID 사용 |
| 유료 연결 검사 | `scripts/smoke-openai.js`, `scripts/smoke-hybrid.js` | 실제 OpenAI 호출. 자동 테스트와 별도로 수동 실행 |
| 자동 테스트 | `test/openAiChatService.test.js` | API 요청/오류/입력 제한 검사, OpenAI 응답 모킹 |
| 자동 테스트 | `test/hybridRecommendationService.test.js` | 합산, 조건 제외, 사용자 분리, 캐시, 오류, TMDB 변환 검사 |
| 모델 통합 테스트 | `recommendation/algorithm/test_chat_bridge.py` | 실제 특징 CSV와 가상 시청 기록으로 기존 Python 모델 호출 검사 |
| 설정 | `.env.example`, `package.json` | 필요한 환경변수 예시와 `npm run demo:hybrid` 명령 |
| Git 제외 | 저장소 루트 `.gitignore`, 백엔드 `.gitignore` | 비밀 환경파일 제외 및 데모 HTML만 업로드 예외 처리 |
| 문서 | 본 문서, `HYBRID_RECOMMENDATION_HANDOFF.md`, `OPENAI_LLM_HANDOFF.md` | 파일 지도 → 통합 계약 → 하위 LLM 함수 설명 순서로 읽기 |

## 백엔드 담당자가 할 일

1. 서버 시작 시 `createHybridRecommender()`를 한 번 생성해 작품 임베딩 캐시를 재사용한다.
2. 로그인 인증으로 사용자 ID를 얻고 해당 사용자의 현재 시청 기록만 조회한다. 클라이언트가 보낸 userId를 인증으로 사용하지 않는다.
3. DB 작품을 `(contentType, tmdbId)`로 연결한다. DB PK `contentId`와 TMDB ID를 구분하고 모두 문자열로 전달한다. 작품명은 한국어 DB/TMDB 제목을 전달한다.
4. TMDB 상세 정보를 준비해 `withTmdbDetails()`로 변환한다. 장르/국가/길이를 사용하려면 이 데이터가 필요하다. API 키 설정만으로 자동 공급되지 않는다.
5. 사용자 메시지, 이전 intent, 서버가 소유권을 확인한 대화 기록을 통합 진입점에 전달한다.
6. `RECOMMENDATION`, `CLARIFICATION`, `NO_RESULTS` 및 예외를 팀 채팅 API 규약에 맞춰 반환한다. 대화 저장과 conversationId 소유권 검사는 API 담당 범위다.
7. UI 담당자에게 답변, 추천 카드, 점수별 반영량, 질문/결과 없음/오류 처리 규약을 전달한다.

예외는 `OpenAiServiceError.code`로 구분한다. `INVALID_INPUT`, `OPENAI_NOT_CONFIGURED`, `OPENAI_TIMEOUT`, `OPENAI_*`, `RECOMMENDER_*`, `METADATA_MISMATCH` 등을 API 규약에 맞춰 처리하고 내부 예외/키를 그대로 노출하지 않는다.

## AI 에이전트가 작업할 때 지켜야 할 계약

- 먼저 본 문서와 상세 handoff, 관련 테스트를 읽는다. demo 서버를 운영 채팅 API로 복사하지 않는다.
- 개인화 점수는 기존 모델의 `personalized_score`를 사용한다. LLM에 점수/순위를 계산시키지 않는다.
- 필수 조건 위반이나 필요한 메타데이터 부재를 성공으로 바꾸지 않는다. 현재는 선호 장르도 정보가 없으면 후보에서 제외된다.
- 시청 기록이 없을 때 취향 점수를 꾸미거나 가중치를 임의로 재분배하지 않는다.
- 영화/TV의 동일 숫자 TMDB ID를 같은 작품으로 취급하지 않는다. 모든 기록 상태의 작품은 현재 정책상 추천에서 제외한다.
- 한국어 표시를 위해 원제/번역 제목을 임의 생성하지 않는다. 데모는 검증 CSV를, 운영은 DB/TMDB 한국어 필드를 사용한다.
- `.env` 내용을 출력하거나 커밋하지 않는다. API 키는 서버에만 둔다. CSV, 가상환경, 생성 특징 파일도 Git 제외 대상이다.
- 추후 점수 정책을 변경하면 `version`, 문서, 검증을 함께 갱신한다. 50/30/20은 초기 정책이며 만족 확률이 아니다.

## 새 환경에서 준비

저장소 루트에서 시작한다. Node는 프로젝트의 `fetch` 및 테스트 명령을 지원하는 버전이 필요하다. 기존 로컬 검증은 Node 25.9.0, Python 3.13 환경에서 수행했다.

```sh
cd binge-backend
npm ci
cp .env.example .env
python3 -m venv recommendation/.venv
recommendation/.venv/bin/python -m pip install -r recommendation/requirements.txt
```

`cp`는 `.env`가 없는 새 환경에서만 실행한다. 기존 `.env`를 덮어쓰지 않는다. 서버 환경에 `OPENAI_API_KEY`, `OPENAI_TEXT_MODEL`을 설정한다. 임베딩 기본값은 `text-embedding-3-small`; 운영 TMDB 조회에는 `TMDB_API_KEY`도 필요하다.

팀 데이터 담당자에게 아래 파일을 받아 준비한다. 이 PR에는 데이터가 포함되지 않으므로 clone만으로 실제 모델/데모가 실행되지는 않는다.

| 위치 | 파일 |
|---|---|
| `recommendation/data/raw/` | `Koreanmovie_review.csv`, `korean_drama.csv`, `recommendations.csv`, `reviews.csv`, `wiki_actors.csv` |
| `recommendation/mapping/` | `content_mapping.csv`, `drama_alt_title_high_full_validation.csv` |

```sh
python3 recommendation/preprocessing/test_preprocess.py
recommendation/.venv/bin/python recommendation/algorithm/build_content_features.py
```

첫 번째 파일은 이름과 달리 데이터 전처리 프로그램이다. 특징 CSV 출력은 `recommendation/output/content_features.csv`다. 기본 Python 경로는 POSIX 가상환경 기준이며 Windows에서는 `RECOMMENDATION_PYTHON`에 해당 실행 파일 경로를 지정한다.

## 테스트와 확인 기준

백엔드 디렉터리에서 실행한다.

```sh
npm test
recommendation/.venv/bin/python recommendation/algorithm/test_chat_bridge.py
npm run demo:hybrid
```

데모는 `http://127.0.0.1:4177`로 접속한다. 한국어·영문 제목 검색, 공백 없는 검색, 최대 5개 기록 선택, 결과 JSON 저장을 지원한다. 매 입력은 독립적이다. 실제 OpenAI 호출에 사용료가 발생한다. 기본 포트 변경은 `HYBRID_DEMO_PORT`로 지정한다.

| 확인 항목 | 기대 결과 |
|---|---|
| `그해우리는` 또는 `Our Beloved Summer` 검색 | `그 해 우리는` 선택 가능 |
| 목록에 없는 작품 검색 | 결과 없음 안내, 추가 버튼 비활성 |
| 기록 선택 후 “퇴근 후 편안하게 볼 드라마, 장르 제한 없음” | 한국어 답변, 추천 및 3성분 점수 |
| 시청 기록을 비운 뒤 추천 | 취향 기록 요청 안내 |
| 현재 데모에서 장르/국가/길이 지정 | 메타데이터 부재로 결과 없음 가능. TMDB 연결 성공 테스트가 아님 |
| 결과 파일 저장 | 해당 요청의 JSON 다운로드 |

2026-10-17 실제 OpenAI와 가상 기록을 이용한 연결 검증을 수행했다. 한국어 데모 목록은 줄거리와 검증된 한국어 제목이 있는 드라마 327개다. 전체 모델 특징은 영화 204개/드라마 389개이며 동일한 수치가 아니다. 데모는 개인화 상위 후보 20개, smoke는 8개로 비용을 제한한다. 운영 모듈 자체에는 이 shortlist 제한이 없다.

## 미완료 및 운영 전 검증

- 실제 인증/DB/TMDB 데이터와 채팅 API를 함께 연결하는 검증은 남아 있다.
- 모델 품질, 개인별 만족도, 가중치 보정은 검증하지 않았다. 영화와 드라마 원점수 분포도 보정하지 않았다.
- TMDB에 없는 세부 장르/정보는 보장할 수 없다. OTT/배우/연령 등 현재 미지원 필수 조건은 질문으로 처리한다.
- 모델은 매 호출 Python 프로세스에서 계산한다. 트래픽 증가 시 모델 상주/작업 큐와 요청 제한을 검토해야 한다.
- 시청 기록/줄거리/LLM 출력은 신뢰 수준이 다르다. LLM 안내는 사실성과 조건 충족을 보장하는 검증기가 아니다. 실제 데이터와 답변 품질을 별도 평가해야 한다.
- 매핑 `TMDB_CANDIDATE`는 팀 검수 또는 운영 후보 제외 정책이 필요하다.

## PR 기준

이번 작업은 팀 개발 브랜치 `dev`를 대상으로 한다. 기존 추천 알고리즘은 기반 코드에 포함되어 있으며 이번 PR에서 새로 작성한 것으로 취급하지 않는다. 데모와 테스트용 기록을 실사용자 데이터로 간주하지 않는다.
