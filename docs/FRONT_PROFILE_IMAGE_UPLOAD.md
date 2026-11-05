# 프론트 전달: 프로필 사진 업로드 (2026-11-05)

지금은 고른 사진이 기기 메모리(`AuthTokenStore.avatarUri`)에만 있어 앱을 다시 켜거나 다른 기기에서 보면 사라진다. 이제 서버에 올려서 저장한다.

## 1. API

모든 요청에 `Authorization: Bearer <accessToken>`이 필요하다. `AuthInterceptor`가 자동으로 붙이므로 호출부에서 넣지 않는다. 경로는 base URL 뒤에 `auth/me/profile-image`로 쓴다.

### 업로드

```http
POST /api/auth/me/profile-image
Content-Type: multipart/form-data

image: <파일>
```

- 필드 이름은 `image`이고 파일은 하나만 보낸다.
- 형식은 JPEG, PNG, WebP이고 최대 5MB다. 파일 이름이나 Content-Type이 아니라 **파일 내용**으로 판별한다.
- HEIC는 받지 않으니 앱에서 JPEG로 변환해 보낸다(3절).
- 서버가 512x512 WebP로 다시 만든다. 가운데를 기준으로 정사각형으로 자르고, 위치 정보 같은 메타데이터는 지운다.
- 사용자당 시간당 10회까지다.

성공 200 (`GET /api/auth/me`와 같은 구조):

```json
{
  "user": {
    "id": "1",
    "nickname": "litcut",
    "email": null,
    "name": null,
    "birthDate": null,
    "gender": null,
    "profileImageUrl": "https://litcut-profile-images-0117.s3.ap-northeast-2.amazonaws.com/profile-images/3f2b8c1e-6d4a-4e9b-9a7c-1d2e3f4a5b6c.webp"
  }
}
```

업로드할 때마다 주소가 바뀐다. 주소를 앱에서 만들지 말고 응답 값을 그대로 쓴다.

### 삭제

```http
DELETE /api/auth/me/profile-image
```

- 성공하면 200이고 `user.profileImageUrl`은 `null`이다. 사진이 없어도 200이다.
- 지운 뒤에는 카카오·네이버 로그인이 사진을 다시 채우지 않는다.
- 앱에 삭제 버튼이 필요할 때 쓴다. 이번 작업에서 버튼을 꼭 추가할 필요는 없다.

### `PATCH /api/auth/me` 변경

`profileImageUrl`은 이제 **`null`(삭제)만 받는다.** 주소를 보내면 400 `INVALID_PROFILE_IMAGE_URL`이다. 지금 프로필 수정 화면은 이 값을 보내지 않으니 그대로 두면 된다.

## 2. 에러 코드별 안내 문구

서버의 `message`는 코드값이거나 영어 문구이므로 화면에 그대로 쓰지 않는다. **`code`로 분기한다.** 모든 실패는 사진을 바꾸지 않으니, 실패하면 이전 사진으로 되돌린다.

| HTTP | code | 상황 | 앱 안내 문구 |
|---|---|---|---|
| 400 | `IMAGE_REQUIRED` | 파일이 없음, 필드 이름 오류 | "사진을 다시 선택해 주세요" |
| 400 | `INVALID_IMAGE` | 이미지로 읽을 수 없음, 손상된 파일 | "사진을 읽을 수 없어요. 다른 사진을 선택해 주세요" |
| 413 | `IMAGE_TOO_LARGE` | 5MB 또는 4천만 픽셀 초과 | "사진이 너무 커요. 다른 사진을 선택해 주세요" |
| 415 | `UNSUPPORTED_IMAGE_TYPE` | JPEG, PNG, WebP가 아님 | "JPG, PNG, WEBP 사진만 올릴 수 있어요" |
| 429 | `RATE_LIMITED` | 요청이 너무 많음 | "잠시 후 다시 시도해 주세요" |
| 503 | `IMAGE_STORAGE_UNAVAILABLE` | 저장소 설정 없음, 저장 실패 | "지금은 사진을 올릴 수 없어요. 잠시 후 다시 시도해 주세요" |
| 401 | `AUTHENTICATION_REQUIRED`, `INVALID_ACCESS_TOKEN` | 토큰 없음, 만료 | 토스트 없음. 기존 세션 만료 처리를 따른다 |
| 그 외 | 표에 없는 코드 | 서버 오류 등 | "사진을 올리지 못했어요. 잠시 후 다시 시도해 주세요" |
| - | 네트워크 오류 | 연결 실패, 시간 초과 | "네트워크 연결을 확인해 주세요" |

삭제 API의 실패는 `IMAGE_STORAGE_UNAVAILABLE`과 그 외 코드 모두 "사진을 지우지 못했어요. 잠시 후 다시 시도해 주세요"로 안내한다. 이때는 사진이 그대로 남아 있다.

## 3. Android가 바꿀 것

| 위치 | 변경 |
|---|---|
| `ApiService` | multipart 업로드(`auth/me/profile-image`, 파트 이름 `image`)와 삭제 API 추가. 응답은 `updateMe`와 같은 타입 |
| `AuthRepository` | URI를 읽어 긴 변 약 1024px의 JPEG(품질 85 정도)로 변환 후 업로드. 성공하면 `AuthTokenStore.updateProfile`로 반영 |
| `EditProfileActivity.onAvatarPicked` | 사진을 고르면 미리 보여 주고 **바로 업로드**. 실패하면 이전 사진으로 되돌리고 2절 문구를 표시. 업로드 중에는 중복 업로드를 막음 |
| `AuthTokenStore.getDisplayAvatarUrl` | 업로드 성공 시 `avatarUri`를 비움. 지금은 `avatarUri ?: profileImageUrl`이라 로컬 값이 서버 사진을 가림. 최종적으로 `avatarUri` 제거 |
| `MyPageActivity`, `HomeActivity` | 프로필 수정에서 돌아왔을 때 새 사진을 다시 그리는지 확인 |

구현할 때 주의할 점:

- **요청 본문:** 토큰 갱신 후 재시도가 자동으로 일어나므로(`TokenAuthenticator`) 본문은 다시 읽을 수 있는 바이트 배열로 만든다. 한 번만 읽히는 스트림은 쓰지 않는다.
- **사진 방향:** 디코딩하면 EXIF 회전 정보가 사라질 수 있으니 앱에서 회전을 먼저 적용한 뒤 JPEG로 만든다.
- **메인 스레드:** 변환은 백그라운드에서 한다.
- **임시 파일:** 카메라 사진용 `cacheDir/profile_images` 파일은 업로드가 끝나면 지운다.
- **완료 버튼:** 사진은 고르는 즉시 저장되므로 "완료"를 누르지 않고 나가도 바뀐 상태로 남는다. "완료"는 닉네임·성별 등만 저장한다.

## 4. 시험 체크리스트

- [ ] 갤러리 사진 업로드 → 앱 재시작 후에도 같은 사진
- [ ] 카메라로 세로 촬영 → 방향이 바르게 표시
- [ ] 사진 교체 → 새 사진 표시, 이전 주소는 더 이상 열리지 않음
- [ ] 소셜 사진이 있는 계정에서 업로드 → 다음 소셜 로그인 후에도 올린 사진 유지
- [ ] 비행기 모드에서 사진 선택 → 이전 사진으로 복구, 네트워크 안내
- [ ] 서버에 저장소 설정이 없을 때 → 503 안내, 앱의 다른 기능은 정상
- [ ] 탈퇴 후 기존 사진 주소가 열리지 않음
