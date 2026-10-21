# Content API Spec

Base URL: `http://localhost:3000`

## API Documentation

- Swagger UI: `GET /api-docs`
- OpenAPI JSON: `GET /api-docs.json`
- Generate OpenAPI file: `npm run docs:openapi`
- Generated file path: `openapi.json`

## CORS and Security

CORS is controlled by environment variables.

| Name | Default | Description |
| --- | --- | --- |
| `CORS_ORIGINS` | `*` | Comma-separated allowed origins. Example: `http://localhost:5173,http://localhost:3000`. |
| `CORS_CREDENTIALS` | `false` | Set to `true` only when cookies or credentialed requests are required. |

The server also sends these security headers:

| Header | Value |
| --- | --- |
| `X-Content-Type-Options` | `nosniff` |
| `X-Frame-Options` | `DENY` |
| `Referrer-Policy` | `no-referrer` |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=()` |
| `Cross-Origin-Opener-Policy` | `same-origin` |

## Frontend Flow

1. Search/list page calls `GET /api/contents`.
2. User clicks a content item.
3. Detail page calls `GET /api/contents/{contentType}/{contentId}`.
4. Detail page calls `GET /api/videos?contentId={contentId}&contentType={contentType}` for embedded YouTube videos.

Content search and detail data use TMDB. YouTube Data API is not used at all (the YouTube search fallback was removed on 2026-10-20).

The current contract for the detail page and videos is `CONTENT_DETAIL_API_SPEC.md` and Swagger (`/api-docs`). If this file disagrees, those win.

## 1. Content List

### `GET /api/contents`

Returns a paginated list of movies and dramas from TMDB.

### Query Parameters

| Name | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `query` | string | No | none | Search keyword. If omitted, returns trending or popular content. |
| `contentType` | string | No | none | `MOVIE` or `DRAMA`. |
| `page` | number | No | `0` | Zero-based page number used by the frontend. |
| `size` | number | No | `20` | Number of items requested by the frontend. |
| `sort` | string | No | `latest` | Sort order. Use `latest` for newest release year first or `title` for title ascending. |

### Request Examples

```http
GET /api/contents?query=parasite&contentType=MOVIE&page=0&size=20
```

```http
GET /api/contents?query=squid%20game&contentType=DRAMA&page=0&size=20&sort=latest
```

```http
GET /api/contents?query=squid%20game&contentType=DRAMA&page=0&size=20&sort=title
```

```http
GET /api/contents?page=0&size=20
```

### Success Response

Status: `200 OK`

```json
{
  "contents": [
    {
      "contentId": 496243,
      "title": "Parasite",
      "contentType": "MOVIE",
      "releaseYear": 2019,
      "genre": "Comedy, Thriller",
      "genres": "Comedy, Thriller",
      "posterUrl": "https://image.tmdb.org/t/p/w500/jjHccoFjbqlfr4VGLVLT7yek0Xn.jpg",
      "overview": "A poor family schemes to become employed by a wealthy family...",
      "popularity": 34.3699,
      "voteAverage": 8.494
    }
  ],
  "page": 0,
  "size": 20,
  "sort": "latest",
  "totalElements": 86,
  "totalPages": 5
}
```

### Content Item Fields

| Field | Type | Nullable | Description |
| --- | --- | --- | --- |
| `contentId` | number | No | TMDB content ID. Use this for detail and video requests. |
| `title` | string | No | Movie or drama title. |
| `contentType` | string | No | `MOVIE` or `DRAMA`. |
| `releaseYear` | number | Yes | Release year or first air year. |
| `genre` | string | Yes | Comma-separated genre names. Same value as `genres` for frontend compatibility. |
| `genres` | string | Yes | Comma-separated genre names. |
| `posterUrl` | string | Yes | Poster image URL. |
| `overview` | string | No | Content summary. May be an empty string. |
| `popularity` | number | Yes | TMDB popularity score. |
| `voteAverage` | number | Yes | TMDB vote average. |

### Error Responses

Status: `400 Bad Request`

```json
{
  "success": false,
  "code": "INVALID_REQUEST",
  "message": "contentType must be MOVIE or DRAMA."
}
```

Status: `502 Bad Gateway`

```json
{
  "success": false,
  "code": "UPSTREAM_API_ERROR",
  "message": "TMDB request failed: ..."
}
```

## 2. Content Detail

### `GET /api/contents/{contentType}/{contentId}`

Returns basic TMDB detail data. **`contentId` in the path and in the response is a TMDB ID**, not the internal content ID (this route calls TMDB directly and does not read the DB). Do not pass an internal ID from the list API here, and do not use the response `content.contentId` with record APIs.
For the app's detail screen use `GET /api/contents/{contentType}/{contentId}/detail` (internal ID) or `GET /api/contents/tmdb/{contentType}/{tmdbId}/detail` (TMDB ID).

### Path Parameters

| Name | Type | Required | Description |
| --- | --- | --- | --- |
| `contentType` | string | Yes | `MOVIE` or `DRAMA`. |
| `contentId` | number | Yes | TMDB ID (not the list API's internal `contentId`). |

### Request Example

```http
GET /api/contents/MOVIE/496243
```

### Success Response

Status: `200 OK`

```json
{
  "content": {
    "contentId": 496243,
    "title": "Parasite",
    "contentType": "MOVIE",
    "releaseYear": 2019,
    "posterUrl": "https://image.tmdb.org/t/p/w500/jjHccoFjbqlfr4VGLVLT7yek0Xn.jpg",
    "overview": "A poor family schemes to become employed by a wealthy family...",
    "popularity": 34.3699,
    "voteAverage": 8.494,
    "genres": [
      {
        "id": 35,
        "name": "Comedy"
      }
    ],
    "homepage": null,
    "runtime": 131,
    "episodeRunTime": [],
    "status": "Released",
    "tagline": "Act like you own the place"
  },
  "source": "TMDB"
}
```

## 3. Content Page Detail

### `GET /api/contents/{contentType}/{contentId}/detail`

Returns all data needed by the frontend content detail page in one response.

### Path Parameters

| Name | Type | Required | Description |
| --- | --- | --- | --- |
| `contentType` | string | Yes | `MOVIE` or `DRAMA`. |
| `contentId` | number | Yes | TMDB content ID from the content list API. |

### Query Parameters

| Name | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `userId` | number | No | none | If provided, returns the user's saved record as `myRecord`. |

### Request Examples

```http
GET /api/contents/MOVIE/496243/detail
```

```http
GET /api/contents/MOVIE/496243/detail?userId=7
```

### Success Response

Status: `200 OK`

```json
{
  "content": {
    "contentId": 496243,
    "title": "Parasite",
    "contentType": "MOVIE",
    "watchGrade": "15",
    "releaseDate": "2019-05-30",
    "releaseYear": 2019,
    "posterUrl": "https://image.tmdb.org/t/p/w500/...",
    "backdropUrl": "https://image.tmdb.org/t/p/w500/...",
    "overview": "A poor family schemes to become employed by a wealthy family...",
    "popularity": 34.3699,
    "voteAverage": 8.494,
    "voteCount": 19000,
    "originalTitle": "Parasite",
    "originalLanguage": "ko",
    "productionCountries": [
      {
        "iso_3166_1": "KR",
        "name": "South Korea"
      }
    ],
    "numberOfSeasons": null,
    "numberOfEpisodes": null,
    "seasons": [],
    "totalEpisodes": null,
    "genres": [],
    "runtime": 132,
    "episodeRunTime": [],
    "status": "Released",
    "tagline": null
  },
  "watchProviders": [
    {
      "providerId": 8,
      "providerName": "Netflix",
      "logoUrl": "https://image.tmdb.org/t/p/w500/...",
      "type": "flatrate"
    }
  ],
  "casts": [
    {
      "actorName": "Song Kang-ho",
      "characterName": "Kim Ki-taek",
      "profileUrl": "https://image.tmdb.org/t/p/w185/..."
    }
  ],
  "videos": [
    {
      "key": "abc123",
      "name": "Official Trailer",
      "type": "Trailer",
      "official": true,
      "language": "en",
      "publishedAt": "2022-11-30T05:33:03.000Z",
      "webUrl": "https://www.youtube.com/watch?v=abc123",
      "appUrlIos": "youtube://www.youtube.com/watch?v=abc123",
      "appUrlAndroid": "vnd.youtube:abc123",
      "thumbnailUrl": "https://img.youtube.com/vi/abc123/hqdefault.jpg",
      "videoId": "abc123",
      "title": "Official Trailer",
      "url": "https://www.youtube.com/watch?v=abc123",
      "embedUrl": "https://www.youtube.com/embed/abc123",
      "channelTitle": null,
      "source": "TMDB"
    }
  ],
  "similarContents": [
    {
      "contentId": 496450,
      "title": "Similar Movie",
      "contentType": "MOVIE",
      "releaseDate": "2020-01-01",
      "releaseYear": 2020,
      "posterUrl": "https://image.tmdb.org/t/p/w500/...",
      "backdropUrl": "https://image.tmdb.org/t/p/w500/...",
      "overview": "Similar content overview",
      "popularity": 12.3,
      "voteAverage": 7.5
    }
  ],
  "myRecord": {
    "overallReview": {
      "overallReviewId": 12,
      "reviewText": "Great movie",
      "updatedAt": "2026-05-11T12:00:00.000Z"
    },
    "bestScene": {
      "sceneRecordId": 14,
      "episodeNumber": 1,
      "sceneTitle": "Ending scene",
      "sceneTime": 3600,
      "imageUrl": "https://example.com/scene.jpg",
      "oneLineReview": "Best scene",
      "updatedAt": "2026-05-11T12:05:00.000Z"
    },
    "latestEpisodeReview": {
      "episodeRecordId": 15,
      "episodeNumber": 1,
      "reviewText": "Ending",
      "updatedAt": "2026-05-11T12:10:00.000Z"
    }
  },
  "source": "TMDB"
}
```

`myRecord.overallReview` comes from `overall_review.review_text`.
`myRecord.bestScene` comes from the latest `scene_record`.
`myRecord.latestEpisodeReview` comes from the latest non-empty `episode_record.review_text`.
If no `userId` is provided or the user has no saved record, `myRecord` is `null`.

## 4. Detail Videos

### `GET /api/videos`

Returns official YouTube videos from TMDB only (Trailer/Teaser/Clip/Featurette, ko or en). When there are none the response is `videos: []` with `source: "NONE"`; nothing else is substituted.
`contentId` is the internal content ID; the legacy form is `tmdbId` + `contentType`. See Swagger for all parameters.

### Query Parameters

| Name | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `contentId` | number | Yes | none | `contentId` from the content list API. |
| `contentType` | string | Yes | none | `MOVIE` or `DRAMA`. |
| `maxResults` | number | No | `3` | Number of videos. Minimum `1`, maximum `10`. |

### Request Example

```http
GET /api/videos?contentId=496243&contentType=MOVIE&maxResults=1
```

### Success Response

Status: `200 OK`

```json
{
  "videos": [
    {
      "key": "jD5dwCIOvtM",
      "name": "Parasite Official Trailer",
      "type": "Trailer",
      "official": true,
      "language": "en",
      "publishedAt": "2022-11-30T05:33:03.000Z",
      "webUrl": "https://www.youtube.com/watch?v=jD5dwCIOvtM",
      "appUrlIos": "youtube://www.youtube.com/watch?v=jD5dwCIOvtM",
      "appUrlAndroid": "vnd.youtube:jD5dwCIOvtM",
      "thumbnailUrl": "https://img.youtube.com/vi/jD5dwCIOvtM/hqdefault.jpg",
      "videoId": "jD5dwCIOvtM",
      "title": "Parasite Official Trailer",
      "url": "https://www.youtube.com/watch?v=jD5dwCIOvtM",
      "embedUrl": "https://www.youtube.com/embed/jD5dwCIOvtM",
      "channelTitle": null,
      "source": "TMDB"
    }
  ],
  "source": "TMDB"
}
```

### Embed Example

```html
<iframe
  src="https://www.youtube.com/embed/jD5dwCIOvtM"
  title="Content trailer"
  allowfullscreen
></iframe>
```

## Frontend Notes

- Search autocomplete/list should call only `GET /api/contents`.
- Do not call `GET /api/videos` while the user is typing.
- Call `GET /api/videos` only after the user opens the detail page.
- `source` is `TMDB` (videos found) or `NONE` (no official videos). Hide the video area when `videos` is empty.
- Open a video with `appUrlAndroid` (iOS: `appUrlIos`) first, then `webUrl` if the app cannot be opened.
- Use `contentId` and `contentType` from list response as the stable keys for detail and video requests.
