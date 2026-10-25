# 인증 방식 확장 조사 및 설계안

> **진행 상태 (2026-10-25):** 1단계 구글 구현 완료(`feature/qa-1018`). 결정은 다음과 같다.
> - `aud`는 `GOOGLE_WEB_CLIENT_ID`와 `GOOGLE_ALLOWED_AUDIENCES`(쉼표 구분, 선택).
> - 이메일은 `email_verified=true`일 때만 쓴다. false면 이메일 없이 가입할 수 있다.
> - 새 구글 계정의 확인된 이메일을 다른 활성 회원이 쓰면 409 `EMAIL_ALREADY_REGISTERED`와 `existingLoginMethods`를 돌려준다(자동 연결 없음). 카카오는 기존 동작을 유지한다.
> - Google 공개키를 받지 못하면 503 `SOCIAL_PROVIDER_UNAVAILABLE`.
> - DB 변경은 없다. 운영 확인 SQL: `SHOW COLUMNS FROM user_social_account LIKE 'provider'`와 `SHOW COLUMNS FROM auth_social_grant LIKE 'provider'`의 enum에 `GOOGLE`이 있는지, `SHOW COLUMNS FROM auth_social_grant LIKE 'email'`이 있는지 본다.
> - Android 전달: [FRONT_GOOGLE_LOGIN.md](FRONT_GOOGLE_LOGIN.md).
>
> **2단계 네이버 (2026-10-25):** 기존 `/social/naver` 흐름을 쓴다. 정한 것은 다음과 같다.
> - 회원 식별은 `response.id`다(네이버가 애플리케이션마다 따로 발급).
> - **(2026-10-26 변경)** 네이버 프로필 이메일을 계정 이메일로 쓰고, 구글과 같은 409 정책을 적용한다(사용자 결정). 네이버는 이메일 인증 여부를 주지 않는다. 그래서 남의 이메일을 연락처로 등록한 네이버 계정이 먼저 가입하면, 진짜 주인의 이메일 가입이 409가 되고 로그인 방식이 드러날 수 있다(계정 탈취는 아님).
> - 오류 구분: 네이버 401·4xx·결과 코드 이상은 401, 5xx·네트워크·시간 초과·JSON 오류는 503.
> - 환경 변수는 **`NAVER_CLIENT_ID`만**이다(2026-10-26 판단). 프로필 API(`/v1/nid/me`)는 `Authorization: Bearer <액세스 토큰>`만 받아서, 서버에 Client Secret이 필요 없다. 그래서 서버는 Secret을 보내지도 요구하지도 않는다. `NAVER_CLIENT_SECRET`은 나중에 서버가 네이버 토큰 삭제(탈퇴 시 연동 해제) 같은 호출을 하게 되면 그때 넣는다. 앱의 SDK 초기화에는 Secret이 필요하다.
> - 등록 정보: Client ID `I6KZBmVM7joKGzFrOLKd`, 제공 정보 이메일(필수), Android `com.example.login_team`, 상태 개발 중(테스터만 로그인).
> - DB 변경은 없다(provider 목록에 `NAVER` 이미 있음).
> - **이메일이 없을 때:** 이메일은 필수 동의라 보통 항상 온다. 그래도 응답에 없거나 형식이 틀리면 구글의 `email_verified=false`와 같이 처리한다. 이메일 없이 가입할 수 있고, 409 확인은 하지 않는다. 막고 싶다면 `NAVER_EMAIL_REQUIRED`(400) 같은 코드를 추가하면 되지만, 지금은 구글과 같게 둔다.
>
> **네이버 토큰 바꿔치기 검토 (2026-10-26)**
> - 위협: 공격자가 다른 앱(공격자 앱)에서 피해자가 네이버로 로그인해 받은 액세스 토큰을 우리 서버에 보낸다. 구글은 ID 토큰의 `aud`로, 카카오는 `access_token_info`의 `app_id`로 "우리 앱에 발급된 토큰인지"를 확인한다.
> - 네이버의 방어 근거: 프로필 API의 `id`는 **네이버 아이디가 아니라 애플리케이션마다 따로 발급되는 일련번호**다(네이버 개발자 센터 "회원 프로필 조회 API" 설명 기준).
>   - 그래서 다른 앱의 토큰으로 조회한 `id`는 우리 앱에서 같은 사람에게 발급된 `id`와 다르다.
>   - 결과적으로 기존 회원 계정에 로그인되지 않고, 새 가입 흐름(`requiresSignup`)으로 갈 뿐이다.
>   - 이 세션에서는 developers.naver.com을 직접 열 수 없어 원문을 다시 확인하지 못했다(이전 지식 기준). **확인 방법:** 테스트용 네이버 앱을 하나 더 등록하고 같은 네이버 계정으로 두 앱에서 로그인해, `/v1/nid/me`의 `id`가 다르게 나오는지 본다.
> - 남는 위험:
>   - 가입 흐름에서 공격자가 피해자 네이버 계정으로 우리 서비스에 **새 계정**을 만들 수 있다. 이 경우 409 정책 때문에 피해자 이메일이 이미 가입돼 있으면 막히고, 기존 계정에는 접근하지 못한다.
>   - 단, 409 응답으로 피해자 계정의 로그인 방식(`existingLoginMethods`)이 공격자에게 보일 수 있다.
> - 추가 검증 수단:
>   - 네이버에는 토큰이 어느 Client ID에 발급됐는지 돌려주는 공개 조회 API가 없다(구글 `aud`, 카카오 `app_id`에 해당하는 것). 이 세션에서 공식 문서로 다시 확인하지는 못했다.
>   - 대안 1: 앱이 refresh token까지 보내고, 서버가 우리 Client ID·Secret으로 갱신을 시도한다. 다른 앱의 토큰이면 실패한다. 하지만 Secret이 서버에 필요하고, 더 민감한 refresh token이 서버로 오며, 토큰을 회전시켜 SDK 상태와 어긋날 수 있다.
>   - 대안 2: 서버 측 인가 코드 방식(웹 리디렉션)이다. 네이티브 SDK 흐름과 맞지 않는다.
>   - 둘 다 비용 대비 이득이 작다고 보고 적용하지 않았다. 앱 단위 `id`를 근거로 둔다. 위 확인 방법에서 `id`가 앱마다 같게 나오면 대안 1을 다시 검토한다.
> - Android 전달: [FRONT_NAVER_LOGIN.md](FRONT_NAVER_LOGIN.md).
> - 계정 연결 API(3.2)는 이메일 다음, 마지막 단계다.
>
> **3단계 이메일 (2026-10-26 구현):** 정한 것은 다음과 같다.
> - `/api/auth/email/*` 7개 경로. 인증번호 6자리 메일 확인이 먼저이고 그다음 가입한다(결정 5·6의 (a)). 미인증 계정은 생기지 않는다.
> - 비밀번호는 bcrypt, 8자 이상 영문+숫자(이메일 계정 전용 규칙. 기존 휴대폰 비밀번호 규칙은 그대로).
> - 이미 쓰는 이메일은 인증번호 확인 단계에서 409 `EMAIL_ALREADY_REGISTERED` + `existingLoginMethods`(`EMAIL` 추가)를 준다. 발송 응답은 모두 같다(가입 여부 노출 없음).
> - 로그인 실패 제한: 이메일 HMAC 기준, `AUTH_LOGIN_FAILURE_WINDOW_SECONDS`(900) 안에 `AUTH_LOGIN_MAX_FAILURES`(5)회 틀리면 창이 끝날 때까지 429 `LOGIN_LOCKED`. 기존 `auth_rate_limit` 테이블을 재사용해서 `auth_login_failure` 테이블은 만들지 않았다.
> - 재설정은 이메일 계정만 대상이다. 끝나면 모든 세션을 해지하고 실패 횟수를 초기화한다.
> - 메일은 `services/mail/mailProvider.js` 인터페이스로 보낸다. 개발용 log만 있고, 그 밖에는 503 `MAIL_NOT_CONFIGURED`(이메일 가입·재설정 불가, 기존 이메일 계정 로그인은 가능).
> - DB 변경은 제안만 했다: `scripts/migrations/proposed_20261026_email_auth.sql`(`user.email_verified_at`, `auth_email_challenge`, `auth_email_proof`). 링크 방식 `auth_email_action` 대신 인증번호 방식 테이블로 바꿨다.
> - Android 전달: [FRONT_EMAIL_LOGIN.md](FRONT_EMAIL_LOGIN.md). 배포 절차: [DEPLOY_AUTH_EXPANSION.md](DEPLOY_AUTH_EXPANSION.md).

## 0. 작업 범위와 조사 기준

조사 저장소는 `C:\Users\YESOL\LITCUT_Backend_qa`, 브랜치는 `feature/qa-1018`, 조사 기준 HEAD는 `e36336b`이다. 조사 시 작업 트리는 깨끗했다. 라우트, 서비스, repository, auth 설정, schema 및 migration 초안, `.env.example`, 관련 테스트를 읽기 전용으로 확인했다. DB에는 접속하지 않았고 코드·DDL·환경설정은 변경하지 않았다. 이 파일은 검토용 설계 초안이며 구현 승인을 대신하지 않는다.

## 1. 현재 인증 구조

### 1.1 구성과 카카오 신규 가입/로그인 흐름

요청 경로는 `app.js`에서 `/api/auth`에 연결된 `routes/authRoutes.js`이며, `controllers/authController.js`가 공통 IP 제한·응답 처리를 하고 `services/authService.js`가 트랜잭션 로직을 담당한다. DB 접근은 `repositories/authRepository.js`에 모여 있고 소셜 credential 검증은 `services/social/providerVerifier.js`가 담당한다.

현재 카카오 요청 흐름은 다음과 같다.

1. Android가 `POST /api/auth/social/kakao`에 `{ "accessToken": "<Kakao access token>" }`을 보낸다.
2. Provider verifier가 카카오 access-token-info API를 호출해 앱 ID와 토큰 만료·사용자 ID를 확인하고, 카카오 사용자 프로필의 ID가 같은지 비교한다. 카카오 이메일은 `is_email_valid=true`, `is_email_verified=true`인 경우에만 검증된 이메일로 반환한다. 앱 ID 불일치, 만료/잘못된 응답, 외부 API 오류는 fail-closed로 처리한다.
3. `user_social_account`에서 `(provider, provider_user_id)`를 찾는다. 기존 연결이면 활성 사용자·계정을 확인하고 공통 자체 access/refresh 토큰을 발급한다.
4. 미연결 신원이라면 서버가 32 random-byte base64url 토큰을 발급하고 SHA-256 해시만 `auth_social_grant`에 저장한다. 기본 만료 600초(`AUTH_PROOF_TTL_SECONDS`), 단일 사용이다. 응답은 `requiresSignup`, `socialSignupToken`, `expiresIn`, `requiredFields: ["nickname"]`이다.
5. Android가 `POST /api/auth/social/signup`에 `{ "socialSignupToken": "...", "nickname": "..." }`을 보낸다. 서버는 grant를 잠그고 만료/재사용 여부를 검사한 뒤 소비하고, 서버 보유 provider ID와 nickname으로 사용자를 생성한다. 요청의 임의 `phone`/`userId`는 소셜 identity로 신뢰하지 않는다. 사용자는 새 자체 세션을 받는다.

provider ID가 계정 식별의 기준이며 이메일은 identity key가 아니다. 기존 코드의 `availableEmail()`은 이미 활성 사용자에게 속한 이메일을 발견하면 로그에 주소를 남기지 않고 새 계정에서 이메일 저장만 생략한다. 즉 현재 카카오 가입은 동일 이메일이 있어도 계정 생성을 계속할 수 있다. 새 provider/email 흐름에서 요구하는 “기존 방식 로그인 후 명시적 연결” 정책을 추가하면 충돌 시 처리 변경이 필요하다. 카카오의 기존 로그인 성공 경로는 유지하되, 새 경로에 우선 충돌 안내를 추가하고 카카오 신규 가입 충돌 처리 범위를 별도로 승인받는 방안이 안전하다.

### 1.2 현재 사용자·소셜·grant 테이블

| 테이블 | 현재 역할과 주요 구조 |
|---|---|
| `user` | `user_id BIGINT UNSIGNED` PK, `email`, `password`, `nickname`, `status`, `deleted_at`, profile fields. canonical 신규 schema에는 email/password NOT NULL이지만 `scripts/migrations/20261004-auth.sql`은 둘 다 nullable로 바꿔 소셜/전화 비밀번호 없는 사용자를 허용한다. `active_email` generated column과 unique key로 활성 계정 이메일 중복을 막도록 설계됐다. |
| `user_social_account` | `social_account_id` PK, `user_id` FK, `provider ENUM('KAKAO','NAVER','GOOGLE')`, `provider_user_id`. `(provider, provider_user_id)` unique로 소셜 신원을 한 사용자에만 연결하고 `(user_id, provider)` unique로 사용자당 provider 계정 하나를 허용한다. |
| `auth_social_grant` | `token_hash` SHA-256 PK, 위와 같은 provider enum, provider user ID, 만료/소비 상태. `20261021-social-email-and-scene-end-time.sql`이 nullable `email`을 추가한다. 이 migration 적용 여부는 배포 대상에서 사전 확인해야 한다. |
| `auth_session` / `auth_refresh_token` | 세션 만료/취소 및 refresh token 해시·만료·사용 여부를 저장한다. refresh는 세션에 FK로 연결된다. |
| `auth_rate_limit` | HMAC으로 만든 bucket hash의 hit count와 만료를 저장한다. 현재 인증/IP/전화번호 제한에 사용한다. |

기존 `auth_phone_challenge`와 `auth_proof`는 전화번호 기반이며, proof 목적 enum도 전화 인증에 맞춰져 있다. 이메일 인증에 해당하는 검증 시각, 이메일 challenge/proof 저장 구조는 없다. 2026-10-14 migration은 전화 로그인 목적을 enum에 추가한다.

### 1.3 자체 토큰, 만료, 리프레시, 로그아웃, 탈퇴

- Access token은 HS256 JWT, 기본 900초(15분), 최대 3,600초다. `sub=user_id`, `sid=session_id`, `iss=litcut`, `aud=litcut-android`를 담고, API 인증 시 JWT 검증 외에 세션 DB의 만료/취소와 계정 활성 상태도 검사한다.
- Refresh token은 별도 32 random-byte base64url 불투명 값이다. 원문은 DB에 저장하지 않고 SHA-256 해시만 보관한다. 기본 세션/refresh 만료는 2,592,000초(30일), 최대 7,776,000초(90일)다. refresh 성공 때 기존 토큰을 사용 처리하고 새 토큰을 발급한다. 사용된 토큰의 재사용이 확인되면 세션 전체를 취소해 이미 발급된 access도 차단한다.
- `POST /api/auth/logout`은 현재 session ID를 취소한다. 외부 provider 토큰 폐기/unlink는 현 구현 범위가 아니다.
- `DELETE /api/auth/me`는 계정을 soft-delete하고 PII를 비우며 모든 세션/refresh를 취소하고 소셜 연결을 제거한다. 기록 FK 보존 정책에 따라 콘텐츠 기록은 유지될 수 있다.
- 소셜 가입 토큰은 자체 access/refresh token과 별개인 10분 기본, 30분 이하의 일회용 가입 grant다. 원문 대신 해시를 저장한다.

현재 전화 OTP도 SMS 인증용일 뿐 이메일 인증 수단은 아니다. 현재 password 로그인은 `POST /api/auth/login`에서 전화번호와 bcrypt 비밀번호를 사용한다. legacy `POST /api/auth/signup` 역시 이메일/password 신규 가입이 아니라 전화번호 확인에 의존하는 경로다.

## 2. Google/Naver가 이미 구현되어 있는 범위

인증 구조 자체는 provider 공통 인터페이스를 이미 갖고 있다. `authRoutes.js`는 `KAKAO`, `NAVER`, `GOOGLE` 세 경로를 같은 `service.social(provider, body)` 흐름에 연결한다. `.env.example`에는 `GOOGLE_WEB_CLIENT_ID`, `NAVER_CLIENT_ID`, `NAVER_CLIENT_SECRET`, `KAKAO_APP_ID`가 이미 있고 `package.json` 및 lockfile에는 `google-auth-library`가 선언돼 있다. `auth_social_grant.provider`와 `user_social_account.provider` enum에도 Google/Naver가 들어 있다.

현재 verifier 상태 및 보완점:

| Provider | 현재 동작 | 보완 필요 |
|---|---|---|
| Kakao | access token 검증 API와 사용자 프로필 API, 앱 ID/만료/ID 대조. 동의·유효·검증된 경우에만 이메일 반환 | 기존 경로/응답/오류 동작을 회귀 테스트로 고정하고 새 provider 작업에서 동작을 바꾸지 않는다. |
| Google | `google-auth-library`의 `verifyIdToken({idToken, audience: GOOGLE_WEB_CLIENT_ID})`; `sub`와 허용된 `iss` 검사. 공통 가입 grant 흐름에 연결됨 | `email_verified`를 검사하지 않고 verified email도 반환하지 않는다. 현재 unit test도 `sub`와 `iss`만 있는 토큰을 받아들이므로 요구 조건을 만족하지 않는다. 설정 이름이 WEB client 하나라 Android가 요청한 token의 `aud`와 실제 등록 audience를 확인해야 한다. |
| Naver | access token으로 `https://openapi.naver.com/v1/nid/me` 호출, client ID/secret 헤더, 응답 `resultcode`와 `response.id` 확인. timeout 5초 및 redirect 거부 처리 | 기본 식별 흐름은 존재한다. Android token 발급 설정, 실제 만료/오류 응답 및 선택 profile field 정책을 통합 테스트로 고정한다. 현재 email은 읽지 않는다. |

따라서 “나머지 소셜 2개를 처음부터 새로 구현”하는 작업보다는 기존 Google/Naver 경로의 보안 요구 검증·누락된 claims·Android 연동을 보완하는 단계가 정확하다. provider enum/table 확장은 필요하지 않다. 이메일 인증 방식은 소셜 provider가 아니므로 enum에 `EMAIL`을 넣기보다 `user.email/password` 자격증명으로 모델링하는 편이 맞다.

## 3. 제안 설계

### 3.1 공통 소셜 검증 인터페이스

현재 verifier/service 경계를 유지한다.

```text
SocialCredentialVerifier.verify(provider, credential)
  -> { providerUserId, email?, emailVerified? }
```

- Provider별 검증기는 각 공급자의 서버 검증을 수행하고, 사용자 ID는 응답의 immutable `sub`/`id`만 사용한다. 클라이언트가 보낸 이메일·닉네임·사용자 ID는 identity로 사용하지 않는다.
- 공통 auth service는 검증된 identity로 기존 `user_social_account` 조회 → 기존 세션 발급 또는 일회용 grant 생성 → nickname 가입/명시적 계정 연결을 수행한다.
- Kakao 구현은 기존 분기·호출 순서를 그대로 둔다. 새 검증 결과 필드를 추가해도 기존 이메일 처리 동작을 변경하지 않는다.
- Provider 장애/timeout은 외부 계정 생성이나 fallback으로 전환하지 않고 일시 오류로 반환한다. credential, profile, email, access token은 로그에 남기지 않는다.

#### Google

- Android는 Credential Manager의 Google sign-in으로 ID token을 얻어 `POST /api/auth/social/google`의 `idToken` 필드에 전달한다. Google ID token만 인증 근거로 사용하고, 클라이언트가 보내는 사용자 프로필/이메일은 무시한다.
- 서버는 `google-auth-library`의 `verifyIdToken`을 사용해 서명, 만료, `aud`를 검증하고, `iss`가 Google 허용 issuer 중 하나인지 확인한다. `sub`가 비어 있거나 잘못된 형식이면 거부한다.
- 허용 `aud`는 실제 Android OAuth 구성을 확인해 환경변수 allowlist와 정확히 일치시킨다. Android 앱이 서버 client ID를 audience로 요청하는 구성이면 해당 client ID만 허용하고, 여러 OAuth client를 허용할 때는 승인된 ID를 명시적으로 나열한다. wildcard/임의 aud는 금지한다.
- `email`은 형식 검증만으로 신뢰하지 않는다. `email_verified === true`일 때만 검증된 이메일 속성으로 전달/표시한다. false/missing이면 provider ID 로그인은 가능하되 email을 저장하지 않고, 이메일 소유 증명이 필요한 기능에 사용하지 않는다.
- Google ID token은 서버 자체 access/refresh token으로 교환한다. Google token을 API Bearer로 받지 않는다.

#### Naver

- Android Naver SDK가 발급한 access token을 `POST /api/auth/social/naver`의 `accessToken`으로 보낸다.
- 백엔드는 기존 `/v1/nid/me` 호출로 token에 대응하는 사용자 정보를 조회하고 성공 result code와 안정된 `response.id`를 확인한다. client ID/secret은 서버 전용 환경변수에만 둔다. 외부 호출 timeout, redirect 차단, provider 장애와 잘못된 credential의 구분을 유지한다.
- `response.id`가 유일한 identity다. 선택적 `email` 필드는 Naver API 응답 및 해당 앱의 제공 범위를 확인한 뒤 별도 연락처로만 처리한다. 검증 상태가 분명하지 않은 email은 이메일 로그인 인증이나 계정 자동 연결에 사용하지 않는다.

#### 이메일 및 비밀번호

- 현재 phone/password endpoint를 깨지 않도록 첫 출시에서는 별도 `/api/auth/email/*` route namespace를 추가한다. 이메일 등록/로그인 경로가 안정된 뒤 phone 로그인 통합 여부를 별도 승인한다.
- 가입 입력은 `email`, `password`, `passwordConfirm`, `nickname`과 필요한 선택 프로필로 한정한다. 이메일을 정규화해 중복 확인하고 bcryptjs 기존 의존성과 기존 password 정책을 재사용한다. 현재 정책은 최소 10자, 영문/숫자/기호 포함, bcrypt 입력 상한 72 bytes이며 cost 기본 12(허용 범위 10~15)다. 이메일 전용 정책을 변경하려면 Android·API 사양을 함께 정한다.
- 가입 시 검증 전 계정은 `email_verified_at=NULL`로 둔다. 검증 전 세션 발급은 하지 않는다. 인증 완료 후에만 자체 세션을 발급한다. 활성 이메일 unique 제약은 pending 등록의 이메일도 예약할 수 있으므로 만료된 미인증 계정 정리와 재가입 정책을 정한다. 즉시 행 삭제/재사용보다는 만료 처리·재발송/정리 절차를 검토한다.
- verification/password reset은 고엔트로피 1회용 토큰의 SHA-256 해시만 저장하고 purpose·만료·소비를 검사한다. 비밀번호 재설정 성공 시 기존 사용자의 전체 session/refresh를 취소한다.
- 로그인 실패 제한은 기존 IP/provider rate limit에 더해 정규화된 이메일의 HMAC bucket 기준으로 누적 실패 횟수/window/잠금 만료를 관리한다. 성공하면 실패 상태를 초기화한다. raw email/IP/password는 rate-limit 테이블이나 로그에 저장하지 않는다. 존재하지 않는 계정/잘못된 비밀번호/미인증 계정의 응답과 타이밍은 계정 열거를 줄이는 방향으로 통일한다.
- 이메일 발송은 `MailProvider.send({to, template, actionUrl, expiresAt})` 인터페이스로 분리한다. 개발 콘솔 sink는 `NODE_ENV=development`에서 명시적으로 선택될 때만 동작하고 production에서는 시작 단계에서 거부한다. 로컬 테스트를 위해 action URL/token을 출력하더라도 개발 로그 경로에 한정하고 수신자/credential을 마스킹하며 로그를 외부 수집하지 않는다. 실제 발송 사업자 결정은 후속 작업이다.

제안 API(이름/응답은 구현 전 OpenAPI와 Android 계약으로 확정):

| API | 주요 요청 | 동작 |
|---|---|---|
| `POST /email/signup` | `{email,password,passwordConfirm,nickname}` | 중복/형식 확인 후 검증 mail 발송, 세션은 아직 발급하지 않음. 응답은 account enumeration 방지 고려. |
| `POST /email/verify` | `{verificationToken}` | 해시/만료/목적/소비 검증, `email_verified_at` 설정, 성공 시 자체 session 발급 또는 별도 로그인 진행(한 가지로 계약 확정). |
| `POST /email/resend-verification` | `{email}` | 등록 여부를 드러내지 않는 수락 응답, rate limit 적용. |
| `POST /email/login` | `{email,password}` | 검증된 active 계정만 bcrypt 확인 후 공통 session/refresh 발급. 실패는 generic login error. |
| `POST /email/password/forgot` | `{email}` | 항상 동일한 수락 응답, 존재하는 검증 이메일에만 reset link 발송. |
| `POST /email/password/reset` | `{resetToken,newPassword,passwordConfirm}` | 단회 토큰 소비, bcrypt 업데이트, 해당 사용자 세션/refresh 취소. |

### 3.2 이메일 충돌 및 계정 연결

- 같은 이메일이라는 이유로 소셜 subject와 기존 사용자를 자동 합치지 않는다. provider 신원은 `(provider, provider_user_id)` unique key로만 연결한다.
- 새 Google/Naver/email 가입 또는 신규 provider 연결에서 이미 사용 중인 이메일이 감지되면 “이미 가입된 계정일 수 있습니다. 기존 로그인 방식으로 로그인한 뒤 계정 연결을 진행하세요.”라는 안내를 제공한다. 확정적인 account enumeration을 줄이려면 UI에는 조건부 표현을 쓰고 서버 응답/시간도 가능한 한 동일하게 한다.
- 기존 Kakao 계정의 로그인은 현재 `(provider, provider_user_id)` 기준 동작을 보존한다. 새 충돌 정책이 현재 `availableEmail()`의 이메일 생략 동작에 영향을 줄 수 있으므로, Kakao 신규 가입의 이메일 충돌 응답은 별도 호환성 결정으로 분리한다. 승인 전 기존 Kakao 가입/로그인 분기를 공통 충돌 동작으로 바꾸지 않는다.
- 기존 `POST /api/auth/social/link`는 로그인 세션 + 해당 계정의 전화번호 OTP proof를 요구한다. 전화번호 없는 Kakao 소셜 전용 계정이나 이메일/password 계정의 일반적인 재인증 연결 API가 아니다. 이를 바꾸기보다 새 API를 추가한다.
- 제안 연결 API: 기존 방식 로그인 후 `POST /api/auth/account-links/reauth`로 현재 비밀번호, 기존 provider 재인증 또는 verified phone OTP를 확인해 사용자·현재 session에 묶인 짧은 1회용 `reauthGrant`를 발급한다. 이어서 `POST /api/auth/account-links/social`에 `{provider, idToken|accessToken, reauthGrant}`를 보낸다. 서버가 provider를 다시 검증하고 grant의 user/session 바인딩과 유효성을 확인한 뒤 unique 제약을 기준으로 transaction 안에서 연결한다. 이메일 일치만으로는 reauth를 대체하지 않는다.
- `user_social_account`의 두 unique 제약은 유지한다. 이미 다른 사용자에 연결된 provider identity, 해당 계정에 같은 provider 연결이 있는 경우 409 처리한다. 최초 구현에서 기존 `/social/link`의 body/응답·전화 인증 의미를 변경하지 않는다. 연결 해제 API는 마지막 로그인 수단 방지와 재인증 정책이 정해질 때까지 범위에서 제외한다.

### 3.3 Android 작업

- Google: Android Credential Manager 설정, 승인된 OAuth client/server audience 구성, ID token 획득 및 `idToken` 전송. Google email/닉네임은 UI 보조값일 뿐 서버 검증 데이터로 간주하지 않는다.
- Naver: Naver SDK 로그인, access token을 `accessToken`으로 전달. 네이버 SDK는 초기화에 client secret을 요구하므로 앱에 포함될 수밖에 없다(2026-10-25 정정). Git·로그에는 넣지 않는다.
- 카카오: 기존 access token과 API 경로 그대로 유지.
- 공통 소셜 UI: 기존 계정은 자체 session 저장, 신규 신원은 `requiresSignup`에 따라 nickname 입력 후 `socialSignupToken`으로 가입. 토큰은 서버 목적·만료가 짧으므로 앱에서 로그/analytics에 기록하지 않는다.
- 이메일 UI: 이메일/password 가입, 인증 메일 재전송/완료, 로그인, 비밀번호 찾기/재설정, 이미 가입된 이메일 안내, 로그인 후 연결 확인 화면을 추가한다. password 및 verification/reset token을 analytics·crash report에 기록하지 않는다.
- 각 flow는 앱 취소, provider 장애, 만료 token, 이미 가입된 이메일, 네트워크 재시도, 닉네임 중복을 UI 상태로 처리한다.

### 3.4 DB 변경 제안 — SQL 초안만

아래는 설계를 설명하는 migration 초안이다. 이번에는 실행하지 않았다. 적용 전 대상 DB의 실제 `SHOW CREATE TABLE`, duplicate data, migration 적용 이력을 읽기 전용으로 확인해야 한다.

기존 `user.email`/`password` nullable 변경은 `20261004-auth.sql`에 있고, active email unique key는 canonical `scripts/schema.sql`에 있다. 신규 email auth에는 아래와 같은 추가가 필요하다.

```sql
-- Proposed only. Verify whether the column exists and audit historical email provenance first.
ALTER TABLE `user`
  ADD COLUMN `email_verified_at` datetime(3) NULL DEFAULT NULL;

-- One-time email verification, password reset, and email-change proof.
-- Store token hash only; never persist a raw link token.
CREATE TABLE `auth_email_action` (
  `token_hash` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `user_id` bigint unsigned NOT NULL,
  `email` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL,
  `purpose` enum('VERIFY_EMAIL','PASSWORD_RESET','CHANGE_EMAIL') NOT NULL,
  `expires_at` datetime(3) NOT NULL,
  `consumed` boolean NOT NULL DEFAULT false,
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`token_hash`),
  KEY `idx_email_action_user_purpose` (`user_id`,`purpose`,`expires_at`),
  KEY `idx_email_action_expiry` (`expires_at`),
  CONSTRAINT `fk_email_action_user` FOREIGN KEY (`user_id`)
    REFERENCES `user` (`user_id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Failed-password state keyed by a server-side HMAC, not the email address.
CREATE TABLE `auth_login_failure` (
  `principal_hash` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `window_started_at` datetime(3) NOT NULL,
  `failed_count` int unsigned NOT NULL DEFAULT 0,
  `locked_until` datetime(3) DEFAULT NULL,
  `updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
    ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`principal_hash`),
  KEY `idx_login_failure_lock` (`locked_until`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

계정 연결용 reauthentication grant 테이블도 필요할 수 있다. 기존 `auth_social_grant`는 signup 전용이며 user/session 바인딩이 없으므로 그대로 연결 grant로 재사용하지 않는 것을 권한다.

```sql
-- Optional proposed table if a one-time reauthentication grant is used.
CREATE TABLE `auth_reauth_grant` (
  `token_hash` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `user_id` bigint unsigned NOT NULL,
  `session_id` char(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `expires_at` datetime(3) NOT NULL,
  `consumed` boolean NOT NULL DEFAULT false,
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`token_hash`),
  KEY `idx_reauth_user_session` (`user_id`,`session_id`,`expires_at`),
  CONSTRAINT `fk_reauth_user` FOREIGN KEY (`user_id`)
    REFERENCES `user` (`user_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_reauth_session` FOREIGN KEY (`session_id`)
    REFERENCES `auth_session` (`session_id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

`email_verified_at`의 역사 데이터 backfill은 출처가 확실한 행만 별도 승인 후 수행한다. 기존 이메일은 모두 verified로 일괄 간주하지 않는다. provider enum은 이미 Google/Naver를 포함하므로 변경하지 않는다. 기존 unique index/active email 컬럼은 실제 DB에 존재하는지 먼저 확인하며, canonical schema와 incremental migrations 간 편차를 가정으로 덮지 않는다.

### 3.5 환경변수 이름 목록 (값 없음)

현재 `.env.example`에 이미 있는 auth/provider 변수:

- `JWT_SECRET`, `AUTH_OTP_SECRET`
- `AUTH_ACCESS_TTL_SECONDS`, `AUTH_REFRESH_TTL_SECONDS`, `AUTH_PROOF_TTL_SECONDS`
- `AUTH_OTP_TTL_SECONDS`, `AUTH_OTP_RESEND_SECONDS`, `AUTH_OTP_MAX_ATTEMPTS`, `AUTH_BCRYPT_COST`
- `KAKAO_APP_ID`, `GOOGLE_WEB_CLIENT_ID`, `NAVER_CLIENT_ID`, `NAVER_CLIENT_SECRET`

추가 설계 후보(이름만 제안, 값 미설정):

- Google aud 설정을 복수 client로 허용해야 하는 경우: `GOOGLE_ALLOWED_AUDIENCES` (현재 `GOOGLE_WEB_CLIENT_ID`와 중복되는지 먼저 정리; 둘 다 무조건 활성화하지 않음)
- 이메일 URL 및 발신: `AUTH_PUBLIC_BASE_URL`, `AUTH_MAIL_PROVIDER`, `AUTH_MAIL_FROM`
- 이메일 인증/재설정: `AUTH_EMAIL_VERIFY_TTL_SECONDS`, `AUTH_EMAIL_RESET_TTL_SECONDS`, `AUTH_EMAIL_RESEND_SECONDS`
- 로그인 실패 정책: `AUTH_LOGIN_FAILURE_WINDOW_SECONDS`, `AUTH_LOGIN_MAX_FAILURES`, `AUTH_LOGIN_LOCK_SECONDS`
- 연결 재인증: `AUTH_REAUTH_TTL_SECONDS`

SMTP/API credentials는 구현 후 실제 발송 업체 선택에 따라 secret store에만 둔다. `.env.example`, 앱, 로그, 문서에는 값을 넣지 않는다. Console mailer는 development 전용이며 production에서는 선택 불가여야 한다.

## 4. 단계별 구현·배포 순서

### 1단계 — Google 보안 보완 및 Android 출시

- 기존 `/social/google` 공통 흐름을 재사용한다. ID token `aud`, `iss`, `exp`, `sub`, `email_verified` 검증 및 검증된 이메일 처리 테스트를 먼저 보강한다.
- Android OAuth client audience와 `GOOGLE_WEB_CLIENT_ID`의 실제 값 종류/요청 설정을 확인한다. 필요한 경우 명시 allowlist 설정을 추가한다.
- 이미 가입된 이메일은 자동 연결하지 않고 계정 안내를 반환한다. 연결 동작은 명시적 재인증 API를 통해서만 한다.
- kakao verifier/service 및 Kakao login/signup contract regression tests를 고정한 뒤 별도 배포한다. migration은 `email_verified_at` 도입을 이 단계에서 함께 할지 이메일 단계까지 미룰지 확정한다.

### 2단계 — Naver 검증 완료 및 Android 출시

- 기존 `/social/naver`와 `/v1/nid/me` 경로의 success/error/timeout, 응답 ID 안정성, client secret 서버 보관을 테스트한다.
- Naver 이메일은 별도 검증상태 확인 전 account linking 기준으로 사용하지 않는다. email을 가져오는 경우도 `email_verified_at`의 신뢰 정책과 migration 선행 여부를 확정한다.
- 동일 공통 grant/session 흐름과 Kakao 회귀 테스트를 통과시켜 독립 배포한다. 현 schema provider enum 변경은 필요하지 않다.

### 3단계 — 이메일 인증/비밀번호 및 계정 연결

- 먼저 DDL proposal preflight, 이메일 정규화·중복 데이터 조사, verified 상태 backfill 정책, 이메일 발송 provider interface를 확정한다.
- Migration을 단계별 적용하고 `email_verified_at`, `auth_email_action`, `auth_login_failure`를 추가한다. reauth grant 설계를 채택할 경우 그 테이블은 별도 migration으로 추가한다.
- 새 `/email/*` endpoints, rate/failure lockout, bcrypt 저장, 인증/재설정 및 기존 세션 revoke를 구현한다. 기존 phone `/signup`, `/login`, Kakao routes는 그대로 유지한다.
- 계정 연결 API는 기존 방식 재인증 → scoped single-use grant → 신규 provider credential 검증 → unique transaction 순으로 구현한다. 기존 `/social/link` phone proof 계약은 변경하지 않는다.
- Node unit/integration 테스트, Kakao contract, Google/Naver claim tests, collision/no-auto-merge tests, email enumeration/rate tests, migration preflight/rollback rehearsal을 끝낸 뒤 feature flag/route 단위로 배포한다.

각 단계는 provider별 route/config가 준비된 환경에서 독립 배포 가능하게 만들고, 미설정 provider는 기존처럼 fail-closed 해야 한다. 구버전 Kakao 세션/refresh와 기존 계정 데이터는 보존한다.

## 5. 구현 전 확인·결정 필요 사항

1. Google Android가 실제로 발급할 ID token audience와 허용할 OAuth client ID 목록.
2. Naver API에서 사용할 access token/profile 응답 범위와 Naver email을 verified contact로 간주할지 여부.
3. 동일 email 충돌 시 UI의 안내 문구 및 기존 Kakao 신규 가입 충돌 동작을 어디까지 보존할지. 현재 동작은 collision 이메일만 생략하고 가입을 허용한다.
4. 이메일 등록 시 이메일 확인 전 사용자 행/닉네임을 예약할지, pending 계정을 언제 만료·재사용할지.
5. 기존 사용자 이메일의 verified 상태를 어떻게 처리할지. 현 schema에는 verification provenance/timestamp가 없다.
6. 이메일 인증을 링크 token 또는 OTP code 중 어떤 UX로 제공할지, 실제 발송 provider 선택.
7. 로그인 실패 임계치/잠금 기간, global IP 제한과 계정별 HMAC 제한을 어떤 조합으로 설정할지.
8. 기존 계정 연결에서 reauth 수단/유효시간과 연결 해제 및 마지막 로그인 수단 보호 정책.
9. 배포 전 DB의 `20261004-auth.sql`, `20261014-passwordless-phone-auth.sql`, `20261021-social-email-and-scene-end-time.sql` 적용 상태와 실제 `user`/grant/index 구조.

이 문서 작성 단계에서는 위 결정을 추정해 확정하지 않았다. 확인 후 구현 범위와 migration 파일을 별도로 승인받는다.

