# JWT recommendation chat

> Hybrid opt-in integration: [CHAT_HYBRID_INTEGRATION.md](CHAT_HYBRID_INTEGRATION.md). Frontend additions: [FRONT_CHAT_HYBRID.md](FRONT_CHAT_HYBRID.md). Existing legacy defaults and authentication remain unchanged.

> API spec (endpoints, examples, error codes, rate limit, recommendation order): [CHAT_API_SPEC.md](../CHAT_API_SPEC.md). This file keeps the design and security notes.

POST `/chat` and its Android-compatible alias `/api/chat` accept JSON
`{message: string, limit?: number}`. Message is trimmed and limited to 2000 characters;
limit defaults to 5 and must be an integer from 1 to 10. Use the LITCUT access token
in Authorization: Bearer. The authenticated identity scopes recommendations; a
different legacy userId receives 403. `/api/demo/chat` has no registration.

Response: `{success, reply, intent:{contentType,genres,keywords}, recommendations}`.
Each recommendation has contentId (string), title, contentType, genres, posterUrl,
detailPath, source and reason. No conversation history or DB data is written.

## Configuration and approval boundary

The existing app env loader reads the private `.env`. Keep that file ignored.

- OPENAI_API_KEY: private server credential; never put it in Android or Git.
- OPENAI_TEXT_MODEL: explicitly select a model supporting Responses structured
  outputs. No hardcoded default and no model access verification is performed.
- OPENAI_CHAT_ENABLED: defaults to disabled. Leave false until actual OpenAI calls
  are separately approved. Disabled calls return 503 CHAT_DISABLED with zero SDK
  construction/request. Setting the flag alone does not grant operational approval.
- The same OPENAI_API_KEY / OPENAI_TEXT_MODEL are used by the review text sentiment
  analysis (REVIEW_SENTIMENT_ANALYZE_ENABLED, docs/REVIEW_TEXT_SENTIMENT.md), which
  OPENAI_CHAT_ENABLED does not gate.
- CHAT_RECOMMENDATIONS_CSV: optional server-controlled path. Default is
  recommendation/output/user_personalized_recommendations.csv.

No private .env values were changed or printed during implementation. The example
env file contains empty key/model fields and an explicit disabled flag.

## Existing algorithm connection

The repository previously had Python TF-IDF/user-profile batch recommenders and
CSV outputs but no chatbot HTTP endpoint. The new service reads that existing
personalized CSV, accepting only REAL_DB rows matching the caller's user ID. It
keeps per-type rank order and maps TMDB IDs to nondeleted local content via bound
SELECT queries. SYNTHETIC_TEST results are excluded from user recommendations.

If no usable personalized rows exist, it reuses homeRepository's stored
recommendations and cold-start popular-content fallback. Missing recommendation
table/columns trigger that fallback; other DB errors produce a sanitized 503.

The local existing CSV contains synthetic evaluation rows. It therefore does not
provide live user recommendations by itself. A real-user batch output or populated
recommendation table is needed for personalized results. This work does not run
Python batches, import CSVs into DB, generate data or invoke TMDB. The CSV file is
limited to 5MB. Its freshness and metadata availability remain operational concerns.

OpenAI's first response extracts MOVIE/DRAMA/ANY, genres and explicit title terms.
The application filters available candidates by those preferences. For ANY, movie
candidates precede drama candidates; cross-type scores are not recomputed. Filtering
searches title/genre metadata only and can return no matching candidates.

The second response explains only selected candidates. Candidate IDs are validated
and recommendation order is retained. Free-text factual correctness still requires
live evaluation; candidate validation is not a guarantee against every hallucination.

## OpenAI boundary

Uses the official `openai` package and Responses structured JSON output. Requests
use the environment model, store:false, a 20-second per-call timeout, zero retries,
1200 output tokens per call, and logLevel:off. SDK client construction is lazy.
No tools or model-generated SQL run. The base URL is fixed to the official API.
Normally two calls occur per request; empty candidates skip explanation generation.

Only the redacted message, extracted preferences and selected public candidate
metadata/algorithm reasons are sent. User ID, JWT, OTP, phone profile and raw private
records are not supplied to the model. Messages and provider errors are not logged
by the new code. Provider error bodies/messages are discarded before API responses.
store:false does not represent a promise about every provider retention policy.

Official references:
- https://developers.openai.com/api/reference/typescript
- https://developers.openai.com/api/docs/guides/structured-outputs?api-mode=responses

## Tests and deployment limitations

All requests during development use injected mock SDK responses. The full suite
runs with an outbound socket guard; no real OpenAI, DB write or AWS action occurs.
JWT, scopes, CSV parsing/mapping, fallback/filtering, malformed/refused output,
unknown recommendation IDs, sanitized errors and Swagger are covered.

This endpoint is stateless. The per-user limit is 10 requests/minute in process
memory (up to 5000 active users); restart/multiple workers reset or split limits.
Distributed limits, request cancellation, caching, batch freshness and real model
quality/latency/cost checks need later work. Real API/model credentials and actual
MySQL integration have not been exercised.

No schema migration is required for chat. Existing authentication migrations are
still prerequisites for the real JWT session store. No S3 branch merge, Android
change, Git staging/commit/push or deployment was performed.
