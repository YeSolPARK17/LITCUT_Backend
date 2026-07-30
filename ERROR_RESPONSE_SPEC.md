# Common Error Response Spec

Base API: `http://localhost:3000/api`

This document defines the common error response format that the frontend should handle for the Binge backend API.

## 1. Common Error Body

All API error responses use the same JSON body shape.

```json
{
  "success": false,
  "code": "ERROR_CODE",
  "message": "Human-readable error message."
}
```

### Fields

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `success` | boolean | Yes | Always `false` for error responses. |
| `code` | string | Yes | Stable error code for frontend branching. |
| `message` | string | Yes | Error message that can be logged or shown to users. |

## 2. Frontend Handling Rule

The frontend should branch by `code`, not by `message`.

Recommended handling:

```ts
type ApiErrorResponse = {
  success: false;
  code: string;
  message: string;
};
```

```ts
async function requestContents(url: string) {
  const response = await fetch(url);
  const data = await response.json();

  if (!response.ok) {
    const error = data as ApiErrorResponse;

    switch (error.code) {
      case 'INVALID_PAGE':
      case 'INVALID_SIZE':
      case 'INVALID_FILTER':
      case 'INVALID_SORT':
        throw new Error(error.message);
      default:
        throw new Error('요청 처리 중 오류가 발생했습니다.');
    }
  }

  return data;
}
```

## 3. Error Codes

| HTTP Status | Code | When It Happens | Frontend Action |
| --- | --- | --- | --- |
| `400` | `INVALID_PAGE` | `page` is not an integer or is less than `0`. | Reset page to `0` and retry, or show validation message. |
| `400` | `INVALID_SIZE` | `size` is not an integer, less than `1`, or greater than `100`. | Use allowed page size. |
| `400` | `INVALID_FILTER` | Filter value is not supported. Example: `contentType=ANIME`, invalid `releaseYear`. | Clear invalid filter and show validation message. |
| `400` | `INVALID_SORT` | `sort` is not supported. Allowed: `latest`, `title`, `releaseYear`. | Reset sort to `latest`. |
| `400` | `INVALID_REQUEST` | Required parameter is missing or malformed. | Show validation message or prevent request. |
| `404` | `NOT_FOUND` | Requested route does not exist. | Navigate to not-found screen or show fallback message. |
| `500` | `DATABASE_ERROR` | Database write failed. | Show temporary server error message. |
| `500` | `CONTENT_LOOKUP_ERROR` | Content lookup failed because of database or internal server error. | Show retry UI. |
| `500` | `INTERNAL_SERVER_ERROR` | Unexpected server error outside route handlers. | Show generic server error message. |
| `502` | `UPSTREAM_API_ERROR` | External API call failed, such as TMDB or YouTube. | Show temporary external service error and retry option. |

## 4. Content List Error Examples

### Invalid Page

Request:

```http
GET /api/contents?page=-1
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

Request:

```http
GET /api/contents?size=101
```

Response:

```json
{
  "success": false,
  "code": "INVALID_SIZE",
  "message": "size must be an integer between 1 and 100."
}
```

### Invalid Filter

Request:

```http
GET /api/contents?contentType=ANIME
```

Response:

```json
{
  "success": false,
  "code": "INVALID_FILTER",
  "message": "contentType must be MOVIE or DRAMA."
}
```

### Invalid Sort

Request:

```http
GET /api/contents?sort=random
```

Response:

```json
{
  "success": false,
  "code": "INVALID_SORT",
  "message": "sort must be latest, title, or releaseYear."
}
```

## 5. Server Error Examples

### Internal Content Lookup Error

Response:

```json
{
  "success": false,
  "code": "CONTENT_LOOKUP_ERROR",
  "message": "database unavailable"
}
```

### Not Found

Response:

```json
{
  "success": false,
  "code": "NOT_FOUND",
  "message": "The requested resource was not found."
}
```

### Unexpected Server Error

Response:

```json
{
  "success": false,
  "code": "INTERNAL_SERVER_ERROR",
  "message": "An unexpected server error occurred."
}
```

## 6. Frontend Checklist

- Treat every non-2xx response as an error.
- Parse the JSON body and branch by `code`.
- Do not depend on exact `message` text for business logic.
- Use `INVALID_PAGE`, `INVALID_SIZE`, `INVALID_FILTER`, and `INVALID_SORT` for form or query validation UI.
- Use `CONTENT_LOOKUP_ERROR`, `INTERNAL_SERVER_ERROR`, and `UPSTREAM_API_ERROR` for retry or temporary error UI.
