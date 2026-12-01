# Chat API Spec

> 이 문서의 기본 동작은 legacy 모드다. opt-in hybrid의 필드 추가/오류/배치 준비는 [FRONT_CHAT_HYBRID.md](docs/FRONT_CHAT_HYBRID.md)와 [CHAT_HYBRID_INTEGRATION.md](docs/CHAT_HYBRID_INTEGRATION.md)를 함께 본다. 요청 중 상황 계산 예외는 리뷰 대상이며 기본값은 legacy다.

> **`CHAT_RECOMMENDATION_MODE=legacy`(기본값) 동작 기준** (2026-11-04, `feature/qa-1018` 코드 기준).
> hybrid에서 달라지는 부분은 **[hybrid]** 로 표시했다. 설계·보안 경계 메모는 [docs/CHAT_API.md](docs/CHAT_API.md).

Base URL:

```text
http://localhost:3000
```

Swagger UI:

```text
GET /api-docs   (태그: 챗봇)
```

## 1. Overview

자연어 메시지로 영화·드라마를 추천받는 API.

| 단계 | 하는 일 | 구현 |
| --- | --- | --- |
| 1. 요청 해석 | 메시지에서 작품 유형(MOVIE/DRAMA/ANY), 장르, 제목 키워드를 뽑는다 | OpenAI 호출 1회 (`services/openaiChatClient.js` `understand`) |
| 2. 후보 선택 | 기존 추천 결과에서 후보를 고르고 해석 결과로 거른다 | DB·CSV만 사용, OpenAI 없음 (`services/chatRecommendationService.js`) |
| 3. 설명 | 고른 후보만 대상으로 한국어 답변과 작품별 이유를 만든다 | OpenAI 호출 1회 (`explain`). 후보가 없으면 호출하지 않음 |

- 순위와 후보는 코드가 정한다. OpenAI는 후보를 추가하거나 순서를 바꿀 수 없다(응답의 contentId를 후보와 대조해 검증).
- **서버는 대화를 저장하지 않는다(stateless).** 대화 내용·추천 결과를 DB에 저장하지 않고 `conversationId`도 없다. 이전 대화를 이어가려면 앱이 최근 대화를 `history`로 함께 보낸다([2.1 대화 이어가기](#21-대화-이어가기-history)). `history`가 없으면 요청마다 독립이다. **[hybrid]** hybrid는 `history`를 검사만 하고 사용하지 않는다.

## 2. Endpoint

```http
POST /api/chat
POST /chat          (같은 동작, 별칭)
```

### Authentication

```http
Authorization: Bearer {accessToken}
```

- LITCUT 로그인 access token(JWT). 추천 대상 사용자는 **토큰의 사용자**다.
- 본문·쿼리의 `userId`는 쓰지 않는다. 보내면 형식 검사 후 토큰 사용자와 같아야 한다(다르면 403). 보낼 필요 없음.
- 응답에 `Cache-Control: no-store`가 붙는다.

### Request Body

| Name | Type | Required | Description |
| --- | --- | --- | --- |
| `message` | string | Yes | 사용자 메시지. 공백만 있으면 안 되고 **2000자 이하**(앞뒤 공백 제거 전 길이 기준) |
| `limit` | integer | No | 추천 개수. 기본 `5`, `1`~`10` 정수 |
| `history` | array | No | 최근 대화(현재 `message` 제외, 오래된 것부터). 생략하거나 `[]`이면 기존과 똑같다. 형식은 [2.1](#21-대화-이어가기-history) |

### Request Example

```http
POST /api/chat
Authorization: Bearer eyJhbGciOi...
Content-Type: application/json
```

```json
{
  "message": "오늘은 가볍게 웃을 수 있는 드라마 보고 싶어",
  "limit": 5
}
```

### 2.1 대화 이어가기 (`history`)

앱이 직전 대화를 보내면 "드라마로는?", "더 무서운 걸로", "다른 거"를 앞 요청에 이어서 해석한다. 서버는 아무것도 저장하지 않는다.

```json
{
  "message": "드라마로는?",
  "limit": 5,
  "history": [
    { "role": "user", "text": "로맨스 추천해줘" },
    { "role": "assistant", "text": "설레는 작품으로 골랐어요.",
      "recommendedContentIds": ["101", "205", "330"],
      "intent": { "contentType": "ANY", "genres": ["로맨스"], "keywords": [] } }
  ]
}
```

| 필드 | 대상 | 규칙 |
| --- | --- | --- |
| `role` | 모두 | `user` 또는 `assistant` |
| `text` | user | 필수, 1~500자 |
| `text` | assistant | 선택, 2000자 이하. **서버는 형식만 검사하고 어떤 모델 호출에도 넣지 않는다** |
| `recommendedContentIds` | assistant | 선택. 그 응답의 `recommendations[].contentId`(문자열 또는 정수), 최대 10개 |
| `intent` | assistant | 선택. 그 응답의 `intent` 그대로(`contentType` enum, `genres`·`keywords` 각 5개·80자 이하) |

- **한도:** 항목이 6개를 넘으면 **최근 6개만** 쓴다(오류 아님). 남은 6개를 JSON으로 바꿨을 때 16KB를 넘거나 위 글자 수·ID 개수를 넘으면 `400 CHAT_HISTORY_LIMIT_EXCEEDED`, 형식이 틀리면 `400 INVALID_CHAT_HISTORY`. 이 검사는 요청 횟수 제한보다 먼저 해서, 잘못된 `history`는 횟수에 들어가지 않는다.
- **해석(OpenAI 호출 수 그대로):** 요청 해석 호출 1회에 지금 메시지와 함께 이전 user 텍스트(개인정보 가림)와 마지막 assistant `intent`를 데이터로 넘긴다. 모델은 다음 셋 중 하나를 고르고 합친 intent를 돌려준다(내부 값, 응답에 없음).

| 종류 | 예 | 처리 |
| --- | --- | --- |
| NEW | "코미디" 다음 "우울해" | 이전 대화 무시. 기존과 같다 |
| REFINE | "드라마로는?", "영화로", "더 무서운 걸로" | 이전 조건을 유지하고 바뀐 것만 반영. 앞서 보여준 작품을 빼고 찾고, 하나도 없으면 빼지 않고 다시 찾는다 |
| ANOTHER | "다른 거", "또" | 같은 조건으로 앞서 보여준 작품을 빼고 찾는다. 없으면 "같은 조건으로는 더 찾지 못했어요..." 답변과 빈 목록(같은 목록을 다시 보여주지 않음) |

- REFINE·ANOTHER에서는 성인 요청(청불)·가벼운 요청·휴먼 드라마 같은 메시지 규칙도 이전 user 텍스트를 함께 본다("청불 영화" → "다른 거").
- "더 무서운"처럼 정도를 높이는 순위는 없다. 같은 장르에서 아직 안 본 작품을 보여준다.
- 앞서 보여준 작품 제외는 `history` 안의 모든 `recommendedContentIds`(최근 6개 항목 범위)에 적용된다.
- 응답 형식은 바뀌지 않는다.

## 3. Success Response

```http
200 OK
```

```json
{
  "success": true,
  "reply": "가볍게 웃으면서 보기 좋은 드라마를 골라봤어요.",
  "intent": {
    "contentType": "DRAMA",
    "genres": ["코미디"],
    "keywords": []
  },
  "recommendations": [
    {
      "contentId": "137",
      "title": "논스톱",
      "contentType": "DRAMA",
      "genres": "코미디",
      "posterUrl": "https://image.tmdb.org/t/p/w500/....jpg",
      "detailPath": "/api/contents/DRAMA/137/detail",
      "source": "POPULAR_FALLBACK",
      "reason": "대학 생활을 그린 시트콤이라 부담 없이 웃으며 보기 좋아요."
    }
  ]
}
```

조건에 맞는 후보가 없을 때(OpenAI 설명 호출 없음):

```json
{
  "success": true,
  "reply": "조건에 맞는 작품을 찾지 못했어요. 조건을 조금 바꿔 주세요.",
  "intent": { "contentType": "DRAMA", "genres": ["코미디"], "keywords": [] },
  "recommendations": []
}
```

- 이 API의 응답은 다른 API와 달리 `data`로 감싸지 않는다(`success`와 같은 단계에 `reply`·`intent`·`recommendations`).
- `reply`와 `reason`은 서버에서 비밀값 패턴을 가린 뒤 내려간다(`utils/redact`).

## 4. Field Rules

### `intent`

| Field | Type | Description |
| --- | --- | --- |
| `contentType` | `ANY` \| `MOVIE` \| `DRAMA` | 메시지에서 해석한 유형. 지정이 없으면 `ANY` |
| `genres` | string[] | 최대 5개, 각 80자 이하 |
| `keywords` | string[] | 메시지에 **명시된** 제목 단어만. 최대 5개, 각 80자 이하 |

해석 결과가 이 형식을 벗어나면 502 `OPENAI_INVALID_RESPONSE`.

### `recommendations[]`

| Field | Type | Description |
| --- | --- | --- |
| `contentId` | **string** | 내부 `content.content_id`(TMDB ID 아님). 큰 정수 손실을 막으려고 문자열 |
| `title` | string | DB 제목(최대 300자) |
| `contentType` | `MOVIE` \| `DRAMA` | |
| `genres` | string | 장르 이름을 쉼표로 이은 문자열. 없으면 `""` |
| `posterUrl` | string \| null | |
| `detailPath` | string | `/api/contents/{contentType}/{contentId}/detail`. 상세 화면은 이 경로(내부 contentId)로 이동한다 |
| `source` | string | 후보 출처(아래 5절). `TFIDF_PROFILE` \| `GENRE_MATCH` \| `STORED_RECOMMENDATION` \| `POPULAR_FALLBACK` |
| `reason` | string | OpenAI가 쓴 작품별 이유(500자 이하) |

- 같은 `contentId`는 한 번만 나온다. 순서는 5절의 후보 순서 그대로다.
- **[hybrid]** `type`(`RECOMMENDATION`, `CLARIFICATION`, `NO_RESULTS`), `code`, `scoring`과 작품별 `tmdbId`, `scoreBreakdown`, `algorithmReason`, `evidence`가 추가된다. 상세는 [FRONT_CHAT_HYBRID.md](docs/FRONT_CHAT_HYBRID.md).

## 5. Recommendation Logic (legacy)

작품 유형별(`ANY`면 MOVIE 다음 DRAMA)로 아래 순서 중 **처음 결과가 있는 단계**만 쓴다.

| 순서 | `source` | 후보 | 정렬 |
| --- | --- | --- | --- |
| 1 | `TFIDF_PROFILE` | `CHAT_RECOMMENDATIONS_CSV`(기본 `recommendation/output/user_personalized_recommendations.csv`)에서 `user_source=REAL_DB`이고 `user_id`가 토큰 사용자인 행. TMDB ID로 삭제되지 않은 `content`를 찾은 것만 | CSV `rank` 순, 유형별 최대 30개 |
| 2 | `STORED_RECOMMENDATION` | `recommendation` 테이블의 그 사용자 행(삭제 제외) | 최근 수정·생성 순, 최대 30개 |
| 3 | `POPULAR_FALLBACK` | 삭제되지 않고 줄거리가 있는 전체 작품 | TMDB 투표 수 20 이상 먼저(`content.vote_count`가 있을 때) → popularity → vote_average → content_id 큰 순, 최대 200개(외국 작품이 대부분인 상위권만 보지 않고 한국 작품 우선이 고를 수 있게) (2026-11-11부터 챗봇 전용 쿼리. 홈의 인기순과 다름) |

그다음:

1. 유형별 결과를 이어 붙이고(ANY는 영화가 먼저. 영화·드라마 점수를 다시 비교하지 않음) 중복 contentId를 뺀다.
2. `intent.genres`가 있으면 작품 `genres`의 라벨 중 하나가 같은 장르인 것만 남긴다(한국어·영어 별칭 포함, 부분 일치 아님, `services/chatGenres.js`). `intent.keywords`가 있으면 제목·장르에 그중 하나가 들어 있는 것만 남긴다(대소문자 무시, 부분 일치).
3. 앞에서 `limit`개.

- CSV 파일이 없으면 1단계를 건너뛴다. 파일이 5MB를 넘거나 읽기·파싱에 실패하면 503 `RECOMMENDATIONS_UNAVAILABLE`.
- `recommendation` 테이블·컬럼이 없으면 3단계로 넘어간다. 그 밖의 DB 오류는 503 `RECOMMENDATIONS_UNAVAILABLE`.
- 현재 저장소의 CSV는 시험용 합성 사용자 행이라 실제 사용자에게는 1단계 결과가 없다. 실제로는 2·3단계가 쓰인다.
- 요청 해석 프롬프트는 장르를 **영어**(`Comedy` 등)로 받고 DB 장르 이름은 **한국어**(`코미디` 등)다. 필터가 두 표기를 같은 장르로 비교하므로(2026-10-25 수정) 표기 차이로 후보가 빠지지 않는다. 다만 응답의 `intent.genres`는 영어로 올 수 있어 작품 `genres`와 언어가 다를 수 있다.
- **[hybrid]** 위 1~3단계 대신 기록 기반 취향 점수 × 0.5 + 메시지·줄거리 임베딩 유사도 × 0.3 + 조건 충족 × 0.2로 순위를 매기고, 기록이 없으면 추천 대신 확인 질문(`CLARIFICATION`)을 돌려준다.

### 5.1 Intent and Quality Rules (2026-11-11, team test feedback)

응답 `intent`는 위 3개 필드 그대로다. 아래 값은 서버 안에서만 쓴다(`services/chatIntent.js`).

- **내부 intent 필드:** `situations`(`RAINY`·`FRIENDS`·`TRAVEL`·`ALONE`·`FAMILY`·`DATE`), `themes`, `offTopic`, `mood`(`NONE`·`DOWN`·`BORED`·`MISSING`·`LONELY`·`EXCITED`·`ANGRY`), `excludeGenres`, `ott`(`NONE`·`NETFLIX`·`TVING`·`WAVVE`·`COUPANG_PLAY`·`DISNEY_PLUS`·`WATCHA`·`APPLE_TV`·`PRIME_VIDEO`·`LAFTEL`). 값이 목록 밖이면 502 `OPENAI_INVALID_RESPONSE`.
- **"드라마"는 형식이다:** `contentType=DRAMA`로만 쓰고 휴먼·드라마 장르로 보지 않는다. 메시지에 휴먼·감동 같은 말이 없으면, 더 구체적인 장르가 있을 때 휴먼·드라마를 뺀다. 휴먼·드라마는 약한 장르라서 다른 장르가 있으면 그 장르가 맞아야 하고, 정렬에서는 동점일 때만 쓴다.
- **감정 질문:** `mood`가 있고 장르를 직접 말하지 않았으면 `config/chatMoodMapping.json`의 장르로 찾는다(`MISSING`·`EXCITED`·`ANGRY`는 `config/emotionMapping.json`의 TMDB 장르를 재사용). 각 mood의 제외 장르(예: 공포·스릴러·범죄)와 '가볍게·웃' 같은 가벼운 요청의 제외 장르는 모든 출처(장르 후보·저장 추천·인기 대체)에 적용한다. 사용자가 직접 요청한 장르는 제외하지 않는다.
- **장르 후보(`GENRE_MATCH`) 정렬:** 요청한 강한 장르와 겹치는 수 → 겹치는 장르 수 → 인기도.
- **OTT 직접 요청:** 그 OTT에 연결된(`content_ott`) 작품만 남긴다. 0건이면 다른 OTT에 연결된 작품 → 나머지 순으로 대신 추천한다.
- **reply의 사실 문장은 서버가 쓴다:** OTT 안내는 최종 카드 기준으로 서버가 reply 앞에 붙인다(예: `넷플릭스에 등록된 작품으로 골랐어요.`, `넷플릭스에서는 찾지 못했어요. 대신 다른 OTT에 등록된 작품을 추천해요.`). 모델에는 OTT 정보를 주지 않는다. 모델 문장에 OTT 이름이 나오면 재시도하고, 그래도 나오면 reply는 `요청에 맞춰 골라 봤어요.`로 바꾸고 해당 이유의 작품은 뺀다.
- **상황 질문:** "비 오는 날", "친구랑 여행" 같은 상황은 `situations`로 받아 `config/chatSituationMapping.json`의 장르·themes·제외 장르로 바꾼다(감정 장르와 함께 있으면 합친다). 장르를 직접 말하면 그 장르가 우선이다. 비 오는 날(`RAINY`)·혼자(`ALONE`)의 장르로 찾을 때는 휴먼·드라마만 있는 작품도 장르 조건에 맞는다(`dramaMatches`, 정렬은 themes 일치 → 한국 작품 순 그대로). 상황이 있으면 무관한 질문이 아니며, 0건이면 감정 질문처럼 장르 없이 다시 찾는다.
- **키워드·themes:** `mood`가 있는 질문의 keywords("강아지별" 등)는 제목 필터가 아니라 themes로 바꿔 순위만 올린다(제목·줄거리에 나오면 앞으로). 공개 `intent.keywords`는 `[]`. 해석 단계에서 모델이 감정·상황마다 줄거리에 나올 만한 비슷한 말 2~4개를 themes로 함께 낸다(예: 강아지, 개, 반려견, 반려동물. 추가 호출 없음). 한 글자 theme은 점수에 쓰지 않는다.
- **MISSING(그리움·이별):** 기본 장르에서 로맨스를 뺀다(`withoutGenres`). 사용자가 로맨스를 직접 말하면 그대로 쓴다.
- **0건 완화(DB만 다시 조회, OpenAI 호출 없음):** 제목 키워드로 0건이면 키워드를 themes로 돌려 다시 찾는다. mood 질문은 mood 장르 → 장르 없이(제외 장르는 유지) 순으로 다시 찾아 0건으로 끝나지 않게 한다. 응답 `intent`는 실제로 찾은 조건이다. 끝까지 0건이면 reply는 `조건에 맞는 작품을 찾지 못했어요. 조건을 조금 바꿔 주세요.`
- **reply 잇기:** 서버 OTT 문장을 붙일 때, 모델 reply 앞쪽에서 선택만 알리는 문장("…골라봤어요.")은 뺀다.
- **연령 등급(19):** 등급은 chat-origins 파일(v2의 `ageRating`, TMDB KR 우선·없으면 US, `services/ageRating.js`)에서 읽는다. `user.birth_date`로 서울 날짜 기준 만 나이를 계산해, 만 19세 미만이거나 생년월일이 없으면 19 등급을 결과에서 뺀다(직접 요청해도 뺀다). 성인은 19 등급을 맨 뒤로 보내고, 메시지에 청불·청소년 관람불가·19금·19세·19등급·성인이 있으면 순서를 그대로 둔다(서버 규칙, OpenAI 호출 없음). 등급 미상과 v1 파일(등급 없음)의 작품은 그대로 둔다. 생년월일은 로그·응답·OpenAI로 보내지 않는다.
- **낯선 작품 제외:** 줄거리가 비었거나 제목에 한글이 없는 작품은 어느 출처에서도 쓰지 않는다.
- **정렬·국내 OTT 순위 가산:** themes 중 하나라도 제목·줄거리에 나오는 작품 묶음 → 하나도 안 나오는 묶음 순이다(맞은 개수는 보지 않는다). 각 묶음 안에서는 한국 작품(`CHAT_TMDB_ORIGINS_PATH`가 있을 때) → 후보 출처 순서 → 국내 OTT(`services/chatOtt.js`가 아는 OTT)에 연결된 작품 순이다. 줄거리 키워드 일치가 한국 작품 우선보다 앞선다. OTT를 직접 말하지 않았으면 거르지 않는다. 장르 후보도 장르 일치 다음에 TMDB 투표 수 20 이상을 먼저 둔다.
- **OTT 로고:** `ott_provider.ott_icon_url`이 비어 있으면 `config/ottProviderLinks.json`의 TMDB 로고를 쓴다(Apple TV+·라프텔은 없음 → `null`).
- **추천과 무관한 질문:** intent의 `offTopic`이 true이고 mood·장르·키워드·OTT가 모두 없으면 검색과 설명 호출 없이 `저는 영화·드라마 추천을 도와드려요. 보고 싶은 분위기나 장르, 지금 기분을 말해 주세요.`를 돌려준다(OpenAI 1회, `recommendations: []`). 심심해·우울해 같은 감정은 무관한 질문이 아니다.
- **장르 쏠림 제한:** 최종 카드에서 같은 장르는 `floor(limit/2)`개까지만 둔다(5개면 2개). 휴먼·드라마와 검색에 쓴 장르(직접 요청, 감정·상황 장르)는 세지 않는다. 상한을 넘는 작품은 건너뛰고, 카드가 모자라면 건너뛴 작품을 원래 순서대로 다시 채운다. 설명을 받은 예비 후보 안에서 고르므로 OpenAI 호출은 늘지 않는다.
- **`fits`:** 후보를 `limit+3`개(최대 10)까지 받아 설명을 요청하고, 설명이 `fits=false`로 표시한 작품을 뺀 뒤 앞에서 `limit`개를 쓴다.
- **문체·문자 검사:** reply와 reason에 합니다체가 있거나, 한글·영문·숫자·기본 문장부호 외 문자(작품 제목 인용은 예외)가 있으면 사유를 담아 **한 번만** 재생성한다. 재생성 뒤에도 남으면 502 `OPENAI_INVALID_RESPONSE`.
- **OpenAI 호출 수:** 보통 2회, 재시도가 있으면 3회, 후보가 없거나 무관한 질문이면 1회.

## 6. `OPENAI_CHAT_ENABLED` Switch

| 설정 | 동작 |
| --- | --- |
| `OPENAI_CHAT_ENABLED`가 정확히 `true`가 아님(기본 `false`) | 모든 요청이 503 `CHAT_DISABLED`. OpenAI 클라이언트를 만들지도, 호출하지도 않는다. 횟수 제한에도 세지 않는다 |
| `true`인데 `OPENAI_API_KEY` 또는 `OPENAI_TEXT_MODEL`이 비어 있음 | 503 `OPENAI_NOT_CONFIGURED` |
| `true` + 키·모델 있음 | 정상 처리. 요청당 OpenAI 호출 보통 2회(후보가 없거나 무관한 질문이면 1회, 문체 재시도 시 3회) |

- 검사 순서: 본문 검사(400) → 스위치·설정(503) → 횟수 제한 → 처리. 그래서 꺼져 있어도 잘못된 본문은 400이다.
- OpenAI 호출: Responses API(JSON 스키마 출력), `store: false`, 호출당 제한 시간 20초, 재시도 0회, 출력 최대 1200 토큰. 모델은 환경변수로만 정한다(기본값 없음).
- OpenAI에는 가린 메시지, 해석 결과, 후보의 공개 메타데이터(contentId·제목·유형·장르·추천 이유)만 보낸다. 사용자 ID·토큰·기록 원문은 보내지 않는다.
- 운영에서 켜려면 별도 승인이 필요하다. 이 문서는 스위치 동작만 설명한다.

## 7. Rate Limit

- 사용자(토큰 사용자 ID)당 **60초에 10회**. 11번째 요청은 429 `CHAT_RATE_LIMITED`.
- 60초 창은 그 사용자의 첫 요청 시점부터 고정이다(밀려가는 창 아님). 창이 끝나면 다시 0부터 센다.
- 횟수는 스위치·설정 검사를 통과한 요청부터 센다. 그 뒤 502·503으로 끝난 요청도 1회로 센다.
- 동시에 제한 기록을 가진 사용자가 5000명이면 새 사용자는 503 `CHAT_BUSY`.
- 서버 프로세스 메모리에 저장한다. 재시작하면 초기화되고, 서버가 여러 대(또는 여러 워커)면 서버마다 따로 센다. `Retry-After` 헤더는 없다.
- 분산 제한(공유 저장소)은 구현되어 있지 않다.
- **[hybrid]** 같은 사용자 동시 1개(409 `CHAT_IN_PROGRESS`), 서버 인스턴스당 동시 4개(503 `CHAT_BUSY`) 제한이 추가된다.

## 8. Error Responses

형식은 다른 API와 같다. 챗봇 쪽 오류는 `message`에 `code`와 같은 값이 들어간다.

```json
{
  "success": false,
  "code": "CHAT_DISABLED",
  "message": "CHAT_DISABLED"
}
```

| HTTP | code | 상황 |
| --- | --- | --- |
| 400 | `INVALID_CHAT_MESSAGE` | `message`가 문자열이 아님, 공백뿐, 2000자 초과 |
| 400 | `INVALID_CHAT_LIMIT` | `limit`가 1~10 정수가 아님 |
| 400 | `INVALID_CHAT_HISTORY` | `history`가 배열이 아님, `role` 오류, user `text` 없음·문자열 아님, ID·`intent` 형식 오류 |
| 400 | `CHAT_HISTORY_LIMIT_EXCEEDED` | user `text` 500자·assistant `text` 2000자·항목당 ID 10개·전체 16KB 초과(6개 초과 항목 수는 오류가 아니라 최근 6개만 사용) |
| 400 | `INVALID_USER_ID` | 보낸 `userId` 형식 오류 (message: `Legacy userId must be a valid identifier.`) |
| 400 | `INVALID_JSON` | 본문이 올바른 JSON이 아님 (앱 공통 처리) |
| 401 | `AUTHENTICATION_REQUIRED` | `Authorization` 헤더 없음·형식 오류 |
| 401 | `INVALID_ACCESS_TOKEN` | 토큰 서명·만료·세션 무효, 탈퇴·비활성 계정 |
| 403 | `USER_ID_MISMATCH` | 보낸 `userId`가 토큰 사용자와 다름 |
| 409 | `CHAT_IN_PROGRESS` | `CHAT_RECOMMENDATION_MODE=hybrid`에서 같은 사용자의 이전 요청이 처리 중. legacy에서는 나오지 않는다 |
| 413 | `PAYLOAD_TOO_LARGE` | 본문이 너무 큼(express 기본 100kb, 앱 공통 처리) |
| 429 | `CHAT_RATE_LIMITED` | 60초 10회 초과 |
| 500 | `CHAT_INTERNAL_ERROR` | 예상하지 못한 서버 오류 (message: `Chat request failed.`) |
| 502 | `OPENAI_INVALID_RESPONSE` | OpenAI 응답이 완료되지 않았거나 형식·후보 대조 검증 실패 |
| 502 | `OPENAI_UNAVAILABLE` | OpenAI 호출 실패(네트워크, 시간 초과, 5xx 등) |
| 503 | `CHAT_DISABLED` | `OPENAI_CHAT_ENABLED`가 `true`가 아님 |
| 503 | `OPENAI_NOT_CONFIGURED` | API 키 또는 모델 미설정 |
| 503 | `OPENAI_RATE_LIMITED` | OpenAI가 429를 반환 |
| 503 | `CHAT_BUSY` | 횟수 제한 대상 사용자 수 5000명 초과 |
| 503 | `RECOMMENDATIONS_UNAVAILABLE` | 추천 후보 조회 실패(CSV 읽기 실패·5MB 초과, DB 오류) |

OpenAI·DB 오류 원문은 응답·로그에 남기지 않는다. OpenAI 호출이 실패하면 `error.log`에 `openai_chat_request_failed` 이벤트로 단계(`INTENT`/`EXPLANATION`), 모델, 걸린 시간, HTTP 상태, `type`·`code`·`param`, 예외 클래스, 연결 오류 코드만 남긴다. 서버에서 1회 확인: `node scripts/diagnose_chat_openai.cjs [--stage=intent|explanation]`(유료 호출 1회).

## 9. Configuration

| 환경변수 | 기본 | 설명 |
| --- | --- | --- |
| `OPENAI_CHAT_ENABLED` | `false` | 6절 |
| `OPENAI_API_KEY` | (없음) | 서버 전용 비밀값. 앱·Git에 넣지 않는다 |
| `OPENAI_TEXT_MODEL` | (없음) | Responses JSON 스키마 출력을 지원하는 모델 |
| `CHAT_RECOMMENDATIONS_CSV` | `recommendation/output/user_personalized_recommendations.csv` | 5절 1단계 CSV 경로 |

`OPENAI_API_KEY`·`OPENAI_TEXT_MODEL`은 감상평 텍스트 감정 분석(`REVIEW_SENTIMENT_ANALYZE_ENABLED`, [docs/REVIEW_TEXT_SENTIMENT.md](docs/REVIEW_TEXT_SENTIMENT.md))도 같이 쓴다. `OPENAI_CHAT_ENABLED`는 챗봇만 켜고 끈다. 키나 모델을 바꾸면 두 기능에 모두 적용된다.

`CHAT_RECOMMENDATION_MODE`의 기본은 `legacy`다. **[hybrid]** `CHAT_RECOMMENDATIONS_CSV`와 `CHAT_HYBRID_CATALOG_PATH`가 필수이고, `CHAT_HYBRID_CANDIDATE_LIMIT`(기본 40), `OPENAI_EMBEDDING_MODEL`(기본 `text-embedding-3-small`), `OPENAI_REQUEST_TIMEOUT_MS`(기본 20000)를 추가로 쓴다.
