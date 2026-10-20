# 프론트 전달: 기록 삭제 API (2026-10-21)

백엔드 브랜치 `feature/qa-1018`. 상세 계약은 `RECORD_API_SPEC.md`(3.3, 4.4, 5.4, 6.4)와 Swagger(`/api-docs`)에 있다.
기존 단건 삭제 API 3개는 경로와 기존 응답 필드가 그대로이고 **필드만 추가**됐다. 작품 전체 삭제 API는 새로 생겼다.

## API

| 삭제 단위 | 메서드·경로 | Android `ApiService` |
| --- | --- | --- |
| 명장면 1개 | `DELETE /api/scene-records/{sceneRecordId}` | `deleteSceneRecord` (선언만 있고 호출 없음) |
| 총평 1개 | `DELETE /api/overall-reviews/{overallReviewId}` | `deleteOverallReview` (선언만 있고 호출 없음) |
| 회차 기록 1개 | `DELETE /api/episode-records/{episodeRecordId}` | `deleteEpisodeRecord` (선언만 있고 호출 없음) |
| 작품 기록 전체 | `DELETE /api/contents/{contentId}/records` | **새로 추가 필요** |

- 모두 Bearer 토큰이 필요하고, `userId`는 보내지 않는다.
- `contentId`는 내부 콘텐츠 ID다(TMDB ID가 아님).
- 삭제는 soft delete다. 시청 상태와 좋아요는 바뀌지 않는다.

## 응답

단건 삭제:

```json
{
  "success": true,
  "sceneRecordId": 14,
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

작품 전체 삭제:

```json
{
  "success": true,
  "contentId": 25,
  "deletedCounts": { "overallReviewCount": 1, "sceneRecordCount": 2, "episodeRecordCount": 3 },
  "archive": { "inArchive": false, "archiveStatus": null, "overallReviewCount": 0, "sceneRecordCount": 0, "episodeRecordCount": 0 }
}
```

`archive`는 삭제 직후 이 작품의 내 기록 상태이고, `GET /api/records/contents`의 `archiveStatus`와 같은 규칙으로 계산한다.

| 남은 기록 | `inArchive` | `archiveStatus` | 기록 탭 화면 |
| --- | --- | --- | --- |
| 총평 1개 이상 | true | `COMPLETED` | 기록 완료 탭에 남김 |
| 명장면·회차만 | true | `IN_PROGRESS` | 기록 중 탭으로 이동 |
| 없음 | false | null | 목록에서 제거 |

- 총평은 작품당 여러 개일 수 있다. 마지막 총평을 지울 때만 기록 완료에서 기록 중으로 바뀐다.
- 작품 전체 삭제가 성공하면 `inArchive`는 항상 false다.

## 오류

| 상태 | code | 의미 / 처리 |
| --- | --- | --- |
| 400 | `INVALID_REQUEST` | ID 형식 오류 |
| 401 | `AUTHENTICATION_REQUIRED` 등 | 토큰 없음·만료 → 기존 토큰 갱신 흐름 |
| 403 | `FORBIDDEN` | 보낸 `userId`가 토큰 사용자와 다름(보내지 않으면 안 생김) |
| 404 | `NOT_FOUND` | 없는 기록, 남의 기록, 이미 삭제된 기록. 구분하지 않는다. 화면에서 그 항목을 지우고 목록을 새로고침한다 |
| 500 | `DATABASE_ERROR` | 아무것도 삭제되지 않았다. 항목을 되돌리고 재시도 안내 |

## 화면별 삭제 단위 (Android `dev` `0c02e38` 기준, 코드 수정 없음)

| 화면 | 보이는 것 | 삭제 단위 |
| --- | --- | --- |
| 기록 탭 `archive/MainActivity` (기록 중 `ArchiveWatchingView` / 기록 완료 `ArchiveCompletedView`) | 작품 목록 | 작품 기록 전체 |
| `HighlightListActivity` | 명장면 목록 | 명장면 1개 |
| `EpisodeArchiveActivity` | 회차 기록 목록 | 회차 기록 1개 |
| `ReviewListActivity` | 총평 목록 | 총평 1개 |
| `EpisodeDetailActivity`, `ReviewDetailActivity` | 단건 상세("수정하기" 버튼) | 단건 |
| `DramaDetailActivity`, `ContentDetailActivity` | 최근 기록 카드 | 단건 |

**주의: 기록 중 목록에는 이미 스와이프가 있다.** `ArchiveWatchingView.kt:159` `attachSwipe`는 왼쪽으로 밀면 체크 버튼이 나오는 "기록 완료로" 기능이고(투어 문구 "Swipe 해서 기록완료로"), 누르면 총평 작성으로 이동한다. 같은 행에 삭제 스와이프를 붙이면 동작이 겹치므로, 삭제 버튼을 같은 스와이프 영역에 같이 두거나 길게 누르기 등 다른 동작을 쓸지 디자인과 정해야 한다.

## 이미지

- 지금 앱은 명장면 사진을 서버에 올리지 않는다. 기기 URI(`scenePhotoUri.toString()`, `HighlightRecordActivity.kt:209`)를 `imageUrl`에 저장한다.
- 서버는 `imageUrl`이 서버 S3 키(`scene-images/...`)일 때만 파일을 지운다. 기기 URI·외부 URL은 건드리지 않으므로, 지금 앱에서는 삭제해도 기기 사진이 지워지지 않는다.
- 파일 삭제가 실패해도 응답은 200이다.

## Android 구현 메모

- `ApiService`에 `@DELETE("contents/{contentId}/records")` 추가. 응답 DTO에 `archive`(`inArchive`, `archiveStatus`, 개수 3개)와 `deletedCounts`를 받는다. 기존 단건 응답 DTO에는 `contentId`, `archive`를 추가한다(Gson은 모르는 필드를 무시하므로 필요한 것만).
- 삭제 전 확인 창을 띄운다. 복구 기능은 없다.
- 낙관적 삭제를 한다면 500에서 항목을 되돌린다.
