# 10월 18일 QA: 좋아요·최근 열람·OTT 연동 및 배포 승인안

로컬 준비 및 배포 검토 문서입니다. 최근 열람 MVP 정책과 이번 QA 변경의 Git commit/push는 사용자 승인을 받았습니다. PR 생성·병합, AWS DB 마이그레이션·배포·재시작·기능 활성화·사용자 데이터 변경 및 Android 수정은 승인되지 않았습니다.
기존 Swagger 한글화 및 archivePolicy의 계약 중심 테스트를 보존합니다.

## 구현 및 승인 경계

- 좋아요: 기존 구현 재사용. JWT·사용자 격리·저장·취소·재조회는 격리 테스트로 확인합니다. RDS 적용 상태는 미검증입니다.
- OTT: 기존 `ottProviders` 재사용. 실제 플랫폼 목록은 외부 TMDB 응답이며 특정 서비스가 반드시 나온다고 보장하지 않습니다.
- 최근 열람: 새 API·repository·테스트와 미실행 SQL 초안을 준비합니다. `RECENT_CONTENT_ENABLED`가 정확히 `true`일 때만 작동합니다. 기본 비활성은 인증 후 503 `RECENT_CONTENT_DISABLED`이며 DB를 조회하지 않습니다.
- 기존 47개 경로·62개 작업을 삭제·교체하지 않습니다. 최근 열람 경로 2개를 더하면 전체 49개 경로·64개 작업입니다.

## 승인된 최근 열람 MVP 정책 — AWS 미적용

- 테이블 `user_content_view_history`: 사용자 내부 ID·콘텐츠 내부 ID·마지막 열람 UTC 시각만 저장합니다. 검색어·토큰·IP·기기 식별자·전체 열람 이벤트는 저장하지 않습니다.
- `(user_id, content_id)` 기본키로 한 작품당 최신 이력 하나만 보존합니다. 재열람은 시각을 갱신합니다.
- 최근 30일만 조회하며 사용자당 최대 100행을 보존합니다. 저장 트랜잭션에서 해당 사용자 만료 행과 100개 초과 행을 정리합니다.
- 조회 기본 20개, 최대 50개, 페이지 나누기 없음. `last_viewed_at DESC, content_id DESC`이며 홈 `recentRecord` 및 감상 기록·아카이빙 날짜를 바꾸지 않습니다.
- 현재 콘텐츠 스키마에는 별도의 활성 상태 컬럼이 없습니다. 사용 가능한 콘텐츠는 `content.deleted_at IS NULL`, 사용자는 `status='ACTIVE' AND deleted_at IS NULL`로 판단합니다. 배포 스키마가 다르면 먼저 검토합니다.
- 기능 활성 상태의 회원 탈퇴는 기존 탈퇴 트랜잭션 안에서 열람 이력을 즉시 삭제합니다. 같은 사용자 행 잠금으로 열람 저장과 탈퇴를 직렬화합니다.
- 열람 저장이 없는 계정의 만료 데이터도 물리 삭제하도록 **일일 정리 작업을 활성화 전에 승인·등록해야 합니다.** 미실행 `proposed_purge_content_view_history.sql`은 만료·비활성 사용자·삭제 콘텐츠 이력을 1,000행씩 삭제합니다. 실행·스케줄 등록은 별도 승인 대상입니다.
- 기능을 끈 상태에서는 탈퇴 처리도 새 테이블에 의존하지 않습니다. 남은 이력은 일일 정리에서 삭제해야 합니다. 테이블에 기록이 있는 동안 일일 정리를 중단하지 않습니다.
- 개인정보 안내에 계정별 상세 열람 이력, 이용 목적, 30일 보존·100개 제한·탈퇴 삭제를 반영하도록 승인받습니다. DB 백업에 남는 사본은 승인된 백업 보존 기간에 따라 만료하며 즉시 삭제를 보장한다고 안내하지 않습니다. 현재 AWS 백업 정책은 미검증입니다.
- 열람 이력의 추천 알고리즘 활용은 이번 범위에서 제외합니다. 일일 정리 정책은 승인됐지만 서버 작업 등록·실행은 아래 별도 배포 승인 이후입니다.

## 마이그레이션 위험 및 배포 순서 — 실행 승인 필요

1. AWS 체크아웃 SHA·PM2 실행 경로·프로세스 상태를 읽기 전용으로 확인합니다. `pm2 env`·전체 환경변수·로그·실제 사용자 행은 출력하지 않습니다. SHA는 실제 파일과 실행 경로를 대조합니다.
2. 정확한 AWS DB를 확인하고 `proposed_preflight_content_view_history.sql`의 메타데이터만 확인합니다. MySQL 8.0.16+, InnoDB, 부모 unsigned BIGINT PK와 사용자 상태 컬럼, 좋아요 컬럼 및 유일키가 전제입니다. 현재 실제 스키마는 확인되지 않았습니다.
3. 새 테이블이 이미 있으면 자동 재실행·ALTER·DROP하지 않고 정의를 비교해 중단 여부를 판단합니다. `CREATE TABLE`은 implicit commit이며 전체 트랜잭션으로 되돌릴 수 있다고 가정하지 않습니다. FK 생성은 부모 메타데이터 잠금·대기가 발생할 수 있어 적용 시간을 정해야 합니다.
4. 정책·백업·일일 정리·DDL 승인 후 새 테이블 생성 초안만 적용합니다. 기존 데이터 backfill·seed·재분류는 하지 않습니다. `schema.sql` 전체를 기존 DB에 실행하지 않습니다.
5. 검토된 커밋 생성/전송 승인과 별도 AWS 배포·PM2 재시작 승인을 받습니다. 기능 비활성으로 먼저 배포할 수 있습니다. 코드만 배포하고 활성화하면 테이블 부재 시 500이므로 금지합니다.
6. 일일 정리 등록 및 마이그레이션 검증 후 `RECENT_CONTENT_ENABLED=true` 활성화를 별도 승인받습니다. 기기 간 같은 백엔드·계정을 사용하면 같은 목록을 조회합니다.
7. 롤백은 기능 비활성화/이전 코드 복구를 우선합니다. 새 테이블을 자동 삭제하지 않습니다. 개인정보 삭제·테이블 삭제·복구는 별도 승인 대상입니다.

## Android 전달 계약

공통: `ApiClient.service`를 사용해 Bearer JWT·401 refresh를 적용합니다. `userId`를 보내지 않습니다. 401 재발급 실패는 로그인 안내, 404는 콘텐츠 없음, 500/502는 재시도 안내입니다. 실패 응답을 정상 빈 목록으로 처리하지 않습니다. 계정 변경 시 화면 캐시를 비웁니다. Android 코드는 팀 담당자가 수정합니다.

### 좋아요

- 내부 ID 확보 시 `GET/PUT /api/contents/{contentId}/user-state`.
- TMDB ID만 확보 시 `GET/PUT /api/contents/tmdb/{contentType}/{tmdbId}/user-state`. 유형은 `MOVIE` 또는 `DRAMA`; 같은 숫자라도 영화와 드라마를 구분합니다.
- PUT 본문 `{ "isFavorite": true }` / `false`. 조회로 초기 하트를 채우고 저장 성공 후 반영합니다. 실패 시 이전 하트로 복구하며 연속 탭을 직렬화합니다.
- TMDB PUT은 미등록 작품을 검증해 등록할 수 있습니다. 응답 `contentId`는 내부 DB ID이고 미등록 작품의 GET은 `contentId:null,isFavorite:false`일 수 있습니다. 반환된 내부 ID를 기록·열람 저장에 사용합니다.
- 마이페이지는 `GET /api/favorites`의 `{success,contents:[{contentId,tmdbId,contentType,title,posterUrl}]}`를 사용합니다. contents=[]만 정상 빈 목록입니다. 목록은 페이지 나누기 없이 반환합니다.
- `ContentDetailActivity.kt`, `DramaDetailActivity.kt`, `LikedContentActivity.kt`, `ApiService.kt` 및 전용 DTO/repository가 수정 대상입니다. 현재 하트는 화면만 바꾸고 목록은 고정 빈 배열입니다.

### 최근 본 콘텐츠

- 콘텐츠 표시 성공 후 **내부 ID**로 `PUT /api/contents/{contentId}/view-history`, 본문 생략 또는 `{}`. 사용자 ID·클라이언트 시각·TMDB ID를 본문에 보내지 않습니다.
- 응답 `{success:true,contentId:"1201",lastViewedAt:"...Z"}`. GET 상세가 자동으로 이력을 저장하지 않습니다. 이력 저장 실패로 상세 화면 전체를 실패시키지 않습니다.
- 마이페이지는 `GET /api/recent-contents?limit=20` → `{success:true,contents:[{contentId,tmdbId,contentType,title,posterUrl,lastViewedAt}]}`. 두 ID는 문자열이며 포스터는 null일 수 있습니다.
- 상세 진입 경로의 contentId가 실제 DB ID인지 확인합니다. TMDB 전용/미등록 상세는 내부 ID 확보 전 저장을 호출하지 않습니다. 404를 다른 ID로 재해석하지 않습니다.
- 기본 비활성 503은 기능 준비 중 안내로 처리합니다. 좋아요 화면 제목만 바꾸지 말고 별도 조회 원본/모드를 연결합니다.

### OTT 로고

- `GET /api/contents/{contentType}/{contentId}/detail`의 `ottProviders` 사용. `watchProviders`는 rent/buy가 섞인 기존 계약이므로 구독 로고의 원본으로 사용하지 않습니다.
- `{providerId,name,logoUrl,availabilityType:"flatrate",type:"flatrate",linkUrl,watchUrl,fallbackUrl}`. 한국 KR 구독형만 표시하고 API가 반환한 로고 URL을 사용합니다. `providerId`는 TMDB ID이며 내부 `ott_id`가 아닙니다.
- `ottProvidersStatus`: AVAILABLE 목록 표시, EMPTY 안내/숨김, ERROR OTT 정보만 재시도 안내. 작품·포스터·기록은 계속 표시합니다. 로고가 null/로딩 실패하면 텍스트 대체 표시합니다.
- (2026-10-20 변경) `linkUrl`(= `watchUrl`)은 `config/ottProviderLinks.json` 매핑으로 만든 작품 검색 URL → OTT 홈 → TMDB HTTPS fallbackUrl 순의 링크입니다. null이면 클릭 비활성화합니다. 가용성(어느 OTT에 있는지)은 만들지 않고 TMDB KR flatrate만 따릅니다. 자세한 내용은 `docs/OTT_DETAIL_API.md`.
- **JustWatch 출처 표기 필수**. 로고 영역에 `시청 제공 정보: JustWatch` 등 눈에 보이는 표기를 둡니다. TMDB 제공 링크는 직접 재생 링크가 아닙니다.
- 공식 근거: https://developer.themoviedb.org/reference/movie-watch-providers 및 https://developer.themoviedb.org/reference/tv-series-watch-providers

## QA 절차 — 실제 계정/쓰기 검증은 별도 승인 후

1. 승인된 A/B 계정과 영화/드라마 fixture를 사용합니다. 신규 계정 생성·실제 사용자 쓰기는 임의 수행하지 않습니다.
2. A 영화 좋아요 → 화면 재진입·목록 재조회·앱 재시작 후 유지 → 취소 후 제거. B 목록은 영향 없어야 합니다. 같은 TMDB 숫자의 영화/드라마도 별개여야 합니다.
3. JWT 없음/만료, 잘못된 ID·삭제 콘텐츠·TMDB/DB 오류에서 오류와 빈 목록을 구분하고 잘못된 성공 표시가 없는지 확인합니다.
4. 최근 열람 비활성일 때 503 및 DB 접근 없음 확인. 승인 후 활성 상태에서 A가 작품1·작품2·작품1을 열면 중복 없이 작품1이 먼저 나오고, 다른 기기의 A도 같은 목록을 봅니다. B 목록은 독립입니다.
5. 격리 DB에서 30일 경계·100개 초과·동시 재열람·탈퇴 경합·정리 작업·트랜잭션 rollback을 검증합니다. 현재 SQL-contract fake 테스트는 실제 InnoDB 검증을 대신하지 않습니다.
6. 상세에서 KR flatrate 로고·이름·JustWatch 표기, rent/buy·US 제외, EMPTY·ERROR·null 로고·null 링크, 검증된 fallback 클릭을 확인합니다. 특정 OTT를 보장하는 fixture를 실제 제공 여부로 오해하지 않습니다.
7. Swagger UI·`/api-docs.json`과 배포 라우트를 비교합니다. 기존 47/62와 신규 2/2를 분리 확인하고, 로그인·기록·아카이빙·온보딩 회귀를 확인합니다.

## 이번 로컬 검증 결과

- 작업 브랜치 `feature/qa-1018`, HEAD `234d6cd4683ef962a75769880a30354a5ee58f47`의 미커밋 변경입니다. 기존 Swagger·archivePolicy 변경을 보존했습니다.
- `test/*.test.js` 24개 파일: **298 PASS / 0 FAIL / 0 취소 / 0 건너뜀**. 기존 286개와 신규 최근 열람·탈퇴 연계 테스트 12개입니다.
- Swagger 생성 소스와 `openapi.json` 일치, OpenAPI 유효성 통과, 기존 47개 경로·62개 작업 누락 없음, 전체 49개 경로·64개 작업입니다. 영어만으로 작성된 summary/description은 없습니다. 실제 서버의 영문 오류 메시지 예시는 계약 보존을 위해 유지합니다.
- 실제 MySQL 접속·DDL/DML·정리 작업 실행은 0회입니다. 신규 SQL은 초안이며 실제 MySQL 메타데이터·잠금·동시성 검증은 남아 있습니다.
- AWS `/health` 접근은 실행 환경 소켓 권한 오류 10013으로 차단됐습니다. 실제 배포 SHA·PM2·RDS 스키마 및 AWS Swagger는 미검증입니다. 로컬 SHA를 배포 SHA로 간주하지 않습니다.
- Android 수정·사용자 데이터 변경·AWS 배포/재시작·Git commit/push/merge를 수행하지 않았습니다.

## Git 승인 이후 배포 전 점검

- GitHub API로 확인한 기존 PR #1은 `main` 대상 **open / merged=false**, head `cfca3db68d48c7dfffd2e9dede0555f9fbfb9ec9`입니다. PR 생성·수정·병합은 하지 않습니다.
- PR #1과 통합 브랜치의 `services/ottProviders.js`는 같은 Git blob입니다. `services/tmdbClient.js`에는 통합 브랜치가 유지한 네트워크 재시도·공식 제목 영상 정렬 차이가 있고 관련 테스트도 다릅니다. OTT 문서도 통합 브랜치에서 인코딩·설명을 정리한 차이가 있습니다. 두 브랜치는 같은 커밋을 공유하는 것이 아니라 기능이 겹치므로 PR #1을 그대로 추가 병합하지 않습니다.
- 이번 QA 커밋에는 OTT 서비스·기존 OTT 테스트·OTT 상세 문서를 다시 넣지 않습니다. Swagger 경로는 PR #1과 파일 범위가 겹치지만, 현재 통합 브랜치 위의 설명 한글화·계약 문서 보완입니다. 신규 최근 열람 구현은 PR #1에 없습니다.
- 원격 `feature/qa-1018`을 fetch해 작업 시작 HEAD와 일치함을 확인했습니다. 최신 원격 main은 `d3de4af6171c67101bfc2d490f63fff13ea0220a`입니다. 이번 push는 `feature/qa-1018`만 대상으로 하며 강제 push하지 않습니다.
- 추가 네트워크 읽기 허용 후 AWS `/health`는 HTTP 200, status=ok였습니다. AWS `/api-docs.json`은 47개 경로·62개 작업이며 `/api/recent-contents`는 없습니다. HTTP 응답만으로 실제 실행 SHA·PM2 상태·DB 연결 및 스키마를 입증하지 않습니다.
- 기존 SSH 키·접속 별칭이 확인되지 않아 실제 배포 SHA·PM2·RDS·백업 상태는 미검증입니다. `.ssh`에는 known_hosts 파일만 확인됐습니다. 승인된 접속 정보가 확보되면 메타데이터만 조회하고 비밀값·개인 행은 출력하지 않습니다.

### 일일 정리 등록 방식 검토 — 아직 등록하지 않음

- 제안 방식은 EC2의 별도 systemd oneshot service와 daily timer입니다. 실제 배포 사용자·경로·실행 파일을 먼저 확인한 뒤 unit 파일을 확정합니다. 현 단계에서 unit 파일 설치·enable/start, PM2 작업 등록은 하지 않습니다.
- 실행 수단: `scripts/purge_content_view_history.cjs`(기본 dry-run, `--apply` 시 30일 초과 행만 1,000행 배치 삭제, 배포 대상은 `--target deployment --confirm-host --confirm-server --confirm-db`, 결과는 JSON 한 줄). 2026-10-17 로컬 login_db에서 dry-run 7건 = apply 7건 확인. 운영 등록은 서버 런북의 사용자 crontab 방식(매일 04:00 KST)을 따릅니다.
- 제안 실행 시각은 매일 03:10 KST(18:10 UTC), `Persistent=true`로 중단 중 누락된 실행을 보충합니다. 비중첩 잠금, 한 배치 1,000행, 실행 시간·최대 배치 수 제한을 두고 미처리 분량·실패를 운영 담당자가 확인합니다.
- DB 연결은 기존 승인된 비밀 관리 방식으로 제공하며 명령행 비밀번호·unit 파일 비밀값·원본 오류/SQL·사용자 ID를 로그에 남기지 않습니다. 결과는 삭제 건수·소요 시간·안전한 오류 코드만 기록합니다.
- 열람 API 플래그가 꺼져도 기존 이력이 있는 동안 일일 삭제는 계속해야 합니다. 배치가 0건까지 완료되는지와 만료 이력 잔여 건수를 별도 승인된 정리 검증에서 확인합니다.

### 백업·활성화·롤백 조건

- 실제 RDS 인스턴스/DB, 최신 복구 가능 시점, 자동 백업 보존 기간, 복구 리허설·담당자·목표 시간을 확인해야 합니다. 백업 생성 자체는 이번에 수행하지 않았습니다. 확인되지 않은 백업을 완료로 보고하지 않습니다.
- 승인 순서는 읽기 전용 실환경 확인 → 백업/복구 준비 확인 → 별도 승인 후 새 테이블 CREATE → 기능 비활성 코드 배포/PM2 재시작 → 일일 정리 등록·검증 → 별도 승인 후 `RECENT_CONTENT_ENABLED=true`입니다.
- 비활성 배포는 DDL 이전에도 가능하지만, 기능 활성화는 테이블·FK·인덱스·일일 정리·개인정보 안내·Android 연결이 준비된 뒤에만 합니다.
- 롤백은 승인 후 신규 열람 요청 중단과 플래그 비활성화, 검증된 이전 실행 SHA로 코드 복귀를 우선합니다. 기존 이력이 있으면 정리 작업을 유지합니다. 새 테이블 자동 DROP·데이터 복원·기존 DB 덮어쓰기는 하지 않습니다.
- 운영 전 남은 검증은 실제 MySQL의 prepared LIMIT/UTC 시각·30일 경계·100개 초과·동시 열람/탈퇴 잠금·정리 SQL 실행 계획입니다. 현재 모의 테스트 결과로 이를 통과했다고 간주하지 않습니다.
