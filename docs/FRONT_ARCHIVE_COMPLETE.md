# 프론트 전달: 총평 없이 "기록 완료" (2026-10-26)

기록 탭의 "기록 중" 작품을 스와이프해서 체크하면, **총평을 쓰지 않아도 바로 "기록 완료"**로 옮길 수 있다. 총평은 나중에 상세 화면에서 써도 된다.

## 1. API

```http
PUT /api/contents/{contentId}/archive-status
Authorization: Bearer <accessToken>
Content-Type: application/json

{ "completed": true }
```

- `contentId`는 기록 탭 목록(`GET /api/records/contents`)의 내부 `contentId`다.
- `completed`: `true` = 기록 완료, `false` = 기록 중으로 되돌리기. boolean만 받는다(`"true"`, `1`은 400).
- `userId`는 보내지 않는다(토큰 사용자).

성공 200:

```json
{
  "success": true,
  "contentId": 25,
  "archive": {
    "inArchive": true,
    "archiveStatus": "COMPLETED",
    "completedAt": "2026-10-26T09:00:00.000Z",
    "overallReviewCount": 0,
    "sceneRecordCount": 2,
    "episodeRecordCount": 1
  }
}
```

같은 값을 다시 보내도 200이다(완료 시각은 처음 값이 유지된다).

## 2. 오류

| HTTP | code | 상황 | 앱 처리 |
|---|---|---|---|
| 400 | `INVALID_REQUEST` | `completed`가 boolean이 아님, `contentId` 형식 오류 | 개발 오류(요청 확인) |
| 401 | `AUTHENTICATION_REQUIRED` 등 | 토큰 없음·만료 | 기존 세션 만료 처리 |
| 404 | `NOT_FOUND` | 없는(삭제된) 작품 | "작품 정보를 찾을 수 없어요" 후 목록 새로고침 |
| 409 | `ARCHIVE_RECORD_REQUIRED` | 기록(총평·명장면·회차)이 하나도 없는 작품을 완료하려 함 | "기록이 있는 작품만 완료할 수 있어요" 후 목록 새로고침 |
| 409 | `OVERALL_REVIEW_EXISTS` | 총평이 있는 작품을 "기록 중"으로 되돌리려 함 | "총평이 있는 작품은 기록 완료로 유지돼요. 총평을 지우면 기록 중으로 바뀌어요" |
| 500 | `DATABASE_ERROR` | 서버 오류(아무것도 바뀌지 않음) | "잠시 후 다시 시도해 주세요" |

409는 둘 다 아무것도 바뀌지 않는다.

## 3. 화면 흐름 (Android 변경)

지금은 스와이프 체크 버튼이 총평 작성 화면으로 보낸다(`archive/ArchiveWatchingView.kt` `navigateToReview`, 104-107행, 242-251행). 이렇게 바꾼다.

1. 스와이프 → 체크 버튼을 누르면 `PUT /api/contents/{contentId}/archive-status { "completed": true }`를 호출한다. 중복 탭은 막는다.
2. **성공(200)**: 기록 탭 목록(`GET /api/records/contents`)을 **다시 불러온다**. 작품은 "기록 완료" 쪽으로 옮겨진다. 화면에서만 상태를 바꾸지 않는다(서버 값이 기준).
3. **실패**: 행을 원래대로 닫고 2절 표의 안내를 토스트로 보여 준다. 네트워크 오류는 "네트워크 연결을 확인해 주세요".
4. `ArchiveWatchingView.kt` 50-52행 주석("서버가 총평 작성 여부로 판단")은 더 이상 맞지 않으니 함께 고친다.

총평 작성은 **상세 화면에서 나중에** 할 수 있다(기존 진입점 그대로: `ContentDetailActivity`, `DramaDetailActivity`의 총평 + 카드, `ReviewListActivity`). 총평을 써도 작품은 계속 "기록 완료"다.

"기록 완료 → 기록 중" 되돌리기 UI가 필요하면 같은 API에 `{ "completed": false }`를 보낸다(총평이 있으면 409 `OVERALL_REVIEW_EXISTS`).

## 4. 상태 규칙 (서버)

| 상황 | archiveStatus |
|---|---|
| 총평이 1개 이상 | COMPLETED |
| 총평 없음 + 완료 처리함(completedAt 있음) | COMPLETED |
| 총평 없음 + 완료 처리 안 함, 명장면·회차만 | IN_PROGRESS |
| 기록이 하나도 없음 | 기록 탭에서 빠짐(완료 처리도 지워짐) |

- 첫 총평을 쓰면 완료 시각(`completedAt`)이 비어 있을 때 채워진다.
- **총평을 모두 지우면 (2026-11-21 변경)**
  - 총평 때문에 완료된 작품: "기록 중"(IN_PROGRESS)으로 돌아가고 `completedAt`도 지워진다. 영화·드라마 같다.
  - 총평을 쓰기 전에 스와이프로 완료한 작품: 계속 "기록 완료"다.
  - 구분: 서버는 완료 원인을 따로 저장하지 않는다. `completedAt`이 이 작품 총평 중 하나의 작성 시각부터 5초 안이면 총평 때문에 완료된 것으로 본다(첫 총평이 같은 트랜잭션에서 `completedAt`을 채우므로).
  - 2026-10-26~11-20 동안은 총평을 지워도 COMPLETED가 유지됐다.
- 작품의 기록을 모두 지우면 `completedAt`도 지워진다. 나중에 다시 기록하면 "기록 중"부터 시작한다.
- 기록 탭 목록 항목과 삭제 API 응답의 `archive`에 `completedAt`(nullable)이 추가됐다. 기존 필드는 그대로다.

## 5. 시청 상태와의 관계

- 시청 상태(`watch-status`, `user-state`의 `watchStatus`: 보고싶어요·보는 중·다 봄 등)와 기록 완료는 **별개**다. 이 API는 시청 상태를 바꾸지 않는다.
- 단, 시청 상태를 한 번도 정하지 않은 작품을 완료하면(또는 첫 총평을 쓰면) 서버에 상태 행이 새로 생기고, 그 `watchStatus`는 `WATCHED`(다 봄)로 들어간다(DB 컬럼이 비어 있을 수 없어서). 이미 시청 상태가 있으면 그대로 둔다.
- 시청 상태를 바꿔도(`PUT /watch-status`) 완료 시각은 그대로다.

## 6. 시험 체크리스트

- [ ] 명장면만 있는 작품 스와이프 → 체크 → 목록 새로고침 후 "기록 완료"
- [ ] 같은 작품 상세에서 총평 작성 → 계속 "기록 완료"
- [ ] 그 총평 삭제 → 계속 "기록 완료"(스와이프로 먼저 완료했으므로)
- [ ] 회차 기록 + 총평(스와이프 완료 없이) → 총평 삭제 → "기록 중"으로 이동 (2026-11-21)
- [ ] 명장면 + 총평인 영화 → 총평 삭제 → "기록 중"으로 이동
- [ ] 완료 작품의 기록을 모두 삭제 → 목록에서 빠짐 → 다시 기록하면 "기록 중"
- [ ] 비행기 모드에서 체크 → 행이 닫히고 네트워크 안내, 상태 그대로
- [ ] 시청 상태가 "보는 중"인 작품 완료 → 시청 상태는 "보는 중" 그대로
