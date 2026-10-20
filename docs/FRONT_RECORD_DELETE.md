# 프론트 전달: 기록 삭제 (2026-10-21)

백엔드 브랜치 `feature/qa-1018`. 상세 계약은 `RECORD_API_SPEC.md`(4.4, 5.4, 6.4)와 Swagger(`/api-docs`)에 있다.

## UX

- **기록보기 → 각 기록 상세 화면**(총평 / 회차 기록 / 명장면)에 삭제 아이콘을 두고, **단건 삭제 API**로 지운다.
- 더보기 목록 화면(총평·회차·명장면 목록)에는 삭제가 없다.
- 스와이프 삭제는 하지 않는다. 기록 탭의 기존 "기록 완료로" 스와이프는 그대로 둔다.

## 화면별 API

| 화면 (Android) | API | 기록 id 출처 |
| --- | --- | --- |
| 총평 상세 `ReviewDetailActivity` | `DELETE /api/overall-reviews/{overallReviewId}` | intent `editRecordId` (`ReviewDetailActivity.kt:53`) |
| 회차 기록 상세 `EpisodeDetailActivity` | `DELETE /api/episode-records/{episodeRecordId}` | intent `editRecordId` (`EpisodeDetailActivity.kt:55`) |
| 명장면 상세 → 지금은 편집 화면 `HighlightRecordActivity`(편집 모드) | `DELETE /api/scene-records/{sceneRecordId}` | intent `editRecordId` (`HighlightRecordActivity.kt:117`, `editMode=true`일 때만) |

- `ApiService`에 세 API가 이미 선언돼 있다(`deleteOverallReview`, `deleteEpisodeRecord`, `deleteSceneRecord`). 지금은 호출하는 곳이 없다.
- 모두 Bearer 토큰이 필요하고 `userId`는 보내지 않는다.
- `editRecordId`가 0이면(값이 넘어오지 않은 경우) 삭제 아이콘을 숨긴다.

### 기록 id 확인 결과 (Android `dev` `0c02e38`, 읽기만 함)

- **총평 상세:** 진입점 3곳이 모두 서버 `overallReviewId`를 넘긴다(`ReviewListActivity.kt:138`, `DramaDetailActivity.kt:488`, `ContentDetailActivity.kt:297`).
- **회차 기록 상세:** 진입점 2곳이 모두 서버 `episodeRecordId`를 넘긴다(`EpisodeArchiveActivity.kt:135`, `DramaDetailActivity.kt:467`).
- **명장면:** 읽기 전용 상세 화면이 없다.
  - 명장면 목록(`HighlightListActivity.kt:123`)에서 항목을 누르면 편집 화면 `HighlightRecordActivity`가 `editMode=true`, `editRecordId`(서버 `sceneRecordId`)와 함께 열린다.
  - 작품 상세의 명장면 카드(`DramaDetailActivity`·`ContentDetailActivity`의 `buildHighlightCard`)는 누를 수 없고, 같은 영역의 `+` 카드는 새 명장면 작성 화면이다.
  - 그래서 "명장면 상세의 삭제 아이콘"은 편집 화면의 편집 모드에 두거나, 상세 화면을 새로 만들어야 한다. 디자인 결정이 필요하다.
- `RecordRepository`는 세 종류 모두 서버 id를 그대로 `id`로 쓴다(`RecordRepository.kt:127`, `:188`, `:247`). 상세 화면은 단건 조회 API가 아니라 목록을 다시 불러와 `id`로 찾는다(`ReviewDetailActivity.kt:75`, `EpisodeDetailActivity.kt:77`).

## 삭제 흐름

1. 삭제 아이콘을 누르면 **확인 다이얼로그를 띄운다**(권장). 복구 기능이 없다는 안내를 함께 넣는다. 예: "이 기록을 삭제할까요? 삭제한 기록은 되돌릴 수 없어요."
2. 단건 삭제 API를 호출한다.
3. 성공(200) 후 화면 이동:
   - `archive.inArchive == false`: 이 작품에 남은 기록이 없다 → **기록 탭 목록**으로 이동한다(목록에서 작품이 빠짐).
   - `archive.inArchive == true`: **기록보기 화면**으로 돌아가 새로고침한다.
4. 404 `NOT_FOUND`: 이미 삭제된 것으로 보고 목록을 새로고침한다. 남의 기록이나 없는 기록도 같은 404다.
5. 500 `DATABASE_ERROR`: 아무것도 삭제되지 않았다. 화면을 그대로 두고 재시도를 안내한다.

## 응답

```json
{
  "success": true,
  "overallReviewId": 5,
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

ID 필드 이름은 API마다 `overallReviewId` / `episodeRecordId` / `sceneRecordId`다. `archive`는 삭제 직후 이 작품의 내 기록 상태다.

| 남은 기록 | `inArchive` | `archiveStatus` |
| --- | --- | --- |
| 총평 1개 이상 | true | `COMPLETED` (기록 완료) |
| 명장면·회차만 | true | `IN_PROGRESS` (기록 중) |
| 없음 | false | null |

- 총평은 작품당 여러 개일 수 있다. 마지막 총평을 지울 때만 기록 완료에서 기록 중으로 바뀐다.
- 삭제는 soft delete다. 시청 상태와 좋아요는 바뀌지 않는다.

## 오류

| 상태 | code | 처리 |
| --- | --- | --- |
| 400 | `INVALID_REQUEST` | ID 형식 오류(앱 버그) |
| 401 | `AUTHENTICATION_REQUIRED` 등 | 기존 토큰 갱신 흐름 |
| 404 | `NOT_FOUND` | 이미 삭제됨 → 목록 새로고침 |
| 500 | `DATABASE_ERROR` | 삭제 안 됨 → 재시도 안내 |

## 작품 기록 전체 삭제 (현재 앱 UI에서 미사용)

`DELETE /api/contents/{contentId}/records`는 서버에 남겨 두었지만 **현재 앱 UI에서 미사용**이다. 나중에 작품 단위 삭제가 생기면 쓴다. 계약은 `RECORD_API_SPEC.md` 3.3.

## 이미지

- 지금 앱은 명장면 사진을 서버에 올리지 않고 기기 URI(`HighlightRecordActivity.kt:209`)를 `imageUrl`에 저장한다. 기록을 지워도 기기 사진은 지워지지 않는다.
- 서버는 `imageUrl`이 서버 S3 키(`scene-images/...`)일 때만 DB 커밋 후 파일을 지운다. 실패해도 응답은 200이다.

## Android 구현 메모

- 단건 삭제 응답 DTO에 `contentId`, `archive`(`inArchive`, `archiveStatus`)를 추가한다. Gson은 모르는 필드를 무시하므로 필요한 것만 넣으면 된다.
- 기록 탭 목록과 기록보기 화면은 돌아왔을 때 다시 조회한다(`onResume` 등).

## 남은 TODO

- 명장면 이미지를 기기 URI 대신 S3 업로드로 전환(프로필 이미지 업로드와 함께).
- 명장면 수정 시 이전 S3 파일 정리(지금은 이미지를 바꿔도 이전 파일이 남는다).
- 서버 IAM `s3:DeleteObject` 권한 확인(배포 때 확인). 권한이 없으면 파일 삭제는 실패하고 경고 로그만 남는다.
- 명장면 상세 화면: 삭제 아이콘을 편집 화면(`HighlightRecordActivity` 편집 모드)에 둘지, 읽기 전용 상세 화면을 새로 만들지 결정.
