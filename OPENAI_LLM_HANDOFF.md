> 운영 Chat API 통합은 [CHAT_HYBRID_INTEGRATION.md](docs/CHAT_HYBRID_INTEGRATION.md)를 우선 참고한다. 아래는 하위 LLM 도구 안내다. 운영 응답에는 구조화된 작품별 reasons 검증을 사용한다.

# OpenAI LLM module handoff

> 백엔드 저장소로 옮긴 문서입니다(원본: Android 저장소 `login-app-team/login-app` 커밋 `cc83b42`, `binge-backend/`). 본문의 `binge-backend/` 경로와 `cd binge-backend`는 이 저장소의 루트를 뜻합니다. 이 모듈은 아직 어떤 API에도 연결되지 않았습니다.

This file describes the low-level LLM calls. For the completed recommendation/embedding/scoring module, see [HYBRID_RECOMMENDATION_HANDOFF.md](HYBRID_RECOMMENDATION_HANDOFF.md). No chat route, authentication, conversation storage or Android UI is added.

## Included functions

- `extractWatchIntent({ message, previousIntent })` calls the Responses API with Structured Outputs and returns typed intent fields: content type, mood/genre preferences, exclusions, situation summary, must-have/must-avoid conditions, and an optional clarification question. This output is a parser result, not a recommendation or a guarantee that the database can enforce every condition.
- `generateGroundedReply({ userMessage, conversationHistory, intent, recommendations })` writes a concise Korean response using only the supplied intent and recommendation fields. It does not choose titles, calculate scores, or look up streaming availability.

The chat controller/service should call these functions around the team's own data flow:

```text
authenticated request
→ extractWatchIntent
→ validate/map intent to supported filters
→ existing recommendation service
→ generateGroundedReply with verified result data
→ existing API response contract
```

The controller must continue to scope user history to the authenticated account. Do not accept a client-supplied user ID as authorization.

## Configuration

Copy `.env.example` to `.env` in `binge-backend/`, then ask the OpenAI project owner to provide `OPENAI_API_KEY` and agree on a model enabled for that project in `OPENAI_TEXT_MODEL`. The real `.env` is ignored by Git. Do not put the key in Android, source, logs, screenshots, or GitHub. Production should use the hosting provider's secret/environment configuration.

Conversation text and preference details passed to these functions are sent to OpenAI. The API owner/team should agree which fields may be sent and how request/response logging and retention are handled before using real user data.

## Verification

Run the deterministic mock tests without an API key or the backend's npm dependencies:

```sh
cd binge-backend
node --test test/openAiChatService.test.js
```

The test file mocks `fetch`; it verifies request shape, strict schema mode, bounded/filtered context, missing configuration, and safe upstream errors. It does not prove model quality. Live connection and hybrid smoke tests also succeeded locally with the user's configured key; see the hybrid handoff for their scope.

After `.env` is configured, make a live connection check without inventing recommendations:

```sh
cd binge-backend
node scripts/smoke-openai.js "친구와 가볍게 볼 영화를 찾고 있어요."
```

This makes two billable Responses API calls: one intent extraction and one grounded reply with an empty recommendation list. It tests API credentials/model access and the LLM methods, not recommender integration or recommendation quality.

## Integration decisions for the backend teammate

1. Which intent fields map to current recommender filters, and which should trigger a follow-up question because the catalog cannot enforce them?
2. Should LLM clarification or generation failure return the API's existing `UPSTREAM_API_ERROR`, or use a separately agreed safe fallback?
3. Which request history is sent per turn, and what is the agreed maximum? This module currently keeps the last 10 user/assistant entries.
4. Are prompts/inputs excluded from application logs? Avoid logging user conversation content or the API key.
5. Which model is enabled and approved? The module intentionally requires `OPENAI_TEXT_MODEL` instead of silently selecting one; it must support Responses API Structured Outputs (`text.format` with `json_schema`).
