# DB SQL 사용 규칙

AWS 데이터 이전은 [DB 이전 정책](../docs/DB_TRANSFER_POLICY.md)을 따른다. 새 빈 대상에 base → auth 구조를 생성하고 콘텐츠 6개 테이블 데이터만 이전한다. 회원·개인 추천·인증 테이블은 구조/FK를 유지하되 0건으로 시작한다. 로컬 전체 백업을 AWS에 그대로 복원하거나 로컬 테스트 데이터를 삭제하지 않는다.

이 파일들은 **실행 준비용**이다. 이번 정리에서 MySQL 연결·SQL 실행·seed·migration을 수행하지 않았다. 기존 DB에 폴더 전체를 일괄 실행하지 않는다. DDL은 일반적인 transaction rollback으로 되돌릴 수 있다고 가정하지 않는다.

## 새 빈 RDS DB

1. 관리자에게서 실제 DB 이름/권한/호환 MySQL 버전을 확인한다. `schema.sql`은 MySQL 8.0.16 이상 문법을 기준으로 하며, 배포 시 지원 중인 버전에서 리허설한다.
2. 새 빈 DB를 utf8mb4 / utf8mb4_unicode_ci로 선택했는지 확인한다. SQL 파일에는 임의 DB 이름이나 계정이 없다.
3. `schema.sql`을 한 번 적용한다. 13개 테이블을 FK 부모→자식 순으로 생성한다. FK를 끄지 않으며 기존 테이블이 있으면 오류가 나도록 `CREATE TABLE`을 사용한다. 기존 DB 보정용이 아니다.
4. `seeds/reference-data.sql`을 한 번 적용한다. emotion 1~5는 서비스 필수 참조 데이터이며 demo 사용자와 무관하다. 충돌을 숨기는 IGNORE/upsert를 쓰지 않는다.
5. 테이블/컬럼/인덱스/FK/한글/시간대와 API를 검증한다. 실제 콘텐츠·장르·OTT/연결 데이터는 별도로 승인된 공급/이전 절차로 준비한다.

새 schema에는 콘텐츠 release_date/popularity/vote_average, emotion.chip_image_url, user_content_status.is_favorite, recommendation.updated_at이 이미 포함된다. 아래 ALTER 파일을 추가로 실행하지 않는다. 새 schema의 recommendation.updated_at은 NULL 기본값으로 `COALESCE(updated_at, created_at)` 정렬을 보존하고 이후 UPDATE에서 갱신한다.

## 기존 DB dump를 복원한 경우

기존 백업 원본은 보존한다. 새 테스트 대상에 dump를 복원하고 실제 `SHOW CREATE TABLE`/information_schema와 canonical schema를 비교한다. schema.sql을 덧씌우거나 seed를 무조건 실행하지 않는다.

적용 순서는 **대상별 선택형**이며 모두 실행하는 migration chain이 아니다. 자동 migration/이력 관리 도구는 현재 없다. 검토한 파일·대상·해시·실행 여부·결과를 배포 기록으로 남긴다.

| 순서 | 파일 | 적용 조건 |
|---|---|---|
| 1 | `create-user-content-status.sql` | 테이블 자체가 없고 user/content 부모 테이블·타입이 일치할 때만. 현재 canonical 정의와 동일. 존재하는 옛 테이블을 변환하지 않음 |
| 2 | `add-content-extra-fields.sql` | 3개 컬럼이 모두 없을 때만. 일부만 없다면 누락 컬럼 전용 delta를 별도 검토 |
| 3 | `add-emotion-chip-image-url.sql` | 해당 컬럼이 없을 때만 |
| 4 | `add-user-content-favorite.sql` | 해당 컬럼이 없고 나머지 시청 상태 구조가 canonical과 같을 때만 |
| 5 | `migrations/add-recommendation-updated-at.sql` | recommendation 테이블에 updated_at이 없을 때만. 과거 행에 현재 시간을 일괄 부여하지 않도록 NULL 기본값 |
| 6 | emotion 참조 데이터 대조 | ID 1~5의 의미가 동일한지 확인. 기존 데이터가 있으면 seed/upsert를 자동 실행하지 않음 |

옛 `user_content_status_id`/created_at/updated_at 구조, 빠진 deleted_at/generated column, CASCADE FK, 다른 UNIQUE를 발견하면 위 단순 delta로 해결되지 않는다. **중단하고 원본 DDL·데이터 보존을 전제로 별도 변환안을 작성**한다. 새 schema와 SQL 문서만으로 알 수 없는 실제 DB 차이를 추측해 변경하지 않는다.

`create-user-content-status.sql`의 과거 문제는 잘못된 PK 이름, 시각 필드, 누락된 사용자 FK·soft-delete/favorite, CASCADE 정책 및 `tj` 문자열이었다. 실행 호출처는 발견되지 않았으며 파일을 삭제하는 대신 canonical 정의로 정리했다. 다른 기존 ALTER는 사용 가능 조건을 표시해 보존했다.

## 서비스 기본 데이터 / demo / 추천 실험

- 서비스 필수: `seeds/reference-data.sql`의 emotion 매핑. 콘텐츠 서비스에는 content/genre/ott_provider 및 연결 테이블의 승인된 데이터가 필요하다. 개인 기록은 실제 사용자와 콘텐츠 FK가 있어야 한다.
- demo 전용: `seed_demo_data.js`, `migrate_local_demo_support.js`, `reset_demo_records.js`. localhost 검사만으로 운영 사용이 안전해지는 것은 아니다(SSH 터널도 loopback이다). RDS에서 실행하지 않는다. 이번에도 실행하지 않았다.
- 기존 maintenance: `sync-emotions.sql`은 기존 ID의 이름을 변경하는 upsert다. 신규 구축 seed로 사용하지 않는다.
- 추천 실험: recommendation/data·output의 synthetic/Kaggle 사용자·평가 데이터는 서비스 사용자 seed가 아니다. Express는 이 CSV를 자동 import하지 않는다. 추천 알고리즘/데이터는 이번에 수정하지 않았다.
- `user.password`가 존재한다고 로그인 구현 또는 안전한 password hash가 있다는 뜻은 아니다. demo password를 실제 인증에 재사용하지 않는다.

## 코드와 스키마의 비교 범위

- contentController의 무조건 INSERT/SELECT, recordController 전체, homeRepository, 추천 Node bridge의 컬럼을 대조했다. 필수 테이블/컬럼과 주요 FK/UNIQUE는 DB 미접속 정적 테스트에도 명시했다.
- 콘텐츠 조회의 `genre`/`genres`, `platform(s)`/`watch_provider(s)` 컬럼과 watch_provider/content_watch_provider, platform/content_platform은 information_schema로 존재 여부를 확인하는 선택적 legacy 경로다. 이 경로 때문에 중복 테이블을 새 schema에 만들지 않았다.
- canonical OTT는 ott_provider/content_ott이며, 콘텐츠 platform 필터에서 이 연결을 추가 지원한다. 기존 optional 경로 우선순위는 유지한다.
- homeRepository의 `USER` fallback은 기존 호환 코드다. 신규 schema는 소문자 `user`만 만든다.
- 정적 검사 통과는 MySQL 엔진 실행 검증을 대체하지 않는다. 실제 RDS 버전에서 새 DB 구축 및 복원 리허설은 계정 수령 후 수행한다.
