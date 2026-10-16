# DB 이전 정책: 콘텐츠 보존, 회원 0건으로 AWS 시작

정책 변경일: 2026-10-06. 이 문서는 AWS_MIGRATION.md의 전체 DB 복원 안내보다 **배포 데이터 선택에 우선**한다. 전체 DB 백업은 로컬 복구용으로 유지하지만 AWS 배포 입력으로 사용하지 않는다. 현재 테스트 회원 1명은 운영 회원으로 이전하지 않는다. 이후 로컬 인증 E2E에서 생성되는 회원·활동·인증 데이터도 같은 기준으로 제외한다.

이번 작업에서는 로컬 SELECT/information_schema 조회만 실행했다. DB 삭제·migration·dump 생성·복원·AWS 접근·실제 .env 수정·Git commit/push는 수행하지 않았다. 아래 export/import/초기화는 향후 담당자가 실행할 절차다.

## 1. 데이터와 구조의 이전 범위

모든 회원 테이블과 PK/FK/UNIQUE/생성 컬럼/인덱스는 유지한다. 회원 테이블을 제거하거나 FK를 끊어 콘텐츠를 보존하는 방식은 사용하지 않는다. AWS는 **새 빈 DB에 구조를 생성하고 콘텐츠만 적재**하여 초기화한다. 로컬 원본에서 회원을 삭제할 필요가 없다.

| 분류 | 테이블/파일 | AWS 배포 데이터 | 보존 방식 |
|---|---|---|---|
| 서비스 콘텐츠 | content, genre, ott_provider, emotion | 전체 유지 | 원본 ID·값·soft-delete 상태·타임스탬프 보존 |
| 콘텐츠 연결 | content_genre, content_ott | 전체 유지 | 부모 content/genre/ott_provider와 함께 보존 |
| 회원 | user | 0건 | 구조만 생성; 테스트 회원 불포함 |
| 회원 감상 기록·리뷰 | scene_record, overall_review, episode_record | 0건 | 구조와 콘텐츠/회원 FK 유지 |
| 기록 감정 연결 | episode_record_emotion | 0건 | emotion 자체는 유지; 회원 기록의 연결 행만 제외 |
| 즐겨찾기·시청 상태 | user_content_status | 0건 | 구조·생성 컬럼·UNIQUE·FK 유지 |
| 회원별 추천 결과 | recommendation | 0건 | 구조·score CHECK·FK 유지; 원본은 로컬 백업에 보존 |
| 회원 인증 | user_social_account, auth_session, auth_refresh_token | 0건 | 인증 migration 구조만 생성 |
| 인증 임시 상태 | auth_phone_challenge, auth_proof, auth_social_grant, auth_rate_limit | 0건 | 회원 FK가 없어도 테스트 인증 상태이므로 제외 |
| 콘텐츠 추천 자산 | recommendation/algorithm, mapping, content_features.csv, content_similarity_recommendations*.csv 등 | 별도 검토한 콘텐츠 자산만 | 원본 파일 전체 보존; 자동 DB import 금지 |
| 추천 연구·평가/회원 프로필 파일 | recommendation/data, output의 사용자 프로필·상호작용·개인화 결과·평가 지표, reports | 회원 테이블에 적재하지 않음 | 연구 자산으로 별도 보관; 운영 회원으로 간주하지 않음 |

`recommendation`은 이름과 recommendation_type(TMDB/PERSONAL/OTHERS)에 관계없이 NOT NULL user_id와 user FK를 가진다. 회원 0건인 DB에 해당 행을 유지할 수 없다. 가짜 회원을 만들거나 FK를 해제해 복사하지 않는다. 현재 행은 0건이지만 향후 로컬 추천 결과는 복구용 백업/연구 보관에 남기고 AWS 초기 결과에서는 제외한다. 콘텐츠 기반 추천을 별도 DB 테이블로 운영하려면 회원 독립 구조를 별도 설계해야 하며 이번에는 변경하지 않는다.

## 2. 실제 로컬 inventory (읽기 전용 점검 시점)

| 테이블 | 행 수 | 배포 시 처리 |
|---|---:|---|
| content | 62 | 보존 |
| emotion | 5 | 보존 |
| genre / ott_provider / content_genre / content_ott | 각각 0 | 구조와 0건 상태 보존; 임의 데이터 생성 금지 |
| user | 1 | AWS 데이터 불포함 |
| scene_record / overall_review / episode_record | 각각 2 | AWS 데이터 불포함 |
| episode_record_emotion | 2 | AWS 데이터 불포함 |
| user_content_status | 1 | AWS 데이터 불포함 |
| recommendation | 0 | AWS도 0건 |
| 인증 신규 테이블 7개 | 아직 없음 | 로컬/대상에 인증 migration 적용 후 구조만 유지 |

전체 13개 기존 테이블은 InnoDB. 실제 FK는 모두 DELETE RESTRICT, UPDATE NO ACTION이다. 이 수치는 기준 snapshot이며 최종 export 직전에 다시 측정한다. GENRE/OTT 데이터가 0건인 것은 이전 과정의 삭제가 아니라 현재 원본 상태다. 향후 서비스용 승인 데이터가 추가되면 최종 콘텐츠 export에 포함한다.

읽기 전용 재검사: `node scripts/preflight/inspect-transfer-dependencies.js`. 명시적 loopback 호스트만 허용하고 테이블별 COUNT/FK/추천 유형별 개수만 출력한다. 실제 회원 값이나 secret은 출력하지 않는다. 원격 터널이 아닌 진짜 로컬 MySQL에서 사용한다.

## 3. FK 의존성

아래 화살표는 **자식 → 참조 부모**이다. 현재 base와 실제 로컬 FK를 비교했으며 auth 부분은 미적용 migration의 정의다.

```mermaid
flowchart LR
  CG[content_genre] --> C[content]
  CG --> G[genre]
  CO[content_ott] --> C
  CO --> O[ott_provider]
  SR[scene_record] --> C
  SR --> U[user]
  OR[overall_review] --> C
  OR --> U
  ER[episode_record] --> C
  ER --> U
  EE[episode_record_emotion] --> ER
  EE --> E[emotion]
  US[user_content_status] --> C
  US --> U
  R[recommendation] --> C
  R --> U
  SA[user_social_account] --> U
  S[auth_session] --> U
  RT[auth_refresh_token] --> S
```

콘텐츠 부모는 회원을 참조하지 않는다. 따라서 콘텐츠 그룹만 복사하고 회원 그룹은 빈 상태로 유지해도 FK가 충족된다. 반대로 user만 삭제하면 기록·상태·추천·세션의 RESTRICT FK 때문에 실패한다. auth_phone_challenge/proof/social_grant/rate_limit은 FK가 없지만 이전 제외 목록에 반드시 포함한다. 외래키만 보고 이전 범위를 자동 결정하면 이 임시 데이터가 유출될 수 있다.

향후 다른 스키마에서 초기화가 필요하다면 논리적 자식 우선 순서는 auth_refresh_token → auth_session, episode_record_emotion → episode_record, 그리고 user_social_account/scene_record/overall_review/user_content_status/recommendation → user이다. 이것은 의존성 설명이며 DELETE/TRUNCATE 실행 지시가 아니다. 실제 운영 데이터가 들어간 DB의 reset은 별도 승인·백업·범위 검토가 필요하다.

## 4. 로컬 작업 경로

1. 로컬 전체 DB 백업과 별도 빈 로컬 DB 복원 검증을 먼저 한다. [로컬 migration 검토](LOCAL_AUTH_MIGRATION_REVIEW.md)의 절차를 사용한다.
2. 담당자가 로컬 인증 migration을 한 번 적용한다. 이번 Codex 작업에서는 적용하지 않는다. 테스트 회원이므로 지워도 되는 데이터라는 사실이 자동 삭제 허가를 뜻하지 않는다.
3. [Mock SMS E2E 절차](LOCAL_AUTH_INTEGRATION.md)를 따라 일반 가입·로그인·개인 API·refresh·logout 차단을 검증한다. 기존 테스트 계정의 phone/password를 임의 변환하지 않는다.
4. 로컬 회원과 기록은 계속 남겨 테스트한다. 로컬에서 데이터 삭제 없이 AWS export 단계에서 제외한다. 로컬 debug mock/데모/토큰을 AWS에 전달하지 않는다.

## 5. AWS 이전용 산출물 분리

세 산출물을 분리한다: (A) 접근 제한된 **로컬 복구용 전체 DB 백업**, (B) **구조 SQL**, (C) **허용된 6개 콘텐츠 테이블의 데이터 SQL**. 추천 파일은 별도 해시 manifest와 함께 보관한다. A에는 회원 정보가 있으므로 AWS에 전달하지 않는다. 전체 백업에 ignore-table을 걸어 복구 범위를 줄이지 않는다.

**구조 경로는 한 가지를 선택한다.** 현재 권장안은 새 빈 대상에 `scripts/schema.sql` → `scripts/migrations/20261004-auth.sql` 순서로 적용하는 것이다. schema.sql은 기존 13개 테이블의 base이며 auth migration이 추가 7개를 만든다. 콘텐츠 데이터에 emotion 5건이 포함되므로 reference-data.sql을 추가 실행하지 않는다. ID 충돌을 IGNORE/upsert로 숨기지 않는다. 실제 로컬 DDL이 base와 다르면 별도 schema delta 검토가 먼저다.

대안으로 인증 적용 후 actual DB를 `mysqldump --no-data`로 구조만 추출할 수 있다. 그 구조에 이미 auth가 있으면 base/auth migration을 다시 실행하지 않는다. 트리거·뷰·프로시저·이벤트와 DEFINER/권한, AUTO_INCREMENT, FK 세션 설정을 별도 검토한다. 전체 구조 dump를 무검토 실행하는 방식은 채택하지 않는다.

콘텐츠 데이터 export는 허용 목록 방식이다. 회원 테이블 제외 목록을 사용하는 전체 dump는 신규 테이블이 생겼을 때 누락 위험이 있다. 아래 명령은 미래 사용자가 실행할 예시이며 지금 실행하지 않는다. `$localDbPort/$localDbUser/$localDbName`은 실제 로컬 값, `$contentExportPath`는 저장소 밖의 기존 보안 디렉터리에 있는 **새 파일명**으로 설정한다. 비밀번호는 프롬프트 입력만 한다.

```powershell
if (Test-Path -LiteralPath $contentExportPath) { throw '새 export 파일명을 사용하세요' }
mysqldump.exe --host=127.0.0.1 --protocol=TCP --port=$localDbPort --user=$localDbUser --password --single-transaction --quick --no-tablespaces --set-gtid-purged=OFF --default-character-set=utf8mb4 --hex-blob --no-create-info --skip-triggers --skip-add-locks --skip-disable-keys --result-file=$contentExportPath $localDbName content genre ott_provider emotion content_genre content_ott
if ($LASTEXITCODE -ne 0) { throw 'export 실패; 적재 금지' }
Get-FileHash -LiteralPath $contentExportPath -Algorithm SHA256
```

앱/배치 쓰기와 동시 DDL을 중단하고 snapshot을 기록한 뒤 export한다. 파일의 INSERT 대상이 정확히 허용 6개 테이블인지, 회원 데이터·USE/CREATE DATABASE·DROP/DELETE/TRUNCATE·TRIGGER/루틴 실행문이 없는지 검토한다. mysqldump는 버전 주석 안의 SET FOREIGN_KEY_CHECKS/SQL_MODE 등 실행 가능한 세션 구문을 넣을 수 있다. **원본 export는 보존하고 검토 사본에서 FK 검사 비활성화 구문을 제거**하여 부모→자식 순서로 적재한다. FOREIGN_KEY_CHECKS=1로 다시 켜는 것만으로 이미 적재한 행을 재검사한다고 가정하지 않는다. 적재 순서는 content/genre/ott_provider/emotion → content_genre/content_ott이다. 필요하면 테이블별 데이터 파일로 분리하고 동일한 쓰기 중단 상태에서 export하여 일관성을 유지한다.

시스템 DB/mysql 권한 테이블·로컬 계정·인증/로그/덤프 전체·.env를 전송하지 않는다. 추가 테이블이 실제 inventory에 나타나면 자동 포함하지 말고 콘텐츠/회원 의존성을 검토하여 허용 목록을 갱신한다. 전체 추천 디렉터리를 삭제하거나 새로운 export로 기존 파일을 덮어쓰지 않는다.

## 6. 미래 대상 초기화/리허설 순서

1. 먼저 별도 **새 빈 로컬 staging DB**에 구조와 콘텐츠만 적재해 회원 0건 상태를 리허설한다. 현재 작업에서는 생성/적재하지 않는다.
2. schema → auth 구조 생성 → 콘텐츠 부모 → 연결 테이블 순으로 적재한다. 모든 FK/인덱스/생성 컬럼을 유지한다. 이전 실패 시 부분 대상은 격리하고 새 빈 대상에서 재시도한다. 원본 로컬 DB는 보존한다.
3. 아래 검증을 완료한 동일 산출물을 이후 별도 승인된 AWS 배포 작업에서 TLS/권한/대상 버전을 확인하고 RDS의 새 빈 DB에 적용한다. 이번에는 RDS 명령이나 접근을 수행하지 않는다.
4. 로컬 Windows lower_case_table_names=1에서 실제 이름은 소문자다. Linux/RDS에서도 소문자 user/content/연결 테이블 이름을 유지한다. 초기화된 서버의 대소문자 설정을 임의 변경하거나 Windows data 파일을 복사하지 않는다.
5. 새 DB의 빈 user는 기본 AUTO_INCREMENT로 시작할 수 있다. ID 시작값보다 회원/활동 0건과 FK 무결성이 조건이다. 신규 회원이 이전 테스트 ID와 같은 숫자를 받더라도 과거 세션·추천·기록·캐시가 재사용되면 안 된다. 운영 JWT/OTP secret은 로컬과 분리해 공급하고 개인 캐시도 이전하지 않는다.

## 7. 검증과 완료 조건

- 콘텐츠 6개 테이블의 COUNT와 PK 집합, 전체 컬럼 값을 source snapshot/staging/target 사이에 비교한다. 62/5/0건은 현재 참고값; 최종 snapshot manifest가 기준이다. 정렬된 PK 순서와 NULL/바이너리를 구분하는 직렬화로 파일 해시를 비교한다. COUNT 또는 MIN/MAX만으로 무손실을 판정하지 않는다.
- content_id, tmdb_id/type, 이미지 URL, release 정보, soft-delete 상태와 genre/OTT/emotion ID를 보존한다. 이미지 URL 보존은 실제 외부 이미지 접근 가능성 보장이 아니므로 별도 점검한다.
- 회원/기록/상태/추천/인증 14개 테이블 모두 0건: user, scene_record, overall_review, episode_record, episode_record_emotion, user_content_status, recommendation, user_social_account, auth_session, auth_refresh_token, auth_phone_challenge, auth_proof, auth_social_grant, auth_rate_limit.
- information_schema FK/컬럼/UNIQUE/CHECK/생성식을 승인 schema와 비교한다. 콘텐츠 연결 orphan은 0건이다. `scripts/preflight/check-content-only-target.sql`을 리허설의 인증 구조 생성 이후에 사용한다. 이 SQL은 SELECT만 포함한다.
- 회원이 없는 상태의 보호 API는 401이 정상이다. 공개 콘텐츠 조회는 작동해야 한다. 새 운영 회원에게는 이전 사용자의 기록/즐겨찾기/세션이 없어야 한다.
- 신규 회원 추천 행이 없을 때 homeService는 기존 인기 콘텐츠로 fallback한다. 추천 알고리즘/콘텐츠 feature·similarity 자산은 보존되어 있으며 개인 추천은 새 회원의 새 상호작용으로 재계산한다. 신규 회원 smoke 가입 자체는 회원 0건 조건을 바꾸므로 별도 staging에서 검증하고 배포 초기 DB에는 테스트 회원을 만들지 않는다.
- 실패 시 검증된 산출물로 새 빈 대상에서 다시 리허설한다. 원본/전체 백업/추천 파일을 유지하며 운영 DB의 자동 reset SQL은 제공하지 않는다.

현재 판정: **정책 및 분리 계획 준비 완료, export/리허설/AWS 실행 미수행**. 로컬 auth migration 승인 판단은 앞선 검토 문서를 따르며, 이 정책은 회원 보존 요구를 AWS 이전에서 제거할 뿐 로컬 데이터를 삭제하지 않는다.
