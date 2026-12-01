# Content Record API Spec

Base URL:

```text
http://localhost:3000
```

Tunnel URL example:

```text
https://{current-tunnel}.trycloudflare.com
```

Current Swagger UI:

```text
GET /record-api-docs
```

OpenAPI JSON:

```text
GET /record-api-docs.json
```

Use the current Cloudflare tunnel URL when testing from another network.

## 1. Overview

This document covers APIs used by the content detail page record flow.

Record button flow:

1. User taps `기록하기`.
2. Frontend opens the record type bottom sheet.
3. User selects one record type.
4. Frontend calls one of the record APIs below.

Record types:

| UI Label | DB Table | Main API |
| --- | --- | --- |
| `명장면 기록하기` | `scene_record` | `/api/contents/{contentId}/scene-records` |
| `총평 기록하기` | `overall_review` | `/api/contents/{contentId}/overall-reviews` |
| `회차 기록하기` | `episode_record`, `episode_record_emotion` | `/api/contents/{contentId}/episode-records` |

## 2. Common Rules

### Content ID

All create/list APIs use `contentId` as a path parameter.

```http
/api/contents/{contentId}/...
```

`contentId` must be an integer greater than or equal to `1`.

### User ID

Create APIs require `userId` in the JSON body.

List APIs can filter by `userId` in the query string.

```http
?userId=1
```

### Pagination

List APIs support pagination.

| Name | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `page` | number | No | `0` | Zero-based page number. |
| `size` | number | No | `20` | Page size. Minimum `1`, maximum `100`. |

### Review Text Sentiment (server side, 2026-12-01)

Request and response bodies are unchanged. When `REVIEW_SENTIMENT_ANALYZE_ENABLED=true`, a successful
create/update of an overall review or episode record that carries `reviewText` schedules a sentiment
analysis **after** the response is sent. Scene records (`oneLineReview`) are never analyzed. A slow or failed
analysis never changes the status code, body or latency of these APIs. Details, privacy and flags:
[docs/REVIEW_TEXT_SENTIMENT.md](docs/REVIEW_TEXT_SENTIMENT.md).

### Emotion Chips

The episode record emotion chips are fixed to these five options:

| emotionId | emotionName | chipImageUrl |
| --- | --- | --- |
| `1` | `설레요` | nullable |
| `2` | `인상적이에요` | nullable |
| `3` | `흥미로워요` | nullable |
| `4` | `화나요` | nullable |
| `5` | `슬퍼요` | nullable |

Use:

```http
GET /api/emotions
```

To sync the database seed values, run:

```text
scripts/sync-emotions.sql
```

The design team's chip image can be stored in:

```text
emotion.chip_image_url
```

### Error Body

All errors use this shape:

```json
{
  "success": false,
  "code": "ERROR_CODE",
  "message": "Human-readable error message."
}
```

## 3. Record Form Support APIs

### 3.1 Get Emotion Options

Episode records can connect emotion tags. The frontend should load this list instead of hardcoding emotion IDs.

Recommended UTF-8 emotion set:

| emotionId | emotionName | Use case |
| --- | --- | --- |
| 1 | 설렘 | Romance, anticipation, heart-fluttering scenes |
| 2 | 웃김 | Comedy or light scenes |
| 3 | 긴장 | Suspense, thriller, conflict |
| 4 | 슬픔 | Sad or bittersweet scenes |
| 5 | 분노 | Anger, betrayal, unfairness |
| 6 | 감동 | Moving or cathartic scenes |
| 7 | 공포 | Horror or fear |
| 8 | 힐링 | Comfort, calm, warm scenes |

```http
GET /api/emotions
```

Success response:

```json
{
  "success": true,
  "emotions": [
    {
      "emotionId": 1,
      "emotionName": "설렘"
    },
    {
      "emotionId": 6,
      "emotionName": "감동"
    }
  ]
}
```

### 3.2 Get All Records For Content

Use this API to initialize the record tab on the content detail page.
It returns the latest 5 records per group: `overallReviews`, `sceneRecords`, and `episodeRecords`.

```http
GET /api/contents/{contentId}/records?userId=1
```

`userId` is required until login/auth is added.

Success response:

```json
{
  "success": true,
  "contentId": 1,
  "userId": 1,
  "overallReviews": [],
  "sceneRecords": [],
  "episodeRecords": [
    {
      "episodeRecordId": 8,
      "userId": 1,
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

### 3.3 Delete All My Records For Content

> **현재 앱 UI에서 미사용** (Not used by the current app UI). The 2026-10-21 delete UX uses only the single-record delete APIs from each record's detail screen. This API is kept for a future title-level delete.

```http
DELETE /api/contents/{contentId}/records
```

Deletes all of the caller's overall reviews, scene records and episode records for one content (archive list "delete this title").
Scene images are cleaned up as in 4.4. Returns `404 NOT_FOUND` when the caller has no records for the content.

All delete APIs (2026-10-21):

- Soft delete (`deleted_at`). Emotion selections stay in the DB but are never returned once their record is deleted. Watch status and favorite (`user-state`) are not changed.
- The delete and the state recalculation run in one transaction. On a DB error nothing is deleted (`500 DATABASE_ERROR`).
- A missing record, another user's record and an already deleted record all return the same `404 NOT_FOUND`.
- `archive` is the content's record state right after the delete, computed with the same rule as `GET /api/records/contents` (`archiveStatus`): any overall review left → `COMPLETED`; only scene/episode records left → `IN_PROGRESS`, unless the content was marked completed without an overall review (`completedAt`, `PUT /api/contents/{contentId}/archive-status`) → `COMPLETED`; nothing left → `inArchive: false`, `archiveStatus: null` (the content leaves the archive list, `completedAt` is cleared).
- Deleting the **last overall review** (2026-11-21): a completion that came from an overall review is cleared with it, so a movie or drama with scene/episode records left goes back to `IN_PROGRESS` (`completedAt: null`). A completion marked earlier by swipe (`archive-status`) stays `COMPLETED`. The server tells them apart by time: the first overall review sets `completedAt` in its own transaction, so a `completedAt` within 5 seconds after the creation of one of the caller's overall reviews of that content counts as review-caused. `watchStatus` is never changed.

Success response:

```json
{
  "success": true,
  "contentId": 25,
  "deletedCounts": {
    "overallReviewCount": 1,
    "sceneRecordCount": 2,
    "episodeRecordCount": 3
  },
  "archive": {
    "inArchive": false,
    "archiveStatus": null,
    "overallReviewCount": 0,
    "sceneRecordCount": 0,
    "episodeRecordCount": 0
  }
}
```

### 3.4 Get My Recorded Contents

Use this API for a "my records by content" page. It returns contents that have at least one record by the user, sorted by the latest record time.

```http
GET /api/records/contents?userId=1&page=0&size=20
```

`userId` is required until login/auth is added.

Query parameters:

| Name | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `userId` | number | Yes | none | User DB ID. |
| `page` | number | No | `0` | Zero-based page number. |
| `size` | number | No | `20` | Page size. Minimum `1`, maximum `100`. |

Success response:

```json
{
  "success": true,
  "userId": 1,
  "contents": [
    {
      "contentId": 1,
      "tmdbId": 496243,
      "title": "기생충",
      "contentType": "MOVIE",
      "releaseYear": 2019,
      "overview": "전원백수로 살 길 막막하지만 사이는 좋은 기택 가족...",
      "posterUrl": "https://image.tmdb.org/t/p/w500/...",
      "totalRecordCount": 3,
      "overallReviewCount": 1,
      "sceneRecordCount": 1,
      "episodeRecordCount": 1,
      "latestRecordAt": "2026-05-13T07:00:00.000Z"
    }
  ],
  "page": 0,
  "size": 20,
  "totalElements": 1
}
```

## 4. Scene Records

Scene records are used for `명장면 기록하기`.

Source table:

```text
scene_record
```

### 4.1 Create Scene Record

```http
POST /api/contents/{contentId}/scene-records
```

### Path Parameters

| Name | Type | Required | Description |
| --- | --- | --- | --- |
| `contentId` | number | Yes | Content DB ID. |

### Request Body

| Name | Type | Required | Nullable | Description |
| --- | --- | --- | --- | --- |
| `userId` | number | Yes | No | User DB ID. |
| `episodeNumber` | number | No | Yes | Drama episode number. Use `null` or omit for movies. |
| `sceneTitle` | string | Yes | No | Scene title shown in the card. |
| `sceneTime` | number | Yes | No | Scene start time in seconds. |
| `sceneEndTime` | number | No | Yes | Scene end time in seconds (added 2026-10-21). Must be `>= sceneTime`; omitted/`null` means no end time. |
| `imageUrl` | string | No | Yes | Scene image URL. |
| `oneLineReview` | string | No | Yes | Short review for the scene. |

### Request Example

```http
POST /api/contents/1/scene-records
Content-Type: application/json
```

```json
{
  "userId": 1,
  "episodeNumber": 1,
  "sceneTitle": "엔딩 장면",
  "sceneTime": 3600,
  "sceneEndTime": 3690,
  "imageUrl": "https://example.com/scene.jpg",
  "oneLineReview": "가장 기억에 남는 장면"
}
```

### Success Response

Status:

```http
201 Created
```

Response:

```json
{
  "success": true,
  "sceneRecordId": 10
}
```

### 4.2 Get Scene Records

```http
GET /api/contents/{contentId}/scene-records
```

Rows are ordered by `displayOrder` ascending first; rows without one (`null`: the content was never
reordered, or the order was cleared) follow, newest first (`createdAt` desc). Each row includes
`displayOrder` (number or `null`). `GET /api/contents/{contentId}/records` uses the same order.

A new scene record (`POST`) gets `displayOrder = MAX + 1` over the user's active scene records of
that content, so it goes last once the user has reordered that content. If none of them has a
`displayOrder`, the new one is `null` too (newest-first order is kept).

### Query Parameters

| Name | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `userId` | number | No | none | Filter by user. |
| `page` | number | No | `0` | Zero-based page. |
| `size` | number | No | `20` | Page size. |

### Request Examples

```http
GET /api/contents/1/scene-records
```

```http
GET /api/contents/1/scene-records?userId=1&page=0&size=20
```

### Success Response

Status:

```http
200 OK
```

Response:

```json
{
  "success": true,
  "sceneRecords": [
    {
      "sceneRecordId": 10,
      "userId": 1,
      "contentId": 1,
      "episodeNumber": 1,
      "sceneTitle": "엔딩 장면",
      "sceneTime": 3600,
      "sceneEndTime": 3690,
      "imageUrl": "https://example.com/scene.jpg",
      "oneLineReview": "가장 기억에 남는 장면",
      "createdAt": "2026-05-13T07:00:00.000Z",
      "updatedAt": "2026-05-13T07:00:00.000Z"
    }
  ],
  "page": 0,
  "size": 20,
  "totalElements": 1
}
```

### 4.3 Update Scene Record

```http
PATCH /api/scene-records/{sceneRecordId}
```

### Path Parameters

| Name | Type | Required | Description |
| --- | --- | --- | --- |
| `sceneRecordId` | number | Yes | Scene record DB ID. |

### Request Body

All fields are optional. Only provided fields are updated.
Nullable fields can be cleared by sending `null` or an empty string.

| Name | Type | Nullable | Description |
| --- | --- | --- | --- |
| `episodeNumber` | number | Yes | Drama episode number. |
| `sceneTitle` | string | No | Scene title. |
| `sceneTime` | number | No | Scene start time in seconds. Omitted = unchanged. |
| `sceneEndTime` | number or null | No | Scene end time in seconds. Omitted = unchanged, `null` = clear. The resulting end time must be `>= sceneTime`; when only one of the two is sent it is compared with the stored other value (`400 INVALID_REQUEST` otherwise). |
| `imageUrl` | string | Yes | Scene image URL. |
| `oneLineReview` | string | Yes | Short scene review. |
| `displayOrder` | number or null | Yes | Manual position within the content for drag-to-reorder (`0` = first). Integer `>= 0`, otherwise `400 INVALID_REQUEST`; `null` clears it. A request with **only** `displayOrder` does not change `updatedAt`, so reordering never changes the home "recent record". To save a new order, PATCH each record of the content with its index. |

### Request Example

```http
PATCH /api/scene-records/10
Content-Type: application/json
```

```json
{
  "sceneTitle": "수정된 명장면",
  "sceneTime": 3720,
  "oneLineReview": "다시 봐도 좋은 장면"
}
```

### Success Response

```json
{
  "success": true,
  "sceneRecordId": 10
}
```

### 4.4 Delete Scene Record

```http
DELETE /api/scene-records/{sceneRecordId}
```

This API soft deletes the record by setting `deleted_at`. See "All delete APIs" in 3.3.

Image: when `imageUrl` is a server S3 key (`scene-images/{uuid}.jpg|png|webp`), the S3 object is deleted after the DB commit, unless another active scene record uses the same key.
A failed file delete still returns 200 (the server logs a `scene_image_delete_failed` warning). Device photo URIs and external URLs are not touched.

### Success Response

```json
{
  "success": true,
  "sceneRecordId": 10,
  "contentId": 25,
  "archive": {
    "inArchive": true,
    "archiveStatus": "IN_PROGRESS",
    "overallReviewCount": 0,
    "sceneRecordCount": 1,
    "episodeRecordCount": 2
  }
}
```

## 5. Overall Reviews

Overall reviews are used for `총평 기록하기`.

Source table:

```text
overall_review
```

### 5.1 Create Overall Review

```http
POST /api/contents/{contentId}/overall-reviews
```

### Request Body

| Name | Type | Required | Description |
| --- | --- | --- | --- |
| `userId` | number | Yes | User DB ID. |
| `reviewText` | string | No | Overall review text. Omit or send `""` when only an emotion is chosen. |

> 2026-11-11 (앱 PR #36): 총평·회차 기록의 텍스트는 선택 입력이다. `reviewText`를 생략하거나 `null`/`""`로 보내면 빈 문자열(`""`)로 저장하고 응답도 `""`로 준다(`null`로 주지 않음). 텍스트와 `emotionIds`가 모두 비면 `400 INVALID_REQUEST` (`reviewText or emotionIds is required.`). 문자열이 아닌 `reviewText`는 400.
| `emotionIds` | number[] | No | Overall review emotion IDs. Omit or send `[]` for no emotions. |

### Request Example

```http
POST /api/contents/1/overall-reviews
Content-Type: application/json
```

```json
{
  "userId": 1,
  "reviewText": "전체적으로 좋았다.",
  "emotionIds": [1, 3]
}
```

Emotion IDs are validated against the `emotion` table. Overall review emotions are stored separately from episode record emotions.

### Success Response

Status:

```http
201 Created
```

Response:

```json
{
  "success": true,
  "overallReviewId": 5
}
```

### 5.2 Update Overall Review

```http
PATCH /api/overall-reviews/{overallReviewId}
```

Omitting `reviewText` keeps the stored text; `""` clears it. The result must still have text or at least one emotion. Omitting `emotionIds` preserves current emotions; sending `emotionIds: []` removes all emotions.

```json
{
  "reviewText": "수정된 총평",
  "emotionIds": [2]
}
```

Overall review list, detail, content record preview, and personal content detail responses include `emotionIds` as an array, including `[]` when no emotions are attached.

### 5.2 Get Overall Reviews

```http
GET /api/contents/{contentId}/overall-reviews
```

### Query Parameters

| Name | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `userId` | number | No | none | Filter by user. |
| `page` | number | No | `0` | Zero-based page. |
| `size` | number | No | `20` | Page size. |

### Request Example

```http
GET /api/contents/1/overall-reviews?userId=1
```

### Success Response

```json
{
  "success": true,
  "overallReviews": [
    {
      "overallReviewId": 5,
      "userId": 1,
      "contentId": 1,
      "reviewText": "전체적으로 좋았다.",
      "createdAt": "2026-05-13T07:00:00.000Z",
      "updatedAt": "2026-05-13T07:00:00.000Z"
    }
  ],
  "page": 0,
  "size": 20,
  "totalElements": 1
}
```

### 5.3 Update Overall Review

```http
PATCH /api/overall-reviews/{overallReviewId}
```

### Request Body

| Name | Type | Required | Description |
| --- | --- | --- | --- |
| `reviewText` | string | No | Updated overall review text. `""` clears it; omit to keep it. |

### Request Example

```http
PATCH /api/overall-reviews/5
Content-Type: application/json
```

```json
{
  "reviewText": "수정된 총평"
}
```

### Success Response

```json
{
  "success": true,
  "overallReviewId": 5
}
```

### 5.4 Delete Overall Review

```http
DELETE /api/overall-reviews/{overallReviewId}
```

This API soft deletes the record by setting `deleted_at`. See "All delete APIs" in 3.3.
A content can have several overall reviews; `archiveStatus` becomes `IN_PROGRESS` only when the last one is deleted, scene/episode records remain, and the content was not marked completed by swipe before its first overall review (see "All delete APIs" in 3.3; 2026-11-21). `completedAt` is then `null`.

### Success Response

```json
{
  "success": true,
  "overallReviewId": 5,
  "contentId": 25,
  "archive": {
    "inArchive": true,
    "archiveStatus": "IN_PROGRESS",
    "overallReviewCount": 0,
    "sceneRecordCount": 1,
    "episodeRecordCount": 2
  }
}
```

## 6. Episode Records

Episode records are used for drama episode reviews.

Source tables:

```text
episode_record
episode_record_emotion
```

### 6.1 Create Episode Record

```http
POST /api/contents/{contentId}/episode-records
```

### Request Body

| Name | Type | Required | Nullable | Description |
| --- | --- | --- | --- | --- |
| `userId` | number | Yes | No | User DB ID. |
| `episodeNumber` | number | Yes | No | Episode number. |
| `reviewText` | string | No | Yes | Episode review text. Omit, `null` or `""` is stored as `""`. Text or `emotionIds` is required. |

> 2026-11-11 (앱 PR #36): 총평·회차 기록의 텍스트는 선택 입력이다. `reviewText`를 생략하거나 `null`/`""`로 보내면 빈 문자열(`""`)로 저장하고 응답도 `""`로 준다(`null`로 주지 않음). 텍스트와 `emotionIds`가 모두 비면 `400 INVALID_REQUEST` (`reviewText or emotionIds is required.`). 문자열이 아닌 `reviewText`는 400.
| `emotionIds` | number[] | No | No | Emotion IDs to connect to the record. |

### Request Example

```http
POST /api/contents/1/episode-records
Content-Type: application/json
```

```json
{
  "userId": 1,
  "episodeNumber": 1,
  "reviewText": "1화가 인상적이었다.",
  "emotionIds": [1, 3]
}
```

### Success Response

```json
{
  "success": true,
  "episodeRecordId": 8
}
```

### 6.2 Get Episode Records

```http
GET /api/contents/{contentId}/episode-records
```

### Query Parameters

| Name | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `userId` | number | No | none | Filter by user. |
| `episodeNumber` | number | No | none | Filter by episode number. |
| `page` | number | No | `0` | Zero-based page. |
| `size` | number | No | `20` | Page size. |

### Request Examples

```http
GET /api/contents/1/episode-records
```

```http
GET /api/contents/1/episode-records?userId=1&episodeNumber=1
```

### Success Response

```json
{
  "success": true,
  "episodeRecords": [
    {
      "episodeRecordId": 8,
      "userId": 1,
      "contentId": 1,
      "episodeNumber": 1,
      "reviewText": "1화가 인상적이었다.",
      "createdAt": "2026-05-13T07:00:00.000Z",
      "updatedAt": "2026-05-13T07:00:00.000Z",
      "emotionIds": [1, 3]
    }
  ],
  "page": 0,
  "size": 20,
  "totalElements": 1
}
```

### 6.3 Update Episode Record

```http
PATCH /api/episode-records/{episodeRecordId}
```

### Request Body

All fields are optional. If `emotionIds` is provided, existing emotion mappings are replaced.
Send `emotionIds: []` to remove all emotion mappings without changing the review text.

| Name | Type | Description |
| --- | --- | --- |
| `episodeNumber` | number | Updated episode number. |
| `reviewText` | string | Updated episode review text. `""` clears it (the record must keep text or an emotion). |
| `emotionIds` | number[] | Replacement emotion ID list. Use `[]` to remove all emotions. |

### Request Example

```http
PATCH /api/episode-records/8
Content-Type: application/json
```

```json
{
  "reviewText": "수정된 회차 리뷰",
  "emotionIds": [2]
}
```

### Success Response

```json
{
  "success": true,
  "episodeRecordId": 8
}
```

### 6.4 Delete Episode Record

```http
DELETE /api/episode-records/{episodeRecordId}
```

This API soft deletes the record by setting `deleted_at`. See "All delete APIs" in 3.3.

### Success Response

```json
{
  "success": true,
  "episodeRecordId": 8,
  "contentId": 25,
  "archive": {
    "inArchive": true,
    "archiveStatus": "IN_PROGRESS",
    "overallReviewCount": 0,
    "sceneRecordCount": 1,
    "episodeRecordCount": 2
  }
}
```

## 7. Error Responses

### Invalid ID

Status:

```http
400 Bad Request
```

Response:

```json
{
  "success": false,
  "code": "INVALID_REQUEST",
  "message": "contentId must be an integer greater than or equal to 1."
}
```

### Invalid Page

Status:

```http
400 Bad Request
```

Response:

```json
{
  "success": false,
  "code": "INVALID_PAGE",
  "message": "page must be an integer greater than or equal to 0."
}
```

### Invalid Size

Status:

```http
400 Bad Request
```

Response:

```json
{
  "success": false,
  "code": "INVALID_SIZE",
  "message": "size must be an integer between 1 and 100."
}
```

### Not Found

Status:

```http
404 Not Found
```

Response:

```json
{
  "success": false,
  "code": "NOT_FOUND",
  "message": "Scene record was not found."
}
```

### DB Failure

Status:

```http
500 Internal Server Error
```

Response:

```json
{
  "success": false,
  "code": "DATABASE_ERROR",
  "message": "Database error message."
}
```

## 8. Frontend Notes

- Open record API Swagger at `/record-api-docs`.
- Load emotion options with `GET /api/emotions`.
- Load all records for a detail page with `GET /api/contents/{contentId}/records?userId=1`.
- Use `POST /api/contents/{contentId}/scene-records` for `명장면 기록하기`.
- Use `POST /api/contents/{contentId}/overall-reviews` for `총평 기록하기`.
- Use `POST /api/contents/{contentId}/episode-records` for drama episode reviews.
- Store returned IDs for edit/delete requests.
- Branch error handling by `code`, not exact `message`.
- `sceneTime` and `sceneEndTime` are stored as seconds (`scene_record.scene_time`, `scene_end_time`). Omitting them in PATCH never clears them.
- `sceneEndTime` requires the DB migration `scripts/migrations/20261021-social-email-and-scene-end-time.sql` before deploying.
- `displayOrder` (scene records) requires the DB migration `scripts/migrations/20261026-scene-record-display-order.sql` before deploying.
- Delete APIs are soft deletes. Deleted rows are excluded from list APIs.
