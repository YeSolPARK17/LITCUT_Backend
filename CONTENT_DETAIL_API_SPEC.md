# Content Detail Page API Spec

Base URL:

```text
http://localhost:3000
```

Tunnel URL example:

```text
https://{current-tunnel}.trycloudflare.com
```

Use the current Cloudflare tunnel URL when testing from another network.

## 1. Content Detail Page

### `GET /api/contents/{contentType}/{contentId}/detail`

Returns all data needed by the frontend content detail page in one response.

This API combines:

- TMDB content detail
- TMDB watch grade
- TMDB KR watch providers
- TMDB cast list
- TMDB YouTube videos
- User saved records from DB

## 2. Request

### Path Parameters

| Name | Type | Required | Description |
| --- | --- | --- | --- |
| `contentType` | string | Yes | `MOVIE` or `DRAMA`. |
| `contentId` | number | Yes | Internal `content.content_id` or TMDB ID. |

### Query Parameters

| Name | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `userId` | number | No | none | If provided, returns the user's saved review and best scene record. |

### Request Examples

Without user record:

```http
GET /api/contents/MOVIE/496243/detail
```

With user record:

```http
GET /api/contents/MOVIE/496243/detail?userId=7
```

Using internal DB content id:

```http
GET /api/contents/DRAMA/4/detail?userId=7
```

## 3. Success Response

Status:

```http
200 OK
```

Response body:

```json
{
  "content": {
    "contentId": 1,
    "tmdbId": 496243,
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
    "genres": [
      {
        "id": 35,
        "name": "Comedy"
      }
    ],
    "homepage": null,
    "runtime": 132,
    "episodeRunTime": [],
    "status": "Released",
    "tagline": ""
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
      "videoId": "abc123",
      "title": "Official Trailer",
      "site": "YouTube",
      "type": "Trailer",
      "official": true,
      "publishedAt": "2022-11-30T05:33:03.000Z",
      "thumbnailUrl": "https://i.ytimg.com/vi/abc123/hqdefault.jpg",
      "url": "https://www.youtube.com/watch?v=abc123",
      "embedUrl": "https://www.youtube.com/embed/abc123"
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

## 4. Response Fields

### `content`

| Field | Type | Nullable | Description |
| --- | --- | --- | --- |
| `contentId` | number | No | App DB content ID. Use this ID for record APIs. |
| `tmdbId` | number | No | TMDB content ID used for TMDB detail data. |
| `title` | string | No | Movie or drama title. |
| `contentType` | string | No | `MOVIE` or `DRAMA`. |
| `watchGrade` | string | Yes | Watch grade. KR rating is preferred, US rating is used as fallback. |
| `releaseDate` | string | Yes | Movie release date or TV first air date. |
| `releaseYear` | number | Yes | Year parsed from `releaseDate`. |
| `posterUrl` | string | Yes | TMDB poster image URL. |
| `backdropUrl` | string | Yes | TMDB backdrop image URL. |
| `overview` | string | No | Content overview. Can be an empty string. |
| `popularity` | number | Yes | TMDB popularity score. |
| `voteAverage` | number | Yes | TMDB vote average. |
| `voteCount` | number | Yes | TMDB vote count. |
| `originalTitle` | string | Yes | Original movie or drama title. |
| `originalLanguage` | string | Yes | TMDB original language code. |
| `productionCountries` | array | No | TMDB production country list. |
| `numberOfSeasons` | number | Yes | TV season count. Usually `null` for movie. |
| `numberOfEpisodes` | number | Yes | TV episode count. Usually `null` for movie. |
| `seasons` | array | No | TV season summaries. Usually empty for movie. |
| `genres` | array | No | TMDB genre list. |
| `homepage` | string | Yes | Official homepage URL. |
| `runtime` | number | Yes | Movie runtime in minutes. Usually `null` for drama. |
| `episodeRunTime` | number[] | No | TV episode runtime values. Usually empty for movie. |
| `status` | string | Yes | TMDB release/status value. |
| `tagline` | string | No | TMDB tagline. Can be an empty string. |

### `content.seasons`

TV season summaries from TMDB. Movies return an empty array.

| Field | Type | Nullable | Description |
| --- | --- | --- | --- |
| `seasonId` | number | No | TMDB season ID. |
| `seasonNumber` | number | No | Season number. |
| `name` | string | No | Season name. |
| `overview` | string | No | Season overview. Can be an empty string. |
| `airDate` | string | Yes | Season air date. |
| `episodeCount` | number | No | Number of episodes in the season. |
| `posterUrl` | string | Yes | Season poster image URL. |

### `watchProviders`

KR watch providers from TMDB.

| Field | Type | Nullable | Description |
| --- | --- | --- | --- |
| `providerId` | number | No | TMDB provider ID. |
| `providerName` | string | No | Provider name. |
| `logoUrl` | string | Yes | Provider logo URL. |
| `type` | string | No | `flatrate`, `rent`, or `buy`. |

If there is no KR provider data:

```json
"watchProviders": []
```

### `casts`

Top cast list. The backend limits the number of cast items.

| Field | Type | Nullable | Description |
| --- | --- | --- | --- |
| `actorName` | string | No | Actor name. |
| `characterName` | string | No | Character or role name. Can be an empty string. |
| `profileUrl` | string | Yes | Actor profile image URL. |

If an actor has no profile image:

```json
"profileUrl": null
```

### `videos`

YouTube videos from TMDB.

Backend sorting priority:

1. Official videos first
2. Trailer
3. Teaser
4. Behind the Scenes
5. Featurette
6. Clip

| Field | Type | Nullable | Description |
| --- | --- | --- | --- |
| `videoId` | string | No | YouTube video ID. |
| `title` | string | No | Video title. |
| `site` | string | No | Usually `YouTube`. |
| `type` | string | No | `Trailer`, `Teaser`, `Behind the Scenes`, `Featurette`, `Clip`, etc. |
| `official` | boolean | No | Whether TMDB marks the video as official. |
| `publishedAt` | string | Yes | Video publish timestamp. |
| `thumbnailUrl` | string | Yes | YouTube thumbnail URL. |
| `url` | string | Yes | YouTube watch URL. |
| `embedUrl` | string | Yes | YouTube iframe embed URL. |

If there are no videos:

```json
"videos": []
```

### `similarContents`

Similar movie or drama list from TMDB. These IDs are TMDB IDs, not app DB content IDs. If the user opens one of these items, call the detail API with that ID and the same `contentType`; the backend will save/map it to a DB content ID.

| Field | Type | Nullable | Description |
| --- | --- | --- | --- |
| `contentId` | number | No | TMDB content ID. |
| `title` | string | No | Similar content title. |
| `contentType` | string | No | `MOVIE` or `DRAMA`. |
| `releaseDate` | string | Yes | Release date or first air date. |
| `releaseYear` | number | Yes | Release year. |
| `posterUrl` | string | Yes | Poster image URL. |
| `backdropUrl` | string | Yes | Backdrop image URL. |
| `overview` | string | No | Overview. Can be an empty string. |
| `popularity` | number | Yes | TMDB popularity score. |
| `voteAverage` | number | Yes | TMDB vote average. |

### `myRecord`

User saved records.

The frontend gets this field only when `userId` is provided and saved records exist.

| Field | Source Table | Source Column | Description |
| --- | --- | --- | --- |
| `overallReview` | `overall_review` | `review_text` | User's overall review. |
| `bestScene` | `scene_record` | `scene_title`, `scene_time`, `one_line_review` | Latest saved scene record. |
| `latestEpisodeReview` | `episode_record` | `review_text` | Latest non-empty episode review. |

When records exist:

```json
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
}
```

When there is no `userId` or no saved records:

```json
"myRecord": null
```

## 5. Error Responses

All error responses use the common error body.

```json
{
  "success": false,
  "code": "ERROR_CODE",
  "message": "Human-readable error message."
}
```

### Invalid `contentType`

Status:

```http
400 Bad Request
```

Response:

```json
{
  "success": false,
  "code": "INVALID_FILTER",
  "message": "contentType must be MOVIE or DRAMA."
}
```

### Invalid `contentId`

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

### Invalid `userId`

Status:

```http
400 Bad Request
```

Response:

```json
{
  "success": false,
  "code": "INVALID_REQUEST",
  "message": "userId must be an integer greater than or equal to 1."
}
```

### TMDB Failure

Status:

```http
502 Bad Gateway
```

Response:

```json
{
  "success": false,
  "code": "UPSTREAM_API_ERROR",
  "message": "TMDB request failed: ..."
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
  "code": "CONTENT_DETAIL_LOOKUP_ERROR",
  "message": "Database error message."
}
```

## 6. Frontend Notes

- Use one API call for the detail page: `GET /api/contents/{contentType}/{contentId}/detail`.
- Use `embedUrl` for YouTube iframe rendering.
- Render `watchProviders`, `casts`, and `videos` as empty states when arrays are empty.
- Render actor fallback UI when `profileUrl` is `null`.
- Render `myRecord` only when it is not `null`.
- Branch error handling by `code`, not by exact `message`.
- Store or log the `X-Request-Id` response header for backend debugging.


### Additive KR subscription OTT fields

The detail response adds `ottProviders` and `ottProvidersStatus` (`AVAILABLE`, `EMPTY`, `ERROR`). Existing HEAD fields and identity/record behavior remain unchanged. See [OTT contract](docs/OTT_DETAIL_API.md).
