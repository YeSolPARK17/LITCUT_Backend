# Watch Status API Spec

Base URL:

```text
http://localhost:3000
```

Swagger UI:

```text
GET /record-api-docs
```

## 1. Overview

This API lets a user set one watch status for one content item.

Supported watch status steps:

| UI Label | API Value |
| --- | --- |
| `보고싶어요` | `WANT_TO_WATCH` |
| `보는 중` | `WATCHING` |
| `다 봄` | `WATCHED` |
| `하차` | `DROPPED` |
| `관심없음` | `NOT_INTERESTED` |

The request accepts either the Korean UI label or the API value.
The response always returns the normalized API value and the Korean label.

## 2. Database

The API uses this table:

```text
user_content_status
```

DB reflection status:

```text
Not applied automatically. The table creation SQL file has been added only.
```

SQL file:

```text
scripts/create-user-content-status.sql
```

The SQL creates one row per user and content pair by using a unique key on:

```text
(user_id, content_id)
```

Because of that unique key, calling the API again for the same user and content updates the existing status instead of creating duplicates.

## 3. Set Watch Status

```http
PUT /api/contents/{contentId}/watch-status
```

Sets or updates a user's watch status for one content.

### Path Parameters

| Name | Type | Required | Description |
| --- | --- | --- | --- |
| `contentId` | number | Yes | App DB content ID. Must be an integer greater than or equal to `1`. |

### Request Body

| Name | Type | Required | Description |
| --- | --- | --- | --- |
| `userId` | number | Yes | User ID. Must be an integer greater than or equal to `1`. |
| `status` | string | Yes | Watch status. Accepts Korean labels or API values. |

### Request Example

Using Korean UI label:

```http
PUT /api/contents/1/watch-status
Content-Type: application/json
```

```json
{
  "userId": 7,
  "status": "보는 중"
}
```

Using API value:

```json
{
  "userId": 7,
  "status": "WATCHING"
}
```

### Success Response

```http
200 OK
```

```json
{
  "success": true,
  "userId": 7,
  "contentId": 1,
  "status": "WATCHING",
  "statusLabel": "보는 중"
}
```

### Error Responses

Invalid `contentId`:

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

Invalid `userId`:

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

Invalid `status`:

```http
400 Bad Request
```

```json
{
  "success": false,
  "code": "INVALID_WATCH_STATUS",
  "message": "status must be one of WANT_TO_WATCH, WATCHING, WATCHED, DROPPED, NOT_INTERESTED, 보고싶어요, 보는 중, 다 봄, 하차, 관심없음."
}
```

Database error:

```http
500 Internal Server Error
```

```json
{
  "success": false,
  "code": "DATABASE_ERROR",
  "message": "Database error message"
}
```

## 4. Frontend Mapping

Recommended frontend payload:

```js
const watchStatusMap = {
  '보고싶어요': 'WANT_TO_WATCH',
  '보는 중': 'WATCHING',
  '다 봄': 'WATCHED',
  '하차': 'DROPPED',
  '관심없음': 'NOT_INTERESTED',
};
```

The frontend can also send Korean labels directly if it is simpler.

## 5. DB Setup SQL

Run this SQL before using the API against a real database:

```sql
CREATE TABLE IF NOT EXISTS user_content_status (
  user_content_status_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  content_id BIGINT UNSIGNED NOT NULL,
  watch_status ENUM(
    'WANT_TO_WATCH',
    'WATCHING',
    'WATCHED',
    'DROPPED',
    'NOT_INTERESTED'
  ) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (user_content_status_id),
  UNIQUE KEY uq_user_content_status_user_content (user_id, content_id),
  KEY idx_user_content_status_content (content_id),
  CONSTRAINT fk_user_content_status_content
    FOREIGN KEY (content_id) REFERENCES content (content_id)
    ON DELETE CASCADE
);
```
