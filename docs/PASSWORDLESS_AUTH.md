# Passwordless phone and social authentication

Implementation only: no migration has been executed. Apply the reviewed base auth
migration `20261004-auth.sql`, then review `20261014-passwordless-phone-auth.sql`
against the actual schema before separately approving DB writes. Do not run the
canonical schema on an existing database. Existing users, passwords and IDs remain.

## Phone API contract

All routes below are under `/api/auth`. JSON requests only.

1. `POST /phone/send-code` with `{phone}`: responds 200 with
   `{accepted, expiresIn, resendAfter}`. It does not check or disclose membership.
2. `POST /phone/verify-code` with `{phone, code}`: code is a six-digit string.
   Responds 200 with `{verificationToken, expiresIn}`, without membership status.
3. `POST /phone/login` with `{phone, verificationToken}`: consumes a PHONE_AUTH
   proof. Existing ACTIVE members receive the common token response. New members
   receive `{requiresSignup:true, phoneSignupToken, expiresIn, requiredFields:['nickname']}`.
4. `POST /phone/signup` with `{phoneSignupToken, nickname}` and optional `name`,
   `birthDate`, `gender`: responds 201 with the common token response. Phone comes
   only from the stored grant. Request phone/userId/password cannot assign identity.

The common token response is `{accessToken, refreshToken, tokenType:'Bearer',
expiresIn, user:{id,nickname}}`. Existing refresh/logout/me endpoints are unchanged.
IDs remain strings. Send the service access token as `Authorization: Bearer ...`.

Phone must match `010` followed by eight digits. Name, birth date and gender may be
omitted or null. Supplied values are validated; birthDate is YYYY-MM-DD and gender
is MALE/FEMALE/OTHER/UNSPECIFIED. Nickname remains required and unique.

OTP uses a secret HMAC and has configurable expiry, resend delay, maximum attempts
and phone/IP rate limits. OTP, verification proofs and signup grants are single-use.
Grants are hashed, phone-bound and expire using AUTH_PROOF_TTL_SECONDS. Duplicate
nickname errors roll back the transaction so the unexpired grant can be retried
with a different nickname. Concurrent conflicts also rely on MySQL unique indexes
and transaction row locks; tests use a transactional fake, not real MySQL.

## Social signup

Existing `/social/kakao`, `/social/naver`, `/social/google` token verification is
unchanged. Known social identities receive service tokens. Unknown identities get
the existing socialSignupToken with `requiredFields:['nickname']`.

`POST /social/signup` requires only socialSignupToken and nickname; optional fields
match phone signup. It never sends SMS or requires a phone proof. It ignores any
client-supplied phone and creates a user with NULL phone/password. Identical profile
fields or matching IDs across different providers do not merge accounts. Existing
explicit `/social/link/*` endpoints remain protected and require their LINK proof.

## Compatibility and mock SMS

Legacy `/signup`, `/login`, and `/password/*` remain implemented and are marked
deprecated in Swagger. New clients use the passwordless phone routes. Legacy
signup accepts either its old SIGNUP proof or a modern PHONE_AUTH proof, consuming
the same proof so it cannot also be used for passwordless login. Android files
were not modified; the current Android password UI still needs later migration.

For local mock SMS, explicitly configure NODE_ENV=development and SMS_PROVIDER=mock
and supply distinct JWT_SECRET and AUTH_OTP_SECRET. No .env file or real SMS key was
changed. The provider interface remains `sendVerification({phone,code,purpose})`.
Mock stores delivery only in memory for a local debugger/test; it never exposes
codes in API responses/logs. Production/mock and unknown providers fail closed.

After actual schema approval/application, a real SMS adapter can implement the
same interface. Do not return or log OTP, proof/signup tokens or passwords.
