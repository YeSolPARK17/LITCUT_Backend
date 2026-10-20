# LITCUT AWS 이전 준비

> **2026-10-06 데이터 이전 정책 변경:** AWS는 회원 0건으로 시작한다. 콘텐츠/기준/연결 데이터만 이전하고, user·회원 기록·상태·리뷰·개인 추천·인증 데이터는 제외한다. 회원 테이블 구조와 FK는 유지한다. 이 문서의 전체 dump는 로컬 복구용이며 AWS에 그대로 복원하지 않는다. 실제 이전 범위와 초기화 순서는 [DB_TRANSFER_POLICY.md](DB_TRANSFER_POLICY.md)를 우선 적용한다. 아래 과거 구현/테스트 현황은 최신 인증 검토 문서를 함께 확인한다.

점검일: 2026-09-25. 상태: **PARTIAL** — 이전 계획에 이어 DB schema 파일 정합성, 운영 CORS, 서버 로그 보호를 정리했다. 현재 Node 테스트는 53개 통과. 실제 AWS 접속정보·리전은 미수령이며 인증/소유권, RDS TLS, 실제 DB 구축 검증은 남아 있다. 최신 상세 변경과 endpoint별 인증 분류는 14~17절을 참조한다.

이 문서의 배포·백업·복원 명령은 **계정 수령 후 담당자가 검토하여 실행할 절차**다. 이번 작업에서는 AWS CLI, AWS 리소스 생성·변경, RDS 접속, DB 변경, 백업 생성·삭제·덮어쓰기, Git commit/push를 수행하지 않았다. 기존 작업 파일, 실제 `.env`, 추천 알고리즘, Android 코드를 보존했다.

## 1. 현재 구조와 목표

```text
Android → HTTPS → EC2 Ubuntu [Nginx → Node.js/Express :3000]
                                      ↓ private VPC + verified TLS
                                  RDS MySQL :3306
```

Nginx/HTTPS/PM2는 이후 단계다. 최종 Android 공개 서비스에는 HTTPS가 필요하다. 현재 리전은 `NOT_SET`; 지원 사업의 허용 리전·예산·계정 권한을 먼저 확인한다.

| 위치 | 현재 역할 / 점검 결과 |
|---|---|
| `package.json`, `package-lock.json` | CommonJS, Express 5, mysql2, cors, swagger-jsdoc, swagger-ui-express. `npm start` → `node app.js`. Node 버전 고정 없음. lockfile 존재 |
| `app.js` | env 로드 → Express 구성 → 시작 시 env 검증 및 `SELECT 1` 성공 후 listen. PORT 기본 3000, HOST 기본 0.0.0.0 |
| `config/env.js` | 자체 `.env` 파서. 프로젝트 루트 파일을 절대 경로로 읽으며 이미 있는 프로세스 환경변수 우선. 따옴표 제거, 변수 보간·export·인라인 주석 지원 없음 |
| `config/db.js` | `mysql2/promise.createPool`, host/port/user/password/database 환경변수, waitForConnections=true, connectionLimit 기본 10. TLS 옵션 없음 |
| `config/security.js` | CORS 허용 목록·credentials, 기본 보안 헤더. production은 미설정/빈 값/잘못된 목록/wildcard를 fail-closed 처리. 개발 기본 permissive 동작 유지 |
| `routes/contentRoutes.js` | `/api` 아래 홈·콘텐츠·영상·감정·시청상태·기록 CRUD. 별도 인증/소유권 미들웨어 없음 |
| `controllers/` | contentController/recordController; DB 직접 접근 및 서비스 호출. 다수 오류 응답에 원문 error.message 사용 |
| `services/` | TMDB, 메모리 캐시, 홈 서비스. 캐시는 재시작 시 소실되고 프로세스 간 공유되지 않음 |
| `repositories/homeRepository.js` | 홈 조회 SQL. user 없으면 USER 테이블로 재시도하므로 실제 테이블 대소문자 점검 필요 |
| `swagger/index.js` | 실제 실행 중 사용되는 통합 명세. PUBLIC_BASE_URL 또는 상대 URL `/` |
| `swagger/swagger.js`, `recordSwagger.js` | 별도 명세 구성 파일, app의 주 명세로 사용되지 않음. 삭제하지 않음. swagger.js의 routes glob은 CWD 기준 |
| `scripts/generate-openapi.js`, `openapi.json` | 명세 파일 생성기 및 정적 산출물. 실행하면 기존 openapi.json을 덮어씀. 현재 정적 servers URL은 `/` |
| `utils/logger.js`, `utils/redact.js` | api.log/error.log 유지. route template·method·status·duration·서버 생성 request ID 기록. 쿼리/본문/헤더/원문 오류 제외 및 공통 마스킹 |
| `scripts/` | 기본 schema, 개별 ALTER/seed SQL 및 로컬 데모 전용 JS. 자동 이력 관리 migration 도구 없음 |
| `recommendation/` | preprocessing, mapping, algorithm, data/raw, data/processed, output, reports. 별도 오프라인 Python 작업; Express가 Python을 실행하지 않음 |
| `test/` | Node 기본 test runner, DB/API 모의 처리. 현재 53개 |

서버는 이미지 업로드/로컬 파일 저장 미들웨어 없이 URL 필드를 다룬다. EC2 영속 파일 저장으로 전환할 경로는 현재 발견하지 않았다. Android 소스는 이 저장소에 없어 Base URL 실제 파일명 및 secret 포함 여부는 확인 불가하다.

## 2. 실제 환경변수

새로운 애플리케이션 환경변수 이름을 만들지 않았다. 아래는 실제 코드에서 읽는 이름이다. `.env.example`의 빈 접속정보는 의도적인 미설정이며 복사만으로 서버가 시작되지 않는다.

| 이름 | 필요 조건 / AWS 입력 방법 |
|---|---|
| DB_HOST | 시작 필수. 수령한 RDS endpoint DNS 이름, 프로토콜/포트 제외 |
| DB_PORT | 시작 필수. 정수 1~65535, RDS 설정 포트(통상 3306) |
| DB_USER | 시작 필수. 전용 애플리케이션 계정. RDS master 사용 금지 |
| DB_PASSWORD | 시작 필수. 실제 비밀번호를 서버에서만 입력 |
| DB_NAME | 시작 필수. 복원·검증한 실제 DB 이름 |
| DB_CONNECTION_LIMIT | 선택, 기본 10. PM2 프로세스 수 × pool 크기를 RDS 연결 한도에 맞춤 |
| PORT | 선택, 기본 3000 |
| HOST | 선택, 기본 0.0.0.0. 동일 EC2 Nginx 뒤에서는 127.0.0.1 |
| PUBLIC_BASE_URL | 선택. `/`로 Swagger same-origin 사용 가능; 또는 실제 HTTPS origin(끝에 /api를 붙이지 않음). 시작 로그는 문자열 결합이라 `/` 설정 시 //api처럼 표시될 수 있으나 Swagger 요청에는 영향 없음 |
| CORS_ORIGINS | 쉼표로 나눈 정확한 http(s) origin. production에서 빈 값/미설정/잘못된 항목/wildcard는 교차 출처 허용 없음. URL path/query/credentials/trailing slash 제외 |
| CORS_CREDENTIALS | `true`만 활성화, 기본 false. 필요하지 않으면 false 유지 |
| TMDB_API_KEY | TMDB 콘텐츠 검색·상세 기능 필요. 서버 전용 |
| YOUTUBE_API_KEY | 더 이상 사용하지 않음(2026-10-20 YouTube 검색 대체 제거). 설정하지 않아도 됨 |
| LOG_DIR | 선택. 운영 시 프로세스 계정이 쓸 수 있는 절대 경로 권장 |
| LOG_FILE_ENABLED | `false`일 때만 파일 기록 해제, 기본 true |
| LOG_CONSOLE_ENABLED | `true`일 때 콘솔 기록, 기본 false |
| NODE_ENV | production CORS 및 데모 reset 안전장치에 사용. 운영은 production; 이것만으로 다른 데모 스크립트나 미인증 API를 막지 못함 |

파서에서 비밀번호 안의 `#`는 값의 일부로 유지되지만 줄 끝 주석도 값에 포함된다. 값 뒤에 주석을 붙이지 않는다. `.env`를 shell로 source하면 이 파서와 다른 해석이 생길 수 있으므로 Node의 기존 로더를 사용한다. `.env` 내용을 출력하거나 PM2 환경 전체를 공유하지 않는다.

## 3. AWS 호환성 및 공개 전 해결 사항

| 항목 | 분류 | 판단 / 후속 조치 |
|---|---|---|
| DB localhost/port/계정 하드코딩 | READY | 실제 pool은 모두 환경변수. DB_PORT 필수 검증 있음 |
| PORT/바인딩 | READY | 환경변수 및 기본값 지원. Nginx 사용 시 loopback으로 제한 |
| localhost 의존 | READY | 시작 안내 fallback, 개발 문서·테스트, 데모 안전장치에 한정. 런타임 DB 고정 없음 |
| Railway 코드·변수 | READY | 검색한 소스·설정에 Railway SDK/전용 변수/배포 파일 없음. 기존 PORT 등은 공통 설정이므로 유지 |
| 실제 Railway 서비스·변수 사용 상태 | CHECK_REQUIRED | 원격 계정 접근 안 함. DNS 전환·롤백 기간 종료 전 기존 서비스/변수 삭제 금지 |
| Windows 절대경로 / 전용 실행 명령 | READY | 앱·추천 실행 코드에서 발견하지 않음. npm scripts는 node 명령. PowerShell 실행 정책에는 npm.cmd 사용 |
| require 파일명 대소문자 | READY | 로컬 정적 검사에서 상대 require 경로 불일치 없음. Linux 실 실행은 계정 수령 후 |
| MySQL 테이블 대소문자 | CHECK_REQUIRED | user/USER fallback 존재. 실제 lower_case_table_names와 dump 식별자를 확인 |
| Swagger | READY | `/api-docs`, `/api-docs.json`; PUBLIC_BASE_URL 또는 `/`. AWS URL 하드코딩 불필요 |
| 오래된 API 문서 localhost 예시 | CHECK_REQUIRED | 예시일 뿐 실행 의존성 없음. API 소비자 문서는 실제 origin 확정 후 갱신 |
| Android Base URL | CHECK_REQUIRED | 별도 Android 저장소에서 확인. 서버 secret을 앱에 넣지 않음 |
| Linux 로그 경로 | READY | path.join 사용. CWD/권한/용량/로테이션은 운영에서 확인 |
| CORS 운영 기본값 | READY | production fail-closed 구현/검증. 실제 도메인이 정해지면 HTTPS 허용 목록 설정. 네이티브 Android에는 CORS가 인증 수단이 아님 |
| TLS로 EC2→RDS 연결 | NEEDS_CHANGE | 현재 pool에 ssl 없음. 계정 수령 후 공식 RDS CA·호스트 검증을 사용하는 mysql2 SSL 설정을 추가/테스트한 뒤 require_secure_transport 적용. TLS를 끄거나 rejectUnauthorized=false로 우회하지 않음 |
| 스키마 파일 정합성 | READY | 신규 base schema와 참조 seed 분리, 누락 컬럼·시청상태 정의 보정. 정적 검사 통과; 실제 DB 엔진 적용은 CHECK_REQUIRED |
| API 인증·권한 | NEEDS_CHANGE | userId 기반 API와 관리용 POST /contents에 인증 미들웨어 없음. 사용자 소유권·관리자 권한 검증을 공개 전 구현 |
| 서버 로그 비밀정보 보호 | READY | 원문 URL/오류/본문/헤더를 로그에서 제외, 공통 redaction 및 파일·콘솔 회귀 검증 완료. 기존 로그/외부 수집기/CLI는 별도 관리 |
| 클라이언트 오류 응답 | NEEDS_CHANGE | 컨트롤러의 원문 error.message 응답 계약은 이번에 유지. 공개 전 일반화 필요 |
| 추천 Python/데이터 | CHECK_REQUIRED | 상대 Path 및 __file__ 사용은 Linux 호환. Python 의존성 고정 파일 부재, 데이터 제공 여부·쓰기 권한·Linux 재현 확인 |
| health | READY | 기존 GET /health 재사용. DB를 매 요청 검사하지 않는 liveness endpoint |

런타임 DB 코드는 이미 환경변수 기반이어서 불필요하게 바꾸지 않았다. TLS 설정은 현재 지원하지 않으므로 이 문서를 그대로 실행하면 TLS 강제 RDS에 앱이 연결되지 않는다. 공개 배포 전 수정·검증이 필요한 명시적 선행 조건이다. [RDS TLS 강제 설정](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/mysql-ssl-connections.require-ssl.html), [mysql2 SSL 옵션](https://sidorares.github.io/node-mysql2/docs/examples/connections/create-connection)

## 4. DB 구조와 데이터 분류

`scripts/schema.sql`: InnoDB, utf8mb4 / utf8mb4_unicode_ci. 다음 13개 테이블을 생성한다.

`user`, `content`, `genre`, `ott_provider`, `emotion`, `content_genre`, `content_ott`, `scene_record`, `overall_review`, `episode_record`, `episode_record_emotion`, `recommendation`, `user_content_status`.

FK는 사용자·콘텐츠·장르·OTT·감정/기록 연결을 참조하며 기본 schema는 ON DELETE RESTRICT. UNIQUE, soft-delete, stored generated column, recommendation score CHECK가 있다. CHECK 실제 강제는 MySQL 8.0.16 이상 특성과 관련되므로 원본 버전/SQL mode와 목표 버전을 대조하고 지원 중인 RDS MySQL 버전에서 복원 리허설한다. 현재 로컬 서버 버전은 연결 실패로 미확인이다. [MySQL CHECK 문서](https://dev.mysql.com/doc/refman/8.0/en/create-table-check-constraints.html)

| 파일/항목 | 주의점 |
|---|---|
| schema.sql | CREATE DATABASE/USE 없음. 신규 빈 DB 전용 CREATE TABLE, FK 체크 유지, 참조 seed 분리. 기존 테이블이 있으면 오류 발생; migration 대체용 아님 |
| add-content-extra-fields.sql | release_date/popularity/vote_average는 base에 반영 완료. 기존 DB에서 세 컬럼이 모두 없을 때만 선택 적용, 중복 실행 금지 |
| recommendation.updated_at | base에 NULL 기본값 및 ON UPDATE 추가. 별도 migrations/add-recommendation-updated-at.sql은 누락된 복원 대상 전용. 과거 created_at 정렬 보존. 추천 로직 변경 없음 |
| create-user-content-status.sql | 과거 PK/시간/FK 불일치와 `tj`를 확인하여 canonical 정의로 보정. 테이블 자체가 없을 때만 사용. 옛 테이블 변환용이 아님 |
| add-user-content-favorite.sql | 현재 schema에 이미 있는 is_favorite 추가문. 실제 컬럼 유무 확인 후에만 필요 여부 결정 |
| add-emotion-chip-image-url.sql | 현재 schema에 이미 있는 chip_image_url 추가문. 중복 실행 금지 |
| seeds/reference-data.sql | 새 빈 DB에 필요한 emotion 1~5만 INSERT. demo 사용자 없음. 충돌 시 실패 |
| sync-emotions.sql | 기존 maintenance upsert로 보존. 다른 의미로 ID를 쓰는 DB에 무검토 실행 금지; 새 DB seed로 사용하지 않음 |
| migrate_local_demo_support.js | 로컬 호스트에서만 is_favorite 추가. 운영 migration 아님 |
| seed_demo_data.js | 로컬 demo 사용자·기록 생성. 특정 콘텐츠와 emotion이 있어야 함. 운영 필수 seed 아님 |
| reset_demo_records.js | 로컬 특정 기록 삭제 및 외부 임시 백업 생성 코드. dry-run 포함 이번 이전 작업에서 실행하지 않음 |

필수 기준 데이터는 emotion ID/이름의 일치다(조회 fallback만으로 FK 대상 행이 생성되지는 않음). 콘텐츠 목록·필터에는 content/genre/ott_provider 및 연결 데이터가 필요하다. 사용자 기록 기능에는 실제 user와 관련 FK 대상이 필요하다. 기존 서비스 데이터를 이전하면 사용자·기록·상태·연결 테이블과 ID를 일관되게 보존한다. recommendation은 비어도 인기 콘텐츠 fallback이 있으나 개인화 준비 완료를 뜻하지 않는다.

demo 계정/기록, synthetic_user_interactions, Kaggle synthetic 프로필, 테스트 추천 CSV는 운영 필수 데이터가 아니다. 테스트용과 실제 사용자 데이터의 분리 기준을 먼저 정하고, **원본 DB에서 삭제하지 말고** 별도 대상 DB/복사본에서 정제 계획을 검토한다. 추천 데이터의 라이선스·개인정보도 실제 배포 범위에 맞춰 확인한다.

## 5. 계정 수령 후 AWS 리소스 설정 순서

1. 지원 사업 AWS 계정·IAM 권한·MFA·예산 알림·허용 리전 확인. 리전/EC2 크기/RDS 크기/가용성·백업 보존 정책 결정.
2. 같은 VPC에 EC2와 RDS 배치. RDS DB subnet group은 적어도 두 AZ의 private subnet으로 구성. EC2에는 SSH/패키지 다운로드/외부 API 통신 경로 확보.
3. EC2 Ubuntu LTS 생성. 키 파일은 저장소 외부에서 제한된 권한으로 보관. 보안 그룹: 22는 관리자 IP만; 80/443은 공개 전환 시 허용; 3000은 공개하지 않고 SSH 터널로 점검.
4. RDS MySQL 생성: public access 비활성, 저장 암호화, 자동 백업·삭제 보호 설정. 원본 버전/charset/collation/SQL mode/시간대/lower_case_table_names 호환 확인. TLS 구현 준비 후 강제 설정.
5. RDS SG의 TCP 3306 source는 **EC2 SG**로 제한. 0.0.0.0/0 금지. EC2 outbound, NACL, DNS도 확인. [AWS 보안 그룹 안내](https://docs.aws.amazon.com/AmazonRDS/latest/gettingstartedguide/security-groups.html)
6. RDS master는 DB 생성·복원/관리용으로 분리. 앱에는 해당 DB의 필요한 SELECT/INSERT/UPDATE/DELETE만 부여하고 DDL/GRANT 권한 제외. 실제 계정과 비밀번호는 관리 도구의 안전한 입력 흐름으로 등록.
7. 테스트용 빈 DB에 복원 리허설 → 기능/무결성 검증 → 쓰기 중단 시간 합의 → 최종 이전 순서로 진행.

## 6. 안전한 MySQL 이전 절차

### 원본·기존 백업 확인 (Windows 로컬, 수령 후)

프로젝트 외부 백업 경로는 담당자가 지정한다. 기존 파일의 목록/크기/일시/SHA256을 읽기 전용으로 확인하고 원본을 덮어쓰지 않는다. 이번 작업에서는 외부 백업을 검색·생성하지 않았다. 아래 `<...>`는 입력 위치 표시이며 실제 값이 아니다.

```powershell
mysql.exe --host=127.0.0.1 --port=3306 --user='<local user>' --password '<source database>'
```

접속 후 실행할 읽기 전용 SQL:

```sql
SELECT VERSION(), DATABASE(), @@sql_mode, @@time_zone,
       @@lower_case_table_names, @@character_set_server, @@collation_server;
SELECT TABLE_NAME, ENGINE, TABLE_COLLATION
FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE();
SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, EXTRA
FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()
ORDER BY TABLE_NAME, ORDINAL_POSITION;
SELECT TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
FROM information_schema.KEY_COLUMN_USAGE
WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL;
SHOW TRIGGERS;
SHOW CREATE TABLE content;
SHOW CREATE TABLE recommendation;
SHOW CREATE TABLE user_content_status;
```

13개 테이블 및 실제 추가 테이블 각각 정확한 COUNT(*)를 기록한다(TABLE_ROWS는 InnoDB 추정치). 사용자 내용이나 비밀번호를 문서/로그에 복사하지 않는다. routines/events/views/DEFINER가 존재하는지도 관리자와 확인한다.

### 새 dump가 필요한 경우에만 (Windows 로컬, 승인된 백업 위치)

모든 대상 테이블이 InnoDB인지 먼저 확인한다. 최종 dump 동안 원본 앱·배치·Android 쓰기와 DDL을 중단한다. `--single-transaction`은 InnoDB 일관성에 사용하며 비트랜잭션 테이블이나 동시 DDL까지 보호하지 않는다. [AWS dump 안내](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/mysql-importing-data-reduced-downtime.html)

```powershell
$backupRoot = Read-Host '이미 승인된 백업 폴더의 절대 경로'
if (-not (Test-Path -LiteralPath $backupRoot -PathType Container)) { throw '백업 폴더 확인 필요' }
$dumpPath = Join-Path $backupRoot ('litcut-' + [guid]::NewGuid().ToString('N') + '.sql')
if (Test-Path -LiteralPath $dumpPath) { throw '기존 파일 덮어쓰기 금지' }
mysqldump.exe --host=127.0.0.1 --port=3306 --user='<local backup user>' --password --single-transaction --quick --no-tablespaces --set-gtid-purged=OFF --default-character-set=utf8mb4 --skip-add-drop-table --result-file="$dumpPath" '<source database>'
if ($LASTEXITCODE -ne 0) { throw 'dump 실패: 파일 보존, 복원에 사용하지 말 것' }
Get-FileHash -LiteralPath $dumpPath -Algorithm SHA256
```

PowerShell의 `>`로 SQL을 저장하지 않는다(인코딩 변환 방지). dump 파일은 개인정보·password 필드를 포함할 수 있으므로 저장소 밖에서 접근 제한/암호화/보존기한을 적용한다. 암호를 명령행 인수로 넣지 않고 `--password` 프롬프트로 입력한다. 시스템 DB와 MySQL 사용자/권한 테이블은 복사하지 않는다.

dump에는 기본적으로 트리거가 포함될 수 있다. routines/events는 기본 누락 가능하므로 실제 존재·사용 여부를 확인해 별도 검토된 export/import 계획에 포함한다. DEFINER/GTID/권한 관련 문장은 RDS에서 실패할 수 있으므로 원본 백업을 편집하지 않고 별도 검토 사본에서 조정한다. 기존 백업에 DROP/USE/CREATE DATABASE가 들어 있을 수 있으므로 대상 DB 선택만 믿지 말고 실행 전 내용을 검토한다.

### EC2에서 테스트 RDS로 복원 (Ubuntu, 수령 후)

승인된 암호화 전송 방법(SCP 등)으로 dump를 EC2의 제한된 디렉터리에 복사하고 원본과 SHA256을 대조한다. RDS는 공개하지 않고 EC2에서 접근한다. 공식 RDS CA bundle을 검증하여 저장한다. 앱의 TLS 구현과 별개로 mysql CLI도 서버 인증을 검증한다.

```bash
chmod 600 /home/ubuntu/migration/approved-dump.sql
sha256sum /home/ubuntu/migration/approved-dump.sql
mysql --host='<actual RDS endpoint>' --port=3306 --user='<migration user>' --password --ssl-mode=VERIFY_IDENTITY --ssl-ca='/path/to/verified-rds-ca.pem' '<empty target database>'
```

이후 MySQL 세션에서 대상과 빈 상태를 먼저 확인한다.

```sql
SELECT @@hostname, DATABASE(), VERSION();
SHOW STATUS LIKE 'Ssl_cipher';
SHOW TABLES;
```

대상이 확인된 **새 빈 DB**일 때만 세션의 `SOURCE /home/ubuntu/migration/approved-dump.sql;`로 복원한다. 사전에 관리자가 utf8mb4/utf8mb4_unicode_ci로 빈 DB를 생성한다. 기존 production DB에는 덮어쓰지 않는다. 실패 시 부분 복원 DB를 서비스에 연결하지 않고 보존하여 원인을 조사한 뒤 별도 새 DB로 재시도한다.

dump 복원과 schema/ALTER 파일 일괄 실행을 혼용하지 않는다. 복원 후 실제 DDL과 애플리케이션 요구 컬럼을 대조하고 필요한 migration만 개별 검토한다. clean install은 정리된 schema.sql → seeds/reference-data.sql 순서다. 신규 구축에 ALTER 파일을 추가 실행하지 않는다. 구체적인 선택 조건은 [SQL 사용 규칙](../scripts/README.md)에 정리했다.

검증: 정확한 테이블별 행 수, PK/UNIQUE/auto_increment, FK orphan(LEFT JOIN으로 참조 누락 검사), enum, CHECK, soft-delete/generated column, 한글·이모지, 날짜/시간, emotion 매핑을 대조한다. FK_CHECKS를 다시 켜는 것만으로 기존 orphan이 검증되지는 않는다. dump 파일 hash 일치는 전송 검증이고 DB 데이터 일치 검증을 대체하지 않는다.

최종 전환은 쓰기를 멈춘 뒤 최종 dump·복원·검증하고 한 환경만 쓰기 가능하게 한다. 중단 없는 동기화가 필요하면 별도 복제/DMS 계획을 수립한다. 이번 소규모 이전 절차에 임의로 복제를 추가하지 않는다.

## 7. EC2 애플리케이션 준비 및 시작

### Windows 로컬

```powershell
ssh -i '<key file outside repository>' ubuntu@<actual EC2 address>
```

### Ubuntu EC2

```bash
sudo apt-get update
sudo apt-get install -y git ca-certificates curl xz-utils mysql-client nginx
```

Node.js는 배포 시 지원 중인 Node 24 LTS의 검증된 패치를 사용한다. 현재 로컬 검증 버전은 24.14.1이다. [공식 Node 배포/설치 안내](https://nodejs.org/en/download), [지원 일정](https://github.com/nodejs/Release)을 확인해 EC2 CPU 아키텍처와 맞는 공식 binary를 설치한다. 다운로드 파일·서명/체크섬 검증 후 승인된 경로에 설치하고 PATH를 설정한다. Ubuntu 기본 apt nodejs가 요구 버전이라고 가정하지 않는다.

```bash
node --version
npm --version
git clone '<actual repository clone URL>' LITCUT_Backend
cd LITCUT_Backend
git status --short
npm ci
npm test
```

이번 작업 시작 시 이미 많은 파일이 수정 상태였고 recommendation은 미추적이었다. `git clone`에는 로컬 미반영 파일이 들어가지 않는다. 배포 담당자는 별도 검토된 release에 필요한 변경·파일이 포함되는지 확인해야 한다. 이번에는 stage/commit/push하지 않았다.

처음 배포에만 다음을 실행한다. 기존 `.env`가 있으면 덮어쓰지 않는다.

```bash
test -e .env || (umask 077; cp .env.example .env)
chmod 600 .env
nano .env
```

실제 RDS 값/외부 API key/HTTPS origin/허용 origin을 입력한다. HOST=127.0.0.1, PORT=3000으로 Nginx 뒤에 바인딩한다. 로그 경로·권한·보존·로테이션을 결정한다. TLS pool 구현·실제 schema 적용 검증·인증/권한 등 3절 선행 조건 완료 후에만 공개 전환한다.

```bash
node -e "const e=require('./config/env');e.loadEnv();e.validateEnv();console.log('Required DB settings present');"
npm start
```

별도 SSH 터미널에서:

```bash
curl --fail --silent http://127.0.0.1:3000/health
curl --fail --silent http://127.0.0.1:3000/api-docs.json > /dev/null
curl --fail --silent -L http://127.0.0.1:3000/api-docs/ > /dev/null
```

시작 시 `SELECT 1`을 통과해야 한다. `/health`는 `{ "status": "ok", "message": "LITCUT backend is running" }`이며 시작 후 DB 장애까지 판별하지 않는다. DB readiness와 실제 API 점검은 별도로 한다. 읽기 테스트에도 `/api/contents?query=...`는 TMDB 결과를 DB에 저장할 수 있으므로 운영에 대한 단순 읽기 검사로 취급하지 않는다.

## 8. PM2, Nginx, HTTPS

### PM2 (Ubuntu EC2, 후속 단계)

검증된 PM2 버전을 정해 설치하고 버전을 배포 기록에 남긴다. Node 설치 방식에 맞는 npm global 경로를 사용한다. 앱은 root로 실행하지 않는다. 최초 foreground 서버를 Ctrl+C로 종료한 후:

```bash
npm install --global pm2@<approved-version>
pm2 start app.js --name litcut-backend --cwd /home/ubuntu/LITCUT_Backend --time
pm2 status
pm2 startup systemd -u ubuntu --hp /home/ubuntu
# 위 명령이 출력하는 실제 systemd 등록 명령을 검토하여 실행
pm2 save
```

단일 프로세스로 시작한다. restart 및 재부팅 복구, SIGTERM 종료 시간과 요청 처리 완료 여부를 확인한다(현재 별도 graceful shutdown 구현 없음). 환경변수 변경 시 `pm2 restart litcut-backend --update-env`; 기존 프로세스 환경변수가 `.env`보다 우선하므로 중복 설정을 정리한다. PM2 dump와 로그도 민감정보 저장 위치로 관리한다. 파일 로그와 PM2 로그 각각 용량/보존/로테이션 설정이 필요하다. [PM2 startup/save 안내](https://pm2.keymetrics.io/docs/usage/startup/)

### Nginx 방향 (Ubuntu EC2)

실제 도메인이 확정된 뒤 아래 템플릿을 별도 사이트 설정으로 작성한다. `<actual-domain>`은 치환 전까지 유효 설정이 아니다.

```nginx
server {
    listen 80;
    server_name <actual-domain>;

    # $request에는 query string이 포함될 수 있음. 로그 마스킹/보존 정책 확정 전.
    access_log off;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

`proxy_pass`에 `/api`를 덧붙이지 않는다. `/api-docs/`와 자산, `/api-docs.json`, `/health`도 그대로 전달된다. `sudo nginx -t` 성공 후 `sudo systemctl reload nginx`. Swagger UI와 JSON은 모두 관리자 네트워크/IP allowlist 또는 별도 인증으로 보호한다. health는 비밀정보를 반환하지 않는다. [PM2/Nginx 공식 예시](https://pm2.keymetrics.io/docs/tutorials/pm2-nginx-production-setup/)

현재 Express는 trust proxy를 설정하지 않아 TLS 종료 뒤 req.protocol 기반 루트 페이지 링크가 http로 보일 수 있다. 프록시 구성을 확정한 후 loopback 프록시만 신뢰하도록 최소 수정/검증한다. 무조건 `trust proxy=true`를 적용하지 않는다. logger에서는 forwarded 헤더 기록을 제거했으며 Nginx도 전달 헤더를 덮어쓰고 Node 직접 접근을 차단한다.

### HTTPS 방향

보유 도메인과 고정 주소 전략(Elastic IP 또는 별도 로드밸런서)을 결정하고 DNS를 연결한다. 직접 EC2 Nginx 종료 방식이면 [Certbot 공식 안내](https://certbot.eff.org/instructions)를 따라 Ubuntu/Nginx에 맞는 설치·인증서 발급·자동 갱신을 수행한다. HTTP→HTTPS 리다이렉트, 인증서 체인, 갱신 dry-run을 검증한 뒤 Android에서 사용한다. 이 단계는 이번에 실행하지 않았다. 인증서 발급 전 무작정 443 SSL 블록을 활성화하지 않는다.

## 9. Android와 Swagger 확인

Android 저장소의 Retrofit/OkHttp 생성부, BuildConfig/build.gradle(.kts), 리소스, Network Security Config에서 BASE_URL/baseUrl/localhost/10.0.2.2/Railway 주소를 검색한다. 현재 백엔드 저장소만으로 실제 파일 위치를 특정할 수 없다.

기존 endpoint 선언에 `/api`가 포함되는지 확인하고 base URL을 실제 `https://<domain>/` 또는 `https://<domain>/api/`로 맞춘다(Retrofit trailing slash 포함). `/api/api` 중복을 피하고 MOVIE/DRAMA 대소문자를 유지한다. TMDB ID를 받는 상세 API와 내부 content_id를 받는 기록 API를 혼동하지 않는다. 서버 전용 DB/TMDB/YouTube secret을 앱에 복사하지 않는다. 릴리스 앱의 cleartext 허용 설정 및 디버그 URL 잔존 여부도 확인한다.

Swagger는 `https://<domain>/api-docs/` 및 `/api-docs.json`을 확인한다. `PUBLIC_BASE_URL=/`이면 접속 origin을 사용한다. 실제 HTTPS origin을 설정해도 된다. 이전 localhost origin이 `.env`에 남아 있으면 Try it out이 잘못된 서버로 향한다. PUBLIC_BASE_URL은 시작 시 읽으므로 변경 후 재시작한다. 명세 생성이 필요할 때만 `npm run docs:openapi`를 사용한다.

## 10. 추천 실행 범위

Python은 Express 필수 의존성이 아니다. Node 홈 서비스는 DB recommendation 또는 인기 콘텐츠를 읽으며 Python CSV를 자동 반영하지 않는다. PM2 시작 명령에 추천 배치를 붙이지 않는다.

별도 분석 실행점: `recommendation/preprocessing/test_preprocess.py`(이름과 달리 CSV/보고서를 쓰는 처리 스크립트), `mapping/build_content_mapping.py`, `build_drama_secondary_mapping.py`, `analyze_drama_unmatched.py`, `algorithm/build_content_features.py`, `content_recommender.py`, `user_personalized_recommender.py`, `build_kaggle_synthetic_users.py`, `evaluate_kaggle_personalization.py`, `tune_rating_weights.py`.

`Path(__file__).resolve()` 기반 경로이며 Node bridge를 subprocess의 `node`로 실행한다. mapping과 personalization bridge는 `.env`/공통 pool을 사용해 DB를 SELECT하지만 데이터·보고서를 출력한다. mapping은 TMDB 외부 요청도 사용한다. synthetic 옵션이 있어도 DB 미접속이라고 단정하지 않는다. 분석 실행은 원본 데이터/백업과 분리한 작업 복사본에서만 진행한다.

현재 Python 3.12.10 환경의 numpy/pandas/scipy/scikit-learn을 사용하며 requirements/lock 파일은 없다. Linux 분석이 필요할 때 검증된 버전으로 venv/의존성 고정, 데이터 파일 대소문자, 전체 데이터 제공 범위·쓰기 권한·메모리를 확인한다. 기존 테스트는 특징 CSV를 다시 쓰므로 원본 recommendation 대신 임시 복사본에서 `python -B -m unittest discover -s recommendation/algorithm -p 'test_*.py'`를 실행한다. 전처리 스크립트는 테스트 discovery 대상이 아니며 이번에 실행하지 않았다.

## 11. 보안 체크리스트

- [x] `.env`, `.env.*`는 ignore, `.env.example`만 예외. 실제 `.env`는 현재 Git 추적 대상 아님.
- [x] 현재 소스에서 실제 `.env`의 비밀값과 일치하는 문자열 및 대표 API key/private key 패턴을 검사: 일치 발견 없음. 예제/테스트 key와 데모 password는 운영 자격증명이 아님.
- [x] 로컬에서 확인 가능한 3개 Git commit에서 `.env` 추적 및 현재 비밀값 일치 검사: 발견 없음. 과거에 쓰던 다른 비밀값·원격의 삭제된 branch/로그까지 안전함을 보증하지 않음. history 수정 안 함.
- [ ] Android 서버 secret 포함 여부는 Android 저장소에서 별도 확인.
- [x] production wildcard/잘못된 목록 fail-closed. 실제 도메인 수령 후 CORS_ORIGINS에 허용 origin 명시.
- [ ] 공개 API 인증, record 소유권, 관리자 endpoint 접근제어 구현.
- [ ] Swagger 자체 명세에 실제 비밀값 발견 없음. UI/JSON은 현재 공개되어 있고 쓰기 기능을 실행할 수 있어 운영 접근제어 필요.
- [x] 서버 logger의 query/본문/헤더/원문 message/stack 기록 제거, 민감 키·설정된 비밀값 redaction 적용. 파일/콘솔 검증 완료.
- [ ] DB/외부 API 오류를 클라이언트에 원문 노출하지 않도록 개선. 현재 응답 계약은 유지.
- [ ] 기존 logs의 과거 내용 전체는 감사·수정하지 않음. PM2/Nginx/백업/추천 CLI 출력은 별도 보존·권한 관리.
- [ ] EC2→RDS TLS 인증서/호스트 검증, 최소 DB 권한, private RDS, 관리자 SSH 제한.
- [ ] 이미 유출된 비밀값이 나중에 발견되면 값 대신 [REDACTED]로 보고하고 발급처에서 교체. history 변경은 별도 계획으로 수행.

## 12. 이번 검증 결과와 배포 후 체크리스트

이번 추가 보안 검증 환경: Windows, Node v24.14.1. 아래 실제 로컬 DB 실패와 Python 결과는 최초 이전 점검 기록이다. 이번 추가 작업에서는 DB 접속을 전혀 시도하지 않았고 추천 테스트를 재실행하지 않았다.

| 검증 | 결과 |
|---|---|
| npm test | npm.cmd test: 기존 33개 + 추가 20개 = 53 passed / 0 failed |
| env 검증/pool 옵션 로딩 | synthetic 환경변수 및 mysql2 모의 createPool로 통과. 실제 DB 접속 없음 |
| 실제 로컬 server startup | 실패: 로컬 MySQL SELECT 1이 ECONNREFUSED. DB 서비스 시작/설정 변경하지 않음 |
| DB 모의 startup | 통과. 시작 SELECT 1 호출 확인; 실제 DB 연결 성공을 의미하지 않음 |
| HTTP health/Swagger | DB 모의 상태에서 /health, /api-docs/, swagger-ui.css, swagger-ui-init.js, /api-docs.json 모두 200 |
| RDS / EC2 / Linux | 미실행; 계정 미수령 |
| recommendation 단위 테스트 | 최초 점검에서 임시 복사본 20 passed / 0 failed. 이번에는 추천 코드/데이터 변경·재실행 없음 |
| CORS / log redaction | production 비정상 설정 11종과 개발/허용 origin/native 요청, 파일·콘솔 마스킹 통과 |

배포 후:

- [ ] TLS 적용 DB 연결 및 SELECT 1 성공, 연결 종료/재연결/장애 동작 확인.
- [ ] 원본/대상 DDL·행 수·무결성·한글·시간대 일치, 데모와 운영 데이터 구분.
- [ ] 53개 Node 테스트 및 Linux에서 해당 release 재검증.
- [ ] /health, Swagger UI·정적 자산·JSON, HTTPS Try it out 점검.
- [ ] 홈, 감정, 필터, 시청상태, 즐겨찾기, 각 기록 CRUD를 별도 테스트 사용자로 점검(운영 데이터로 시험 금지).
- [ ] TMDB/YouTube key와 outbound HTTPS 동작, rate/quota 확인.
- [ ] 비인증/다른 사용자 접근 차단, 민감정보 로그·오류 노출 없음.
- [ ] PM2 재시작/재부팅 복원, Nginx 502 없음, 인증서 자동 갱신 확인.
- [ ] Android 릴리스 빌드 HTTPS 통신과 API 경로/ID 계약 검증.
- [ ] 백업 복원 리허설 및 롤백 담당자/중단 기준 합의.

## 13. 롤백

전환 전 기존 Railway/로컬 서비스 설정과 검증된 release를 보존한다. 기존 서비스가 현재 동작하는지는 별도 확인한다. DB 구조 변경은 되돌림 SQL을 추측해 실행하지 않고 이전 백업/RDS snapshot으로 별도 인스턴스를 복원한다.

RDS에 새 쓰기가 없으면 대상 앱을 멈추고 이전 release·DB·DNS/API origin으로 복귀한다. 쓰기가 이미 생겼으면 양쪽 쓰기를 모두 멈추고 신규 데이터 차이를 보존·대조해 복구 계획을 승인한 뒤 재개한다. 과거 dump 덮어쓰기로 신규 기록을 없애지 않는다. Android에 배포된 Base URL은 DNS처럼 즉시 바뀌지 않으므로 안정적인 도메인 전환을 우선 설계한다. DNS TTL/캐시·이전 앱 버전 사용자를 고려한다.

실패한 대상 DB·백업·로그는 조사와 보존 정책 확인 전 삭제하지 않는다. 기존 Railway 서비스·변수/branch도 이 준비 작업에서 제거하지 않는다.

## 14. Database Schema — 이번 정리 범위

**RDS_READY_SCHEMA: YES (파일 준비 및 정적 계약 검사 기준; MySQL 적용 성공을 의미하지 않음).**

A(schema.sql), B(개별 SQL), C(Node 컨트롤러/홈 repository/추천 DB bridge)를 대조했다. content의 release_date/popularity/vote_average, recommendation.updated_at 누락을 보정하고 user_content_status의 PK·generated active key·시간·soft-delete·favorite·FK를 canonical 정의에 맞췄다. `tj` 실행 토큰은 제거했다. 기존 SQL 파일은 삭제하지 않고 적용 조건과 과거 문제를 주석으로 남겼다.

새 빈 DB의 순서는 `scripts/schema.sql` → `scripts/seeds/reference-data.sql`이다. 기존 dump를 복원하는 경로에서는 base를 다시 실행하지 않고 actual DDL 차이에 따른 선택형 delta만 검토한다. [scripts/README.md](../scripts/README.md)에 migration 순서, 부분 적용/옛 시청 상태 테이블에서 중단할 조건, 필수 참조 데이터와 demo/test 데이터 구분을 기록했다.

추가 발견: canonical OTT 테이블이 존재해도 기존 platform 필터는 다른 이름의 optional 테이블만 검사해 필터를 무시할 수 있었다. contentController에 기존 `content_ott`/`ott_provider` JOIN fallback을 추가했고 목록과 COUNT 쿼리 모두에 적용되는지 테스트했다. 새로 중복 OTT 테이블을 만들거나 추천 로직을 변경하지 않았다.

추천 updated_at이 생기면 기존 오류 fallback 대신 원래 recommendation 조회가 성공할 수 있다. 이는 누락 schema 보정의 기대 효과이며 추천 알고리즘 변경은 아니다. 실제 추천 행의 deleted_at 정책 등은 인증 전환과 함께 별도 검토한다. DB migration 자체를 실행하지 않았으므로 기존 데이터에 변화는 없다.

## 15. CORS — 개발과 운영

| 설정 | development/미설정 NODE_ENV | NODE_ENV=production |
|---|---|---|
| CORS_ORIGINS 없음 또는 빈 문자열 | 기존 permissive fallback 유지 | 교차 출처 허용 없음 |
| `*` 또는 valid origin과 `*` 혼합 | 기존 wildcard 동작 유지 | 전체 목록 fail-closed |
| 잘못된 origin 포함 | 기존 정확 문자열 비교 | 전체 목록 fail-closed |
| 정확한 http(s) origin 목록 | 목록과 정확히 일치하는 origin 허용 | 목록과 정확히 일치하는 origin 허용 |
| Origin 헤더 없는 요청 | 유지 | 유지 (Android/native/서버 요청) |

운영 목록의 각 항목은 `new URL(value).origin === value`인 http(s) origin이어야 한다. userinfo/password, path, query, fragment, trailing slash, wildcard host, `null`, 다른 URL scheme은 거부한다. 대소문자/default port 등도 URL의 canonical origin과 일치하게 입력한다. 쉼표 앞뒤 공백은 제거한다. 운영 서비스에는 실제 HTTPS origin을 사용한다.

도메인이 없으면 production에서 CORS_ORIGINS를 비워 두어도 된다. 서버 시작/Android는 유지되고 교차 출처 브라우저 접근만 허용하지 않는다. 같은 origin으로 제공되는 Swagger는 CORS 없이 동작한다. 다른 origin에서 Swagger/web을 쓸 때 실제 origin을 목록에 등록하고 서버를 재시작한다. `.env.example`에는 개발 origin 예시만 있으며 실제 `.env`는 수정하지 않았다.

**fail-closed는 CORS 응답 헤더를 내보내지 않는다는 뜻이다. HTTP 요청 자체를 거부하거나 소유권을 검증하는 기능이 아니다.** 브라우저의 단순 요청이나 네이티브 클라이언트는 서버까지 도달할 수 있다. CORS를 인증·CSRF 보호로 대체하지 않는다. [Express CORS 공식 설명](https://expressjs.com/en/resources/middleware/cors/)

## 16. Logging Security

기존 api.log/error.log 및 콘솔 옵션은 유지했다. 기록 직전 공통 redaction을 적용하고, 식별이 어려운 임의 secret/개인정보를 놓치지 않도록 로그에 넣는 필드를 먼저 줄였다.

- 유지: timestamp, level, event, HTTP method, **route template 경로**, status code, durationMs, 서버 생성 UUID requestId, 제한된 오류 code.
- 제외: 전체 originalUrl/query string(알려지지 않은 query 이름도 포함), 요청/응답 body, Authorization/Cookie 및 기타 헤더, user-agent, 클라이언트 forwarded IP, 원문 error.message/stack/cause/sql, 응답 오류 메시지.
- 경로는 `/api/contents/:contentId/records`처럼 ID 값 없는 template이다. 미매칭 route나 JSON 파싱 오류는 `[UNMATCHED_ROUTE]`가 될 수 있다. API query를 포함하는 `/api?...`도 로그 대상으로 인식한다.
- 클라이언트가 준 X-Request-Id는 로그에 복사하지 않는다. 새 UUID를 응답 X-Request-Id에 제공한다. 기존 요청 ID의 그대로 반환을 기대하는 외부 도구가 있다면 새 ID로 연동한다.
- 공통 `utils/redact.js`: 대소문자/underscore/hyphen을 정규화해 authorization, cookie, password/passwd, secret, token/accessToken/refreshToken, apiKey/API_KEY, credential 키를 재귀 마스킹한다. 배열·순환 참조를 처리하고 원본 객체를 수정하지 않는다.
- 설정된 TMDB_API_KEY/YOUTUBE_API_KEY/DB_PASSWORD 등 secret 환경변수 값과 URL 인코딩 값, Bearer/Basic, 문자열 내 이름 붙은 비밀값, URL userinfo를 마스킹한다. 실제 Error 객체는 code만 남기고 message를 `[REDACTED]` 처리한다. 라벨 없는 임의 문자열의 모든 비밀을 찾아낼 수 있는 함수는 아니므로 raw request/error를 전달하지 않는 정책이 우선이다.
- 파일 기록 실패의 stderr와 서버 시작 실패도 원문 Error를 출력하지 않고 code만 출력한다. env 검증 상세는 별도 검증 명령으로 확인하며 secret 값은 출력하지 않는다.

HTTP 응답 계약은 유지했으므로 컨트롤러가 반환하는 원문 `error.message`는 아직 클라이언트에 노출될 수 있다. 이번 로그 보호가 API 오류 응답까지 안전하게 바꾼 것은 아니다. AWS 공개 전에 5xx 응답을 일반화하고 진단 code/request ID로 연계해야 한다.

기존 로그를 삭제/수정하지 않았다. 보존된 과거 로그의 비밀정보는 별도 읽기 전용 감사 후 대응한다. 데모/추천 CLI는 일반 서버 logger를 거치지 않고 사용자 데이터나 원문 오류를 출력할 수 있으므로 운영 서비스·공개 로그 수집기에 연결하지 않는다. 이번에는 해당 스크립트/추천 데이터를 변경하거나 실행하지 않았다.

운영 계정의 로그 디렉터리는 다른 사용자가 읽을 수 없게 관리하고(예: 디렉터리 700, 프로세스 umask 077), 파일과 PM2/Nginx/외부 수집기 각각 보존기한·로테이션·접근권한을 정한다. IP/body/토큰을 다시 추가할 때는 목적과 최소 범위를 별도로 검토한다. [OWASP 로그 민감정보 제외 원칙](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html)

## 17. Authentication / Authorization

### 현재 구현과 확인 범위

현재 실행 경로에 로그인/register/token 발급·검증 endpoint, auth middleware, req.user, JWT/password hashing 라이브러리가 없다. `middleware/` 디렉터리도 없다. `user` 테이블에는 email/password/nickname/status/deleted_at 등이 있지만 이를 인증에 사용하는 실행 코드가 없다. `.gitignore`의 login-app 디렉터리명만으로 별도 로그인 시스템이 연동됐다고 볼 수 없으며 별도 Android/로그인 저장소는 이번 범위 밖이다.

`req.query.userId`, `req.body.userId` 및 body destructuring을 신뢰하며 정수 여부만 검사한다. req.params.userId 경로는 없다. 서버가 모든 요청을 자동 userId=1로 바꾸는 것은 아니다. `app.js` 루트 예시 링크와 Swagger 예제, demo reset의 USER_ID=1, 개발 클라이언트 사용 관행이 데모 식별자다. seed_demo_data.js는 email로 찾거나 새 auto_increment 사용자를 만들므로 항상 ID 1이라고 보장하지 않는다.

### Endpoint별 분류 (경로는 실제 /api mount 포함)

`A`는 공개 콘텐츠, `B`는 개인 API, `C`는 demo 표시다. 각 행의 단계는 해당 endpoint를 공개 운영하기 전 필요한 조치를 뜻한다. `B`를 스토어 출시 시점까지 미뤄 공개 AWS에서 사용해도 된다는 뜻이 아니다.

| Method / endpoint | 분류·단계 | 현재 입력/위험 및 목표 |
|---|---|---|
| GET /health | A · SAFE_NOW | 비밀 없는 liveness. 기존 유지 |
| GET /api/contents | A · SAFE_NOW | 공개 목록/검색. TMDB 결과 저장 부수효과가 있어 rate limit/입력·quota 보호는 운영 전 |
| GET /api/contents/autocomplete | A · SAFE_NOW | 공개 콘텐츠 검색 |
| GET /api/contents/:contentType/:contentId | A · SAFE_NOW | 공개 TMDB 상세 |
| GET /api/videos | A · SAFE_NOW | 공개 영상. 외부 API quota/rate limit은 운영 전 |
| GET /api/emotions | A · SAFE_NOW | 공개 참조 데이터 |
| GET /api/contents/:contentType/:contentId/detail | A+B · BEFORE_AWS_PRODUCTION | optional query userId로 남의 myRecord/상태 조회 가능. 익명에는 공개 필드만, 개인 필드는 검증된 req.user.id만 사용하도록 분리 |
| POST /api/contents | 관리자 · BEFORE_AWS_PRODUCTION | 인증 없이 콘텐츠 저장 가능. 관리 권한 검증 또는 외부 경로 차단 |
| GET /api/home | B · BEFORE_AWS_PRODUCTION | query userId로 nickname/최근 기록/추천 조회. req.user.id로 교체 |
| GET /api/records/contents | B · BEFORE_AWS_PRODUCTION | query userId로 개인 기록/즐겨찾기 목록 조회 |
| GET /api/contents/:contentId/records | B · BEFORE_AWS_PRODUCTION | query userId로 개인 기록 미리보기 조회 |
| PUT /api/contents/:contentId/watch-status | B · BEFORE_AWS_PRODUCTION | body userId로 다른 사용자의 시청상태 변경 가능 |
| GET /api/contents/:contentId/user-state | B · BEFORE_AWS_PRODUCTION | query userId로 다른 사용자의 상태/찜 조회 가능 |
| PUT /api/contents/:contentId/user-state | B · BEFORE_AWS_PRODUCTION | body userId로 다른 사용자의 찜 변경 가능 |
| POST /api/contents/:contentId/scene-records | B · BEFORE_AWS_PRODUCTION | body userId를 가장해 기록 작성 가능 |
| GET /api/contents/:contentId/scene-records | B · BEFORE_AWS_PRODUCTION | optional query userId. 생략하면 콘텐츠에 대한 모든 사용자 기록 조회 |
| PATCH /api/scene-records/:sceneRecordId | B · BEFORE_AWS_PRODUCTION | record ID만으로 수정, user_id 소유권 조건 없음 |
| DELETE /api/scene-records/:sceneRecordId | B · BEFORE_AWS_PRODUCTION | record ID만으로 soft-delete, 소유권 조건 없음 |
| POST /api/contents/:contentId/overall-reviews | B · BEFORE_AWS_PRODUCTION | body userId를 가장해 총평 작성 가능 |
| GET /api/contents/:contentId/overall-reviews | B · BEFORE_AWS_PRODUCTION | optional userId; 생략하면 모든 사용자 총평 조회 |
| PATCH /api/overall-reviews/:overallReviewId | B · BEFORE_AWS_PRODUCTION | review ID만으로 수정, 소유권 조건 없음 |
| DELETE /api/overall-reviews/:overallReviewId | B · BEFORE_AWS_PRODUCTION | review ID만으로 soft-delete, 소유권 조건 없음 |
| POST /api/contents/:contentId/episode-records | B · BEFORE_AWS_PRODUCTION | body userId를 가장해 회차 기록·감정 연결 생성 가능 |
| GET /api/contents/:contentId/episode-records | B · BEFORE_AWS_PRODUCTION | optional userId; 생략하면 모든 사용자 회차 기록 조회 |
| PATCH /api/episode-records/:episodeRecordId | B · BEFORE_AWS_PRODUCTION | record ID만으로 본문 및 감정 연결 변경 가능. 트랜잭션 안의 소유권 검증 필요 |
| DELETE /api/episode-records/:episodeRecordId | B · BEFORE_AWS_PRODUCTION | record ID만으로 soft-delete, 소유권 조건 없음 |
| GET / 및 userId=1 예시 링크 | C · DEMO_ONLY | 개발용 탐색 화면. 운영에서 숨김/교체 대상 |
| GET /api-docs, /api-docs.json 및 문서 redirect 경로 | 관리 문서 · BEFORE_AWS_PRODUCTION | 현재 공개, write Try it out 가능. UI/JSON/redirect를 함께 접근제어. 예제 userId=1은 DEMO_ONLY |

실제 HTTP route가 아닌 추천 `read_user_interactions_db.js`는 모든 사용자의 interaction/집계를 SELECT하여 stdout에 출력한다. REST 인증 우회 endpoint는 아니지만 관리자 오프라인 작업으로 제한해야 한다. 공개 API로 연결한다면 별도 사용자 범위 필터가 필요하다. 홈 추천은 query userId를 그대로 repository에 전달한다. 알고리즘/추천 데이터 자체는 이번에 바꾸지 않았다.

**공격 가능성:** 별도 로그인 없이도 userId=2로 남의 조회·작성·시청상태·찜을 조작할 수 있고, record ID만 알면 userId 없이도 수정·삭제 요청이 가능하다. SQL placeholder는 SQL injection 대응일 뿐 소유권 확인이 아니다. 전체 공개 리뷰 기능이 필요하더라도 현재 개인 기록 endpoint를 그대로 공개하지 말고 공개 동의/필드/공개 범위를 갖춘 별도 계약을 설계한다.

### 목표 구조와 전환 계획

```text
Android → 로그인/인증 증명 → 서버 검증 → 짧은 수명의 Access Token
Android → Authorization: Bearer <token>
        → auth middleware (서명/issuer/audience/만료/사용자 상태 검증)
        → req.user.id (서버가 확인한 user.user_id)
        → 사용자 범위를 포함한 SELECT / INSERT / UPDATE
```

JWT는 선택지이며 이번에 패키지나 임의 signing secret, 가짜 token 발급 기능을 추가하지 않았다. 먼저 Android의 실제 로그인 공급자·기존 서버 유무를 확인한다. 기존 시스템이 있다면 검증된 identity를 이 DB의 user_id에 연결하고 재사용한다. 없으면 로그인 방식과 password hash/외부 identity mapping/세션 저장 모델을 별도 설계한다. user.password의 해시 여부를 추측하거나 demo 문자열을 실제 비밀번호로 취급하지 않는다.

개인 API에서 query/body userId를 identity로 사용하지 않는다. 클라이언트 이행 기간에 값이 남아 있으면 인증된 ID와 다를 때 명시적으로 거부하고, 같더라도 서버의 req.user.id만 SQL에 넣는다. Token 누락/무효/만료는 401, 권한 없음은 403 또는 존재 노출을 막는 일관된 404 정책을 정한다. 잘못된 Bearer token을 익명 요청으로 조용히 낮추지 않는다.

모든 단일 기록 수정/삭제에는 `WHERE record_id = ? AND user_id = ? AND deleted_at IS NULL` 범위를 적용한다. 회차 감정 교체도 동일 트랜잭션에서 소유 레코드를 확인/잠그고 범위 밖이면 변경 전에 중단한다. INSERT user_id도 req.user.id에서만 가져온다. 콘텐츠 상세의 개인 데이터/홈/추천은 동일한 identity를 사용한다. 미들웨어 하나를 붙이는 것만으로 record ID 공격이 해결되지는 않는다. [OWASP 요청별 권한 검증 원칙](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html)

| 단계 | 이번 결정 및 후속 작업 |
|---|---|
| SAFE_NOW | 스키마 파일/OTT 정합성, production CORS, 로그 보호, 테스트·문서. 개인 API의 요청 계약을 깨는 auth 변경은 하지 않음 |
| BEFORE_AWS_PRODUCTION | 인증 발급/검증 및 req.user.id 전환, 모든 개인 SQL 소유권 조건, 관리자 POST 보호, Swagger/루트 demo 접근 제한, 5xx 원문 오류 제거. 미완료 상태라면 API를 private 개발망/관리자 접근으로만 유지하고 공개 서비스로 전환하지 않음 |
| BEFORE_STORE_RELEASE | AWS 전제 완료 후 Android 토큰 저장·갱신 연동, refresh rotation/revocation·로그아웃/탈퇴 정책, 만료/변조/재사용 대응, 로그인·API rate limit, 사용자 A/B 교차 접근 및 userId 생략 공격 테스트, 릴리스 빌드에서 demo ID/URL 제거 검증 |
| DEMO_ONLY | userId=1 링크/Swagger 예제 및 기존 데모 스크립트·테스트 사용자를 실제 회원 로그인으로 취급하지 않음. 별도 DB/접근 제한 환경에서만 사용 |

이 변경은 인증/소유권 취약점을 해결했다고 주장하지 않는다. 서버 API와 Android가 동시에 전환되어야 하므로 사용자 요청에 따라 설계·분류까지만 수행했다. 인증 전환 후 추가할 필수 테스트는 A가 B의 ID/record ID를 전달한 조회·작성·수정·삭제가 차단되고, userId 생략이 전체 조회로 확대되지 않으며, 익명 콘텐츠 조회만 유지되는 것이다.
