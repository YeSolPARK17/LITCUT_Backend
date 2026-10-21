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
| Movie recommendations | `data.recommendedMovies` | Up to 10 movies: onboarding preference, then Korean popular (TMDB), then DB popular |
| Drama recommendations | `data.recommendedDramas` | Up to 10 dramas, same tiers |
| Recommendation sources | `data.recommendationSources`, `data.recommendationSections` | Which tiers filled each section (see 4) |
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

### `recommendedMovies` / `recommendedDramas` (updated 2026-10-21)

Each section is filled tier by tier up to 10 items. A later tier only tops up what earlier tiers left.

| Order | Tier (`origins` value) | Card `recommendationSource` | Source |
| --- | --- | --- | --- |
| 1 | `RECORD` | `RECORD` | Record-based. Placeholder until the per-row criteria are decided; yields nothing now |
| 2 | `INTERESTED_SIMILAR` | `INTERESTED_SIMILAR` | Onboarding interested (liked) titles of the section's type, up to 5: TMDB `/{movie,tv}/{id}/recommendations` per liked title, Korean originals first, liked titles taking turns. `reason`: "좋아하신 OO와 비슷해요" (OO = the liked title that brought it; 와/과 by the final consonant). Added 2026-10-21 |
| 3 | `ONBOARDING` | `ONBOARDING_PREFERENCE` | Onboarding COMPLETED users: preferred genres / OTT match in `content` (`preferredContentType` must allow the section) |
| 4 | `TMDB_KR_POPULAR` | `POPULAR_FALLBACK` | TMDB discover, `watch_region=KR`, `sort_by=popularity.desc`, Korean originals (`with_original_language=ko`) first, then any language. Dramas exclude TMDB genres Animation, Kids, News, Reality, Talk |
| 5 | `DB_POPULAR` | `POPULAR_FALLBACK` | `content.popularity` order; only used when TMDB failed or ran short |

- Every tier excludes contents the user already has a status row for (records, favorites, watch status) and onboarding interested contents. No content appears twice.
- Deploy prerequisite: the upsert relies on the `content` unique key `uk_content_tmdb_type (tmdb_id, content_type)`. Check it before deploying: `docs/DB_CONTENT_UNIQUE_KEY.md`.
- Per-liked-title recommendations do not depend on the user either: saved to `content` (same upsert) and cached 24 hours per title, failures 5 minutes. A failing liked title is skipped; if all fail, the tier yields nothing and the next tiers fill the row.
- The Korean popular list does not depend on the user. It is built once per content type, saved to `content` (upsert by `tmdb_id` + `content_type`) and cached for 24 hours; cards carry the internal `contentId`. A TMDB failure is cached for 5 minutes (DB popular is used meanwhile).
- Moods and watch status are not used for recommendations (unchanged).

`recommendationSources.{section}` is the source of the first card, or `EMPTY`.

`recommendationSections.{section}` (added 2026-10-21):

```json
{
  "source": "ONBOARDING_PREFERENCE",
  "sources": ["ONBOARDING_PREFERENCE", "POPULAR_FALLBACK"],
  "origins": ["ONBOARDING", "TMDB_KR_POPULAR"],
  "count": 10,
  "limit": 10
}
```

When nothing could be found (TMDB and DB both failed): `{ "source": "EMPTY", "sources": [], "origins": [], "count": 0, "limit": 10 }` with an empty list.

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

Unexpected internal error only. A failing recommendation tier, recent record, user or onboarding lookup does not fail the request: the part is logged and replaced by the next tier or its empty value (`null` / `[]`), and an onboarding lookup failure returns `onboardingStatus: "UNAVAILABLE"` (not `REQUIRED`).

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
