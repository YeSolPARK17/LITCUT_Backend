# LITCUT 인증·인가 및 소유권 강화 결과

AUTHORIZATION_HARDENING_STATUS: COMPLETE

이번 범위의 코드 전수 조사, Backend/Android 변경, Swagger, 자동 검증을 완료했다.
실제 DB·AWS·외부 인증 서버를 사용한 배포 검증을 완료했다는 의미는 아니다.
기존 변경사항을 보존했고 commit/push, DB 접속·변경, migration/seed 실행,
실제 .env 수정, SMS/OAuth credential 작업, 추천 알고리즘 변경을 하지 않았다.
새 패키지나 migration도 추가하지 않았다.

1. 조사한 사용자 관련 API

   구현 전에 app.js가 연결하는 content/auth router, controllers, services,
   repositories, SQL schema, Android 호출 및 로컬 기록 저장소를 조사했다.
   기존 content router 25개 operation의 전체 분류는 AUTHORIZATION_API_AUDIT.md에 있다.
   userId path 입력은 없었고 query/body 입력이 있었다. 추천 개인화는 /home에 포함된다.
   auth/me, logout, social/link의 기존 세션 검증은 유지했다.
   아래 경로의 기본 prefix는 /api다.

2. PUBLIC API

   GET /contents, /contents/autocomplete, /emotions,
   /contents/:contentType/:contentId, /contents/:contentType/:contentId/detail, /videos.
   /emotions는 사용자 감정 기록이 아닌 공용 감정 선택지다.
   공개 detail은 개인 SQL을 실행하지 않고 myRecord/userState를 항상 null로 반환한다.
   기존 메타데이터 형식과 검증된 TMDB 콘텐츠 캐시 동작을 유지한다.
   /health, /api-docs, /api-docs.json, 랜딩 및 문서 redirect도 PUBLIC이다.
   기존 auth 진입 API는 서버 proof/provider 검증 및 rate limit을 유지한다.

3. AUTH_REQUIRED API

   GET /home, /records/contents; GET/PUT /contents/:contentId/user-state;
   PUT /contents/:contentId/watch-status;
   POST /contents/:contentId/{scene-records,overall-reviews,episode-records}.
   서버가 req.user.id로 조회·생성·upsert의 user_id를 결정한다.
   Archive 하위 SQL 및 홈 추천/최근 기록에 동일한 인증 사용자 ID를 전달한다.
   추천 계산 및 공개 인기도 fallback 알고리즘은 변경하지 않았다.

4. OWNER_ONLY API

   GET /contents/:contentId/records;
   GET /contents/:contentId/{scene-records,overall-reviews,episode-records};
   GET/PATCH/DELETE /scene-records/:sceneRecordId;
   GET/PATCH/DELETE /overall-reviews/:overallReviewId;
   GET/PATCH/DELETE /episode-records/:episodeRecordId;
   GET /contents/:contentType/:contentId/me.
   단일 GET 3개와 개인 detail /me를 추가했다. 목록과 count에도 owner 조건을 강제한다.
   개인 detail은 콘텐츠 identity와 본인의 기록/상태만 반환하고 공개 메타데이터와 분리한다.

5. ADMIN_ONLY API

   POST /contents. 현재 user schema에 관리자 역할/권한 시스템이 없다.
   authenticate 후 requireAdmin이 항상 403 ADMIN_ACCESS_DISABLED를 반환한다.
   무인증은 401이며 body의 role/isAdmin 또는 JWT 임의 claim으로 우회할 수 없다.
   실제 관리 기능을 열려면 별도 서버 측 권한 모델과 권한 테스트가 필요하다.
   일반 로그인/추천/공개 콘텐츠 조회는 이에 영향받지 않는다.

6. DEMO_ONLY API

   /api/demo 아래 개인 경로. 명시적으로 NODE_ENV=development,
   AUTH_DEMO_ENABLED=true, HOST=127.0.0.1 또는 동등한 loopback 설정이 필요하다.
   연결 socket도 loopback이어야 한다. Forwarded/X-Forwarded-* 또는
   Authorization 헤더가 있으면 404로 차단한다. 서버만 고정 데모 사용자 1을 지정한다.
   caller userId=2는 403이다. 관리자 생성은 데모에서도 닫혀 있다.
   NODE_ENV=production에서는 데모 router를 mount하지 않으며 middleware도 재검사한다.
   일반 /api 개인 경로에는 development에서도 demo/사용자 1 fallback이 없다.
   원래 일반 경로의 무인증 호출은 의도적으로 401로 전환했다.
   로컬 데모는 별도 경로/명시적 Android 데모 버튼으로 사용해야 한다.
   emulator가 직접 loopback 조건을 충족하지 못하면 adb reverse 등 로컬 연결을
   사용해야 하며 외부 바인딩이나 proxy 헤더 허용으로 제한을 풀면 안 된다.

7. 제거한 userId 신뢰 지점

   홈, Archive, 미리보기, 즐겨찾기, 시청 상태, 세 종류 기록 생성/목록,
   개인 detail의 query/body identity 선택을 제거했다.
   controllers는 getCurrentUserId(req,res)를 통해 req.user.id만 사용한다.
   authenticated BIGINT ID는 문자열로 보존한다. 부정확한 숫자 ID는 거절한다.
   기존 클라이언트 호환을 위해 본인과 같은 legacy userId는 허용하되
   identity 근거로 사용하지 않는다. 다른 ID는 403, 모호한 배열/객체/형식은 400이다.
   Swagger와 새 Android에서는 입력 자체를 제거했다.

8. 추가한 ownership SQL 조건

   모든 record 단일 SELECT 및 UPDATE/soft DELETE:
   WHERE record_id = ? AND user_id = ? AND deleted_at IS NULL.
   실제 테이블의 scene_record_id/overall_review_id/episode_record_id를 사용한다.
   record 목록/count: 필수 user_id = ? 조건.
   episode 수정은 같은 owner 조건의 SELECT ... FOR UPDATE를 먼저 실행한다.
   없거나 타인/삭제 기록이면 rollback 후 404이며 자식 변경은 실행하지 않는다.
   감정 DELETE는 episode_record와 JOIN하고 er.user_id = ?를 확인한다.
   감정 INSERT는 소유권 확인 및 부모 잠금을 유지한 같은 transaction에서만 수행한다.
   클라이언트가 user_id 필드를 보내도 UPDATE 가능한 필드에 포함되지 않는다.
   외부/없는/삭제된 동일 종류 기록은 동일한 404 응답으로 존재 여부를 숨긴다.

9. Android의 userId=1 제거/격리 현황

   실제 Login-app에 적용했다. LitcutApi.USER_ID와 네트워크 userId 입력을 제거했다.
   HomeActivity, Archive MainActivity, ContentDetailActivity, HighlightList/Record,
   ReviewList/Detail/RecordActivity 호출을 수정했다. 기존 화면 레이아웃은 유지했다.
   개인 요청은 Bearer 세션이 필요하며 기존 refresh 로직을 공유한다.
   Debug의 명시적 데모 세션만 개인 경로를 /demo로 전환한다.
   Release AUTH_DEMO_MODE=false이며 사용자 1 fallback은 없다.
   로컬 기록은 사용자별 prefs와 별도 demo prefs로 나누고 무인증 공용 fallback을 제거했다.
   공개 상세와 개인 /records, /user-state 호출은 분리된 상태로 사용한다.
   계정 전환 시 generation으로 이전 응답 callback을 버리고 토큰 snapshot을 사용한다.
   진행 중 refresh가 logout/계정 변경 후 이전 계정을 복원하지 않도록 guard를 추가했다.
   staging/apply.ps1은 대상 파일 hash를 확인해 다른 변경을 덮어쓰지 않게 한다.

10. Swagger 변경사항

    swagger/index.js, recordSwagger.js에 authorizationSwagger.js 정책을 적용했다.
    실제 /api/... 개인 경로에 Bearer security와 401/403/404 설명을 표시한다.
    query userId, 공유 parameter 및 requestBody의 userId/required 항목을 제거했다.
    단일 owner GET 3개, /me, 기존 누락된 GET/PUT user-state 문서를 추가했다.
    공개 detail의 개인 데이터 null 정책과 관리자 API 비활성화를 설명했다.
    기존 Auth API의 인증 requirement는 보존했다. openapi.json도 재생성했다.
    반환 record의 userId는 본인 ID이므로 응답 schema에는 유지할 수 있다.
    데모 경로는 운영 Swagger에 정상 서비스 API로 노출하지 않는다.

11. 추가한 보안 테스트

    test/authorization.test.js에 16개, contentRoutes.test.js에 JSON parser 1개를 추가했다.
    실제 JWT 검증과 메모리 사용자 A/B 및 SQL 계약 fake를 사용했다.
    모든 개인 경로의 token 없음/위조/만료/폐기 차단;
    A token + B query/body userId 차단; 각 종류 A/B 본인 GET 성공;
    A의 B record GET/PATCH/DELETE 차단; foreign/missing/deleted 404 동일;
    owner 목록/count, 즐겨찾기/시청 상태/생성/홈/Archive/개인 detail identity;
    episode 감정-only 공격의 자식 변경 미실행 및 rollback;
    public 무인증 성공 및 detail 개인 SQL 미실행;
    admin claim/body 위조 거절; production demo 차단/loopback/forwarding 차단;
    BIGINT precision; 안전한 DB 500/409/422; 안전한 JSON 400;
    Swagger Bearer 및 identity 입력 제거를 검증한다.
    기존 민감정보 redaction 테스트도 유지한다.
    DB fake는 SQL owner predicate와 바인딩을 확인한다. 실제 MySQL 실행 검증과는 다르다.

12. 전체 Backend 테스트 결과

    npm.cmd test: 98개 통과, 실패/skip 0.
    기존 81개 검증을 유지하되 identity fixture를 명시적 인증 사용자로 바꿨다.
    실제 MySQL 연결, migration/seed, 외부 provider/SMS 요청은 없었다.

13. Android 테스트/빌드 결과

    assembleDebug, testDebugUnitTest, assembleRelease, lintDebug 모두 성공.
    테스트 7개 통과: 기존 3개 + ApiAccessPolicy 4개.
    Debug/Release APK 생성 성공. Release는 기존 unsigned 산출물이며 배포 서명 검증이 아니다.
    마지막 재검증 BUILD SUCCESSFUL (18s).
    lint 보고서는 오류 0개, 경고 493개다. 기존 프로젝트 경고 해결은 이번 범위에 포함하지 않았다.
    실기기 및 실제 DB와 연결한 화면 end-to-end 테스트는 수행하지 않았다.

14. 아직 남아 있는 IDOR/BOLA 위험

    조사한 HTTP 개인 경로에서 caller userId 및 record ID만으로 타인 데이터에
    접근하는 경로는 확인되지 않았다. production demo bypass도 차단했다.
    관리자 모델 부재는 deny-all로 봉쇄했으며 관리 기능은 아직 사용할 수 없다.
    실제 MySQL의 schema/collation/동시성 및 배포된 gateway의 경로/cache 정책은
    검증하지 않았다. 향후 신규 경로도 authenticate/owner SQL을 반드시 적용해야 한다.
    공개 인기도의 집계는 기존 알고리즘을 유지하며 개별 사용자 상태는 반환하지 않는다.

15. AWS 테스트 전에 남은 작업

    이번 권한 코드 변경 때문에 필요한 새 migration은 없다.
    이전 인증 migration이 별도 격리 테스트 DB에 적용되어 있는지 사용자가 검증해야 한다.
    config/auth.js의 서로 다른 32바이트 이상 JWT_SECRET/AUTH_OTP_SECRET,
    config/security.js의 production CORS allowlist, HTTPS/gateway/정확한 proxy 정책,
    Android Release LITCUT_API_BASE_URL 및 필요한 서명을 준비·검증해야 한다.
    배포에는 NODE_ENV=production, AUTH_DEMO_ENABLED 비활성화를 명시해야 한다.
    테스트 계정 A/B로 실제 MySQL 및 Android에서 owner SQL/감정 transaction을 검증해야 한다.
    서비스 전체 회원가입·재설정 테스트에는 운영 SMS adapter가 추가로 필요하다.
    services/sms/smsProvider.js는 현재 development mock만 등록하고 나머지는
    503 SMS_NOT_CONFIGURED로 종료한다. production mock 우회는 허용하지 않는다.
    해당 작업과 OAuth 콘솔/credential 준비는 이번 금지 범위이므로 변경하지 않았다.
    AWS/RDS에 접속하지 않았으며 실제 배포 환경의 secrets/schema/HTTPS가 갖춰졌다고
    추정하지 않았다. 준비된 기존 테스트 계정만 사용하는 비공개 authorization 테스트는
    migration·JWT·HTTPS 설정 확인 후 별도로 진행할 수 있다.

SAFE_FOR_LOCAL_DEMO: YES

합성 데이터의 loopback 개발 환경에 한정한다. 기존 테스트 DB 준비 및 JWT 설정은
사용자 작업이며, explicit demo는 위 6번 조건을 충족해야 한다. 운영 fallback은 없다.

SAFE_FOR_AWS_TEST: NO

기존 userId/record ID 소유권 부족이라는 코드 차단 사유는 해결했다.
하지만 서비스 전체를 production AWS에 올려 테스트할 준비는 확인되지 않았다.
명확한 남은 코드 제약은 smsProvider.js의 production adapter 부재(전화번호 인증 503),
배포 측 확인 대상은 auth migration 및 JWT/OTP secrets, HTTPS/CORS/Android base URL이다.
후자는 미설정이라고 단정하지 않으며 실제 AWS·DB·.env 검증을 하지 않았다.
비공개 기존 계정 authorization 테스트와 전체 서비스 AWS 준비 판정을 구분한다.

SAFE_FOR_PUBLIC_RELEASE: NO

운영 SMS/OAuth 설정과 실기기·MySQL end-to-end 검증, HTTPS/proxy/운영 설정,
Release 서명 검증이 남아 있다. 성공한 단위 테스트만으로 출시 준비를 선언하지 않는다.

이번 작업의 변경 파일:

- Backend: app.js, routes/contentRoutes.js, controllers/contentController.js,
  controllers/recordController.js, middleware/authorizeUser.js, middleware/demoOnly.js,
  utils/currentUser.js, utils/databaseError.js, .env.example (AUTH_DEMO_ENABLED 이름만),
  swagger/index.js, swagger/recordSwagger.js, swagger/authorizationSwagger.js, openapi.json,
  test/contentRoutes.test.js, test/recordController.test.js, test/authorization.test.js,
  docs/AUTHORIZATION_API_AUDIT.md, docs/AUTHORIZATION_HARDENING_REPORT.md,
  이전 docs/AUTH_IMPLEMENTATION_REPORT.md의 후속 결과 안내.
- Android: auth/AuthSession.kt, auth/AuthClient.kt, auth/LoginActivity.kt,
  network/LitcutApi.kt, network/ApiAccessPolicy.kt, common/RecordRepository.kt,
  home/HomeActivity.kt, archive/MainActivity.kt, home/detail/ContentDetailActivity.kt,
  HighlightListActivity.kt, HighlightRecordActivity.kt, ReviewListActivity.kt,
  ReviewDetailActivity.kt, ReviewRecordActivity.kt, network/ApiAccessPolicyTest.kt.
  Backend android-auth/에 변경 사본과 충돌 검사 hash를 보관했다.

작업 시작 전부터 있던 다른 인증/추천/schema/package 변경은 이번 후속 작업의
새 변경으로 계산하지 않았고 임의로 되돌리지 않았다.
