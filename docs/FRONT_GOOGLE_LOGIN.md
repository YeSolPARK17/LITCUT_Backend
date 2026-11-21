# 구글 로그인 — Android 전달용 (2026-10-25)

카카오 로그인과 **같은 흐름**이다. 다른 점은 두 가지다.
- 앱이 서버에 보내는 값이 Google **ID 토큰**(`idToken`)이다.
- 이메일 충돌 시 409 안내가 있다(4절).

설계: [AUTH_EXPANSION_PLAN.md](AUTH_EXPANSION_PLAN.md).

## 1. 값과 준비

| 항목 | 값 |
|---|---|
| serverClientId (웹 클라이언트 ID) | `906843498452-1025igo71l8s7q1sqo60ilvc6ba5pdpf.apps.googleusercontent.com` |
| Android OAuth 클라이언트 | 패키지 `com.example.login_team` + **디버그 키 SHA-1**만 등록됨 |

- 클라이언트 ID는 비밀값이 아니다(앱에 들어가는 공개 값). 카카오 키처럼 `local.properties` → `BuildConfig.GOOGLE_WEB_CLIENT_ID`로 넣는 것을 권장한다.
- Android 클라이언트 ID는 앱 코드에 넣지 않는다. 구글 콘솔에 등록만 돼 있으면 된다.
- **릴리스 빌드·Play 배포 앱은 지금 로그인되지 않는다.**
  - 지금은 디버그 키 SHA-1만 등록돼 있다.
  - 릴리스(업로드) 키 SHA-1과 Play 앱 서명 키 SHA-1을 Android 클라이언트로 추가 등록해야 한다.
  - 출시 전에 **패키지 이름이 바뀌면** Android 클라이언트를 새 패키지로 다시 등록한다. 서버와 웹 클라이언트 ID는 바뀌지 않는다.

## 2. 의존성

```kotlin
// app/build.gradle.kts (버전은 출시 시점 최신 안정판 확인)
implementation("androidx.credentials:credentials:1.3.0")
implementation("androidx.credentials:credentials-play-services-auth:1.3.0")
implementation("com.google.android.libraries.identity.googleid:googleid:1.1.1")
```

## 3. Credential Manager로 ID 토큰 받기

```kotlin
private val credentialManager by lazy { CredentialManager.create(this) }

private suspend fun signInWithGoogle() {
    // "Google로 로그인" 버튼용. 계정 선택 화면이 항상 뜬다.
    val option = GetSignInWithGoogleOption.Builder(BuildConfig.GOOGLE_WEB_CLIENT_ID).build()
    val request = GetCredentialRequest.Builder().addCredentialOption(option).build()
    try {
        val credential = credentialManager.getCredential(this, request).credential
        if (credential is CustomCredential &&
            credential.type == GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL) {
            val idToken = GoogleIdTokenCredential.createFrom(credential.data).idToken
            loginToServer(idToken)                      // 4절
        } else {
            showError("구글 로그인 정보를 받지 못했어요")
        }
    } catch (e: GetCredentialCancellationException) {
        // 사용자가 닫음: 아무것도 하지 않는다
    } catch (e: NoCredentialException) {
        showError("기기에 구글 계정이 없거나 앱 등록(SHA-1)이 맞지 않아요")
    } catch (e: GetCredentialException) {
        showError("구글 로그인에 실패했어요")
    } catch (e: GoogleIdTokenParsingException) {
        showError("구글 로그인에 실패했어요")
    }
}
```

- `GetSignInWithGoogleOption` 대신 `GetGoogleIdOption`(하단 시트)을 써도 된다. 같은 `serverClientId`를 넣는다.
  - `setFilterByAuthorizedAccounts(false)`면 처음 쓰는 계정도 보인다.
- 토큰의 `aud`가 이 웹 클라이언트 ID가 되고, 서버는 이 값만 받는다. **Android 클라이언트 ID를 serverClientId로 넣으면 서버에서 401이 난다.**
- **로그아웃할 때** 서버 `POST /api/auth/logout`과 함께 `credentialManager.clearCredentialState(ClearCredentialStateRequest())`를 호출한다. 그래야 다음 로그인 때 계정을 다시 고를 수 있다.
- ID 토큰·서버 토큰은 로그·애널리틱스·크래시 리포트에 남기지 않는다.

## 4. 서버 호출

### 4-1. 로그인

```http
POST /api/auth/social/google
Content-Type: application/json

{ "idToken": "<GoogleIdTokenCredential.idToken>" }
```

보내는 값은 `idToken` 하나다. 이메일·이름·구글 ID를 따로 보내지 않는다(보내도 쓰지 않음). 서버는 Google 공개키 서명, `aud`, `iss`, 만료를 확인하고, 이메일은 `email_verified=true`일 때만 저장한다.

**기존 회원(이 구글 계정이 연결된 회원)**: 200, 카카오와 같은 토큰 응답.

```json
{ "accessToken": "...", "refreshToken": "...", "tokenType": "Bearer", "expiresIn": 900, "user": { "id": "12", "nickname": "예솔" } }
```

**처음 쓰는 구글 계정**: 200, 가입 필요.

```json
{ "requiresSignup": true, "socialSignupToken": "...", "expiresIn": 600, "requiredFields": ["nickname"] }
```

### 4-2. 가입 (카카오와 같은 API)

```http
POST /api/auth/social/signup
{ "socialSignupToken": "...", "nickname": "예솔" }
```

201 토큰 응답. 이후 화면 흐름(온보딩 등)은 카카오와 같다(`GET /api/onboarding`).

### 4-3. 같은 이메일의 다른 계정이 있을 때 (409)

구글 계정의 확인된 이메일을 이미 다른 회원(예: 카카오로 가입한 회원)이 쓰고 있으면, **자동으로 합치지 않고** 가입도 진행하지 않는다.

```json
{
  "success": false,
  "code": "EMAIL_ALREADY_REGISTERED",
  "message": "EMAIL_ALREADY_REGISTERED",
  "existingLoginMethods": ["KAKAO"]
}
```

- 화면 안내 예: "이미 카카오로 가입된 이메일이에요. 카카오로 로그인해 주세요."
- `existingLoginMethods` 값과 표시 이름:
  - `KAKAO` → 카카오
  - `NAVER` → 네이버
  - `GOOGLE` → 구글
  - `PHONE` → 휴대폰 번호
  - 여러 개면 모두 보여 준다.
- 기존 계정에 구글을 연결하는 기능(로그인 후 계정 연결)은 다음 단계에서 추가한다. 지금은 안내만 한다.
- 가입 화면(4-2)에서 같은 409가 올 수도 있다. 로그인과 가입 사이에 같은 이메일로 다른 계정이 생긴 경우이고, 같은 안내를 보여 준다.

## 5. 에러 코드

| HTTP | code | 상황 | 앱 처리 |
|---|---|---|---|
| 401 | `INVALID_SOCIAL_CREDENTIAL` | ID 토큰 서명·`aud`·`iss`·만료 검증 실패, `idToken` 없음·형식 오류 | Credential Manager로 다시 받아 재시도. 계속되면 serverClientId 확인 |
| 401 | `INVALID_LOGIN` | 연결된 회원이 비활성(탈퇴 등) | 로그인 실패 안내 |
| 409 | `EMAIL_ALREADY_REGISTERED` | 4-3 | `existingLoginMethods`로 안내 |
| 429 | `RATE_LIMITED` | 요청이 너무 많음 | 잠시 후 재시도 |
| 503 | `SOCIAL_NOT_CONFIGURED` | 서버에 구글 클라이언트 ID가 설정되지 않음 | "잠시 후 다시 시도" (서버 담당자 확인) |
| 503 | `SOCIAL_PROVIDER_UNAVAILABLE` | 서버가 Google 공개키를 받지 못함 | 잠시 후 재시도 |

가입(`/social/signup`):

| HTTP | code | 상황 |
|---|---|---|
| 401 | `INVALID_TOKEN` | `socialSignupToken` 형식 오류 |
| 401 | `INVALID_SOCIAL_GRANT` | 가입 토큰 만료(10분)·이미 사용 → 구글 로그인부터 다시 |
| 400 | `INVALID_NICKNAME` | 닉네임 규칙 위반 |
| 409 | `NICKNAME_UNAVAILABLE` | 닉네임 중복 |
| 409 | `EMAIL_ALREADY_REGISTERED` | 4-3 |

에러 응답 형식은 다른 API와 같다(`success`, `code`, `message`). 409 `EMAIL_ALREADY_REGISTERED`만 `existingLoginMethods`가 더 붙는다.

## 6. 시험 체크리스트

- [ ] 디버그 빌드에서 처음 구글 로그인 → 닉네임 입력 → 가입 → 온보딩
- [ ] 같은 구글 계정으로 다시 로그인 → 바로 토큰
- [ ] 카카오로 가입한 계정과 같은 Gmail로 구글 로그인 → 409 안내(카카오 표시)
- [ ] 계정 선택 창 닫기 → 아무 변화 없음
- [ ] 로그아웃 후 다시 로그인 → 계정 선택 창이 다시 뜸
- [ ] 카카오 로그인은 이전과 똑같이 동작
- [ ] 릴리스 빌드는 SHA-1 등록 전까지 실패하는 것이 정상(1절)

## 7. 실패 원인 확인 (서버 로그, 2026-11-21)

서버가 구글 ID 토큰을 거절하면 `error.log`에 한 줄을 남긴다. 토큰·클레임·이메일은 남기지 않고 이유 범주만 남긴다.

```json
{"event":"google_id_token_rejected","level":"warn","reason":"AUDIENCE_MISMATCH","code":"INVALID_SOCIAL_CREDENTIAL"}
```

| `reason` | 뜻 | 확인할 것 |
| --- | --- | --- |
| `AUDIENCE_MISMATCH` | 토큰의 aud가 서버 허용 목록(`GOOGLE_WEB_CLIENT_ID`, `GOOGLE_ALLOWED_AUDIENCES`)에 없음 | 앱의 `serverClientId`가 서버 값과 같은지 |
| `EXPIRED` / `NOT_YET_VALID` / `BAD_TIME_CLAIMS` | 만료·발급 시각 문제 | 기기 시계, 토큰 재사용 |
| `SIGNATURE` | 서명 검증 실패 | 위조·손상된 토큰 |
| `ISSUER` / `NO_SUBJECT` / `MALFORMED` / `MISSING_OR_MALFORMED` | 형식 문제 | 앱이 `idToken`을 그대로 보내는지 |
| `CERTS_UNAVAILABLE` | Google 공개키를 못 받음(503) | 서버 외부 네트워크 |
| `NOT_CONFIGURED` | 서버에 클라이언트 ID 없음(503) | `.env` |
| `OTHER` | 위에 없는 라이브러리 오류 | |

```bash
# 서버에서 (LOG_DIR 기본값: 앱 폴더의 logs/)
grep -h 'google_id_token_rejected' logs/error.log | tail -n 30
grep -h 'google_id_token_rejected' logs/error.log | grep -o '"reason":"[A-Z_]*"' | sort | uniq -c
# 같은 시각의 요청 결과(상태·코드). 409 EMAIL_ALREADY_REGISTERED도 여기서 보인다.
grep -h '/api/auth/social/google' logs/error.log | tail -n 30
```

실패한 시각에 아무 기록이 없으면 요청이 서버까지 오지 않은 것이다. 앱 쪽(Credential Manager 오류)이며, 1절의 Android OAuth 클라이언트에 그 빌드의 SHA-1이 없거나 OAuth 동의 화면이 테스트 모드인데 계정이 테스트 사용자에 없는 경우가 흔하다.
