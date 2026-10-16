# Local auth integration readiness (2026-10-06)

LOCAL_AUTH_INTEGRATION_READINESS: PARTIAL

SAFE_TO_APPLY_LOCAL_AUTH_MIGRATION: YES (follow-up local schema review; verify backup/restore first).

The connection-blocked findings below are historical. The successful follow-up
inspection and current decision are in [LOCAL_AUTH_MIGRATION_REVIEW.md](LOCAL_AUTH_MIGRATION_REVIEW.md).

## Evidence and blockers

- Existing `.env` was read by the env loader, never printed or changed. DB_HOST was explicit loopback; no AWS/RDS connection was attempted. Local MySQL returned ECONNREFUSED both inside and outside the sandbox. Actual table names, server version, schema and duplicate data are BLOCKED, not inferred.
- Start/check the intended local MySQL service and listener, then rerun `node scripts/preflight/inspect-local-auth.js`. This script permits only explicit loopback hosts and issues only SELECT/SHOW. It omits credentials and personal rows. It does not prove a loopback listener is not a tunnel: use a genuine local MySQL listener, never an RDS tunnel.
- Schema and auth repository use lowercase `user`. Whole-project search found an uppercase `USER` fallback in repositories/homeRepository.js (and documentation). Windows commonly ignores identifier case; Linux may distinguish it. Verify @@lower_case_table_names and exact information_schema names. On a case-sensitive server with only USER, auth SQL will fail even if Home fallback succeeds. Do not rename tables or change server settings blindly; reconcile the schema/dump in a separate reviewed change.

## Migration review

`scripts/schema.sql` is a new-empty-DB base schema, not a repair script. Auth migration is applied once after that compatible base; it is not included in schema.sql. Never run schema.sql against the existing DB.

The auth migration contains no DROP/TRUNCATE/DELETE and preserves IDs, existing passwords, generated active_email and legacy records. New user fields are nullable; email/password nullability is relaxed. Existing users are not assigned phone numbers or converted into phone accounts, and legacy passwords are not assumed to be bcrypt hashes. UNIQUE nickname applies to deleted users too and uses the existing nickname collation, so case/accent-equivalent values can conflict. Phone is newly added and all existing rows receive NULL; MySQL permits multiple NULLs in UNIQUE. An existing phone column means schema drift/partial migration and requires a separate delta, not rerunning this file.

MODIFY email/password is safe only if the actual definitions match the base varchar(255)/utf8mb4_unicode_ci; other lengths/defaults/comments could be lost or values truncated. Inspect SHOW CREATE TABLE and lengths first. Existing nickname duplicates must be resolved by the user with an explicit data-preservation plan. No data corrections were executed.

Parent user precedes social/session tables; session precedes refresh tokens. Parent PK and child FK types must be bigint unsigned, with InnoDB. Refresh session_id has matching ASCII definitions. FK child indexes are created by InnoDB when absent; user/expiry lookup indexes are supplied. Challenge PK supports phone/purpose lookup; its expiry index is not needed by current runtime (future retention is separate). datetime(3) expiry values are explicitly supplied; created/updated use CURRENT_TIMESTAMP. Auth repository uses UTC for expiry serialization and UTC_TIMESTAMP(3). MySQL 8 syntax is compatible statically; actual engine validation is blocked.

Changes: made all seven new tables explicitly utf8mb4/utf8mb4_unicode_ci rather than relying on database defaults; added one-shot/partial-failure/backup warnings. ASCII column overrides remain explicit. No migration was executed. DDL commits per statement; whole-file transactional rollback is unavailable. Take and verify a local backup first; after any partial failure stop, inspect metadata and prepare a reviewed delta or restore. No destructive rollback SQL is provided. Do not hide drift with IF NOT EXISTS or mysql --force.

## Preflight and environment

Run metadata first in `scripts/preflight/check-auth-migration.sql` using a MySQL client connected to the intended local database. It is SELECT/SHOW only. Confirm one canonical user table, matching definitions, no new auth columns/tables/indexes yet, no duplicate nicknames, compatible FK/PK types and MySQL 8. Optional phone checks are commented because referencing an absent column is invalid; use them individually only if phone exists, then stop the one-shot rollout.

`.env.example` remains unchanged, including its production default. For local testing set process environment (not the real .env): NODE_ENV=development, SMS_PROVIDER=mock, AUTH_DEMO_ENABLED=false, PORT=3000, HOST=0.0.0.0 for emulator/LAN access. Restrict LAN access to the intended test device. DB_HOST/PORT/USER/PASSWORD/NAME must describe local MySQL. JWT_SECRET and AUTH_OTP_SECRET must already be securely supplied, distinct and each at least 32 bytes. No secret was generated or printed. TTL/bcrypt overrides are optional and have bounded defaults. OAuth variables KAKAO_APP_ID, NAVER_CLIENT_ID, NAVER_CLIENT_SECRET, GOOGLE_WEB_CLIENT_ID are unnecessary for phone-only auth. TMDB/YouTube keys are only needed for their corresponding external features; use existing local content for this E2E.

AWS production later needs NODE_ENV=production, separately supplied secrets, production DB and HTTPS configuration, and an explicitly selected real SMS adapter. SMS_API_KEY/SECRET/SENDER are placeholders, not a working adapter contract. OAuth credentials are required only for enabled provider flows and must match the registered applications. No provider was selected, registered or contacted.

Mock resolution requires both development and mock; production/test/unknown providers fail closed with SMS_NOT_CONFIGURED. Existing tests inject a delivery spy instead. The adapter interface is `async sendVerification({phone, code, purpose})`; resolve to success only on accepted delivery, reject on failure, do not log OTP or provider credentials. Real-provider selection, retry/idempotency/timeouts and credential mapping are future work.

## Manual E2E after migration is separately approved and applied

Do not execute this section until local DB preflight, verified backup and migration approval are complete. These API calls intentionally write local test data. Use only synthetic test profiles; do not print token response objects or enable request body logging.

1. In Backend PowerShell, set the process-only variables below; securely supply the two existing secrets without putting them in this document or command history. Start with a debugger bound to loopback. Keep debugger access local.

```powershell
$env:NODE_ENV='development'
$env:SMS_PROVIDER='mock'
$env:AUTH_DEMO_ENABLED='false'
$env:HOST='0.0.0.0'
$env:PORT='3000'
node --inspect=127.0.0.1:9229 app.js
```

2. Attach the IDE Node debugger. Set a breakpoint on `this.lastDelivery = ...` in services/sms/mockSmsProvider.js. Send a code from a second PowerShell terminal; inspect the local `code` variable and resume immediately so the transaction commits. There is no public OTP endpoint, fixed OTP, console output or API field exposing it.

```powershell
$base='http://127.0.0.1:3000/api'
$phone=Read-Host 'Synthetic test phone: 010 plus eight digits'
$nickname=Read-Host 'Unique synthetic nickname'
$pwSecure=Read-Host 'Test password: 10+ chars, letter/digit/symbol, <=72 UTF-8 bytes' -AsSecureString
$credential=[pscredential]::new('test', $pwSecure)
$password=$credential.GetNetworkCredential().Password
function SendJson($path,$body,$headers=@{},$method='POST') {
  Invoke-RestMethod -Uri "$base$path" -Method $method -Headers $headers -ContentType 'application/json; charset=utf-8' -Body ($body | ConvertTo-Json -Compress)
}
$sent=SendJson '/auth/phone/send-code' @{phone=$phone}
```

3–6. Verify, signup (201; returns user, not tokens), login (200) and retain access/refresh tokens in memory. Complete within OTP/proof TTL; resends are limited.

```powershell
$code=Read-Host 'OTP inspected in local debugger'
$proof=SendJson '/auth/phone/verify-code' @{phone=$phone;code=$code}
$signup=SendJson '/auth/signup' @{name='Local Tester';nickname=$nickname;phone=$phone;birthDate='2000-01-01';gender='UNSPECIFIED';password=$password;passwordConfirm=$password;verificationToken=$proof.verificationToken}
$session=SendJson '/auth/login' @{phone=$phone;password=$password}
$headers=@{Authorization="Bearer $($session.accessToken)"}
```

7–11. Check identity, Home, favorite, watch status and record creation. Select an existing local content row; do not assume ID=25 or create content through the admin-only endpoint. No request should contain userId.

```powershell
$me=Invoke-RestMethod "$base/auth/me" -Headers $headers
if ([string]$me.user.id -ne [string]$signup.user.id) { throw 'Identity mismatch' }
$home=Invoke-RestMethod "$base/home" -Headers $headers
$contentId=Read-Host 'Existing local movie content_id'
$favorite=SendJson "/contents/$contentId/user-state" @{isFavorite=$true} $headers 'PUT'
$watch=SendJson "/contents/$contentId/watch-status" @{status='WATCHED'} $headers 'PUT'
$record=SendJson "/contents/$contentId/scene-records" @{sceneTitle='Local integration test';sceneTime=60;oneLineReview='Synthetic record'} $headers
$state=Invoke-RestMethod "$base/contents/$contentId/user-state" -Headers $headers
$records=Invoke-RestMethod "$base/contents/$contentId/scene-records" -Headers $headers
```

Confirm Home succeeds, favorite remains true after watch update, status is WATCHED, record creation is 201 and the new record is listed. A second test account should see only its own state/records and get denied when accessing the first account's record ID. If Home fails, check its legacy prerequisite tables/columns against schema.sql separately; auth migration does not repair them.

Optional refresh check: call /auth/token/refresh once with the current refresh token; replace BOTH tokens and headers. Old refresh tokens are one-use; replay revokes the entire session. Do not accidentally replay during the normal flow.

12–13. Logout; both old access token and refresh token must be denied immediately (401).

```powershell
$logout=SendJson '/auth/logout' @{} $headers
try { Invoke-RestMethod "$base/auth/me" -Headers $headers | Out-Null; throw 'Access token still accepted' }
catch { if ([int]$_.Exception.Response.StatusCode -ne 401) { throw } }
try { SendJson '/auth/token/refresh' @{refreshToken=$session.refreshToken} | Out-Null; throw 'Refresh token still accepted' }
catch { if ([int]$_.Exception.Response.StatusCode -ne 401) { throw } }
Remove-Variable password,credential,pwSecure,code,proof,session,headers
```

## Android

Reviewed C:/Users/YESOL/Login-app. Debug defaults to http://10.0.2.2:3000/api. For a physical device on the same LAN, set LITCUT_API_BASE_URL to http://<PC-LAN-IP>:3000/api for the Debug build (no trailing slash); Backend must listen on an accessible interface and firewall must allow the intended device. localhost on the phone points to the phone. Main manifest blocks cleartext; debug manifest overrides it. Release requires an explicitly configured HTTPS URL at runtime; a successful Release build alone does not mean a usable server URL was supplied.

Normal login uses /api routes with Bearer automatically attached. Select ordinary signup/login, not the separate demo action. Access token is memory-only; refresh token is encrypted using Android Keystore. Both clients share a serialized refresh lock and session-generation checks. LitcutApi refreshes proactively before personal requests near expiry; AuthClient retries its protected /me/logout/link requests once on 401. LitcutApi does not retry an unexpected 401, so server revocation/clock-skew cases surface as failures; this does not prevent the normal local flow. Verify refresh on device after the normal access TTL and after application restart. No Android source changes were made.

## Validation and commands

- Backend: `npm.cmd test` — 98 passed, 0 failed; rechecked after SQL/documentation edits.
- Android: `.\gradlew.bat testDebugUnitTest assembleDebug assembleRelease` — BUILD SUCCESSFUL. `.\gradlew.bat :app:testDebugUnitTest --rerun-tasks --offline` then executed all unit-test tasks again successfully: 7 tests, 0 failures/errors. Existing deprecated Android API warnings remain.
- User may now start local MySQL, run `node scripts/preflight/inspect-local-auth.js`, and run the read-only SQL preflight in a local MySQL client. Never paste credential values into reports.
- Do not yet run auth migration, schema.sql, seed/reset/demo migrations, cleanup/down SQL or the E2E write calls. Do not use AWS/RDS, real SMS, commit/push or edit the real .env in this stage.
- Next: restore local connectivity, inspect actual metadata/data counts, resolve casing/schema/unique conflicts, verify backup/restore, then reassess SAFE_TO_APPLY_LOCAL_AUTH_MIGRATION. No executable migration command is approved while status is NO.
