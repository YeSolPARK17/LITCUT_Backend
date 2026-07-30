# 콘텐츠별 내 기록 전체 조회 API 명세

Base URL:

```text
http://localhost:3000
```

Swagger UI:

```text
GET /record-api-docs
```

## 1. 개요

이 API는 특정 콘텐츠 상세 화면에서 현재 사용자의 기록을 한 번에 조회할 때 사용합니다.

조회 대상:

| 응답 필드 | DB 테이블 | 설명 |
| --- | --- | --- |
| `overallReviews` | `overall_review` | 총평 기록 |
| `sceneRecords` | `scene_record` | 명장면 기록 |
| `episodeRecords` | `episode_record`, `episode_record_emotion` | 회차 기록과 감정 |

각 그룹은 최신순으로 최대 5개씩 반환합니다.

## 2. Endpoint

```http
GET /api/contents/{contentId}/records?userId={userId}
```

예시:

```http
GET /api/contents/1/records?userId=7
```

## 3. Parameters

### Path Parameters

| 이름 | 타입 | 필수 | 설명 |
| --- | --- | --- | --- |
| `contentId` | number | Yes | 콘텐츠 DB ID. 1 이상의 정수여야 합니다. |

### Query Parameters

| 이름 | 타입 | 필수 | 설명 |
| --- | --- | --- | --- |
| `userId` | number | Yes | 사용자 DB ID. 회원가입/로그인 API 추가 전까지 임시로 사용합니다. |

## 4. Success Response

Status:

```http
200 OK
```

Response:

```json
{
  "success": true,
  "contentId": 1,
  "userId": 7,
  "overallReviews": [
    {
      "overallReviewId": 3,
      "userId": 7,
      "contentId": 1,
      "reviewText": "전체적으로 좋았다.",
      "createdAt": "2026-05-13T07:00:00.000Z",
      "updatedAt": "2026-05-13T07:00:00.000Z"
    }
  ],
  "sceneRecords": [
    {
      "sceneRecordId": 4,
      "userId": 7,
      "contentId": 1,
      "episodeNumber": null,
      "sceneTitle": "마지막 장면",
      "sceneTime": 3600,
      "imageUrl": "https://example.com/scene.jpg",
      "oneLineReview": "가장 기억에 남는 장면",
      "createdAt": "2026-05-13T07:00:00.000Z",
      "updatedAt": "2026-05-13T07:00:00.000Z"
    }
  ],
  "episodeRecords": [
    {
      "episodeRecordId": 5,
      "userId": 7,
      "contentId": 1,
      "episodeNumber": 1,
      "reviewText": "1화가 인상적이었다.",
      "createdAt": "2026-05-13T07:00:00.000Z",
      "updatedAt": "2026-05-13T07:00:00.000Z",
      "emotionIds": [1, 6]
    }
  ]
}
```

## 5. Field Details

### Common Fields

| 필드 | 타입 | 설명 |
| --- | --- | --- |
| `success` | boolean | 요청 성공 여부 |
| `contentId` | number | 조회한 콘텐츠 ID |
| `userId` | number | 조회한 사용자 ID |

### Overall Review

| 필드 | 타입 | 설명 |
| --- | --- | --- |
| `overallReviewId` | number | 총평 기록 ID |
| `reviewText` | string | 총평 내용 |
| `createdAt` | string | 생성 시각 |
| `updatedAt` | string | 수정 시각 |

### Scene Record

| 필드 | 타입 | 설명 |
| --- | --- | --- |
| `sceneRecordId` | number | 명장면 기록 ID |
| `episodeNumber` | number or null | 회차 번호. 영화는 `null` 가능 |
| `sceneTitle` | string | 장면 제목 |
| `sceneTime` | number | 장면 시간. 초 단위 |
| `imageUrl` | string or null | 장면 이미지 URL |
| `oneLineReview` | string or null | 한 줄 감상 |

### Episode Record

| 필드 | 타입 | 설명 |
| --- | --- | --- |
| `episodeRecordId` | number | 회차 기록 ID |
| `episodeNumber` | number | 회차 번호 |
| `reviewText` | string | 회차 감상 |
| `emotionIds` | number[] | 연결된 감정 ID 목록 |

## 6. Emotion IDs

추천 UTF-8 감정 목록:

| emotionId | emotionName |
| --- | --- |
| 1 | 설렘 |
| 2 | 웃김 |
| 3 | 긴장 |
| 4 | 슬픔 |
| 5 | 분노 |
| 6 | 감동 |
| 7 | 공포 |
| 8 | 힐링 |

감정 목록은 별도 API로도 조회할 수 있습니다.

```http
GET /api/emotions
```

## 7. Error Responses

### Invalid contentId

```http
400 Bad Request
```

```json
{
  "success": false,
  "code": "INVALID_REQUEST",
  "message": "contentId must be an integer greater than or equal to 1."
}
```

### Missing or invalid userId

```http
400 Bad Request
```

```json
{
  "success": false,
  "code": "INVALID_REQUEST",
  "message": "userId must be an integer greater than or equal to 1."
}
```

### Database error

```http
500 Internal Server Error
```

```json
{
  "success": false,
  "code": "DATABASE_ERROR",
  "message": "Database error message."
}
```

## 8. Frontend Notes

- 상세 화면 기록 탭 초기화에 사용합니다.
- 각 그룹은 최신 5개만 내려옵니다.
- 더 많은 기록이 필요하면 개별 목록 API를 사용합니다.
  - `GET /api/contents/{contentId}/overall-reviews`
  - `GET /api/contents/{contentId}/scene-records`
  - `GET /api/contents/{contentId}/episode-records`
- 회원가입/로그인 API가 추가되면 `userId` 쿼리 대신 인증된 사용자 ID를 사용하도록 변경해야 합니다.
