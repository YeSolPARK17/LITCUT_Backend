# 아카이빙 기록 상태 및 고정 순서 계약

2026-10-16 정책 변경. 대상: `GET /api/records/contents`. Android 소스는 변경하지 않았다. DB 연결/마이그레이션/실제 API 실행도 하지 않았다.

## 상태

`archiveStatus`는 인증된 사용자 자신의 `deleted_at IS NULL`인 총평·명장면·회차 기록과, 총평 없이 완료한 시각(`user_content_status.completed_at`, 2026-10-26 추가)에서 계산한다. 삭제된 콘텐츠도 목록에서 제외한다. 기존 `watch_status`는 변경하지 않는다(상태 행이 없던 작품을 완료하면 새 행의 `watch_status`는 `WATCHED`). 완료 API와 규칙: [FRONT_ARCHIVE_COMPLETE.md](FRONT_ARCHIVE_COMPLETE.md).

유효 기록 | archiveStatus
--- | ---
모두 없음 | 목록 제외
명장면만 / 회차만 / 명장면+회차, 총평 없음, 완료 처리 안 함 | IN_PROGRESS
총평 없음 + 완료 처리함(`PUT /api/contents/{contentId}/archive-status`, completed_at) | COMPLETED
총평 존재(단독 포함) | COMPLETED (첫 총평 때 completed_at이 비어 있으면 채움)
총평 삭제 후 명장면/회차가 남음 | 마지막 총평을 지우면 총평 때문에 생긴 completed_at(총평 작성 시각부터 5초 안)은 함께 지워져 IN_PROGRESS. 총평 전에 스와이프로 완료한 completed_at은 남아 COMPLETED (2026-11-21)
모든 기록 삭제 | 목록 제외(completed_at도 지움)

삭제 API(명장면·총평·회차 단건, `DELETE /api/contents/{contentId}/records` 작품 전체)는 삭제 직후 같은 규칙으로 계산한 상태를 응답 `archive`(`inArchive`, `archiveStatus`, 종류별 개수)에 담는다(2026-10-21). 상태는 여전히 저장하지 않는다.

`watchStatus`는 기존 시청 상태(`WANT_TO_WATCH`, `WATCHING`, `WATCHED`, `DROPPED`, `NOT_INTERESTED`)를 유지하며 상태 행이 없으면 null이다. 예를 들어 `watchStatus=WATCHED`이면서 `archiveStatus=IN_PROGRESS`일 수 있다. 기존 watchStatus 요청 필터와 상태 변경 API는 시청 용도로 유지한다. 기록 완료 판정에 사용하지 않는다. 상태 행만 있고 기록이 없으면 목록에 나오지 않는다.

유효성은 기존 기록의 soft delete/사용자 범위를 기준으로 한다. 새로운 본문/감정 필수 조건을 만들지 않으며 총평 emotionIds 계약을 변경하지 않는다. 총평 감정은 회차 감정과 별개다.

## 순서와 날짜

- 기존 순서: `MAX(COALESCE(record.updated_at, record.created_at)) DESC`, content_id DESC. 수정만 해도 작품 순서가 바뀌었다.
- 새 순서: `firstRecordAt ASC`, `contentId ASC`. 먼저 유효 기록이 생긴 작품부터 표시한다. 정렬 UI/새 sort 파라미터는 추가하지 않는다.
- `firstRecordAt = MIN(created_at)`이며 남아 있는 유효 기록 세 종류 전체에서 산출한다. 기존 스키마에서 세 created_at은 NOT NULL이고 수정 API는 updated_at을 갱신하므로 본문/감정 수정으로 정렬 키가 바뀌지 않는다.
- 뒤늦은 기록을 추가해도 기존 최초 시각이 남아 있으면 순서가 유지된다. 초 단위로 같은 시각인 경우 contentId가 결정적 순서를 제공한다.
- 최초 기록을 삭제하면 남아 있는 유효 기록의 최소 생성 시각으로 재계산하므로 그때는 위치가 달라질 수 있다. 모두 삭제 후 새로 기록하면 새 생성 시각을 사용한다. 삭제된 기록까지 포함한 영구적인 최초 진입 순서는 보장하지 않는다. 이를 보장하려면 별도 이력 저장 정책이 필요하며 이번에는 도입하지 않는다.
- `latestRecordAt`은 기존과 동일한 최대 생성/수정 시각으로 유지한다. 표시/활동 시각용이며 목록 정렬 키가 아니다.
- user_content_status의 first_recorded_at/last_recorded_at은 순서나 완료 여부 계산에 사용하지 않는다. completed_at은 2026-10-26부터 완료 여부 계산에 사용한다(위 표).

## 필터·페이지네이션·호환성

```text
GET /api/records/contents?archiveStatus=IN_PROGRESS&contentType=MOVIE&page=0&size=20
GET /api/records/contents?archiveStatus=COMPLETED&contentType=DRAMA&page=0&size=20
```

Bearer 토큰으로 사용자를 결정한다. userId 전달은 불필요하며 타 사용자 ID를 강제로 지정하면 기존 인증/권한 규칙에 따라 차단한다.

필터 | 계약
--- | ---
archiveStatus | 선택적 IN_PROGRESS / COMPLETED. 생략하면 두 상태 모두. 잘못된 값(빈 문자열 포함)은 400 INVALID_FILTER.
contentType | 기존 MOVIE / DRAMA 필터 유지.
watchStatus | 기존 시청 상태 필터 유지. archiveStatus와 함께 쓰면 두 조건을 모두 만족해야 함.
page | 기존 0 시작, 기본 0.
size | 기존 기본 20, 1~100.

아카이빙 상태는 사용자별 유효 기록을 콘텐츠별로 집계한 뒤 HAVING으로 필터한다. 콘텐츠 유형/시청 상태 조건과 함께 적용하며 목록과 totalElements 집계에 같은 조건/파라미터를 사용한다. totalElements는 필터 후 콘텐츠 개수이며 페이지 밖 요청에서도 전체 개수는 유지한다. 모든 세 종류 기록 서브쿼리에 사용자/soft delete 조건을 적용한다.

기존 경로와 응답 외곽(`success`, `userId`, `contents`, `page`, `size`, `totalElements`), 작품 정보·기록 개수·watchStatus·latestRecordAt은 유지한다. `contents[]`에 `archiveStatus`, `firstRecordAt`을 추가한다. **목록 순서는 의도적으로 변경된다.** 기존 클라이언트가 latestRecordAt으로 다시 정렬하면 새 정책이 깨진다. schema 변경이나 마이그레이션은 필요 없다.

응답 항목 예시(일부 필드):

```json
{
  "contentId": 123,
  "contentType": "MOVIE",
  "watchStatus": "WATCHED",
  "archiveStatus": "IN_PROGRESS",
  "firstRecordAt": "2026-10-01T10:00:00.000Z",
  "latestRecordAt": "2026-10-16T10:00:00.000Z",
  "overallReviewCount": 0,
  "sceneRecordCount": 1,
  "episodeRecordCount": 0,
  "totalRecordCount": 1
}
```

## 상세 화면 계약

API | 역할
--- | ---
GET /api/contents/{contentType}/{contentId}/detail | 공개 작품 정보. content.title, contentType, posterUrl, releaseDate/releaseYear, genres, overview 및 작품 부가 정보. TMDB 포스터가 없으면 null. myRecord/userState는 항상 null.
GET /api/contents/{contentType}/{contentId}/me | 인증 사용자 개인 요약. myRecord.overallReview(reviewText, emotionIds), bestScene, latestEpisodeReview와 userState. 작품 공통 메타데이터는 포함하지 않음.
GET /api/contents/{contentId}/records | 개인 기록 종류별 최신 5건 미리보기. overallReviews[].emotionIds 반환. 전체 기록 목록이 아님.
GET /api/contents/{contentId}/scene-records, /episode-records, /overall-reviews | 각 종류의 페이지 목록. 전체 기록 탐색은 이 API 사용.

아카이빙 목록의 내부 `contentId`와 `contentType`을 사용해 상세 API를 호출한다. TMDB ID와 내부 ID를 혼동하지 않는다. 개인 요약이 없으면 myRecord 및 하위 요약이 null일 수 있다. 회차 감정 배열은 회차 기록 목록을 사용한다. /me의 latestEpisodeReview 요약에 감정 배열이 있다고 가정하지 않는다.

목록의 posterUrl은 기존 DB 값이다. 목록 자체가 누락 포스터를 TMDB로 보충하지 않는다. /detail은 TMDB 포스터를 제공할 수 있지만 기존 DB 행을 자동 갱신하지 않으며 upstream 포스터도 없을 수 있다. UI는 null 대체 이미지를 준비한다.

## Android 담당자 인계

1. RecordedContentDto에 archiveStatus, firstRecordAt을 추가한다. watchStatus로 기록중/완료를 분류하지 않는다.
2. UI의 기존 ArchiveStatus.WATCHING(기록중)에 서버 IN_PROGRESS를, UI COMPLETED에 서버 COMPLETED를 매핑한다. 전부 COMPLETED로 지정하는 기존 매핑을 제거한다. 시청 WATCHING/WATCHED는 별도 의미다.
3. API 요청에 archiveStatus/contentType/page/size를 전달한다. 페이지를 이어 붙이면서 서버 순서를 유지한다. latestRecordAt이나 일자 문자열로 재정렬하지 않는다. 클라이언트 정렬이 필요하면 firstRecordAt과 contentId를 함께 사용한다.
4. 완료 버튼은 watchStatus 변경만으로 기록 완료가 되지 않는다. 유효 총평의 생성/삭제 후 목록을 다시 조회한다. archiveStatus는 파생 필드이므로 이를 직접 수정하는 PUT/PATCH API는 없다.
5. 작품 /detail과 개인 /me 또는 /records를 결합한다. 총평 emotionIds의 생략/빈 배열 규칙은 기존 계약 그대로 사용한다. 원격 포스터와 null 대체 이미지를 사용한다.

Android 구현은 Claude Code 담당이며 이 작업에서 Android 파일을 변경하지 않았다.

## 검증 범위 및 남은 항목

`test/archivePolicy.test.js`는 SQL-contract Mock과 합성 기록을 사용한다. 실제 SQL 문자열의 사용자/삭제 조건, MIN 생성 시각, 정렬, HAVING과 파라미터 순서 및 실제 Controller 응답을 검증한다. Mock 집계는 MySQL 엔진 실행을 대체하지 않는다. Swagger 전체/기록 전용/저장 OpenAPI의 계약 일치도 확인한다.

오프라인 결과: 신규 아카이빙 정책 테스트 **22 PASS / 0 FAIL**. `npm.cmd test` 전체 회귀 **257 PASS / 0 FAIL**, 취소/스킵 0. 실제 MySQL·AWS·외부 TMDB는 접속하지 않았다.

이번 정책 변경 후 실제 MySQL의 HAVING/전체 개수·순서 검증과 Android 실연동은 아직 수행하지 않았다. 기존 총평 감정 33개 MySQL 성공 기록은 이 정책 변경 전 결과이며 새 정책 검증으로 소급하지 않는다. 과거 소스 해시 문서는 과거 캡처 그대로 보존한다.

총평 감정 API QA는 기존 **PARTIALLY_RESOLVED**를 유지한다. 새 아카이빙 정책은 오프라인 검증 완료 후에도 실제 MySQL/Android 검증이 남는다. 장르 MySQL CHECK 오류는 별도 **UNRESOLVED**다.
