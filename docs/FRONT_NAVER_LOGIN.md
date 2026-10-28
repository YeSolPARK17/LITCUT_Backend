# 네이버 로그인 — Android 전달용 (2026-10-25)

카카오·구글과 **같은 흐름**이다. 앱이 서버에 보내는 값은 네이버 로그인 SDK의 **access token** 하나다.

설계: [AUTH_EXPANSION_PLAN.md](AUTH_EXPANSION_PLAN.md). 구글: [FRONT_GOOGLE_LOGIN.md](FRONT_GOOGLE_LOGIN.md).

## 1. 값과 준비

| 항목 | 어디서 | 앱에 넣는 곳 |
|---|---|---|
| Client ID | `I6KZBmVM7joKGzFrOLKd` (네이버 개발자 센터 → 내 애플리케이션) | `local.properties` → `BuildConfig.NAVER_CLIENT_ID` |
| Client Secret | 같은 곳(담당자가 따로 전달, 문서에 적지 않음) | `local.properties` → `BuildConfig.NAVER_CLIENT_SECRET` |
| Client Name | 앱 이름(로그인 화면 표시용) | `BuildConfig.NAVER_CLIENT_NAME` 또는 문자열 리소스 |

- 네이버 SDK는 초기화할 때 Client Secret을 요구한다. 그래서 앱에 들어가는 것은 피할 수 없다. Git에는 올리지 않는다(`local.properties`는 무시 파일).
- 서버는 `NAVER_CLIENT_ID`만 갖는다. 서버는 액세스 토큰으로 프로필만 조회하므로 Client Secret이 필요 없다. 앱의 SDK 초기화에는 필요하다.
- 네이버 앱 설정의 Android 패키지 이름은 `com.example.login_team`이다. **패키지 이름이 바뀌면 네이버 설정도 바꾼다.**
- 네이버 앱이 **검수 전(개발 중)이면 멤버 관리에 등록한 테스터 계정만** 로그인된다. 다른 계정은 네이버 화면에서 실패한다.

## 2. 의존성과 초기화

```kotlin
// app/build.gradle.kts (버전은 출시 시점 최신 안정판 확인)
implementation("com.navercorp.nid:oauth:5.10.0")
```

```kotlin
// Application.onCreate 또는 로그인 화면 진입 시 한 번
NaverIdLoginSDK.initialize(
    context,
    BuildConfig.NAVER_CLIENT_ID,
    BuildConfig.NAVER_CLIENT_SECRET,
    BuildConfig.NAVER_CLIENT_NAME,
)
```

## 3. 로그인 → access token

```kotlin
private fun signInWithNaver() {
    NaverIdLoginSDK.authenticate(this, object : OAuthLoginCallback {
        override fun onSuccess() {
            val accessToken = NaverIdLoginSDK.getAccessToken()
            if (accessToken.isNullOrBlank()) showError("네이버 로그인 정보를 받지 못했어요")
            else loginToServer(accessToken)              // 4절
        }
        override fun onFailure(httpStatus: Int, message: String) {
            // 사용자가 취소한 경우도 여기로 온다. NaverIdLoginSDK.getLastErrorCode()로 구분
            if (NaverIdLoginSDK.getLastErrorCode() != NidOAuthErrorCode.CLIENT_USER_CANCEL) showError("네이버 로그인에 실패했어요")
        }
        override fun onError(errorCode: Int, message: String) = onFailure(errorCode, message)
    })
}
```

- 서버에는 **authenticate 성공 직후의 access token**을 보낸다. 네이버 access token은 유효 시간이 짧다(약 1시간). 오래 보관했다가 보내지 않는다.
- **로그아웃할 때** 서버 `POST /api/auth/logout`과 함께 `NaverIdLoginSDK.logout()`을 호출한다. 그래야 다음 로그인 때 계정을 다시 고를 수 있다.
- **탈퇴할 때** 네이버 연동 해제가 필요하면 `NidOAuthLogin().callDeleteTokenApi(...)`를 호출한다. 서버 탈퇴(`DELETE /api/auth/me`)는 네이버 연결 정보를 지우지만, 네이버 쪽 연동 해제는 하지 않는다(카카오와 같음).
- access token은 로그·애널리틱스·크래시 리포트에 남기지 않는다.

## 4. 서버 호출

### 4-1. 로그인

```http
POST /api/auth/social/naver
Content-Type: application/json

{ "accessToken": "<NaverIdLoginSDK.getAccessToken()>" }
```

보내는 값은 `accessToken` 하나다. 이메일·이름·네이버 ID를 따로 보내지 않는다(보내도 쓰지 않음).
- 서버는 이 토큰으로 네이버 프로필 API를 호출한다. 회원 식별은 네이버가 앱마다 따로 주는 `id`로 한다.
- **네이버 이메일**(제공 정보 "이메일 주소", 필수 동의)은 계정 이메일로 저장한다. 응답에 이메일이 없으면(드문 경우) 이메일 없이 가입되고 409 확인도 하지 않는다.
- 그 이메일을 이미 다른 회원이 쓰고 있으면 구글과 같이 **409**를 준다(4-3).
- 네이버 계정과 카카오·구글·이메일 계정은 자동으로 합쳐지지 않는다. 기존 계정에 연결하는 기능은 다음 단계에서 추가한다.

**기존 회원(이 네이버 계정이 연결된 회원)**: 200, 카카오와 같은 토큰 응답.

```json
{ "accessToken": "...", "refreshToken": "...", "tokenType": "Bearer", "expiresIn": 900, "user": { "id": "12", "nickname": "예솔" } }
```

**처음 쓰는 네이버 계정**: 200, 가입 필요.

```json
{ "requiresSignup": true, "socialSignupToken": "...", "expiresIn": 600, "requiredFields": ["nickname"] }
```

### 4-3. 같은 이메일의 다른 계정이 있을 때 (409)

```json
{ "success": false, "code": "EMAIL_ALREADY_REGISTERED", "message": "EMAIL_ALREADY_REGISTERED", "existingLoginMethods": ["KAKAO"] }
```

- 안내 예: "이미 카카오로 가입된 이메일이에요. 카카오로 로그인해 주세요."
- `existingLoginMethods` 값: `KAKAO` 카카오, `NAVER` 네이버, `GOOGLE` 구글, `EMAIL` 이메일, `PHONE` 휴대폰 번호.
- 가입(4-2) 때도 같은 409가 올 수 있다. 로그인과 가입 사이에 같은 이메일로 다른 계정이 생긴 경우다.

### 4-2. 가입 (카카오·구글과 같은 API)

```http
POST /api/auth/social/signup
{ "socialSignupToken": "...", "nickname": "예솔" }
```

201 토큰 응답. 이후 흐름(`GET /api/onboarding` 등)은 카카오와 같다.

## 5. 에러 코드

| HTTP | code | 상황 | 앱 처리 |
|---|---|---|---|
| 401 | `INVALID_SOCIAL_CREDENTIAL` | 토큰 무효·만료, `accessToken` 없음·형식 오류 | 네이버 로그인을 다시 해서 새 토큰으로 재시도 |
| 401 | `INVALID_LOGIN` | 연결된 회원이 비활성(탈퇴 등) | 로그인 실패 안내 |
| 409 | `EMAIL_ALREADY_REGISTERED` | 4-3 | `existingLoginMethods`로 안내 |
| 429 | `RATE_LIMITED` | 요청이 너무 많음 | 잠시 후 재시도 |
| 503 | `SOCIAL_NOT_CONFIGURED` | 서버에 네이버 Client ID/Secret 미설정 | "잠시 후 다시 시도" (서버 담당자 확인) |
| 503 | `SOCIAL_PROVIDER_UNAVAILABLE` | 네이버 서버 오류·응답 없음 | 잠시 후 재시도 |

가입(`/social/signup`) 에러는 카카오·구글과 같다.
- `INVALID_TOKEN`
- `INVALID_SOCIAL_GRANT`: 10분 만료 또는 이미 사용 → 로그인부터 다시
- `INVALID_NICKNAME`
- `NICKNAME_UNAVAILABLE`
- `EMAIL_ALREADY_REGISTERED`(4-3)

## 6. 시험 체크리스트

- [ ] 테스터로 등록된 네이버 계정으로 처음 로그인 → 닉네임 → 가입 → 온보딩
- [ ] 같은 계정으로 다시 로그인 → 바로 토큰
- [ ] 카카오로 가입한 계정과 같은 이메일의 네이버 계정으로 로그인 → 409 안내
- [ ] 로그인 창에서 취소 → 아무 변화 없음
- [ ] 로그아웃(`NaverIdLoginSDK.logout()` 포함) 후 다시 로그인
- [ ] 테스터가 아닌 계정 → 네이버 화면에서 실패(검수 전 정상 동작)
- [ ] 카카오·구글 로그인은 이전과 같음
