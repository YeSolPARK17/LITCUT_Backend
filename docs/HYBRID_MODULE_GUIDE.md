# 추천/LLM 코드 안내: 팀원 및 AI 에이전트용

운영 통합은 [CHAT_HYBRID_INTEGRATION.md](CHAT_HYBRID_INTEGRATION.md), 앱 응답은 [FRONT_CHAT_HYBRID.md](FRONT_CHAT_HYBRID.md)를 기준으로 읽는다. 최초 독립 모듈은 `login-app-team/login-app` PR #26에서 옮겨 왔으며, 이 저장소 루트가 백엔드다.

## 현재 사용할 진입점

- 운영: 기존 JWT 라우트 → `services/chatService.js` → `chatHybridService.js`. 입력/활성화/한도/사용자 검사를 우회하여 하위 함수를 라우트에 직접 연결하지 않는다.
- 데이터: `chatPreparedData.js`의 REAL_DB CSV/준비된 카탈로그. 운영 런타임에서 Python이나 TMDB를 호출하지 않는다.
- 계산: `hybridRecommendationService.js`의 `combineScores`, `scoreConditions`, `createHybridRecommender`. API는 `preparedOnly:true`로 작품 벡터를 반드시 배치에서 공급한다.
- 배치: `scripts/prepare-chat-catalog.js`. 실행/환경/갱신 규칙은 통합 문서에 있다.
- 검증: `npm test` (모의 DB/OpenAI + 로컬 JWT HTTP 검사). 외부 호출 없이 계약/계산을 확인한다.

## 개발용 도구와 운영 코드 구별

`npm run demo:hybrid`는 과거 독립 모듈의 loopback 데모다. CSV의 테스트 ID와 가상 시청 기록을 쓰며, 운영 `/api/chat`이나 로그인 계정/DB를 검증하지 않는다. 데모는 Python과 요청 중 작품 임베딩을 사용할 수 있어 운영 구현 예제로 복사하지 않는다. Python 어댑터는 이제 `scripts/lib/demoRecommendationService.js`에 있다. 운영 서비스에서 해당 파일을 import하지 않는 테스트가 있다.

`node scripts/smoke-openai.js`, `node scripts/smoke-hybrid.js`는 유료 OpenAI 호출 도구다. 자동 테스트에 포함하지 않으며 키/모델/비용 확인 후 별도로 실행한다. 이번 수정에서 실행하지 않았다.

## 변경 시 지킬 것

1. 기준 브랜치는 `feature/qa-1018`. 홈/추천 탭/공통 추천 필터/유사도 provider를 임의로 바꾸지 않는다.
2. 점수와 순위는 코드에서 결정한다. LLM은 제공된 후보 설명만 생성하고 내부 ID/개수/길이를 검사한다.
3. 내부 `contentId`와 외부 `tmdbId`는 구분하고 문자열로 유지한다. MOVIE/DRAMA는 같은 TMDB 숫자여도 별개다.
4. 사용자 데이터는 JWT 인증 ID로만 분리한다. 합성 사용자 추천을 운영 계정에 붙이지 않는다.
5. 장르 문자열은 `genreListSql`로만 표시한다. content_genre 쓰기는 최신 팀의 공용 규칙/백필/저장 linker가 담당하며 채팅에서는 쓰지 않는다.
6. 키/데이터/모델/배치 산출물/로그는 커밋하지 않는다. 원문 공급자 오류와 대화 로그도 남기지 않는다.
7. 새 파일/응답/환경변수를 통합 및 FRONT 문서에 설명하고 Swagger 재생성 후 전체 테스트를 통과시킨다.
8. 요청 중 상황 임베딩/최종 재정렬 예외는 아직 리뷰 대상이다. 기본 legacy를 유지하며 merge/배포는 팀 리뷰어가 결정한다.
