# Search and Filter API Spec

Base URL:

```text
http://localhost:3000
```

Swagger UI:

```text
GET /api-docs
```

## 1. Content Search

```http
GET /api/contents
```

### Query Parameters

| Name | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `query` | string | No | none | Title keyword search. `keyword` is also accepted. |
| `contentType` | string | No | none | `MOVIE` or `DRAMA`. |
| `releaseYear` | number | No | none | Release year between `1900` and `2155`. |
| `genre` | string | No | none | Genre filter. Uses existing genre columns or genre mapping tables when available. |
| `platform` | string | No | none | Platform filter, e.g. `Netflix`, `Disney+`, `Watcha`. |
| `sort` | string | No | `latest` | `latest`, `title`, `releaseYear`, `popularity`, `rating`. |
| `page` | number | No | `0` | Zero-based page number for infinite scroll. |
| `size` | number | No | `20` | Page size. Minimum `1`, maximum `50`. |

### Request Example

```http
GET /api/contents?query=crime&contentType=DRAMA&releaseYear=2024&genre=Drama&platform=Netflix&sort=popularity&page=0&size=20
```

### Success Response

```json
{
  "contents": [
    {
      "contentId": 1,
      "tmdbId": 496243,
      "title": "Name of contents",
      "contentType": "DRAMA",
      "releaseDate": "2024-01-01",
      "releaseYear": 2024,
      "overview": "Overview",
      "posterUrl": "https://example.com/poster.jpg",
      "popularity": 99.5,
      "voteAverage": 8.8
    }
  ],
  "page": 0,
  "size": 20,
  "totalElements": 100,
  "totalPages": 5,
  "hasNext": true,
  "sort": "popularity",
  "filters": {
    "query": "crime",
    "contentType": "DRAMA",
    "releaseYear": 2024,
    "genre": "Drama",
    "platform": "Netflix"
  },
  "source": "DB"
}
```

## 2. Title Autocomplete

```http
GET /api/contents/autocomplete
```

### Query Parameters

| Name | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `query` | string | Yes | none | Title keyword. `keyword` is also accepted. |
| `contentType` | string | No | none | `MOVIE` or `DRAMA`. |
| `size` | number | No | `10` | Suggestion count. Minimum `1`, maximum `20`. |

### Request Example

```http
GET /api/contents/autocomplete?query=para&contentType=MOVIE
```

### Success Response

```json
{
  "success": true,
  "query": "para",
  "suggestions": [
    {
      "contentId": 1,
      "title": "Parasite",
      "contentType": "MOVIE",
      "releaseYear": 2019,
      "posterUrl": "https://example.com/poster.jpg"
    }
  ]
}
```

## 3. Notes

- `sort=popularity` uses `content.popularity` when the column exists. If not, it falls back to latest order.
- `sort=rating` uses `content.vote_average` when the column exists. If not, it falls back to latest order.
- `genre` and `platform` filters use existing content columns first, then mapping tables when available.
- Infinite scroll should use `page`, `size`, and `hasNext`.
