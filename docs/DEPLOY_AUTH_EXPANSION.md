# 운영 적용 절차: 로그인 확장 — 구글·네이버·이메일 (2026-10-26 작성)

EC2에서 위에서부터 그대로 따라 하는 순서다. 모든 명령은 `/home/ubuntu/LITCUT_Backend`에서 실행한다. 명령 블록은 **한 블록씩** 붙여 넣고, ✅ 확인 후 다음 블록으로 넘어간다. 비밀값은 화면에 출력하지 않는다.

**적용 내용** (설계: `docs/AUTH_EXPANSION_PLAN.md`)

| 커밋 | 내용 |
|---|---|
| `7abf8f1` | 구글 로그인: ID 토큰 서명·aud·iss·exp 검증, 같은 이메일 409 `EMAIL_ALREADY_REGISTERED` |
| `909012b`, `0c55913` | 네이버 로그인: 프로필 API 검증, 네이버 이메일 사용, 같은 이메일 409 |
| `8df6943` | 이메일 가입·로그인·인증번호·비밀번호 재설정·로그인 실패 잠금 |

- 카카오 로그인은 바뀌지 않는다.
- 계정 연결 API는 아직 없다. 추가되면 마이그레이션이 하나 더 생길 수 있다.

표시: 🟥 직접 입력 / ✅ 확인 / ↩ 되돌리기

**순서와 이유:** 백업 → 사전 확인 → **이메일 마이그레이션(코드보다 먼저)** → `.env` 추가 → pull·의존성 → 재시작 → 확인.
- 마이그레이션을 먼저 하는 이유: 옛 코드는 새 컬럼·테이블을 쓰지 않으니 먼저 만들어도 안전하다. 새 코드는 이메일 API를 쓰는 순간 그 테이블이 필요하다.
- 구글·네이버는 이메일 마이그레이션이 없어도 동작한다. 단, 409 안내에 `EMAIL`이 나오지 않는다.

---

## 0. 준비

### 0-1. 상태 확인

```bash
cd /home/ubuntu/LITCUT_Backend
git branch --show-current
git status --short
PREV=$(git rev-parse HEAD); echo "$PREV"
```

✅ 브랜치가 `feature/qa-1018`이고 `git status --short`가 비어 있다. `PREV` 값을 적어 둔다(되돌릴 때 사용).

### 0-2. 백업

```bash
git fetch origin
git show origin/feature/qa-1018:scripts/ops/backup_all.sh > /tmp/backup_all.sh   # 아직 pull 전이면 원격 파일 사용
bash /tmp/backup_all.sh
```

✅ 마지막 줄이 `[backup] done: Dump completed, N tables`. 압축본 경로를 적어 둔다(`docs/SERVER_BACKUP_AND_MIGRATION.md` 2-3).
- 이미 pull했다면 `bash scripts/ops/backup_all.sh`로 실행한다.
- `/tmp/backup_all.sh`는 실행 후 지운다.

### 0-3. MySQL 접속 파일

```bash
node scripts/write_mysql_client_config.cjs ~/.litcut-deploy.cnf
alias litsql='mysql --defaults-extra-file=$HOME/.litcut-deploy.cnf login_db'
litsql -N -e "SELECT @@hostname, DATABASE(), @@port"
```

✅ 운영 RDS 호스트와 `login_db`가 나온다. 끝나면 9절에서 접속 파일을 지운다.

## 1. 사전 확인 (읽기만)

기존 인증 마이그레이션 3개가 적용돼 있어야 한다(카카오가 운영에서 동작 중이면 보통 적용돼 있다).

```bash
litsql -e "SHOW COLUMNS FROM user_social_account LIKE 'provider'"
litsql -e "SHOW COLUMNS FROM auth_social_grant LIKE 'provider'"
litsql -e "SHOW COLUMNS FROM auth_social_grant LIKE 'email'"
litsql -e "SHOW COLUMNS FROM \`user\` LIKE 'email'; SHOW COLUMNS FROM \`user\` LIKE 'password'"
```

✅ 확인할 것
- provider 두 줄의 Type에 `'KAKAO','NAVER','GOOGLE'`가 모두 있다(`20261004-auth.sql`).
- `auth_social_grant.email`이 한 줄 나온다(`20261021-social-email-and-scene-end-time.sql`).
- `user.email`·`user.password`의 Null이 `YES`다.

하나라도 아니면 **여기서 멈추고** 해당 마이그레이션 적용 여부부터 확인한다.

## 2. 이메일 마이그레이션 (코드 배포 전)

파일: `scripts/migrations/proposed_20261026_email_auth.sql`(원격 브랜치에서 읽는다).

```bash
git show origin/feature/qa-1018:scripts/migrations/proposed_20261026_email_auth.sql > /tmp/email_auth.sql
less /tmp/email_auth.sql
```

### 2-1. 0단계 확인 (읽기만)

```bash
litsql -e "SHOW COLUMNS FROM \`user\` LIKE 'email_verified_at'; SHOW TABLES LIKE 'auth_email_%';"
litsql -e "SELECT LOWER(email) email, COUNT(*) cnt FROM \`user\` WHERE deleted_at IS NULL AND email IS NOT NULL AND email<>'' GROUP BY LOWER(email) HAVING COUNT(*)>1;"
litsql -e "SELECT INDEX_NAME, NON_UNIQUE, GROUP_CONCAT(COLUMN_NAME) cols FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='user' AND COLUMN_NAME IN ('email','active_email') GROUP BY INDEX_NAME, NON_UNIQUE;"
```

✅ 확인할 것
- 첫 줄은 아무것도 나오지 않아야 한다. 무언가 나오면 그 항목의 단계를 건너뛴다.
- 중복 이메일 목록은 참고용이다. 있으면 따로 기록한다.
- 마지막 결과는 선택 단계 4를 할지 정할 때 쓴다.

### 2-2. 적용 🟥

```bash
litsql -e "ALTER TABLE \`user\` ADD COLUMN email_verified_at datetime(3) NULL DEFAULT NULL AFTER email;"
```

```bash
litsql <<'SQL'
CREATE TABLE auth_email_challenge (
  email varchar(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  purpose enum('SIGNUP','RESET') NOT NULL,
  code_hash char(64) CHARACTER SET ascii NOT NULL,
  expires_at datetime(3) NOT NULL,
  sent_at datetime(3) NOT NULL,
  attempts int unsigned NOT NULL DEFAULT 0,
  used boolean NOT NULL DEFAULT false,
  PRIMARY KEY (email, purpose)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE auth_email_proof (
  token_hash char(64) CHARACTER SET ascii PRIMARY KEY,
  email varchar(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  purpose enum('SIGNUP','RESET') NOT NULL,
  expires_at datetime(3) NOT NULL,
  consumed boolean NOT NULL DEFAULT false,
  KEY idx_auth_email_proof_expiry (expires_at),
  KEY idx_auth_email_proof_email (email, purpose)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
SQL
```

- 선택 단계 4(활성 이메일 유일 키)는 SQL 파일 주석을 따른다. 2-1에서 유일 키가 없고 중복도 0건일 때만 한다.

### 2-3. 확인

```bash
litsql -e "SHOW COLUMNS FROM \`user\` LIKE 'email_verified_at'; SHOW TABLES LIKE 'auth_email_%'; SELECT COUNT(*) verified_now FROM \`user\` WHERE email_verified_at IS NOT NULL;"
rm /tmp/email_auth.sql
```

✅ 컬럼 한 줄(Null `YES`), 테이블 2개, `verified_now` = 0.

↩ 되돌리기(코드를 되돌린 **뒤에만**): `DROP TABLE auth_email_proof; DROP TABLE auth_email_challenge; ALTER TABLE \`user\` DROP COLUMN email_verified_at;`

## 3. `.env` 추가 🟥

편집기로 연다(`nano .env`). 값은 화면·채팅에 붙여 넣지 않는다.

| 이름 | 필수 | 값 |
|---|---|---|
| `GOOGLE_WEB_CLIENT_ID` | 구글 쓰려면 필수 | 구글 콘솔의 **웹** OAuth 클라이언트 ID(Android `serverClientId`와 같은 값) |
| `GOOGLE_ALLOWED_AUDIENCES` | 선택 | 다른 클라이언트도 허용해야 할 때만, 쉼표 구분. 보통 비워 둔다 |
| `NAVER_CLIENT_ID` | 네이버 쓰려면 필수 | 네이버 개발자 센터 Client ID |
| `NAVER_CLIENT_SECRET` | 넣지 않음 | 서버는 쓰지 않는다(프로필 API는 액세스 토큰만 받음). 비워 둔다 |
| `AUTH_MAIL_PROVIDER` | 비워 둠 → 2026-10-26부터 `smtp` | Gmail SMTP 발송은 [DEPLOY_MAIL_SMTP.md](DEPLOY_MAIL_SMTP.md)를 따른다. `log`는 개발 서버 전용이다. 비어 있으면 이메일 가입·재설정은 503 `MAIL_NOT_CONFIGURED` |
| `AUTH_EMAIL_CODE_TTL_SECONDS` | 선택 | 인증번호 유효 시간, 기본 600 |
| `AUTH_LOGIN_MAX_FAILURES` | 선택 | 로그인 실패 허용 횟수, 기본 5 |
| `AUTH_LOGIN_FAILURE_WINDOW_SECONDS` | 선택 | 실패를 세는 창이자 잠금 시간, 기본 900 |

```bash
for k in GOOGLE_WEB_CLIENT_ID NAVER_CLIENT_ID JWT_SECRET AUTH_OTP_SECRET; do printf '%s ' "$k"; grep -c "^$k=." .env; done
grep -c '^AUTH_MAIL_PROVIDER=.' .env
```

✅ 앞의 네 이름이 모두 `1`(값 있음)이고, `AUTH_MAIL_PROVIDER`는 `0`(비어 있음)이다. 값은 출력되지 않는다.

## 4. 코드 받기와 의존성

```bash
git pull --ff-only origin feature/qa-1018
git log --oneline -1
git diff --stat "$PREV" HEAD -- package.json package-lock.json
```

✅ `git log`가 이 문서를 포함한 최신 커밋이다.
- 마지막 명령의 출력이 **비어 있으면 `npm ci`는 필요 없다**. 이번 로그인 확장 커밋들은 `package.json`·`package-lock.json`을 바꾸지 않았다. `google-auth-library`·`bcryptjs`는 `bcbec62`(2026-10-16)부터 들어 있다.
- 출력이 있으면 운영 서버가 그보다 오래된 버전이었다는 뜻이다. 아래를 실행한다.

```bash
npm ci --omit=dev
node -e "require('google-auth-library'); require('bcryptjs'); console.log('deps ok')"
```

## 5. 재시작

```bash
pm2 restart litcut-backend --update-env
sleep 3
pm2 logs litcut-backend --lines 30 --nostream
```

✅ `Database connection verified.`와 `Server listening ...`이 보이고 오류가 없다.

## 6. 확인 (가짜 값으로 설정·경로만 확인)

```bash
B=http://localhost:3000/api/auth
curl -s localhost:3000/health; echo
curl -s -X POST $B/social/google -H 'Content-Type: application/json' -d '{"idToken":"x"}'; echo
curl -s -X POST $B/social/naver  -H 'Content-Type: application/json' -d '{"accessToken":"x"}'; echo
curl -s -X POST $B/email/signup/send-code -H 'Content-Type: application/json' -d '{"email":"deploy-check@example.com"}'; echo
curl -s -X POST $B/email/login -H 'Content-Type: application/json' -d '{"email":"deploy-check@example.com","password":"wrong1234"}'; echo
curl -s localhost:3000/api-docs.json | grep -o '"/api/auth/email/[a-z/-]*"' | sort -u
```

✅ 기대 결과

| 요청 | 기대 | 다르면 |
|---|---|---|
| `/health` | `"status":"ok"` | 5절 로그 확인 |
| 구글 `idToken: x` | 401 `INVALID_SOCIAL_CREDENTIAL` | `SOCIAL_NOT_CONFIGURED`면 `GOOGLE_WEB_CLIENT_ID` 누락 |
| 네이버 `accessToken: x` | 401 `INVALID_SOCIAL_CREDENTIAL`(네이버 API까지 다녀옴) | `SOCIAL_NOT_CONFIGURED`면 `NAVER_CLIENT_ID` 누락, `SOCIAL_PROVIDER_UNAVAILABLE`이면 서버에서 네이버 접속 불가 |
| 이메일 send-code | 503 `MAIL_NOT_CONFIGURED`(발송 수단 없음, 정책대로) | 200이면 `AUTH_MAIL_PROVIDER`가 설정돼 있음. 3절 확인 |
| 이메일 login | 401 `INVALID_LOGIN` | 500이면 로그에서 원인 확인 |
| Swagger | `/api/auth/email/...` 7개 | 4절 pull 확인 |

- `deploy-check@example.com` 로그인 실패 1회가 실패 카운터에 남는다. 15분 뒤 자동으로 사라진다.
- **앱 실기기 확인**
  - 카카오 로그인(기존과 같음)
  - 구글: 디버그 빌드, SHA-1 등록된 키
  - 네이버: 검수 전이면 테스터 계정
  - 카카오와 같은 이메일의 구글·네이버 계정 → 409 안내
  - 이메일 가입은 발송 수단이 생기기 전까지 503 안내가 정상

## 7. 되돌리기 ↩

```bash
git checkout "$PREV"    # 또는 git reset --hard "$PREV" (작업 트리가 깨끗할 때)
pm2 restart litcut-backend --update-env
```

- 새 컬럼·테이블은 옛 코드에 영향이 없다. DB는 그대로 둬도 된다. 지워야 하면 2-3의 되돌리기를 쓴다.
- `.env`에 추가한 값도 옛 코드가 읽지 않으므로 그대로 둬도 된다.

## 8. 배포 후 할 일

- 메일 발송 수단(SES·SMTP 등)이 정해지면 `services/mail/mailProvider.js`에 등록하고 `AUTH_MAIL_PROVIDER`를 설정한다. 그 전까지 이메일 가입은 열리지 않는다.
- 구글 릴리스 키·Play 앱 서명 키 SHA-1 등록, 네이버 검수 요청(출시 전).
- 패키지 이름이 바뀌면 구글 Android 클라이언트와 네이버 앱 설정을 다시 등록한다.
- 계정 연결 API 배포 시 이 문서에 단계를 추가한다.
- TODO: 탈퇴 시 네이버 연동 해제(서버에서 네이버 토큰 삭제 API 호출)를 구현하게 되면, 그때 서버 `.env`에 `NAVER_CLIENT_SECRET`을 추가한다. 이 호출은 Client ID와 Secret이 함께 필요하다. 지금 로그인 검증에는 필요 없어서 넣지 않는다(3절).

## 9. 정리

```bash
rm -f ~/.litcut-deploy.cnf
unalias litsql 2>/dev/null; unset PREV B
```
