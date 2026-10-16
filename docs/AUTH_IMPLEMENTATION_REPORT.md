> bcrypt compare -> JWT + opaque random 256-bit refresh token.
   JWT HS256, fixed issuer/audience, default TTL 900s; payload has sub/sid and standard
   JWT claims, no phone/name/birth/password/provider credentials. Middleware enforces
   algorithm/signature/issuer/audience/expiry and checks live DB session + active user.
   req.user.id is a string to preserve bigint precision. sid enables immediate revoke.
   Refresh TTL is 30 days with absolute family expiry; each refresh rotates its token.
   DB stores SHA-256 hashes, not raw refresh tokens. Consumed tokens remain until family
   expiry so replay revokes the entire session, including its access tokens.
   User/session/token locks serialize refresh with password resets. Concurrent refresh
   is treated as replay; Android serializes refresh to prevent accidental races.
   Logout requires access authentication and revokes that session. Password reset
   revokes every session. Refresh network ambiguity may require fresh login; no blind
   repeated refresh retries are implemented.

8. 비밀번호 찾기 흐름

   /password/send-code -> /password/verify-code -> /password/reset with phone,
   verificationToken, password, passwordConfirm. SIGNUP proof cannot reset passwords.
   Sending/verification/reset return the same successful shapes for present/absent
   accounts with valid phone proof. Same OTP delivery is requested for both to avoid
   response/delivery account-enumeration channels. Invalid proofs always reject.
   Reset consumes proof once, updates bcrypt hash for active users and revokes sessions.
   Resetting a verified social-only user's phone can establish a local password;
   this is the chosen account-recovery policy. No unverified fallback is allowed.

9. Kakao 로그인 흐름

   Official SDK: installed KakaoTalk login first; account/web SDK fallback on
   unsupported/failed app login; user cancellation does not force another login.
   Android sends accessToken. Backend checks access_token_info (expiry AND configured
   KAKAO_APP_ID), then user/me and matching provider ID. Tokens are not DB-persisted.
   Official references: https://developers.kakao.com/docs/en/kakaologin/android
   and https://developers.kakao.com/docs/en/kakaologin/rest-api

10. Naver 로그인 흐름

    Official NidOAuth SDK 5.12.0 with LoginBehavior.DEFAULT: Naver app login / official
    custom-tab fallback. SDK logging explicitly disabled. Android sends accessToken.
    Backend queries official /v1/nid/me with Bearer and configured client headers,
    requires resultcode=00 and a nonempty provider ID. No client-supplied ID is trusted.
    Naver profile API does not supply Kakao-style app_id introspection; do not claim
    that it does. Real console/app-scoping and invalid/other-app-token behavior must
    be verified during provider integration before public release.
    SDK clientSecret is required by Naver's native SDK and provided at build time.
    Anything embedded in an APK is extractable: never embed a separate confidential
    backend-only OAuth secret or rely on the native SDK secret as a security boundary.
    Official references: https://developers.naver.com/docs/login/android/android.md
    and https://developers.naver.com/docs/login/api/api.md

11. Google 로그인 흐름

    Credential Manager + GetSignInWithGoogleOption; Android sends idToken.
    Official google-auth-library verifies signed ID token, expiry, configured Web
    Client ID audience and issuer. Identity is verified sub, never email/user-supplied ID.
    googleid 1.1.1 retains existing minSdk 23 (1.2.1 required API 24 in build validation).
    Official references: https://developer.android.com/identity/sign-in/credential-manager-siwg
    and https://developers.google.com/identity/sign-in/android/backend-auth

12. 소셜 신규 가입 흐름

    Verified unlinked identity -> requiresSignup + expiring socialSignupToken.
    DB stores grant hash + verified provider identity, not provider credentials.
    Additional profile and LITCUT phone OTP required -> /social/signup -> user plus
    social identity inserted in one transaction -> LITCUT tokens. No local password
    required for social-only accounts. Provider phone/name/birth/gender are deliberately
    not trusted or auto-filled as verified identity data. Grant is consumed once.

13. 계정 연결 정책

    Same phone never auto-links and never inserts a second user. Social signup collision
    returns ACCOUNT_LINK_REQUIRED after successful phone proof. User signs into existing
    LITCUT account, re-verifies that account's phone with separate LINK proof, then
    submits authenticated /social/link with the unused verified social grant.
    Must match current user's stored phone and a still-live session in the transaction.
    UNIQUE(provider,provider_user_id) and UNIQUE(user_id,provider) prevent identity
    takeover and silent replacement. Linking another user's verified phone rejects.
    Unknown linked/deleted users cannot log in. No automatic merging/unlinking API.

14. Android 변경사항

    Launcher is LoginActivity; existing home/archive/detail layouts remain intact.
    Auth screens reuse existing dark input/green-button drawables and theme.
    Signup steps: OTP -> name/nickname availability -> password (social: confirmed
    provider step) -> date picker/gender -> completion. Reset and existing-account
    linking screens are implemented. Auth grants/password fields are not persisted
    through instance-state backups; process death/recreation restarts verification.
    Bearer header attached to existing API client; USER_ID reads logged-in identity.
    Debug retains an explicit local-demo entry using userId=1; Release has no fallback.
    Refresh token encrypted with Keystore AES-GCM; access token stays in memory.
    Refresh is serialized, restored on launch and performed before expiry in API calls.
    Raw response/SDK errors and tokens are neither logged nor shown. FLAG_SECURE on auth
    screens, token preferences excluded from backup/device transfer; SDK logs disabled.
    Local RecordRepository preferences are now per authenticated user; the original
    demo preference file is preserved separately. Profile nav opens login/logout page.
    Release requires user-provided HTTPS LITCUT_API_BASE_URL; emulator HTTP only Debug.
    Credentials read from environment or user Gradle properties; no values invented.
    User must register Android package/key hashes/SHA certificates/callback schemes.

15. Swagger 변경사항

    Auth tag, 18 paths, request/response schemas, bearerAuth HTTP JWT scheme.
    The Swagger served by app.js (/api-docs, /api-docs.json) and openapi.json include
    Auth. No real phones, tokens or secrets in examples. Existing API specs preserved.

16. 보안 적용사항

    bcrypt, independent JWT/OTP secrets >=32 bytes, HMAC OTP, hashed proofs/grants/
    refresh tokens, DB-based expiry/revoke/rotation/replay handling, parameterized SQL,
    strict validators, cryptographic randomness, server-side verification, no-store,
    fixed provider URLs/timeouts/no redirects, limited successful-response fields.
    Shared MySQL rate limits: phone login 10/15min, login/social IP 30/15min,
    OTP send phone/purpose 5/hour and IP 10/hour; OTP verify phone/purpose 20/15min
    and IP 50/15min; signup/reset IP 20/hour; action requests IP 120/15min.
    Keys are secret-HMACs of phone/IP, not raw PII. Gateway DoS controls still required.
    Existing redact extended for OTP and phone/name/birth data, preserving error codes.
    Existing logger continues to omit bodies/headers/queries/responses/raw exceptions.
    No production mock-SMS fallback or development fixed OTP. No plaintext passwords.
    No personal-data authorization claim is made for unchanged legacy APIs.

17. 테스트 결과

    Backend: npm.cmd test -> 81 passed, 0 failed (existing tests retained).
    Includes required signup/duplicate/hash/login/JWT/missing/expired/refresh/logout/
    OTP expiry/wrong/attempt-limit/reset/social forgery/all three new+existing provider
    flows/linking/redaction, plus concurrent OTP/signup/refresh and SQL/UTC/transaction
    checks. Tests use transactional in-memory repository and mock provider verifiers;
    no real DB, SMS or social servers invoked.
    npm audit fix within existing compatible ranges -> 0 vulnerabilities reported.
    Android final command: :app:assembleDebug :app:testDebugUnitTest :app:assembleRelease
    :app:lintDebug -> BUILD SUCCESSFUL. Unit tests: 3 passed, 0 failures (2 new auth,
    1 existing). Debug and unsigned Release APKs generated. Lint completed successfully;
    existing warnings remain. Four existing lint errors were resolved with per-item
    API-27 annotations and AppCompat tint namespaces; UI layout/design is preserved.
    MySQL DDL and real InnoDB behavior have NOT been integration-tested; no migration
    was executed. No emulator UI or real-device OAuth/SMS E2E verification is claimed.

18. 아직 실제 credential이 없어 완료하지 못한 부분

    Real SMS adapter/provider contract integration and controlled delivery validation.
    Kakao app ID/native key/key hashes, Naver native client ID/secret/package setup,
    Google Web + Android OAuth client configuration and signing SHA certificates.
    Developer consent/permissions/branding approvals and real-device app/web fallbacks.
    These are values the user must issue; none were fabricated or put into .env.

19. .env.example에 추가한 환경변수 이름

    JWT_SECRET, AUTH_OTP_SECRET, AUTH_ACCESS_TTL_SECONDS, AUTH_REFRESH_TTL_SECONDS,
    AUTH_OTP_TTL_SECONDS, AUTH_OTP_RESEND_SECONDS, AUTH_OTP_MAX_ATTEMPTS,
    AUTH_PROOF_TTL_SECONDS, AUTH_BCRYPT_COST, SMS_PROVIDER, SMS_API_KEY, SMS_API_SECRET,
    SMS_SENDER, KAKAO_APP_ID, NAVER_CLIENT_ID, NAVER_CLIENT_SECRET, GOOGLE_WEB_CLIENT_ID.
    Entries are empty; safe timing defaults are in config/auth.js, secrets have no default.
    Android-only build inputs: KAKAO_NATIVE_APP_KEY, NAVER_CLIENT_ID,
    NAVER_CLIENT_SECRET, GOOGLE_WEB_CLIENT_ID, LITCUT_API_BASE_URL.

20. 실제 서비스 배포 전 반드시 해야 할 작업

    Apply reviewed migration ONLY to an isolated local/test DB first, after backup,
    confirming table casing and resolving duplicate nicknames. Verify MySQL version,
    DB collations, transaction races/deadlocks and deployment rollback plan; DDL is
    not automatically reversible. Audit legacy passwords/profile identity separately.
    Provision independent random secrets securely and a real SMS adapter, obtain
    real provider credentials, configure consent/package/certificates/callbacks and
    validate invalid tokens, revoked credentials and installed-app/web fallback E2E.
    Add retention jobs for expired OTP/proofs/grants/rate buckets; keep spent refresh
    tokens through session expiry, then delete token children before session parents.
    Use HTTPS, restrict DB ingress/account privileges, configure logs/backups/rotation,
    SMS budget controls and trusted proxy/gateway limits. Express currently does not
    trust forwarded IP headers; configure exact trusted proxy topology before relying
    on per-client limits behind Nginx/load balancers. Never blindly trust all proxies.
    Immediate authentication is implemented for NEW auth APIs: /me, /logout, linking.
    Legacy public content search/autocomplete/emotions/video can stay public.
    Android-coordinated transition still required for /home, /records/contents,
    content personal records/user-state/watch-status and personal sections of detail:
    use authenticate + req.user.id instead of body/query userId.
    Record PATCH/DELETE also need atomic ownership conditions (record_id AND user_id)
    and 403/404 tests; current legacy controllers authorize by record ID only.
    Review whether record list endpoints may be public, separate private fields,
    and protect POST /contents with an explicit administrative permission policy.
    These changes were deliberately not forced onto existing demo APIs in this task.
    Until completed, do not expose this service to public users or unrestricted AWS.
    Android Release must receive HTTPS base URL, configured providers and release
    signing/branding review. Build success alone is not functional provider validation.

SAFE_FOR_LOCAL_DEMO: YES

Only on loopback/private emulator with synthetic data (set HOST=127.0.0.1); authentication demo requires
the user to review/apply migration to local DB and provision local secrets + explicit
development mock. Existing demo endpoints remain available. No automatic DB execution.

SAFE_FOR_AWS_TEST: NO

Current unchanged personal-data/demo APIs still trust caller userId and record IDs.
Migration, production SMS/credentials, HTTPS/proxy rules and ownership hardening have
not been validated. Isolated nonpublic synthetic staging can be prepared separately.

SAFE_FOR_PUBLIC_RELEASE: NO

Legacy authorization gaps, absent real SMS/provider setup and missing DB/device E2E
verification prevent a public-release claim despite successful automated tests/builds.
> 후속 인증·인가/소유권 강화가 완료되었습니다. 아래의 이전 개인 API 미보호 설명과
> SAFE 판정은 최초 구현 당시 기록입니다. 현재 결과는
> [AUTHORIZATION_HARDENING_REPORT.md](AUTHORIZATION_HARDENING_REPORT.md)를 참고하세요.

AUTH_IMPLEMENTATION_STATUS: PARTIAL

Backend and Android authentication implementation is present. Real SMS integration,
developer-console credentials, migration application and real-device end-to-end
verification are outstanding. No commit/push, database connection/migration execution,
AWS/RDS access, real SMS delivery or real provider login was performed by this work.
Actual `.env` values were not printed or changed.

1. 기존 인증 구조 분석

   Backend: Express 5 / CommonJS / mysql2, controllers/services/repositories/routes.
   No existing authentication API, password verifier, JWT middleware or social SDK.
   Existing logger omits bodies/headers/query values/raw exceptions; redact/security
   modules were reused. PORT remains 3000. Existing uncommitted work was preserved.
   Canonical SQL table is lowercase `user`; homeRepository also supports uppercase
   `USER`. Actual DB was intentionally not inspected: verify casing against an
   isolated schema export before applying DDL on Linux/MySQL.
   Existing user columns: user_id bigint unsigned, required email/password/nickname,
   profile_image_url, ACTIVE/DELETED status, timestamps, generated active_email unique.
   Android launcher was HomeActivity; there was no login/signup screen. LitcutApi used
   HttpURLConnection and USER_ID=1. Local RecordRepository preferences were shared.

2. 변경된 DB 구조

   Review-only migration: `scripts/migrations/20261004-auth.sql`.
   user: email/password nullable; add name, phone, phone_verified_at, birth_date,
   gender enum MALE/FEMALE/OTHER/UNSPECIFIED; unique phone and nickname.
   Keep user IDs, generated email uniqueness, legacy hashes/values, record FKs and
   demo records intact. New local users store bcrypt in existing password column;
   social-only users have password=NULL. Never hash or trust legacy plaintext values.
   Existing rows remain nullable for added profile columns; do not invent identities.
   New tables: auth_phone_challenge, auth_proof, user_social_account,
   auth_social_grant, auth_session, auth_refresh_token, auth_rate_limit.
   MySQL chosen because Redis is absent; persistent row locks/transactions provide
   consistent expiry, attempts, proof consumption, rotation and multi-instance limits.
   Nickname and phone stay reserved even for deleted accounts. Duplicate existing
   nicknames must be resolved manually before unique-index DDL. DDL auto-commits.
   Auth repository explicitly serializes/parses UTC dates and preserves bigint IDs
   as strings, without changing legacy MySQL connection settings.

3. 생성/변경된 파일 목록

   Backend created:
   - config/auth.js
   - controllers/authController.js
   - middleware/authenticate.js
   - repositories/authRepository.js
   - routes/authRoutes.js
   - services/authRuntime.js
   - services/authService.js
   - services/authValidation.js
   - services/sms/smsProvider.js
   - services/sms/mockSmsProvider.js
   - services/social/providerVerifier.js
   - utils/authError.js
   - swagger/authSwagger.js
   - scripts/migrations/20261004-auth.sql
   - test/auth.test.js
   - test/authRepository.test.js
   - test/helpers/authMemoryRepository.js
   - docs/AUTH_IMPLEMENTATION_REPORT.md
   Backend updated: app.js, utils/redact.js, swagger/index.js, openapi.json,
   .env.example, package.json, package-lock.json.
   Android created under app/src/main/java/com/example/login_team/auth:
   AuthApplication.kt, AuthActivity.kt, AuthClient.kt, AuthSession.kt, AuthInput.kt,
   LoginActivity.kt, SignupActivity.kt, ResetPasswordActivity.kt, SocialLogin.kt.
   Android test: app/src/test/java/com/example/login_team/auth/AuthInputTest.kt.
   Android updated: app/build.gradle.kts, settings.gradle.kts,
   app/src/main/AndroidManifest.xml, app/src/debug/AndroidManifest.xml,
   app/src/main/res/xml/backup_rules.xml, data_extraction_rules.xml,
   network/LitcutApi.kt, common/NavBarHelper.kt, common/RecordRepository.kt.
   Compatibility-only lint fixes: res/values/themes.xml, res/values-night/themes.xml,
   res/layout/activity_content_detail.xml, res/layout/activity_drama_detail.xml.
   Backend android-auth/ contains reviewable copies plus apply.ps1 and hash manifests.
   apply.ps1 checks for concurrent edits before copying to the authorized Android path.
   It does not copy .env, local.properties, credential files or git metadata.

4. 구현된 API 목록

   Base: /api/auth
   - POST /phone/send-code; POST /phone/verify-code
   - POST /signup; GET /check-nickname?nickname=...
   - POST /login; GET /me
   - POST /token/refresh; POST /logout
   - POST /password/send-code; POST /password/verify-code; POST /password/reset
   - POST /social/kakao; POST /social/naver; POST /social/google
   - POST /social/signup
   - POST /social/link/send-code; POST /social/link/verify-code; POST /social/link
   /me, /logout and all /social/link endpoints require Authorization: Bearer access JWT.
   Auth errors use the existing success/code/message error envelope; successful token
   responses contain accessToken, refreshToken, tokenType, expiresIn, user{id,nickname}.
   Auth responses use Cache-Control: no-store.

5. 전화번호 인증 흐름

   Accept digits-only Korean 010 mobile numbers. send-code generates random 6 digits
   using crypto.randomInt. Store HMAC-SHA256(phone,purpose,code), never the raw code.
   Defaults: OTP 300s, resend 60s, maximum 5 attempts, proof 600s.
   Failures are committed so attempts cannot be rolled back by incorrect codes.
   Successful verification consumes OTP and returns a random verificationToken;
   only its SHA-256 hash is stored. Proofs bind phone and SIGNUP/RESET/LINK purpose.
   Resending invalidates earlier proofs for that phone/purpose. Used/expired OTPs and
   proofs cannot be reused. Concurrent verification issues exactly one proof.
   smsProvider contract: async sendVerification({phone,code,purpose}); injected in tests.
   Only NODE_ENV=development AND SMS_PROVIDER=mock allows the non-sending mock.
   Unknown/real providers are rejected with SMS_NOT_CONFIGURED until an adapter exists.
   Mock has no code-return API or logs. For local manual testing, inspect lastDelivery
   through a debugger bound to loopback; never expose Node's debugger publicly.

6. 일반 회원가입 흐름

   Send and verify phone, then POST /signup with required profile/password fields
   and verificationToken. phoneVerified is ignored. Server verifies and atomically
   consumes a live server-issued proof with the insert. Unique indexes close races.
   Password policy: at least 10 characters, ASCII letter, digit, non-whitespace symbol,
   no more than 72 UTF-8 bytes; confirmation must match. Default bcrypt cost 12.
   name/nickname are trimmed, nonempty, max 100; nickname DB uniqueness follows existing
   utf8mb4_unicode_ci collation. Birth date must be a real YYYY-MM-DD, from 1900 onward,
   and no later than today's Asia/Seoul date. Gender must be an allowed enum value.
   Signup returns only user ID/nickname; regular signup proceeds to explicit login.
   passwordConfirm and hashes are never returned; confirmation is never persisted.

7. 로그인/토큰 구조

   Phone/password -
