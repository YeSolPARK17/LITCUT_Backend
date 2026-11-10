# 챗봇 추천 품질 PR 파일 목록

기준 브랜치: `feature/qa-1018`. 변경 설명은 [CHAT_HYBRID_INTEGRATION.md](CHAT_HYBRID_INTEGRATION.md)와 [FRONT_CHAT_HYBRID.md](FRONT_CHAT_HYBRID.md)에 있다.

- `.env.example`
- `docs/CHAT_HYBRID_FILES.md`
- `docs/CHAT_HYBRID_INTEGRATION.md`
- `docs/FRONT_CHAT_HYBRID.md`
- `openapi.json`
- `scripts/prepare-chat-catalog.js`
- `services/chatGenres.js`
- `services/chatHybridService.js`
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
- `test/chatQuality.test.js`
- `test/homeRepository.test.js`

검증: `npm test` 685개 중 684개 통과, 1개 기존 MySQL 통합 테스트 건너뜀. `npm run docs:openapi` 및 `git diff --check` 통과. 유료 OpenAI/운영 DB 호출은 수행하지 않았다.
