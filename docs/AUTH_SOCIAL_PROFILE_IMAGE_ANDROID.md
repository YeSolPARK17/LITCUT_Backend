# 카카오·네이버 프로필 사진 연동 (Android 전달)

## API와 응답

기존 경로를 사용합니다. 카카오는 `POST /api/auth/social/kakao`, 네이버는 `POST /api/auth/social/naver`에 SDK에서 받은 `accessToken`을 보냅니다. 처음 로그인한 제공사 ID는 `requiresSignup: true`와 `socialSignupToken`을 받고, 이어 `POST /api/auth/social/signup`에 토큰과 `nickname`을 보냅니다. 이후 로그인과 가입 완료 응답은 기존 `accessToken`, `refreshToken`, `tokenType`, `expiresIn`, `user.id`, `user.nickname`을 유지하면서 `user.profileImageUrl`을 추가합니다.

```json
{
  "accessToken": "<access-token>",
  "refreshToken": "<refresh-token>",
  "tokenType": "Bearer",
  "expiresIn": 900,
  "user": {
    "id": "123",
    "nickname": "litcut",
    "profileImageUrl": "https://images.example.com/avatar.jpg"
  }
}
```

`GET /api/auth/me`는 `Authorization: Bearer <access-token>`으로 조회하며, `user.profileImageUrl`에 같은 이미지를 반환합니다. 사용자가 직접 올린 사진은 소셜 사진보다 우선합니다. 지운 것도 사용자의 선택이라, 다음 소셜 로그인에서 제공사 사진으로 다시 채우지 않습니다(2026-10-28 변경). 다시 설정하려면 `POST /api/auth/me/profile-image`로 올립니다([FRONT_PROFILE_IMAGE_UPLOAD.md](FRONT_PROFILE_IMAGE_UPLOAD.md), 2026-11-05부터 `PATCH`는 `null`만 받습니다). 소셜 제공사에서 사진 동의를 하지 않았거나 유효한 HTTPS 주소를 주지 않았다면 새 사용자의 `profileImageUrl`은 `null`입니다. 기존 이미지는 이 경우 유지됩니다.

```json
{
  "user": {
    "id": "123",
    "nickname": "litcut",
    "email": null,
    "name": null,
    "birthDate": null,
    "gender": null,
    "profileImageUrl": null
  }
}
```

Android 로그인 응답 DTO의 `user.profileImageUrl`에 nullable 문자열을 추가하세요. `/me` DTO에 이미 같은 필드가 있다면 그대로 사용하면 됩니다. 앱은 URL이 `null`이거나 이미지 로딩에 실패하면 로컬 기본 프로필 이미지를 보여주세요. 서버는 이미지를 다운로드하거나 프록시하지 않습니다. 비밀정보가 담긴 URL의 쿼리·조각, 비 HTTPS 주소 등은 서버에서 거부합니다.

## 저장 정책과 배포 전 준비

`user.profile_image_url`은 기존 컬럼입니다. 출처를 안전하게 구분하기 위해 `user.profile_image_source`와 가입 대기 토큰의 `auth_social_grant.profile_image_url`이 필요합니다. 마이그레이션은 `scripts/migrations/20261028-social-profile-image.sql`입니다(컬럼이 없을 때만 추가하므로 다시 실행해도 안전). **이 마이그레이션을 먼저 적용한 뒤** 이 코드를 배포해야 합니다. 기존에 저장된 사진의 출처는 `NULL`로 남으며, 값이 있는 한 소셜 로그인으로 덮어쓰지 않습니다. 출처가 `USER`이면 직접 설정했거나 직접 지운 사진, `KAKAO`·`NAVER`이면 해당 제공사의 사진입니다. 카카오 사용자 정보는 `secure_resource=true`로 요청해 HTTPS 사진 주소를 받습니다.

카카오는 `kakao_account.profile.profile_image_url`을 사용하고 없으면 `thumbnail_image_url`을 사용합니다. `profile_image_needs_agreement` 또는 `is_default_image`가 참이면 사용하지 않습니다. 네이버는 `response.profile_image`를 사용합니다. 두 경우 모두 제공사 고유 ID로 사용자를 찾고 이메일만으로 계정을 연결하지 않습니다.

## 프론트 연동 시험

1. 카카오·네이버 각각 사진 제공 동의 후 첫 로그인 → 가입 완료 응답과 `/me`의 `profileImageUrl`이 같은지 확인합니다.
2. 로그아웃 후 다시 로그인해 동일한 주소가 유지되는지 확인합니다.
3. 앱에서 직접 프로필 이미지를 설정하고 다시 소셜 로그인해 직접 설정한 값이 유지되는지 확인합니다.
4. 사진 미동의 계정 또는 제공사에서 빈 사진을 반환한 계정은 앱 기본 이미지가 보이는지 확인합니다.
5. 사진 URL 로딩 실패 시 앱 기본 이미지가 보이고 로그인은 유지되는지 확인합니다.

모의 제공사 응답으로 실행한 Node 테스트: `node --test --test-isolation=none test/socialProfileImage.test.js` → 6 PASS, 0 FAIL, 0 SKIP (2026-10-26). 실제 카카오·네이버 계정 정보나 운영 DB는 사용하지 않았습니다.

전체 회귀 테스트: `node --test --test-isolation=none` → 592 PASS, 0 FAIL, 0 SKIP (2026-10-26).
