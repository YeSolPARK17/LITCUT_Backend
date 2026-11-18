# 챗봇 대화 이어가기 (Android 전달용)

`POST /api/chat`에 최근 대화를 `history`로 함께 보내면 "드라마로는?", "더 무서운 걸로", "다른 거"를 앞 요청에 이어서 해석해요. 서버는 대화를 저장하지 않으니, **대화 목록은 앱이 들고 있다가 보내야** 해요. 상세 규칙: [CHAT_API_SPEC.md 2.1](../CHAT_API_SPEC.md#21-대화-이어가기-history)

## 요약

- `history`는 선택이에요. 안 보내거나 `[]`이면 지금과 똑같이 동작해요(하위 호환).
- 응답 형식은 바뀌지 않아요.
- 서버 저장·`conversationId`는 없어요. 앱을 다시 켜거나 "새 대화"를 누르면 `history`를 비우면 돼요.

## 보내는 법

지금 메시지는 `message`에, **그 이전** 대화만 `history`에 오래된 것부터 넣어요.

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

| 항목 | 넣을 값 |
| --- | --- |
| user | `{ role: "user", text: 사용자가 보낸 메시지 }` |
| assistant | 직전 응답에서 그대로: `text` = `reply`, `recommendedContentIds` = `recommendations[].contentId`, `intent` = `intent` |

- **최근 6개 항목**(user·assistant 3쌍)만 보내 주세요. 더 보내도 오류는 아니고 서버가 최근 6개만 써요.
- 오류 응답(4xx/5xx)을 받은 요청은 `history`에 넣지 않아요.
- 추천이 0건인 응답은 assistant 항목에 `recommendedContentIds: []`로 넣으면 돼요.

## 한도와 오류

| 한도 | 값 |
| --- | --- |
| user `text` | 1~500자 |
| assistant `text` | 2000자 이하(서버는 이 문장을 쓰지 않으니 생략해도 됨) |
| `recommendedContentIds` | 항목당 10개 이하 |
| 전체 | 6개 항목 기준 16KB 이하 |

| 코드 | 상태 | 뜻 | 앱 처리 |
| --- | --- | --- | --- |
| `INVALID_CHAT_HISTORY` | 400 | 형식 오류(role, 빈 user text, ID·intent 형식) | 앱 버그. `history` 없이 다시 보내기 |
| `CHAT_HISTORY_LIMIT_EXCEEDED` | 400 | 글자 수·ID 개수·전체 크기 초과 | 오래된 항목을 빼고 다시 보내기 |

잘못된 `history`로 실패한 요청은 분당·일일 요청 횟수에 들어가지 않아요.

## 동작

| 사용자 | 서버 해석 |
| --- | --- |
| "로맨스 추천해줘" → "드라마로는?" | 로맨스 유지 + 드라마로, 앞서 보여준 작품 제외 |
| "무서운 영화" → "더 무서운 걸로" | 공포·영화 유지, 앞서 보여준 작품 제외(무서운 정도로 순위를 매기지는 않음) |
| "코미디" → "다른 거" | 같은 조건으로 다른 작품. 더 없으면 "같은 조건으로는 더 찾지 못했어요..."와 빈 목록 |
| "코미디" → "우울해" | 새 요청으로 처리(앞 대화 무시) |

- 조건을 바꾼 요청("드라마로는?")에서 앞서 보여준 작품을 빼고 하나도 없으면, 빼지 않고 다시 찾아요.
- `CHAT_RECOMMENDATION_MODE=hybrid` 서버에서는 `history`를 검사만 하고 쓰지 않아요(현재 운영은 legacy).

## 화면 문구 주의

- 서버가 대화를 "기억한다"고 표시하지 말아 주세요. 앱이 보낸 범위(최근 6개)에서만 이어져요.
