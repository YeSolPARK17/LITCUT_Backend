# 운영 적용: 이메일 인증 메일(Gmail SMTP) (2026-10-26)

이메일 가입·비밀번호 재설정 인증번호를 Gmail SMTP로 보낸다. 이 설정 전에는 `AUTH_MAIL_PROVIDER`가 비어 있어 인증번호 발송이 503 `MAIL_NOT_CONFIGURED`다.

- 코드: `services/mail/smtpMailProvider.js`, `services/mail/mailTemplates.js`, `services/mail/mailProvider.js`.
- DB 변경 없음(마이그레이션 없음). 발송 제한은 기존 `auth_rate_limit` 테이블을 쓴다.
- **`npm ci` 필요**: `nodemailer`(10.1.7, 버전 고정)가 새로 추가됐다. **Node 20 이상**이 필요하다.

## 1. Gmail 준비 (한 번)

1. 발송용 Gmail 계정에 **2단계 인증**을 켠다.
2. Google 계정 → 보안 → **앱 비밀번호**를 만든다(16자리). 이것이 `SMTP_PASS`다. 계정의 원래 비밀번호는 쓰지 않는다.
3. 앱 비밀번호는 `.env`에만 둔다. 문서, 채팅, Git, 셸 히스토리에 남기지 않는다.

Gmail 개인 계정은 하루 발송량 제한이 있다(약 500통). 서버는 기본 **하루 400통**에서 멈춘다(`AUTH_MAIL_DAILY_LIMIT`). 넘으면 503 `MAIL_DAILY_LIMIT_REACHED`다.

## 2. 운영 `.env`

에디터로 연다(`nano .env`). 값을 `echo`나 명령줄 인자로 넣지 않는다.

| 변수 | 값 | 설명 |
|---|---|---|
| `AUTH_MAIL_PROVIDER` | `smtp` | 비우면 기존처럼 503 `MAIL_NOT_CONFIGURED` |
| `SMTP_HOST` | `smtp.gmail.com` | 필수 |
| `SMTP_PORT` | `465` | 필수 |
| `SMTP_SECURE` | `true` | 465는 TLS. 비우면 465일 때 true |
| `SMTP_USER` | 발송용 Gmail 주소 | 필수. 받는 사람에게 보이는 발신 주소이기도 하다 |
| `SMTP_PASS` | 앱 비밀번호 16자리 | 필수. 띄어쓰기는 있어도 되고 없어도 된다 |
| `MAIL_FROM_NAME` | `LITCUT` | 발신자 이름. 비우면 LITCUT |
| `AUTH_EMAIL_DAILY_SEND_LIMIT` | (비워 둠) | 같은 이메일 하루 발송 횟수, 기본 10 |
| `AUTH_MAIL_DAILY_LIMIT` | (비워 둠) | 서버 전체 하루 발송 수, 기본 400 |

- 필수 값(`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`) 중 하나라도 비면 메일 기능이 꺼지고 503 `MAIL_NOT_CONFIGURED`다.
- `chmod 600 .env`가 유지되는지 확인한다(`ls -l .env` → `-rw-------`).

## 3. 배포 순서

```bash
cd /home/ubuntu/LITCUT_Backend
node -v                      # v20 이상
git pull
npm ci --omit=dev
nano .env                    # 2절 변수 추가
pm2 restart litcut-backend --update-env
pm2 logs litcut-backend --lines 40 --nostream
```

✅ 로그에서 다음 중 하나를 확인한다(계정·비밀번호는 로그에 나오지 않는다).

| 로그 | 뜻 | 조치 |
|---|---|---|
| `Mail provider: smtp (ready)` | Gmail 로그인 성공 | 4절로 |
| `Mail provider: smtp (verify failed: AUTH)` | 로그인 거부 | `SMTP_USER`·앱 비밀번호 확인, 2단계 인증 켜짐 확인 |
| `Mail provider: smtp (verify failed: TIMEOUT)` / `CONNECTION` | 10초 안에 연결 못 함 | EC2 보안 그룹·네트워크의 **아웃바운드 465** 허용, `SMTP_HOST`·`SMTP_PORT` 확인 |
| `Mail provider: disabled (smtp settings incomplete)` | 필수 값 누락 | 2절 변수 확인 |
| `Mail provider: disabled` | `AUTH_MAIL_PROVIDER`가 `smtp`가 아님 | `.env` 확인 후 `--update-env`로 재시작 |

- 로그인 확인이 실패해도 서버는 정상으로 뜬다. 그 상태에서 발송하면 503 `MAIL_DELIVERY_FAILED`다.

## 4. 확인

**4-1. 발송 스크립트 (메일 1통, DB 사용 없음).** 본인 주소로 보낸다.

```bash
node scripts/send_test_mail.cjs 내주소@example.com
```

✅ `Login OK. Sending one test mail...` → `Sent: SIGNUP mail to 내***@example.com`이 나오고, 받은편지함(또는 스팸함)에 "[LITCUT] 이메일 인증 코드 안내"가 온다. 비밀번호 재설정 메일을 보려면 끝에 `RESET`을 붙인다.

**4-2. API.**

```bash
curl -s -X POST http://localhost:3000/api/auth/email/signup/send-code -H 'Content-Type: application/json' -d '{"email":"내주소@example.com"}'; echo
```

✅ `{"accepted":true,"expiresIn":600,"resendAfter":60}`이고 인증번호 메일이 온다. 60초 안에 다시 보내면 429 `OTP_RESEND_LIMITED`.

| 응답 | 뜻 |
|---|---|
| 503 `MAIL_NOT_CONFIGURED` | 2절 설정이 적용되지 않음(재시작 시 `--update-env` 확인) |
| 503 `MAIL_DELIVERY_FAILED` | Gmail 오류. `pm2 logs`에서 `mail_delivery_failed`의 `category` 확인(AUTH / TIMEOUT / CONNECTION / REJECTED / SEND) |
| 503 `MAIL_DAILY_LIMIT_REACHED` | 서버 하루 한도 도달 |

**4-3. 앱.** 회원가입 → 이메일 → 인증번호 발송 → 메일의 6자리 입력 → 가입 완료. 스팸함으로 가면 Gmail에서 "스팸 아님"을 눌러 둔다.

## 5. 되돌리기

`.env`에서 `AUTH_MAIL_PROVIDER=`(빈 값)로 바꾸고 `pm2 restart litcut-backend --update-env`. 이메일 가입·재설정은 다시 503 `MAIL_NOT_CONFIGURED`가 되고, 기존 이메일 계정의 로그인은 그대로 된다.

## 6. 보안 메모

- 서버 로그에는 메일 실패의 분류(`category`), nodemailer 오류 코드, SMTP 응답 코드만 남는다. 인증번호, 받는 주소, 계정, 비밀번호, Gmail 응답 원문은 남지 않는다.
- 메일 본문에는 외부 이미지·링크가 없다(스팸 판정 방지).
