# 하이브리드 추천 모듈 인수인계

이 문서는 최초 독립 모듈에서 운영 Chat API 통합으로 변경되면서 갱신했다.

- [백엔드 통합, 파일 분류, 배치 준비 및 리뷰 항목](docs/CHAT_HYBRID_INTEGRATION.md)
- [앱 응답/오류/점수 표시](docs/FRONT_CHAT_HYBRID.md)
- [AI 에이전트 및 개발용 도구 안내](docs/HYBRID_MODULE_GUIDE.md)
- [기존 Chat API 규약](CHAT_API_SPEC.md)

운영은 `createChatService`의 인증 뒤 경로로 연결한다. `createHybridRecommender()`를 단독으로 노출하면 인증/요청 제한/구조화된 설명 검증을 우회하므로 그렇게 사용하지 않는다.

점수는 `combineScores(preference, situation, conditions)`에 각각 0~100 숫자를 넣어 계산한다. 예를 들어 80/60/100이면 기여분 40/18/20, 최종 78점이다. 값이 없거나 범위를 벗어나면 실패하며 점수를 만들어 채우지 않는다.

DB/TMDB 자료 누락 시 후보 제외, 사용자별 점수 대기 시 안내, 전체 배치 미준비 시 오류를 반환한다. 운영의 작품 임베딩과 개인화 점수는 배치로 준비한다. 메시지 벡터와 최종 재정렬을 요청 중 수행하는 정책은 리뷰 대상이며 기본 모드는 legacy다.

현재 대화 저장/conversationId와 앱 화면은 이 구현에 포함하지 않는다.
