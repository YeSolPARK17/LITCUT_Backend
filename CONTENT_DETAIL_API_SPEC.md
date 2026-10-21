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

`contentId` is resolved as the internal content ID first, then as a TMDB ID (legacy). Because a TMDB ID can equal another title's internal ID, **use this route only with internal IDs**. When you only have a TMDB ID (e.g. `similarContents`), use the TMDB-ID route below.

### `GET /api/contents/tmdb/{contentType}/{tmdbId}/detail` (added 2026-10-21)

Same response as the route above, but the path ID is **always a TMDB ID**; it is never looked up as an internal `content_id`.
The title is saved to the DB if needed, and `content.contentId` in the response is the internal ID (use it for record, favorite and view-history APIs). Movie and drama with the same TMDB number are different titles.
Errors: `400 INVALID_FILTER` (contentType), `400 INVALID_REQUEST` (tmdbId not a positive integer), `500 CONTENT_DETAIL_LOOKUP_ERROR`, `502 UPSTREAM_API_ERROR`.

This API combines:

- TMDB content detail
- TMDB watch grade
- TMDB KR watch providers
- TMDB cast list
- TMDB official YouTube videos
- User saved records from DB

TMDB data comes from one request (`append_to_response=credits,videos,recommendations,release_dates|content_ratings,watch/providers`).
An extra `en-US` request is made only when the Korean overview is empty.
If an optional part (ratings, videos, OTT, cast, similar, English overview) is missing or malformed, the API still returns 200 with that field as `null`/`[]` and logs a warning.
Complete results are cached for 12 hours; results with a failed optional part are cached for 5 minutes.
The TMDB request has a 10-second deadline (including retries and body reads); a timeout returns 502 `UPSTREAM_API_ERROR`.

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
    "ageRating": { "code": "15", "source": "KR", "raw": "15" },
    "releaseDate": "2019-05-30",
    "releaseYear": 2019,
    "posterUrl": "https://image.tmdb.org/t/p/w500/...",
    "backdropUrl": "https://image.tmdb.org/t/p/w500/...",
    "overview": "A poor family schemes to become employed by a wealthy family...",
    "overviewLanguage": "ko",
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
      "name": "공식 예고편",
      "type": "Trailer",
      "official": true,
      "language": "ko",
      "publishedAt": "2022-11-30T05:33:03.000Z",
      "webUrl": "https://www.youtube.com/watch?v=abc123",
      "appUrlIos": "youtube://www.youtube.com/watch?v=abc123",
      "appUrlAndroid": "vnd.youtube:abc123",
      "thumbnailUrl": "https://img.youtube.com/vi/abc123/hqdefault.jpg",
      "videoId": "abc123",
      "title": "공식 예고편",
      "url": "https://www.youtube.com/watch?v=abc123",
      "embedUrl": "https://www.youtube.com/embed/abc123",
      "channelTitle": null,
      "source": "TMDB"
    }
  ],
  "videosSource": "TMDB",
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
| `watchGrade` | string | Yes | Raw watch grade, same as `ageRating.raw`. KR first, then US. |
| `ageRating` | object | Yes | `{ code, source, raw }`. `code`: `ALL`/`12`/`15`/`19`/`UNKNOWN`, `source`: `KR`/`US`. `null` when neither KR nor US has a rating. Mapping: `services/ageRating.js`. |
| `releaseDate` | string | Yes | Movie release date or TV first air date. |
| `releaseYear` | number | Yes | Year parsed from `releaseDate`. |
| `posterUrl` | string | Yes | TMDB poster image URL. |
| `backdropUrl` | string | Yes | TMDB backdrop image URL. |
| `overview` | string | Yes | Content overview. Korean first; English when Korean is empty; `null` when both are empty. |
| `overviewLanguage` | string | Yes | `ko`, `en`, or `null` (no overview). |
| `popularity` | number | Yes | TMDB popularity score. |
| `voteAverage` | number | Yes | TMDB vote average. |
| `voteCount` | number | Yes | TMDB vote count. |
| `originalTitle` | string | Yes | Original movie or drama title. |
| `originalLanguage` | string | Yes | TMDB original language code. |
| `productionCountries` | array | No | TMDB production country list. |
| `numberOfSeasons` | number | Yes | TV season count. Usually `null` for movie. |
| `numberOfEpisodes` | number | Yes | TV episode count. Usually `null` for movie. |
| `seasons` | array | No | TV season summaries in season order, Specials (season 0) excluded. Empty for movie. |
| `totalEpisodes` | number | Yes | Running episode count = sum of `seasons[].episodeCount` (or `numberOfEpisodes` when there are no seasons). Episode records use 1..`totalEpisodes`. `null` for movie or unknown. |
| `genres` | array | No | TMDB genre list. |
| `homepage` | string | Yes | Official homepage URL. |
| `runtime` | number | Yes | Movie runtime in minutes. Usually `null` for drama. |
| `episodeRunTime` | number[] | No | TV episode runtime values. Usually empty for movie. |
| `status` | string | Yes | TMDB release/status value. |
| `tagline` | string | Yes | TMDB tagline. `null` when empty. |

### `content.seasons`

TV season summaries from TMDB, sorted by season number. Season 0 (Specials) is excluded. Movies return an empty array.

| Field | Type | Nullable | Description |
| --- | --- | --- | --- |
| `seasonId` | number | No | TMDB season ID. |
| `seasonNumber` | number | No | Season number. |
| `name` | string | Yes | Season name (e.g. `시즌 1`). |
| `overview` | string | Yes | Season overview. `null` when empty. |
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

Official YouTube videos from TMDB only (`ko` and `en`, one request with `include_video_language=ko,en`).
Nothing else is substituted when there are none (copyright). The YouTube search fallback was removed on 2026-10-20.

Filter: `site == "YouTube"`, `official == true`, `type` in `Trailer`/`Teaser`/`Clip`/`Featurette`, language `ko` or `en`.

Sorting:

1. Korean videos first
2. Trailer > Teaser > others
3. `publishedAt` newest first

Duplicates are removed by `key`. At most 8 videos.

| Field | Type | Nullable | Description |
| --- | --- | --- | --- |
| `key` | string | No | YouTube video ID. |
| `name` | string | No | Video title. |
| `type` | string | No | `Trailer`, `Teaser`, `Clip`, or `Featurette`. |
| `official` | boolean | No | Always `true`. |
| `language` | string | No | `ko` or `en`. |
| `publishedAt` | string | Yes | Video publish timestamp. |
| `webUrl` | string | No | `https://www.youtube.com/watch?v={key}` (App Link / Universal Link). |
| `appUrlIos` | string | No | `youtube://www.youtube.com/watch?v={key}` |
| `appUrlAndroid` | string | No | `vnd.youtube:{key}` |
| `thumbnailUrl` | string | No | `https://img.youtube.com/vi/{key}/hqdefault.jpg` |
| `videoId` | string | No | Legacy. Same as `key`. |
| `title` | string | No | Legacy. Same as `name`. |
| `url` | string | No | Legacy. Same as `webUrl`. |
| `embedUrl` | string | No | YouTube iframe embed URL. |
| `channelTitle` | null | Yes | Legacy. Always `null`. |
| `source` | string | No | Always `TMDB`. |

`videosSource` is `TMDB` when `videos` is not empty, otherwise `NONE`.

If there are no official videos:

```json
"videos": [],
"videosSource": "NONE"
```

### `similarContents`

Similar movie or drama list from TMDB `/recommendations` (since 2026-10-21; `/similar` before), Korean originals first, TMDB order inside each group. **`contentId` here is a TMDB ID, not an app DB content ID. Do not use it for navigation** or with the internal-ID detail route: a TMDB ID can match another title's internal ID and open the wrong title.
To open an item, call its `detailPath` (`GET /api/contents/tmdb/{contentType}/{tmdbId}/detail`). The response's `content.contentId` is the internal ID.

| Field | Type | Nullable | Description |
| --- | --- | --- | --- |
| `contentId` | number | No | TMDB content ID (legacy field, same as `tmdbId`). Do not use for navigation. |
| `tmdbId` | number | No | TMDB content ID. Added 2026-10-21. |
| `detailPath` | string | No | `/api/contents/tmdb/{contentType}/{tmdbId}/detail`. Use this to open the item. Added 2026-10-21. |
| `title` | string | No | Similar content title. |
| `contentType` | string | No | `MOVIE` or `DRAMA`. |
| `releaseDate` | string | Yes | Release date or first air date. |
| `releaseYear` | number | Yes | Release year. |
| `posterUrl` | string | Yes | Poster image URL. |
| `backdropUrl` | string | Yes | Backdrop image URL. |
| `overview` | string | Yes | Overview. `null` when empty. |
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
- Open a video by trying `appUrlAndroid` (iOS: `appUrlIos`) first and opening `webUrl` if that fails. iOS needs `youtube` in `LSApplicationQueriesSchemes`.
- Use `embedUrl` for YouTube iframe rendering.
- Render `watchProviders`, `casts`, and `videos` as empty states when arrays are empty.
- Render an empty overview state when `overview` is `null`; show an "English" label when `overviewLanguage` is `en`.
- Build drama episode choices from `totalEpisodes` (running number) and `seasons`.
- Render actor fallback UI when `profileUrl` is `null`.
- Render `myRecord` only when it is not `null`.
- Branch error handling by `code`, not by exact `message`.
- Store or log the `X-Request-Id` response header for backend debugging.


### Additive KR subscription OTT fields

The detail response adds `ottProviders` and `ottProvidersStatus` (`AVAILABLE`, `EMPTY`, `ERROR`). Each item has `linkUrl` (title search URL → OTT home → TMDB/JustWatch page) and `watchUrl` with the same value. Existing fields and access policies are preserved. See [OTT contract](docs/OTT_DETAIL_API.md).
