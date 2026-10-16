# 홈 API Android 연동 계약

## 엔드포인트

`GET /api/home`은 기존 사용자별 인증을 사용합니다. 기존 최상위 응답 구조와 `recentRecord`, `recommendedMovies`, `recommendedDramas`, `newContents` 배열은 유지됩니다.

## 최근 기록

`recentRecord`는 기록 종류에 관계없이 가장 최근 수정된 유효 기록 1건입니다. 삭제된 기록과 삭제된 콘텐츠는 제외합니다. 시각이 같으면 숫자 record ID 내림차순, 그마저 같으면 `recordType` 오름차순으로 선택합니다. 기록이 없으면 `null`입니다.

예시:

```json
{
  "recordId": "9007199254740993",
  "recordType": "EPISODE",
  "createdAt": "2026-10-15T10:00:00.000Z",
  "updatedAt": "2026-10-16T12:00:00.000Z",
  "recentRecordAt": "2026-10-16T12:00:00.000Z",
  "contentId": 42,
  "title": "작품 제목",
  "posterUrl": null,
  "releaseYear": 2024,
  "episodeNumber": 3,
  "contentType": "DRAMA",
  "description": "최근 기록 내용",
  "detailPath": "/api/contents/DRAMA/42/detail"
}
```

새 필드 중 `recordId`는 종류별 ID 공간의 충돌을 피할 수 있도록 `recordType`과 함께 씁니다. ID는 큰 정수의 정밀도 손실을 막기 위해 문자열입니다. `createdAt`, `updatedAt`, `recentRecordAt`은 DB 드라이버의 JSON 날짜 직렬화 형식을 따릅니다. `recentRecordAt`은 선택/정렬에 쓰인 `COALESCE(updated_at, created_at)` 값입니다.

## 추천

`recommendedMovies`와 `recommendedDramas`는 기존 작품 배열입니다. 작품이 없으면 각각 빈 배열입니다. 새 `recommendationSources` 객체가 각 배열의 출처를 알려줍니다.

```json
{
  "recommendationSources": {
    "recommendedMovies": "STORED_RECOMMENDATION",
    "recommendedDramas": "POPULAR_FALLBACK"
  }
}
```

출처는 `STORED_RECOMMENDATION`, `POPULAR_FALLBACK`, `EMPTY` 중 하나입니다. 저장된 추천은 DB에 저장된 추천 행을 뜻하며, 요청 시 개인화 알고리즘을 실행했다는 뜻은 아닙니다. 영화와 드라마는 서로 독립적으로 저장 추천을 조회하고, 결과가 없으면 인기 목록으로 대체합니다.

작품 배열은 기존 필드(`contentId`, `title`, `posterUrl`, `contentType`, `releaseYear`, `genre`, `genres`, `detailPath`)를 유지합니다.

## Android DTO 변경 제안

- 최근 기록 DTO에 `recordId: String`, `recordType: String`, `createdAt`, `updatedAt`, `recentRecordAt`을 추가합니다. 구버전 서버 호환을 위해 신규 필드는 nullable로 역직렬화할 수 있습니다.
- 홈 응답 DTO에 `recommendationSources`와 각 출처 enum/string 필드를 추가합니다. 구버전 응답에서 필드가 없을 때는 출처 미상으로 처리할 수 있습니다.
- `recordType`은 `OVERALL`, `SCENE`, `EPISODE`입니다. 해당 기록 화면으로 이동할 때 `recordType`과 `recordId`를 함께 사용합니다.
- 전체 기록순 아카이빙의 `firstRecordAt ASC`와 홈의 최근 수정 기록 선정 기준은 별도입니다.

Swagger/OpenAPI 응답 스키마와 Android DTO 검토는 별도 후속 작업입니다. 이번 변경은 공유 Swagger/OpenAPI 파일을 수정하지 않았습니다.
