# 챗봇 추천 품질 PR 파일 목록

기준 브랜치: `feature/qa-1018`. 설명은 [CHAT_HYBRID_INTEGRATION.md](CHAT_HYBRID_INTEGRATION.md)와 [FRONT_CHAT_HYBRID.md](FRONT_CHAT_HYBRID.md)를 참고한다.

- `.env.example`
- `docs/CHAT_HYBRID_FILES.md`
- `docs/CHAT_HYBRID_INTEGRATION.md`
- `docs/FRONT_CHAT_HYBRID.md`
- `openapi.json`
- `scripts/prepare-chat-catalog.js`
- `scripts/prepare-chat-origins.js`
- `services/chatGenres.js`
- `services/chatHybridService.js`
- `services/chatOrigins.js`
- `services/chatPreparedData.js`
- `services/chatRanking.js`
- `services/chatRecommendationService.js`
- `services/chatService.js`
- `services/hybridRecommendationService.js`
- `services/openAiChatService.js`
- `services/openaiChatClient.js`
- `swagger/chatSwagger.js`
- `test/chat.test.js`
- `test/chatGenres.test.js`
- `test/chatHybridIntegration.test.js`
- `test/chatOrigins.test.js`
- `test/chatQuality.test.js`
- `test/homeRepository.test.js`

검증: `npm test` 693개 중 692개 통과, 실패 0, 기존 MySQL 통합 테스트 1개 건너뜀. 운영 DB 및 실제 TMDB/OpenAI 호출은 수행하지 않았다.
