# 장르 버그 수정과 /api/chat 하이브리드 연결

## 기준과 리뷰 순서

기준 브랜치: `feat/hybrid-recommendation` (`a1ad193`). 기존 JWT 채팅 API와 하이브리드 모듈이 함께 들어 있는 브랜치다. 배포는 저장소 담당자가 리뷰 후 수행한다. 이번 작업에서 배포 서버, DB, 환경변수는 변경하지 않았다.

1. `services/chatGenres.js`, `chatRecommendationService.js`, `test/chatGenres.test.js`: 장르 버그 수정 커밋.
2. `services/chatHybridService.js`, `repositories/chatHybridRepository.js`: 기존 서버와 모듈을 연결하는 어댑터.
3. `services/chatService.js`: 인증 뒤 기존 입력 검사/활성화/요청 제한을 유지하며 모드별 분기.
4. `services/hybridRecommendationService.js`: 의도와 개인화 점수가 정해진 다음 DB/TMDB 후보를 지연 로딩하는 주입 지점 추가.
5. `services/recommendationMetadata.js`: 검증한 TMDB 장르 표시값 전달. `openAiChatService.js`: 기존 서버와 동일하게 Responses `store:false` 적용.
6. `test/chatHybridIntegration.test.js`, Swagger, 환경변수 예시.

## 장르 버그

기존 추출기는 영문 장르를 요청하지만 추천 필터는 DB 장르와 문자열 부분일치만 검사했다. 따라서 `Comedy`와 `코미디`, `Romance`와 `로맨스`가 일치하지 않아 추천이 사라졌다. 한국어/영문 별칭을 정규화한 뒤 구분자로 나뉜 장르 라벨을 정확히 비교하도록 수정했다. `War`가 `Awards`의 일부라는 이유로 통과하는 경우도 차단한다.

이 수정은 legacy 채팅 필터의 확인된 결함을 대상으로 한다. 장르 테이블/온보딩 데이터의 DB PK를 TMDB 장르 ID로 간주하지 않는다. 하이브리드에서는 TMDB에서 받은 genre ID만 조건 평가에 사용한다. TV는 영화와 지원 장르가 다르며, TMDB에 없는 세부 장르가 있다고 보장하지 않는다.

## 활성화

기존 설정 외 아래 값을 배포 환경에 적용한다. `.env`나 키를 Git에 넣지 않는다.

```dotenv
OPENAI_CHAT_ENABLED=true
CHAT_RECOMMENDATION_MODE=hybrid
CHAT_HYBRID_CANDIDATE_LIMIT=40
OPENAI_EMBEDDING_MODEL=text-embedding-3-small
```

`OPENAI_API_KEY`, `OPENAI_TEXT_MODEL`, `TMDB_API_KEY`, DB 설정, Python 실행 파일과 `content_features.csv`가 별도로 필요하다. `RECOMMENDATION_PYTHON`, `RECOMMENDATION_FEATURE_PATH`로 경로를 지정할 수 있다. CSV와 가상환경은 이 PR에 포함하지 않는다. 준비 방법은 [기존 모듈 안내](HYBRID_MODULE_GUIDE.md)를 따른다(이 저장소 루트가 백엔드이므로 `cd binge-backend` 단계는 생략).

기본/미설정 모드는 기존 `legacy`다. `OPENAI_CHAT_ENABLED`를 켜도 hybrid 모드를 명시하지 않으면 이전 추천 방식이다. 되돌릴 때는 모드를 legacy로 변경 후 프로세스를 재시작한다. 장애 시 코드는 개인화 점수를 만들어내거나 인기 추천으로 몰래 전환하지 않는다.

## 요청과 응답

기존 `/api/chat`과 `/chat` 모두 동일한 JWT 미들웨어와 사용자 소유권 검사를 사용한다. 요청은 `{ "message": "퇴근 후 코미디 영화 추천", "limit": 5 }`. 사용자 ID는 검증된 토큰에서 얻는다. 로그인 구현이나 Android 화면은 변경하지 않는다.

기존 `success`, `reply`, `intent`, `recommendations`를 유지한다. hybrid 응답은 `type`, 필요 시 `code`, `scoring`을 추가한다. 작품은 내부 `contentId`, 별도 `tmdbId`, `detailPath`, 한국어 제목/장르, `scoreBreakdown`, `evidence`를 포함한다. 기존 클라이언트와 호환되도록 `source=TFIDF_PROFILE`을 유지하고 `scoring.mode=HYBRID`로 구분한다.

`type`은 RECOMMENDATION / CLARIFICATION / NO_RESULTS. 신규 사용자는 기록 요청 안내이며 점수는 없다. 현재 API는 무상태이며 conversationId와 대화 저장은 별도 후속 작업이다. 이번 PR을 대화 유지까지 완료된 API로 안내하면 안 된다.

## 데이터와 부하 제한

- SELECT만 수행한다. `user_content_status`와 content의 소프트 삭제를 제외하고 토큰 사용자 기록만 읽는다. canonical schema의 `user_content_id`, `deleted_at`에 맞췄으므로 배포 DB 컬럼을 담당자가 확인한다.
- 기존 Python 알고리즘으로 해당 사용자 점수를 계산하고 `(contentType, tmdbId)`로 DB 작품에 연결한다. 내부 ID와 TMDB ID는 문자열로 보존한다.
- DB에 있는 후보를 개인화 점수순으로 최대 40개(설정 1~100) 선택하고 TMDB 세부 정보를 한국어로 조회한다. 조건 검사/임베딩 합산은 그 후보 내에서 수행한다. 전체 작품에 대한 최적 순위를 보장하지 않으며 조건에 맞는 작품이 후보 밖에 있으면 결과가 없을 수 있다.
- TMDB는 동시 5개, 요청당 10초 제한, 12시간/최대 2,000개 메모리 캐시다. 누락/실패를 임의 데이터로 보완하지 않는다. 서버 재시작 후 캐시는 초기화된다.
- hybrid는 같은 사용자 중복 요청을 409로 차단하고 인스턴스당 동시 4명까지만 처리한다. 기존 사용자별 분당 10회 제한도 유지한다. 다중 인스턴스 공용 제한은 별도 필요하다.
- 현재 모듈은 요청별 Python 프로세스를 실행한다. cold cache에서는 여러 TMDB 배치와 OpenAI 호출이 필요하므로 앱/프록시 시간 제한을 staging에서 확인한다.

## 오류와 테스트

401/403은 기존 인증 규약이다. 409 `CHAT_IN_PROGRESS`, 429 `CHAT_RATE_LIMITED`, 503 `CHAT_BUSY`, `CHAT_CONFIG_INVALID`, `CHAT_TMDB_NOT_CONFIGURED`, `HYBRID_RECOMMENDATIONS_UNAVAILABLE` 등을 반환한다. TMDB 오류는 502, OpenAI 실패는 안전한 502/503으로 전달한다. 원문 예외/키는 응답이나 로그로 내보내지 않는다.

```sh
npm ci
node --test test/chatGenres.test.js test/chatHybridIntegration.test.js test/hybridRecommendationService.test.js test/openAiChatService.test.js
npm test
```

새 연결 테스트는 DB/Python/OpenAI/TMDB를 주입해 독립 검증한다. 실제 운영 사용자나 서버를 호출하지 않는다. 기존 JWT HTTP 테스트는 로그인/위조 토큰/다른 사용자/로그아웃을 검증한다. 배포 담당자는 별도 테스트 계정으로 아래를 확인한다.

- legacy: 한국어 DB 장르와 영문 요청 장르가 일치하는 결과.
- hybrid: 기록이 있는 사용자 → 한국어 작품, 실제 합산점수, 내부 ID 상세 경로.
- 신규 사용자 → 기록 요청. 필수 조건 불일치 → 결과 없음.
- 타 사용자 ID, 위조/만료/로그아웃 토큰 → 거부.
- TMDB/OpenAI 비활성/장애 → 오류, 지어낸 추천 없음.

전체 테스트 중 기존 `test/hardening.test.js`의 로그 진단 검사 1개가 이 환경에서 실패한다. 변경 전 기준 커밋 `a1ad193`을 별도 worktree로 실행해 같은 실패를 재현했다. 이번 PR은 로깅 코드를 변경하지 않으며 전체 통과로 보고하지 않는다. 상세 결과는 PR 본문에 기록한다.
