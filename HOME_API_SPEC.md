# Home View API Spec

Base URL:

```text
http://localhost:3000
```

Swagger UI:

```text
GET /api-docs
```

## 1. Overview

Home screen API for the mobile app.

It returns:

| Area | Response Field | Description |
| --- | --- | --- |
| Greeting | `data.user.nickname` | Used for `안녕하세요, OO님` |
| Recent record | `data.recentRecord` | Latest content recorded by the user |
| Movie recommendations | `data.recommendedMovies` | Personal movie recommendations, with popular movie fallback |
| Drama recommendations | `data.recommendedDramas` | Personal drama recommendations, with popular drama fallback |
| New contents | `data.newContents` | Recently added contents |

## 2. Endpoint

```http
GET /api/home?userId=1
```

### Query Parameters

| Name | Type | Required | Description |
| --- | --- | --- | --- |
| `userId` | number | Yes | Login user ID. Must be an integer greater than or equal to `1`. |

## 3. Success Response

```http
200 OK
```

```json
{
  "success": true,
  "data": {
    "user": {
      "userId": 1,
      "nickname": "OO"
    },
    "recentRecord": {
      "contentId": 1,
      "title": "Name of contents",
      "posterUrl": "https://example.com/poster.jpg",
      "releaseYear": 2026,
      "episodeNumber": 8,
      "contentType": "DRAMA",
      "description": "최근 기록 내용 일부...",
      "detailPath": "/api/contents/DRAMA/1/detail"
    },
    "recommendedMovies": [
      {
        "contentId": 2,
        "title": "추천 영화",
        "posterUrl": "https://example.com/recommend-movie.jpg",
        "contentType": "MOVIE",
        "releaseYear": 2024,
        "genre": "Action, Comedy",
        "genres": "Action, Comedy",
        "detailPath": "/api/contents/MOVIE/2/detail"
      }
    ],
    "recommendedDramas": [
      {
        "contentId": 4,
        "title": "추천 드라마",
        "posterUrl": "https://example.com/recommend-drama.jpg",
        "contentType": "DRAMA",
        "releaseYear": 2023,
        "genre": "Drama, Mystery",
        "genres": "Drama, Mystery",
        "detailPath": "/api/contents/DRAMA/4/detail"
      }
    ],
    "newContents": [
      {
        "contentId": 3,
        "title": "최근 추가 콘텐츠",
        "posterUrl": "https://example.com/new.jpg",
        "contentType": "MOVIE",
        "releaseYear": 2025,
        "genre": "Thriller",
        "genres": "Thriller",
        "detailPath": "/api/contents/MOVIE/3/detail"
      }
    ]
  }
}
```

## 4. Field Rules

### `user`

Uses the `user` table.

| Field | Source |
| --- | --- |
| `userId` | `user.user_id` |
| `nickname` | `user.nickname` |

If the user row is not found, `nickname` is returned as `null`.

### `recentRecord`

Uses the latest row among:

| Table | Description Source |
| --- | --- |
| `episode_record` | `review_text` |
| `scene_record` | `one_line_review`, fallback `scene_title` |
| `overall_review` | `review_text` |

Latest record is selected by `updated_at` or `created_at`.

If the user has no records:

```json
"recentRecord": null
```

The `description` value is trimmed to 80 characters.

### `recommendedMovies`

Primary source:

```text
recommendation + content where content_type = 'MOVIE'
```

Fallback source when there are no recommendation rows, or recommendation table/columns are unavailable:

```text
content + user_content_status popularity count where content_type = 'MOVIE'
```

### `recommendedDramas`

Primary source:

```text
recommendation + content where content_type = 'DRAMA'
```

Fallback source when there are no recommendation rows, or recommendation table/columns are unavailable:

```text
content + user_content_status popularity count where content_type = 'DRAMA'
```

### Detail Navigation

Every content card includes:

```text
detailPath
```

Recommendation and new-content cards also include `genre` and `genres`, both containing the same comma-separated genre names.

Use it to navigate to the detail API:

```http
GET /api/contents/{contentType}/{contentId}/detail
```

### `newContents`

Source:

```text
content
```

Sorted by:

```text
content.created_at DESC, content.content_id DESC
```

## 5. Error Responses

Invalid or missing `userId`:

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

Database error:

```http
500 Internal Server Error
```

```json
{
  "success": false,
  "code": "HOME_LOOKUP_ERROR",
  "message": "Database error message"
}
```
