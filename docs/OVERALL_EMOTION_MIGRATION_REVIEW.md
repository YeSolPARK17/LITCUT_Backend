# 총평 감정 마이그레이션 사전 검토

검토일: 2026-10-16. 저장소: `C:\Users\YESOL\Documents\GitHub\LITCUT_Backend`. 브랜치: `recommendation/chatbot-integration`.

**판정: 저장소 기준 DDL은 호환성이 있어 보이나, 실제 DB 사전 검증 전 적용 승인은 보류한다.** 이 검토는 저장소 파일만 읽었다. DB 접속 및 SQL 실행은 하지 않았다.

## 1. 제안 SQL 검토

`scripts/migrations/proposed_add_overall_review_emotion.sql`은 다음 단일 테이블을 만든다.

- PK: (`overall_review_id`, `emotion_id`), 한 총평의 감정 중복 연결 방지.
- FK: 각각 `overall_review.overall_review_id`, `emotion.emotion_id` 참조, 모두 `ON DELETE RESTRICT`.
- 감정 역방향 조회 인덱스: `idx_overall_review_emotion_emotion_id`.
- 엔진/기본 문자셋: InnoDB / utf8mb4 unicode.
- 회차 감정 테이블 `episode_record_emotion`은 참조하거나 변경하지 않는다.

## 2. 저장소 기준 스키마 호환성

`scripts/schema.sql` 기준:

| 테이블·컬럼 | 저장소 기준 정의 | 새 FK와의 관계 |
| --- | --- | --- |
| `overall_review.overall_review_id` | `BIGINT UNSIGNED NOT NULL AUTO_INCREMENT`, PK | 새 자식 `BIGINT UNSIGNED`와 타입·부호 일치. 부모 PK 인덱스 있음. |
| `emotion.emotion_id` | `BIGINT UNSIGNED NOT NULL AUTO_INCREMENT`, PK | 새 자식 `BIGINT UNSIGNED`와 타입·부호 일치. 부모 PK 인덱스 있음. |
| 부모 테이블 엔진 | 두 테이블 모두 `ENGINE=InnoDB` | 새 테이블도 InnoDB라 저장소 기준 엔진 일치. |

자식 복합 PK에서 `overall_review_id`가 첫 컬럼이라 첫 FK 인덱스를 제공한다. 두 번째 FK는 별도 `emotion_id` 키로 인덱싱된다. MySQL은 부모·자식 저장 엔진 일치와 고정 정밀도 정수의 크기·부호 일치를 요구한다. 저장소 DDL은 그 조건과 맞는다. [MySQL 8.0 FK 제약 조건](https://dev.mysql.com/doc/refman/8.0/en/create-table-foreign-keys.html)

기준 스키마의 모든 테이블은 InnoDB다. 다만 배포 DB가 이 파일과 같은 스키마/버전이라고 단정할 수 없다. `overall_review`와 `emotion`의 실제 엔진·정의, 참조키, DB의 FK 제약 이름 중복, 테이블 이름 선점 여부를 실제로 조회해야 한다.

## 3. 데이터 보존과 기존 감정

이 DDL은 부모 행을 UPDATE/DELETE하지 않고 새 빈 연결 테이블만 만든다. 기존 총평은 그대로 보존되고 조회 시 새 API가 감정 배열 `[]`로 반환한다. 기존 회차 감정은 별도 테이블에 남으며 총평 감정으로 자동 복사되지 않는다. 이는 서로 다른 기록을 추측으로 연결하지 않는 현재 구현과 일치한다.

`ON DELETE RESTRICT`는 총평 hard-delete를 막지만 현재 총평 삭제 API는 `deleted_at`을 기록하는 soft delete다. 따라서 기존 삭제 흐름에 영향이 없다. soft-deleted 총평의 연결 행도 남는다. 이는 보존 정책에는 맞지만 향후 hard-delete/개인정보 삭제 절차가 생기면 자식 행의 정리 절차를 함께 정해야 한다.

## 4. 재실행과 실패 복구

현재 파일은 `CREATE TABLE`이며 `IF NOT EXISTS`나 migration ledger 연동을 포함하지 않는다. 두 번째 실행은 대상 테이블이 이미 있으면 실패한다. 의도된 one-shot 형태지만 자동 재실행 가능하지 않다. 무조건 `IF NOT EXISTS`를 붙이는 것은 이미 존재하는 잘못된 구조도 성공으로 오인할 수 있으므로 권하지 않는다. 적용 전 이름 충돌·DDL 검토, 적용 후 migration 기록으로 중복 실행을 막고, 이미 존재하면 `SHOW CREATE TABLE`로 정확히 일치하는지 판별해야 한다.

단일 CREATE 문이므로 부모 데이터 수정처럼 부분적으로 여러 SQL이 반영되는 흐름은 없다. MySQL 8.0에서는 InnoDB 테이블 DDL이 atomic DDL 대상이지만, DDL은 일반 트랜잭션 안에서 되돌릴 수 없고 활성 트랜잭션을 암묵적으로 끝낸다. MySQL 8.0 이전 버전이나 호환 DB의 동작은 별도 확인이 필요하다. [MySQL 8.0 Atomic DDL](https://dev.mysql.com/doc/refman/8.0/en/atomic-ddl.html)

실패/연결 끊김 뒤에는 DROP을 먼저 실행하지 않는다. `information_schema.tables`, `SHOW CREATE TABLE`, `information_schema.key_column_usage`로 테이블과 두 FK의 존재·정의를 확인한다. 테이블이 없으면 원인을 해결한 뒤 재시도한다. 테이블이 정확히 생성됐으면 migration ledger를 확인/기록하고 완료로 취급한다. 테이블이 부분 또는 예상 밖 정의로 존재하면 쓰기를 중지하고 백업 후 DBA가 정의와 데이터 유무를 확인한다. 데이터가 없다고 입증되기 전 DROP/재생성하지 않는다.

## 5. 새 API의 테이블 미생성 동작

- 생성 요청에서 `emotionIds`를 생략하거나 `[]`이면 구현은 감정 테이블을 조회하지 않지만, 기존 총평 행을 INSERT하고 커밋할 수 있다. 이때 총평은 감정 연결 없이 생성된다.
- 생성에 비어 있지 않은 `emotionIds`를 보내면 `emotion` 테이블 검증은 통과할 수 있지만 연결 테이블 INSERT에서 `ER_NO_SUCH_TABLE`이 나고 트랜잭션이 rollback된다. API는 일반 DB 오류 500을 반환한다.
- 수정에서 `emotionIds`를 생략하면 총평 본문 수정은 기존 테이블만 사용하므로 동작한다. `emotionIds`가 제공되면 새 테이블 DELETE/INSERT가 필요하며 미생성 시 오류 500 및 rollback이다.
- 단건 조회, 목록, 콘텐츠 기록 미리보기는 새 연결 테이블을 참조하는 correlated subquery가 포함되어 있어 미생성 시 일반 500을 반환한다.
- 개인 콘텐츠 상세의 `findMyContentRecord`는 `ER_NO_SUCH_TABLE`을 기존 호환 처리로 잡아 `null`을 반환한다. 새 테이블이 없으면 실제 총평이 있어도 `myRecord` 전체가 null로 보일 수 있다.

그러므로 새 애플리케이션 버전은 migration보다 먼저 트래픽을 받으면 안 된다. migration 선적용 후 확인을 마친 다음 앱을 배포해야 한다.

## 6. 권장 적용·롤백 순서

1. 배포 담당자가 대상 DB의 MySQL 제품/버전, 현재 DB명, `SHOW CREATE TABLE overall_review`, `SHOW CREATE TABLE emotion` 및 엔진을 확인한다. 새 테이블/제약 이름이 이미 있는지도 확인한다.
2. 승인된 백업·복구 절차와 적용 창을 확보한다. SQL을 migration 관리 절차에 등록하고 one-shot임을 기록한다.
3. 트래픽 전환 전에 새 연결 테이블만 생성한다. 애플리케이션 데이터 변경이나 기존 총평 감정 backfill은 하지 않는다.
4. `SHOW CREATE TABLE overall_review_emotion`과 FK 메타데이터를 확인하고 엔진, 컬럼 부호/크기, PK, 인덱스, 두 FK가 예상과 일치하는지 검증한다.
5. 그 뒤에만 새 앱 버전을 배포한다. 감정 없는 구버전 클라이언트 요청은 빈 감정 배열로 호환되어야 한다.
6. 문제가 생기면 앱을 이전 버전으로 되돌린다. 새 테이블은 additive이고 이전 버전은 이를 무시하므로 우선 보존한다.
7. 데이터가 기록된 뒤에는 테이블 DROP으로 롤백하지 않는다. 필요하면 호환 가능한 코드 롤백을 하고 새 감정 데이터를 보존한다. 마이그레이션 테이블 제거는 테이블이 비었고 미사용임을 확인한 뒤 별도 백업·승인된 변경으로 진행한다.

실제 사전검증에 사용할 읽기 전용 점검 예:

```sql
SELECT VERSION(), DATABASE();
SHOW CREATE TABLE overall_review;
SHOW CREATE TABLE emotion;
SHOW TABLE STATUS WHERE Name IN ('overall_review', 'emotion', 'overall_review_emotion');

SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, ENGINE
FROM information_schema.COLUMNS
JOIN information_schema.TABLES USING (TABLE_SCHEMA, TABLE_NAME)
WHERE TABLE_SCHEMA = DATABASE()
  AND ((TABLE_NAME = 'overall_review' AND COLUMN_NAME = 'overall_review_id')
    OR (TABLE_NAME = 'emotion' AND COLUMN_NAME = 'emotion_id'));

SELECT CONSTRAINT_NAME, TABLE_NAME
FROM information_schema.REFERENTIAL_CONSTRAINTS
WHERE CONSTRAINT_SCHEMA = DATABASE()
  AND CONSTRAINT_NAME IN ('fk_overall_review_emotion_review', 'fk_overall_review_emotion_emotion');
```

위 질의는 실행하지 않았다. 대상 DB에서 권한 있는 담당자가 점검 창에 실행할 사전검증 예시다.

## 7. 검증 결과와 남은 위험

- 저장소 기준 SQL 정합성: **조건부 적합**.
- 실제 적용 가능 여부: **미확정**. 실제 DB 정의·버전·엔진 및 이름 충돌을 확인하지 않았다.
- 멱등성: **없음**. migration ledger/운영 runbook으로 재실행을 차단해야 한다.
- 기존 데이터 손실: DDL 자체는 부모 총평 데이터를 건드리지 않는다. 신규 감정 데이터가 생긴 뒤 DROP하는 롤백은 데이터 손실이므로 금지한다.
- 테이블 미생성 상태 배포: 읽기 500 또는 개인 상세의 `myRecord: null` 등 기능 장애 가능. migration을 코드보다 먼저 적용한다.
- 테스트: 이번 사전 검토에서는 테스트를 실행하지 않았다. 이전 오프라인 테스트 173개 통과 결과는 실제 DDL/FK 적용 검증을 의미하지 않는다.
- 기존 장르 MySQL CHECK 오류: 이번 범위와 무관하며 별도 **UNRESOLVED**로 유지한다.
