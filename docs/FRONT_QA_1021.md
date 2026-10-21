# 프론트 전달: QA 소규모 3건 (2026-10-21)

백엔드 브랜치 `feature/qa-1018`. 기존 응답 필드는 그대로이고 **필드만 추가**했다.
Android 줄 번호는 `login-app-team/login-app` `dev` `0c02e38` 기준이다(Android 코드는 수정하지 않음).

## 배포 순서 (백엔드)

1. DB 마이그레이션 `scripts/migrations/20261021-social-email-and-scene-end-time.sql`을 먼저 실행한다(컬럼 2개 추가).
2. 그 다음 백엔드를 배포한다. 순서가 바뀌면 신규 소셜 로그인과 명장면 API가 오류를 낸다.

## 1. 카카오 이메일 → 내 정보 이메일

### 바뀐 점

- `GET /api/auth/me` 응답 `user`에 `email`이 추가됐다. 값은 카카오에서 확인된 이메일이고, 없으면 `null`이다.
  ```json
  { "user": { "id": "1", "nickname": "litcut", "email": "user@kakao.example", "name": null, "birthDate": null, "gender": null, "profileImageUrl": null } }
  ```
- 서버가 카카오 `/v2/user/me`의 `kakao_account.email`을 쓴다. `is_email_valid`와 `is_email_verified`가 모두 true일 때만 저장한다. 동의하지 않았거나 값이 없으면 `null`이다.
- **신규 가입:** 카카오 로그인 → 가입 완료 시 이메일을 저장한다.
- **기존 가입자:** 다음 카카오 로그인 때 이메일이 비어 있으면 채운다. 이미 값이 있으면 바꾸지 않는다.
- 같은 이메일을 다른 회원이 쓰고 있으면 저장하지 않는다(`null`). 가입·로그인은 정상 진행된다.
- 이메일은 **수정할 수 없다**(`PATCH /api/auth/me`에 넣으면 기존처럼 `FIELD_NOT_EDITABLE`).
- 탈퇴하면 이메일도 지운다.
- Android가 보내는 값은 그대로다(카카오 `accessToken`만). 이메일을 앱에서 보내지 않는다.

### 카카오 디벨로퍼스 설정 (필요)

- 내 애플리케이션 → 카카오 로그인 → **동의항목에서 "카카오계정(이메일)"을 사용 설정**해야 `/v2/user/me`에 이메일이 온다. 설정하지 않으면 모든 사용자의 이메일이 `null`이다.
- 이메일 동의항목은 **비즈 앱 전환이 필요**한 것으로 알려져 있다(개인 개발자 비즈 앱 포함). 콘솔에서 확인한다.
- **기존 가입자:** 이미 가입한 사용자는 동의 설정 방식(필수/선택)에 따라 다음 로그인 때 동의 화면이 뜨지 않을 수 있다. 그러면 이메일이 오지 않는다. 이때는 Android에서 추가 동의를 요청해야 한다(아래). 정확한 동작은 카카오 문서로 확인한다.

### Android 수정 가이드

- `network/AuthModels.kt:44` `MeUserDto`에 `val email: String? = null`을 추가한다.
- `mypage/MyPageActivity.kt:270-273`: 이메일 행이 `UNSET_LABEL`로 고정돼 있다. `me.user.email ?: "미입력"`으로 표시한다(주석 "서버 /auth/me 응답에 없는 필드" 삭제).
- `mypage/EditProfileActivity.kt:234-250`: 이메일 칸이 "미입력"으로 고정돼 있다. 같은 값을 읽기 전용으로 표시한다(수정 불가 유지).
- (기존 가입자 이메일이 필요하면) 카카오 로그인 후 이메일 동의가 없을 때 `UserApiClient.instance.loginWithNewScopes(context, listOf("account_email"))`로 추가 동의를 받고, 새 토큰으로 `POST /api/auth/social/kakao`를 다시 호출한다.

## 2. 회차 기록 더보기에서 감정 이모지가 안 보임 → **Android 수정 필요 (백엔드 변경 없음)**

- 더보기 화면 `EpisodeArchiveActivity`가 부르는 `GET /api/contents/{contentId}/episode-records`는 이미 항목마다 `emotionIds`를 내려준다.
- Android도 `RecordRepository.kt:252`에서 `emotionIds`의 첫 값을 `emotionIndex`로 바꿔 둔다. 감정 ID ↔ 아이콘 매핑(`RecordRepository.kt:30`, `EmotionIcons.kt`)도 서버 값과 맞다.
- **원인:** `home/detail/EpisodeArchiveActivity.kt:148-174`의 `buildCard`가 날짜·회차 뱃지, 메모, 화살표만 그리고 감정 아이콘을 그리지 않는다. `record.emotionIndex`는 상세 화면으로 넘길 때만 쓴다(141행).
- **수정:** 작품 상세의 회차 카드처럼 `EmotionIcons.resFor(record.emotionIndex)`로 `ImageView`를 카드에 추가한다(`DramaDetailActivity.kt:464`, `:502-513` 참고). `emotionIndex`가 -1(감정 없음)이면 숨기거나 기본 이미지를 쓴다.
- 참고: 감정을 여러 개 고른 기록도 첫 번째만 표시된다.

## 3. 명장면 수정 시 시간 초기화 + 종료 시간

### 원인 (Android)

- 백엔드는 시간을 지우지 않는다. `PATCH /api/scene-records/{id}`에서 `sceneTime`을 생략하면 그대로 두고, 빈 값은 400이다.
- 초기화는 Android에서 생긴다.
  1. 목록이 `sceneTime`을 `"MM:SS"` **한 개**로 만든다(`common/RecordRepository.kt:64` `sceneTimeToLabel`).
  2. 편집 화면은 `"시작 ~ 종료"` **두 부분일 때만** 입력칸을 채운다(`home/detail/HighlightRecordActivity.kt:133-137`, `parts.size == 2`). 값이 하나라 아무것도 채우지 않고, 입력칸이 00:00으로 남는다.
  3. 그대로 저장하면 시작 시간 0이 전송돼(`HighlightRecordActivity.kt:205` → `RecordRepository.kt:55` `startTimeToSeconds`) **00:00으로 덮어쓴다.**
- 종료 시간은 서버에 저장할 곳이 없어서 저장할 때 버려졌다(`RecordRepository.kt:55`).

### 백엔드 변경

- `sceneEndTime`(초, 선택)을 추가했다.
  - 생성(`POST /api/contents/{contentId}/scene-records`)과 수정(`PATCH /api/scene-records/{id}`)에서 받는다. `sceneTime` 이상이어야 하고, 아니면 `400 INVALID_REQUEST`다.
  - 수정에서 생략하면 유지, `null`이면 지운다. 시작이나 종료 하나만 보내면 저장된 다른 값과 비교한다(예: 시작만 종료보다 뒤로 옮기면 400이므로, 둘 다 바꿀 때는 함께 보낸다).
  - 목록(`GET /api/contents/{contentId}/scene-records`), 단건(`GET /api/scene-records/{id}`), 작품별 기록(`GET /api/contents/{contentId}/records`), 내 상세 미리보기(`/me`의 `bestScene`)에 `sceneEndTime`이 추가됐다(없으면 `null`).
- 기존에 저장된 명장면은 `sceneEndTime`이 `null`이다.

### Android 수정 가이드

- `network/RecordModels.kt:30-44`: `SceneRecordCreateRequest`·`SceneRecordUpdateRequest`에 `sceneEndTime: Int?`, 응답 DTO에 `sceneEndTime: Int? = null`을 추가한다.
- `common/RecordRepository.kt`
  - 55행 `startTimeToSeconds` 옆에 종료 부분을 초로 바꾸는 함수를 두고, `saveHighlight`·`updateHighlight`에서 `sceneEndTime`으로 보낸다.
  - 64행 `sceneTimeToLabel`: `sceneEndTime`이 있으면 `"MM:SS ~ MM:SS"`, 없으면 지금처럼 `"MM:SS"`로 만든다.
- `home/detail/HighlightRecordActivity.kt:133-137`: 값이 하나(`"MM:SS"`)일 때도 시작 시간을 채운다. 종료가 없으면 종료 칸은 비우거나 시작과 같게 둔다. **이것만 고쳐도 초기화 버그는 사라진다.**
- 목록 표시(`HighlightListActivity.kt:168` `timeText`)는 위 라벨을 그대로 쓰면 "시작 ~ 종료"로 보인다.
