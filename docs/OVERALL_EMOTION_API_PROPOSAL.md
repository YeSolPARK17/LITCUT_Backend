# 총평 감정 API·저장 구조 제안

상태: 백엔드 구현 완료, 실제 DB 미검증. 마이그레이션 SQL은 작성했지만 미실행이다. 총평 감정은 회차 감정과 독립 저장한다.

## 호환성 검토

백엔드 총평 API의 현재 request/response에는 감정 속성이 없으므로 `emotionIds`는 선택적 요청·응답 속성으로 추가할 수 있다. `overall_review` 단독 행에 감정을 넣는 기존 컬럼도 없다. 회차 감정 조인 테이블을 재사용하면 같은 총평을 회차 ID와 연결해야 하므로 도메인이 잘못 섞인다.

현재 포함된 Android 클라이언트는 제안 계약을 사용하지 않는다. 생성은 총평 본문을 먼저 POST하고 감정은 별도 1회차 POST로 보낸다. 편집은 `RecordRepository`만 수정하고 서버 PATCH를 보내지 않는다. 상세 조회는 같은 텍스트나 날짜의 회차 기록에서 감정을 추측한다. 따라서 이 API만 추가하면 현재 클라이언트에서 총평 감정은 저장·수정·조회되지 않는다. Android는 총평 `emotionIds`를 생성·수정 요청에 보내고 총평 응답에서 복원하도록 별도 변경이 필요하다. 요청 필드 추가 자체는 구버전 서버에서 조용히 무시될 수 있지만, 그 상태를 기능 호환으로 볼 수 없다.

총평 화면의 감정이 총평 전용 감정인지, 총평 생성 때 기존의 회차 감정도 계속 생성해야 하는지는 UI/제품 동작 결정이 필요하다. 두 종류를 자동 동기화하거나 기존 회차 데이터를 총평 감정으로 복사할 근거는 없다.

## 제안 저장 구조

별도 `overall_review_emotion(overall_review_id, emotion_id)` 다대다 테이블을 사용한다. 복합 PK는 중복 태그를 막고 FK는 존재하지 않는 감정을 막는다. 이 구조는 여러 감정과 감정 없음, 전체 해제를 표현하며 `episode_record_emotion`과 독립적이다. 제안 SQL: [proposed_add_overall_review_emotion.sql](../scripts/migrations/proposed_add_overall_review_emotion.sql).

기존 soft-delete와 FK 관례에 맞춰 삭제 동작은 RESTRICT로 두었다. 총평은 soft delete이므로 실제 행 삭제를 사용하지 않으며 연결 행은 유지된다. 실제 DB의 엔진·테이블명·FK 상태와 migration 도구는 사전 검증이 필요하다.

## 제안 API 동작

- `POST /api/contents/{contentId}/overall-reviews`: `reviewText` 필수, `emotionIds` 선택. 생략 또는 `[]`는 감정 없음.
- `PATCH /api/overall-reviews/{overallReviewId}`: 기존 동작대로 `reviewText`는 필수. `emotionIds` 생략은 기존 감정 유지, `[]`는 모두 해제.
- 단건 총평, 총평 목록, 콘텐츠 기록 묶음, 사용자 개인 콘텐츠 상세의 총평 객체는 항상 `emotionIds: number[]`를 반환한다. 기존 데이터는 빈 배열로 노출한다.
- 배열은 유한한 양의 정수 ID만 허용하고 중복은 400으로 거부한다. 모든 ID가 `emotion.emotion_id`에 있어야 하며 하나라도 없으면 400. 검증과 연결행 변경은 같은 트랜잭션 안에서 한다.
- 생성/수정/조회는 인증 사용자 기준이다. 조회·수정·삭제 SQL은 `overall_review_id`, `user_id`, 활성 행을 함께 제한한다. FK 오류 응답에 SQL/DB 세부정보를 노출하지 않는다.

ID 1–5만 허용할지, 현재 emotion 테이블의 모든 ID를 허용할지 기존 명세만으로 결정할 수 없다. 저장소에는 5개 고정 옵션 구현과 8개 권장 데이터 예시가 공존한다. 위의 “존재하는 emotion 행” 검증은 FK 기준 제안이며 허용 옵션은 제품 결정으로 남긴다.

## Swagger 변경안

`OverallReview`와 `OverallReviewPatch` request body에 선택 `emotionIds: integer[]`를 설명과 함께 추가한다. 생성 스키마에서 `reviewText` 유지 필수. 수정 스키마는 `reviewText`도 선택으로 바꾸고, 적어도 한 변경 필드를 요구하는 제약은 설명으로 명시한다. 총평 단건/list/records/personal-detail 응답의 총평 객체에 `emotionIds` 배열을 추가한다. 빈 상태는 `[]`. `openapi.json`은 계약 확정 후 Swagger 소스로 재생성한다.

## 테스트 계획

Mock 기반 컨트롤러/라우트 테스트로 아래를 추가한다. DB 연결을 만들지 않는다.

1. 생성에 `[1, 3]`을 전달하고 연결행 INSERT를 확인한 뒤 단건 조회가 `[1, 3]` 반환.
2. 수정에서 `[2]`로 교체 후 조회 `[2]`; `emotionIds` 생략은 기존 목록 유지; `[]`는 연결행 삭제 후 조회 `[]`.
3. 생성 생략·빈 배열은 감정 없음으로 생성되고 조회에서 `[]` 반환.
4. 0, 음수, 소수, 문자열, 중복, 비배열 및 존재하지 않는 ID를 400 처리하고 변경 트랜잭션 rollback.
5. 타 사용자 단건 조회·수정·감정 연결행 변경 모두 404/무변경. 소유자 조건을 SQL에서 확인.
6. `/records`, 목록, 개인 콘텐츠 상세 응답에서 속성 및 기존 페이지 정보 유지. 감정 없음인 기존 기록도 `[]`.
7. soft delete, archive 집계, episode emotion 응답과 기존 인증 회귀.

이번 백엔드는 요청된 API 계약을 구현했다. Android 코드 변경은 이 작업 범위에 포함하지 않았다. Android는 생성 요청에 `emotionIds`를 포함하고, 수정 시 `/overall-reviews/{overallReviewId}`에 `reviewText`와 선택한 `emotionIds`를 PATCH 해야 한다. 선택 감정 복원은 episode record의 텍스트·날짜 추정 대신 총평 응답의 `emotionIds`를 읽어야 한다. 총평 화면이 기존 별도 episode emotion 저장도 유지할지는 클라이언트 제품 동작으로 별도 결정해야 한다.
