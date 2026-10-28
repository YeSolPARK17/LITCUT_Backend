# PR 파일 목록

`feature/qa-1018` 기준 최종 변경 파일이다. 파일별 역할/읽는 순서는 [CHAT_HYBRID_INTEGRATION.md](CHAT_HYBRID_INTEGRATION.md)를 참고한다. 기존 독립 모듈에서 가져온 파일도 포함한다. `.env`, 키, CSV, 카탈로그 JSON, Python 가상환경, 로그는 포함하지 않는다.

- `.env.example`
- `.gitignore`
- `CHAT_API_SPEC.md`
- `HYBRID_RECOMMENDATION_HANDOFF.md`
- `OPENAI_LLM_HANDOFF.md`
- `docs/CHAT_API.md`
- `docs/CHAT_HYBRID_FILES.md`
- `docs/CHAT_HYBRID_INTEGRATION.md`
- `docs/FRONT_CHAT_HYBRID.md`
- `docs/HYBRID_MODULE_GUIDE.md`
- `openapi.json`
- `package.json`
- `recommendation/algorithm/chat_recommendation_bridge.py`
- `recommendation/algorithm/test_chat_bridge.py`
- `repositories/chatHybridRepository.js`
- `scripts/hybrid-demo.html`
- `scripts/hybrid-demo.js`
- `scripts/lib/demoRecommendationService.js`
- `scripts/load_demo_catalog.py`
- `scripts/prepare-chat-catalog.js`
- `scripts/smoke-hybrid.js`
- `scripts/smoke-openai.js`
- `services/chatGenres.js`
- `services/chatHybridService.js`
- `services/chatPreparedData.js`
- `services/chatRecommendationService.js`
- `services/chatService.js`
- `services/hybridRecommendationService.js`
- `services/openAiChatService.js`
- `services/openAiEmbeddingService.js`
- `services/openaiChatClient.js`
- `services/recommendationMetadata.js`
- `swagger/chatSwagger.js`
- `test/appStartup.test.js`
- `test/chat.test.js`
- `test/chatGenres.test.js`
- `test/chatHybridIntegration.test.js`
- `test/chatPreparedData.test.js`
- `test/hardening.test.js`
- `test/hybridRecommendationService.test.js`
- `test/openAiChatService.test.js`

검증: Node.js v25.9.0, `npm test` 635/635 통과(2026-10-28), `npm run docs:openapi`, `git diff --check`. 자동 검증은 모의 DB/AI와 로컬 JWT HTTP 검사이며 운영 DB/TMDB/OpenAI 호출 검증은 별도다.
