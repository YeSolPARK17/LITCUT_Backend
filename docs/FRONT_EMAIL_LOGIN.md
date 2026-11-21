# 이메일 로그인 — Android 전달용 (2026-10-26)

이메일 가입, 로그인, 비밀번호 재설정을 다룬다. 로그인에 성공하면 **카카오·구글·네이버와 같은 토큰 응답**을 받고, 이후 흐름(`GET /api/onboarding`, 토큰 갱신)도 같다.

설계: [AUTH_EXPANSION_PLAN.md](AUTH_EXPANSION_PLAN.md). 다른 방식: [구글](FRONT_GOOGLE_LOGIN.md), [네이버](FRONT_NAVER_LOGIN.md).

## 1. 화면 흐름

```text
[가입]  이메일 입력 → 인증번호 발송 → 인증번호 6자리 입력 → (이미 가입된 이메일이면 409 안내)
        → 비밀번호·비밀번호 확인·닉네임 입력 → 가입 완료(토큰) → 온보딩
[로그인] 이메일·비밀번호 → 토큰
[재설정] 이메일 입력 → 인증번호 발송 → 인증번호 입력 → 새 비밀번호 → 완료 → 로그인 화면
```

- 이메일 인증이 **먼저**다. 인증하지 않은 이메일로는 계정이 만들어지지 않는다.
- 휴대폰 인증 화면(인증번호 발송·재발송·입력)을 그대로 재사용하면 된다. 재발송 간격과 유효 시간은 응답 값을 쓴다.

## 2. 입력 규칙

| 항목 | 규칙 | 위반 시 |
|---|---|---|
| 이메일 | 앞뒤 공백 제거, 소문자로 처리, 254자 이하, `아이디@도메인.최상위` 형식 | 400 `INVALID_EMAIL` |
| 비밀번호 | **8자 이상, 영문과 숫자 포함**, 최대 72바이트(한글은 1자 3바이트) | 400 `INVALID_PASSWORD` |
| 비밀번호 확인 | 비밀번호와 같아야 함 | 400 `PASSWORD_MISMATCH` |
| 닉네임 | 소셜 가입과 같음(1~12자, 코드포인트 기준, `deleted_` 금지. 2026-11-21 이전 100자) | 400 `INVALID_NICKNAME`, 409 `NICKNAME_UNAVAILABLE` |
| 인증번호 | 숫자 6자리 | 400 `INVALID_CODE` |

앱에서도 같은 규칙으로 먼저 검사하면 불필요한 요청이 줄어든다. 최종 판단은 서버가 한다.

## 3. API

모든 요청은 `Content-Type: application/json`이다. 응답의 토큰·인증 토큰은 로그에 남기지 않는다.

### 3-1. 가입

```http
POST /api/auth/email/signup/send-code
{ "email": "user@example.com" }
```
→ 200 `{ "accepted": true, "expiresIn": 600, "resendAfter": 60 }`

- 이미 가입된 이메일이어도 **응답이 같다**. 가입 여부는 인증번호를 확인한 뒤에 알려 준다. 남의 이메일로 가입 여부를 알아내지 못하게 하기 위해서다.
- `resendAfter`초 안에 다시 보내면 429 `OTP_RESEND_LIMITED`.

```http
POST /api/auth/email/signup/verify-code
{ "email": "user@example.com", "code": "123456" }
```
→ 200 `{ "verificationToken": "...", "expiresIn": 600 }`

- 틀림·만료·5회 초과면 400 `INVALID_OR_EXPIRED_CODE`. 5회를 넘기면 인증번호를 다시 받아야 한다.
- **이미 가입된 이메일**(카카오·구글·네이버·이메일 어느 방식이든)이면 409를 준다.

```json
{ "success": false, "code": "EMAIL_ALREADY_REGISTERED", "message": "EMAIL_ALREADY_REGISTERED", "existingLoginMethods": ["KAKAO"] }
```
  - 안내 예: "이미 카카오로 가입된 이메일이에요. 카카오로 로그인해 주세요."
  - 값: `KAKAO` 카카오, `NAVER` 네이버, `GOOGLE` 구글, `EMAIL` 이메일, `PHONE` 휴대폰 번호.
  - `EMAIL`이면 "이미 가입된 이메일이에요. 로그인하거나 비밀번호를 재설정해 주세요."

```http
POST /api/auth/email/signup
{ "verificationToken": "...", "password": "password1", "passwordConfirm": "password1", "nickname": "예솔" }
```
→ **201** 토큰 응답(`accessToken`, `refreshToken`, `tokenType`, `expiresIn`, `user`)

- `name`, `birthDate`, `gender`는 선택(소셜 가입과 같다).
- `verificationToken`은 10분 유효하고 한 번만 쓸 수 있다. 만료되거나 이미 썼으면 403 `EMAIL_VERIFICATION_REQUIRED`가 오고, 인증번호부터 다시 받는다.
- 닉네임 중복(409 `NICKNAME_UNAVAILABLE`)이나 비밀번호 규칙 위반(400)으로 실패해도, 같은 토큰으로 다시 시도할 수 있다.

### 3-2. 로그인

```http
POST /api/auth/email/login
{ "email": "user@example.com", "password": "password1" }
```
→ 200 토큰 응답

- 이메일이나 비밀번호가 틀리면 **모두 401 `INVALID_LOGIN`**이다. 가입되지 않은 이메일, 소셜로만 가입한 계정도 같다. 안내는 "이메일 또는 비밀번호가 맞지 않아요" 하나로 한다.
- **같은 이메일로 15분 안에 5번 틀리면 잠긴다.** 잠금은 그 15분이 끝날 때까지이고, 그동안은 비밀번호가 맞아도 429다.

```json
{ "success": false, "code": "LOGIN_LOCKED", "message": "LOGIN_LOCKED", "retryAfterSeconds": 540 }
```
  - 안내 예: "로그인 시도가 너무 많아요. 9분 뒤에 다시 시도하거나 비밀번호를 재설정해 주세요."
  - 로그인에 성공하거나 비밀번호를 재설정하면 실패 횟수가 초기화된다.

### 3-3. 비밀번호 재설정

```http
POST /api/auth/email/password/send-code       { "email": "user@example.com" }
POST /api/auth/email/password/verify-code     { "email": "user@example.com", "code": "123456" }
POST /api/auth/email/password/reset           { "verificationToken": "...", "password": "newpass12", "passwordConfirm": "newpass12" }
```

- 발송 응답은 가입 여부와 관계없이 같다. 실제 메일은 **이메일로 가입한 계정**에만 간다. 소셜로만 가입한 계정은 비밀번호가 없어서 재설정 대상이 아니다.
- 재설정이 끝나면 `{ "success": true }`. 그 계정의 **모든 기기 로그인이 해지**된다. 앱은 로그인 화면으로 보낸다.

## 4. 메일 발송 (2026-10-26: Gmail SMTP)

인증번호는 Gmail SMTP로 보낸다(서버 `AUTH_MAIL_PROVIDER=smtp`, 설정: [DEPLOY_MAIL_SMTP.md](DEPLOY_MAIL_SMTP.md)). API는 그대로다.

| 상황 | 동작 |
|---|---|
| SMTP 설정 완료 | 인증번호 메일 발송. 제목 "[LITCUT] 이메일 인증 코드 안내"(가입) / "[LITCUT] 비밀번호 재설정 인증 코드 안내"(재설정), 발신자 이름 LITCUT. 스팸함에 들어갈 수 있으니 화면에 "메일이 안 오면 스팸함도 확인해 주세요"를 안내한다 |
| 개발 서버(`NODE_ENV=development`, `AUTH_MAIL_PROVIDER=log`) | 인증번호를 메일 대신 **서버 콘솔에 출력**(주소는 가림). 시험용 |
| 설정 없음·불완전 | 인증번호 발송이 **503 `MAIL_NOT_CONFIGURED`**. 이메일 가입·비밀번호 재설정은 진행되지 않는다. 이미 있는 이메일 계정의 로그인은 된다 |
| 메일 서버 오류(로그인 실패, 10초 타임아웃 등) | **503 `MAIL_DELIVERY_FAILED`**. 인증번호는 저장되지 않으므로 잠시 후 다시 요청하면 된다 |
| 서버 하루 발송 한도 초과(기본 400통) | **503 `MAIL_DAILY_LIMIT_REACHED`**. 다음 날 다시 |

- 앱 안내: `MAIL_NOT_CONFIGURED` → "이메일 가입은 준비 중이에요. 카카오·구글·네이버로 로그인해 주세요", `MAIL_DELIVERY_FAILED` → "메일을 보내지 못했어요. 잠시 후 다시 시도해 주세요", `MAIL_DAILY_LIMIT_REACHED` → "오늘은 인증 메일을 더 보낼 수 없어요. 내일 다시 시도하거나 카카오·구글·네이버로 로그인해 주세요".
- 발송 제한: 같은 이메일·목적은 60초 간격(429 `OTP_RESEND_LIMITED`)과 시간당 5회, 같은 이메일은 가입·재설정 합쳐 하루 10회(429 `RATE_LIMITED`).

## 5. 에러 코드 요약

| HTTP | code | 어디서 | 의미 |
|---|---|---|---|
| 400 | `INVALID_EMAIL` | 발송·확인·로그인 | 이메일 형식 |
| 400 | `INVALID_CODE` | 확인 | 6자리 숫자가 아님 |
| 400 | `INVALID_OR_EXPIRED_CODE` | 확인 | 틀림·만료·시도 초과 |
| 400 | `INVALID_PASSWORD` / `PASSWORD_MISMATCH` | 가입·재설정 | 비밀번호 규칙 |
| 400 | `INVALID_NICKNAME` | 가입 | 닉네임 규칙 |
| 401 | `INVALID_LOGIN` | 로그인 | 이메일 또는 비밀번호 틀림 |
| 401 | `INVALID_TOKEN` | 가입·재설정 | `verificationToken` 형식 오류 |
| 403 | `EMAIL_VERIFICATION_REQUIRED` | 가입·재설정 | 인증 토큰 만료·사용됨 → 인증번호부터 다시 |
| 409 | `EMAIL_ALREADY_REGISTERED` | 가입 확인·가입 | 이미 가입된 이메일(`existingLoginMethods`) |
| 409 | `NICKNAME_UNAVAILABLE` | 가입 | 닉네임 중복 |
| 429 | `OTP_RESEND_LIMITED` | 발송 | 재발송 간격 |
| 429 | `LOGIN_LOCKED` | 로그인 | 5회 실패 잠금(`retryAfterSeconds`) |
| 429 | `RATE_LIMITED` | 전체 | 요청 과다(IP·이메일별). 발송은 같은 이메일 시간당 5회(목적별), 하루 10회(합산) |
| 503 | `MAIL_NOT_CONFIGURED` / `MAIL_DELIVERY_FAILED` | 발송 | 메일 발송 불가(설정 없음 / 메일 서버 오류) |
| 503 | `MAIL_DAILY_LIMIT_REACHED` | 발송 | 서버 하루 발송 한도 초과 |

## 6. 시험 체크리스트 (개발 서버, 인증번호는 서버 콘솔에서 확인)

- [ ] 새 이메일 가입 → 인증번호 → 비밀번호·닉네임 → 토큰 → 온보딩
- [ ] 같은 이메일·비밀번호로 로그인
- [ ] 카카오로 가입한 계정의 이메일로 가입 시도 → 인증번호 확인 단계에서 409(카카오 안내)
- [ ] 비밀번호 5번 틀림 → 6번째는 맞아도 429 `LOGIN_LOCKED`, 남은 시간 표시
- [ ] 비밀번호 재설정 → 다른 기기 로그인 해지, 새 비밀번호로 로그인
- [ ] 인증번호 재발송 간격(429), 틀린 인증번호 5회 후 다시 받기
- [ ] 비밀번호 규칙: `abcdefg1` 통과, `abcdefgh`·`12345678`·`abc1` 거부
- [ ] 운영 서버(발송 수단 없음)에서 가입 시도 → 503 `MAIL_NOT_CONFIGURED` 안내
