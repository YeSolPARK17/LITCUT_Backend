'use strict';

// Front-end guide shown at the top of /api-docs plus per-operation "when to call / side effects" notes.
// Documentation only: every statement here is checked against the current controllers/services.
const guide = `
Binge(LITCUT) 영화·드라마 감상 기록 앱의 REST API입니다. **이 페이지 하나로 요청·응답 형식과 화면 흐름을 확인할 수 있습니다.** 각 API 설명의 「프론트 안내」에 호출 시점과 부수 효과를 적었습니다.

### 1. 시작하기

| 항목 | 내용 |
| --- | --- |
| 서버 주소 | QA 배포 \`http://52.53.12.26:3000\` · API는 \`/api/...\` · 이 문서는 \`/api-docs\`, JSON은 \`/api-docs.json\` |
| 로그인 | ① 카카오 SDK accessToken으로 \`POST /api/auth/social/kakao\` → ② 기존 회원이면 \`accessToken\`·\`refreshToken\` 바로 발급, 처음이면 \`requiresSignup: true\`와 \`socialSignupToken\` → ③ \`POST /api/auth/social/signup\`(socialSignupToken + nickname) → 토큰 발급(201) |
| 인증 헤더 | \`Authorization: Bearer <accessToken>\`. 이 페이지에서는 오른쪽 위 **Authorize** 버튼에 accessToken 값만 넣습니다(\`Bearer \` 접두어 없이) |
| 토큰 만료 | accessToken 만료는 응답의 \`expiresIn\`(초) 참고. 401 \`INVALID_ACCESS_TOKEN\`이면 \`POST /api/auth/token/refresh\`로 새 토큰 쌍을 받고 **한 번만** 재시도. refreshToken은 1회용이라 새로 받은 값으로 바꿔 저장합니다. refresh도 401이면 로그인 화면으로 |
| 사용자 식별 | 서버는 토큰으로만 사용자를 식별합니다. \`userId\`를 보내지 않습니다(보내면 토큰 사용자와 같아야 하며 다르면 403 \`USER_ID_MISMATCH\`) |
| ID 형식 | 온보딩·최근 본 콘텐츠·회원 \`id\`는 문자열입니다. \`contentId\`는 **내부 DB ID**, \`tmdbId\`는 TMDB ID로 서로 다릅니다 |

### 2. 화면 흐름

| 시점 | 호출 | 다음 화면 |
| --- | --- | --- |
| 로그인·가입 직후, 앱 재시작 시 | \`GET /api/onboarding\` → 응답 \`status\` | \`REQUIRED\` → 온보딩 설문 · \`COMPLETED\`·\`LEGACY_SKIPPED\`(기존 회원) → 홈 |
| 온보딩 설문 | \`GET /api/onboarding/options\` → \`PUT /api/onboarding\` | PUT 성공(\`COMPLETED\`) 후에만 홈으로 |
| 홈 | \`GET /api/home\` | 응답 \`onboardingStatus\`는 참고용(\`UNAVAILABLE\` = 온보딩 정보를 읽지 못함, 인기 추천으로 대체) |
| 작품 상세 | \`GET /api/contents/{contentType}/{contentId}/detail\` → 표시 후 \`PUT /api/contents/{contentId}/view-history\` | — |
| 탈퇴 후 | 같은 카카오 계정으로 로그인 | 새 회원 가입 → 온보딩 \`REQUIRED\`로 **다시 표시** |

**홈 추천 출처** (\`recommendationSources\`는 섹션 첫 카드의 출처, 섹션 채움 정보는 \`recommendationSections\`, 카드별 출처는 \`recommendationSource\`)

| 값 | 의미 |
| --- | --- |
| \`RECORD\` | 기록 기반 추천. 기준 확정 전이라 현재는 오지 않음 |
| \`INTERESTED_SIMILAR\` | 온보딩에서 좋아한 작품과 비슷한 작품(TMDB 추천, 한국 작품 우선). 카드 \`reason\`은 "좋아하신 OO와 비슷해요" |
| \`ONBOARDING_PREFERENCE\` | 온보딩 완료 사용자의 선호 장르·OTT와 맞는 작품. 카드 \`reason\`에 이유 문자열 |
| \`POPULAR_FALLBACK\` | 국내 인기작(TMDB, 한국어 원작 우선) 또는 DB 인기순(\`reason\`은 null). 어느 쪽인지는 \`recommendationSections.*.origins\` |
| \`EMPTY\` | 그 섹션에 보여 줄 추천이 없음(TMDB·DB 모두 실패한 경우 등) |
| \`ALGORITHM\` | 예약 값. 현재는 오지 않음. 모르는 값은 인기 추천처럼 처리 |

### 3. 기능별 호출 시점

| 기능 | 호출 | 언제 / 부수 효과 |
| --- | --- | --- |
| 최근 본 콘텐츠 저장 | \`PUT /api/contents/{contentId}/view-history\` | 상세 화면 표시 성공 후 1회, 상세 응답의 \`content.contentId\`(내부 ID)로. 실패해도 상세 화면은 유지 |
| 최근 본 콘텐츠 목록 | \`GET /api/recent-contents?limit=20\` | 마이페이지. 좋아요 목록과 별개 |
| 좋아요 | \`PUT /api/contents/{contentId}/user-state\` \`{"isFavorite": true}\` | 하트 탭. 그 작품에 상태가 없으면 **\`WANT_TO_WATCH\`(보고싶어요) 상태가 함께 생깁니다**. 좋아요를 취소해도 그 상태는 남습니다 |
| 좋아요(TMDB ID만 있을 때) | \`PUT /api/contents/tmdb/{contentType}/{tmdbId}/user-state\` | 미등록 작품을 등록한 뒤 저장. 응답 \`contentId\`가 내부 ID |
| 좋아요 목록 | \`GET /api/favorites\` | 마이페이지. 페이지 나누기 없음 |
| 내 정보 수정 | \`PATCH /api/auth/me\` | 바뀐 필드만 전송. 응답으로 화면 갱신 |
| 프로필 사진 | \`POST /api/auth/me/profile-image\` (multipart \`image\`), 삭제는 \`DELETE\` | 사진을 고르는 즉시 업로드. 응답의 \`user.profileImageUrl\`로 화면 갱신. 상세: docs/FRONT_PROFILE_IMAGE_UPLOAD.md |
| 탈퇴 | \`DELETE /api/auth/me\` | 이후 기존 토큰 모두 401. 기기 저장 데이터 삭제 후 시작 화면으로 |

### 4. 정책

- **최근 본 콘텐츠**: 최근 30일만 표시, 계정당 최대 100개(넘으면 오래된 것부터 삭제), 같은 작품은 한 줄(다시 보면 맨 위로), 탈퇴 시 삭제, 30일이 지난 기록은 매일 서버에서 삭제. 서버에서 기능이 꺼져 있으면 503 \`RECENT_CONTENT_DISABLED\`
- **온보딩 장르·OTT 목록**: 서버가 **이름순**으로 보냅니다. 화면 순서가 필요하면 앱에서 정렬하세요. 분위기는 서버가 화면 순서로 보냅니다
- 이미 기록·좋아요(상태 있음)한 작품과 온보딩 관심 작품은 홈 추천에서 빠집니다

### 5. 공통 오류 형식

\`{ "success": false, "code": "AUTHENTICATION_REQUIRED", "message": "..." }\` — 분기는 \`code\`로 하고 \`message\`는 화면에 그대로 쓰지 않습니다.

| code | HTTP | 뜻 / 처리 |
| --- | --- | --- |
| \`AUTHENTICATION_REQUIRED\` | 401 | 토큰 없음·형식 오류 → 로그인 |
| \`INVALID_ACCESS_TOKEN\` | 401 | 만료·폐기·탈퇴 계정 → refresh 후 1회 재시도 |
| \`INVALID_REFRESH_TOKEN\` | 401 | refresh 실패 → 로그인 화면 |
| \`USER_ID_MISMATCH\` | 403 | 보낸 userId가 토큰과 다름 → userId를 보내지 않기 |
| \`INVALID_REQUEST\`, \`INVALID_JSON\` | 400 | 요청 형식 오류(앱 버그) |
| \`NOT_FOUND\` | 404 | 없거나 삭제된 리소스 |
| \`RESOURCE_CONFLICT\`, \`NICKNAME_UNAVAILABLE\` | 409 | 중복·충돌 |
| \`RATE_LIMITED\` | 429 | 잠시 후 재시도 |
| \`RECENT_CONTENT_DISABLED\` | 503 | 최근 본 콘텐츠 기능 꺼짐 → "준비 중" |
| \`UPSTREAM_API_ERROR\` | 502 | TMDB 등 외부 조회 실패 → 재시도 |
| \`DATABASE_ERROR\`, \`INTERNAL_SERVER_ERROR\` | 500 | 서버 오류 → 재시도 안내 |

### 6. 변경 이력

| 날짜 | 내용 |
| --- | --- |
| 2026-11-21 | **닉네임 최대 12자**: 가입(이메일·소셜·휴대폰)·\`GET /api/auth/check-nickname\`·\`PATCH /api/auth/me\`에서 닉네임을 정하거나 바꿀 때 1~12자(코드포인트 기준: 한글·이모지 1개 = 1자). 넘으면 400 \`INVALID_NICKNAME\`과 \`maxLength\`(현재 12). 이미 12자를 넘는 기존 닉네임은 그대로 쓸 수 있고, PATCH에 바꾸지 않은 닉네임을 함께 보내도 됨. 앱 입력칸도 12자로 맞춰 주세요 |
| 2026-11-21 | **추천 탭 섹션 작품 수 5 → 최대 10개**: \`GET /api/recommendations/explore\`의 \`sections[].items\`가 최대 10개(후보 20개 중 요청마다 무작위 10개). 요청 형식은 같음. 앱은 받은 개수만큼 그리면 됨 |
| 2026-11-21 | **홈 줄 작품 수 5 → 최대 10개**: \`GET /api/home?layout=rows\`의 \`rows[].items\`도 최대 10개(후보 20개 중 요청마다 무작위 10개). 5줄 모두 같음. 요청 형식은 같음 |
| 2026-11-18 | **챗봇 대화 이어가기**: \`POST /api/chat\`에 선택 필드 \`history\`(최근 대화, 최근 6개 항목) 추가. 안 보내면 기존과 같음. "드라마로는?"·"다른 거"를 앞 요청에 이어 해석하고 앞서 보여준 작품을 뺌. 오류 400 \`INVALID_CHAT_HISTORY\`·\`CHAT_HISTORY_LIMIT_EXCEEDED\`. 상세: docs/FRONT_CHAT_HISTORY.md |
| 2026-11-05 | **프로필 사진 업로드**: \`POST\`·\`DELETE /api/auth/me/profile-image\` 추가. \`PATCH /api/auth/me\`의 \`profileImageUrl\`은 이제 \`null\`(삭제)만 받고, 주소를 보내면 400 \`INVALID_PROFILE_IMAGE_URL\`. 상세: docs/FRONT_PROFILE_IMAGE_UPLOAD.md |
| 2026-10-26 | **이메일 로그인**: \`/api/auth/email/*\` 7개(가입 인증번호 발송·확인 → 가입, 로그인, 비밀번호 재설정 3단계). 비밀번호 8자 이상 영문+숫자. 이미 가입된 이메일은 인증번호 확인 단계에서 409 \`EMAIL_ALREADY_REGISTERED\`. 5회 실패 시 429 \`LOGIN_LOCKED\`. 메일 발송 수단이 없으면 503 \`MAIL_NOT_CONFIGURED\`. 상세: docs/FRONT_EMAIL_LOGIN.md |
| 2026-10-25 | **네이버 로그인**: \`POST /api/auth/social/naver\`에 네이버 SDK의 \`accessToken\` 전송. 흐름은 카카오와 같음. 네이버 이메일을 계정 이메일로 쓰고, 다른 회원이 쓰는 이메일이면 구글과 같은 409 \`EMAIL_ALREADY_REGISTERED\`. 상세: docs/FRONT_NAVER_LOGIN.md |
| 2026-10-25 | **구글 로그인**: \`POST /api/auth/social/google\`에 Credential Manager의 \`idToken\` 전송. 흐름은 카카오와 같음(\`requiresSignup\` → \`/social/signup\`). 확인된 이메일이 다른 계정에 있으면 409 \`EMAIL_ALREADY_REGISTERED\` + \`existingLoginMethods\`(자동 연결 안 함). 상세: docs/FRONT_GOOGLE_LOGIN.md |
| 2026-10-25 | **회차 러닝타임**: 상세 \`content.episodes\` 추가(통산 번호 ↔ 시즌·화, 회차별 \`runtime\` 분). 넷플릭스 남은 시간 → 현재 시간 계산용. 시즌 조회 실패·값 없음은 runtime null(\`episodeRunTime\` 참고). 영화는 기존 \`content.runtime\`. 기존 필드 변경 없음 |
| 2026-10-21 | **선호 작품 기반 추천**: 홈 추천에 \`INTERESTED_SIMILAR\` 단계 추가(기록 기반 다음, 온보딩 장르·OTT 앞), \`origins\`에 \`INTERESTED_SIMILAR\` 추가. 상세 \`similarContents\`가 TMDB /similar 대신 /recommendations(한국 작품 우선) |
| 2026-10-21 | **QA 소규모**: \`GET /api/auth/me\`에 \`email\` 추가(카카오 확인 이메일, 없으면 null). 명장면 \`sceneEndTime\` 추가(생성·수정·목록·상세). 회차 기록 목록은 이미 \`emotionIds\`를 내려줌(앱 카드 표시 필요) |
| 2026-10-21 | **유사 콘텐츠 이동**: \`GET /api/contents/tmdb/{contentType}/{tmdbId}/detail\` 추가(경로 ID는 항상 TMDB ID). \`similarContents\` 항목에 \`tmdbId\`·\`detailPath\` 추가, 항목의 \`contentId\`는 TMDB ID이므로 이동에 쓰지 않음 |
| 2026-10-21 | **홈 콜드스타트**: 기록·온보딩이 없어도 TMDB 국내 인기작으로 추천을 채움, \`recommendationSections\`(섹션별 source·sources·origins·count·limit) 추가, 출처 값 \`RECORD\` 추가(현재 미사용), 추천·최근 기록·온보딩 조회 실패 시에도 200 |
| 2026-10-21 | **기록 삭제**: 명장면·총평·회차 기록 단건 삭제 응답에 \`contentId\`·\`archive\`(바뀐 기록 상태) 추가, 작품 기록 전체 삭제 \`DELETE /api/contents/{contentId}/records\` 추가 |
| 2026-10-20 | **작품 상세 TMDB 개선**: \`content.ageRating\`·\`overviewLanguage\`·\`totalEpisodes\` 추가, \`seasons\`에서 스페셜(0) 제외, 빈 \`overview\`는 null. 영상은 공식 YouTube 영상만(\`key\`·\`webUrl\`·\`appUrlAndroid\`·\`appUrlIos\` 추가, YouTube 검색 대체 제거, \`source\`는 TMDB/NONE). OTT에 \`linkUrl\`·\`type\` 추가, \`watchUrl\`에 같은 값이 채워짐 |
| 2026-10-17 | **\`GET /api/videos\` 계약 변경**: \`contentId\`는 내부 ID(이전엔 TMDB ID로 잘못 처리), 이전 방식은 \`tmdbId\`+\`contentType\`. TMDB 영상이 없으면 서버가 YouTube 검색으로 자동 대체. 응답 항목 형식 통일(\`Video\`), 상세 응답에 \`videosSource\` 추가 |
| 2026-10-17 | 최근 본 콘텐츠 API 추가(\`/api/recent-contents\`, \`view-history\`), 좋아요 호출 안내, Swagger 설명 한글화, 이 안내 섹션 추가 |
| 2026-10-16 | 온보딩 API 3종, 내 정보 수정(\`PATCH /api/auth/me\`)·탈퇴(\`DELETE /api/auth/me\`), 홈 추천 출처 변경(\`STORED_RECOMMENDATION\` 제거 → \`ONBOARDING_PREFERENCE\`·\`POPULAR_FALLBACK\`), 홈 \`onboardingStatus\` 추가, 홈·온보딩·회원 API Bearer 필수 |
`.trim();

// Per-operation notes: when to call, side effects, pitfalls.
const notes = {
  'get /api/home': '로그인 후 홈 진입 시 호출합니다. `userId` 쿼리는 보내지 않습니다. `recentRecord`는 기록이 없으면 null이므로 빈 상태를 보여 주세요. 추천 출처 값은 페이지 맨 위 안내를 참고하고, 모르는 값은 인기 추천처럼 처리합니다. `STORED_RECOMMENDATION`은 더 이상 오지 않습니다.',
  'get /api/onboarding': '로그인·가입 직후와 앱 재시작 시 호출합니다. 응답 `status`가 `REQUIRED`이면 온보딩 설문으로, `COMPLETED`·`LEGACY_SKIPPED`이면 홈으로 보냅니다. 탈퇴 후 같은 카카오 계정으로 재가입하면 새 회원이라 다시 `REQUIRED`입니다.',
  'get /api/onboarding/options': '온보딩 설문 화면 진입 시 호출합니다. 장르·OTT는 이름순이므로 화면 순서가 필요하면 앱에서 정렬하고, 분위기는 받은 순서대로 표시합니다. 화면에는 `displayName`을 보여 주고 요청에는 `id`(문자열)를 그대로 보냅니다.',
  'put /api/onboarding': '설문 완료 버튼에서 호출합니다. 5개 필드를 모두 보내 전체 교체하며, 성공(`COMPLETED`)한 뒤에만 홈으로 이동합니다. ID는 options에서 받은 문자열 그대로 보냅니다(숫자형·한글 라벨은 400).',
  'post /api/auth/social/kakao': '카카오 SDK 로그인 직후 호출합니다. 기존 회원이면 토큰이 바로 오고, `requiresSignup: true`이면 닉네임 입력 화면을 거쳐 `POST /api/auth/social/signup`을 호출합니다. 로그인 성공 뒤에는 `GET /api/onboarding`으로 다음 화면을 정합니다.',
  'post /api/auth/social/naver': '네이버 로그인 SDK `authenticate` 성공 직후 `NaverIdLoginSDK.getAccessToken()` 값을 보냅니다. 기존 회원이면 토큰이 바로 오고, `requiresSignup: true`이면 닉네임 입력 후 `POST /api/auth/social/signup`.',
  'post /api/auth/social/google': 'Credential Manager로 Google 로그인 직후 idToken을 보냅니다(serverClientId = 웹 클라이언트 ID). 기존 회원이면 토큰이 바로 오고, `requiresSignup: true`이면 닉네임 입력 후 `POST /api/auth/social/signup`. 409 `EMAIL_ALREADY_REGISTERED`이면 `existingLoginMethods`의 방식(예: 카카오)으로 로그인하라고 안내합니다.',
  'post /api/auth/social/signup': '카카오 로그인에서 `requiresSignup: true`를 받은 뒤 닉네임 입력 화면에서 호출합니다. 가입 직후 온보딩 상태는 `REQUIRED`이므로 온보딩 설문으로 보냅니다.',
  'post /api/auth/token/refresh': '다른 API가 401 `INVALID_ACCESS_TOKEN`을 주거나 앱 재시작으로 accessToken이 없을 때 호출합니다. 받은 refreshToken으로 교체 저장하고 원래 요청을 한 번만 재시도합니다. 이 API도 401이면 로그인 화면으로 보냅니다.',
  'get /api/auth/me': '마이페이지·내 정보 수정 화면 진입 시 초기값을 채울 때 호출합니다. Android `AuthInterceptor`는 `/auth/` 경로에 토큰을 자동으로 붙이지 않으므로 호출부에서 Authorization 헤더를 넣어야 합니다.',
  'patch /api/auth/me': '내 정보 수정 저장 시 **바뀐 필드만** 보냅니다. 생략한 필드는 유지, `null`은 삭제(닉네임은 삭제 불가)입니다. 바뀐 게 없으면 호출하지 마세요(`{}`는 400 `EMPTY_PROFILE_UPDATE`). 다른 필드를 넣으면 400 `FIELD_NOT_EDITABLE`입니다. 성공 응답으로 마이페이지·홈 인사말 닉네임을 갱신합니다. 이 경로도 Authorization 헤더를 직접 넣어야 합니다.',
  'post /api/auth/me/profile-image': '사진을 고르는 즉시 호출합니다. 앱에서 긴 변 약 1024px의 JPEG로 변환해 `image` 필드로 보내고, 응답의 `user.profileImageUrl`로 화면과 캐시를 갱신합니다. 실패하면 이전 사진으로 되돌립니다. 코드별 안내 문구: docs/FRONT_PROFILE_IMAGE_UPLOAD.md',
  'delete /api/auth/me/profile-image': '사진 삭제 버튼을 만들 때 호출합니다. 응답의 `user.profileImageUrl`은 null이고, 이후 소셜 로그인이 사진을 다시 채우지 않습니다.',
  'delete /api/auth/me': '탈퇴 확인 창에서 [탈퇴]를 누른 뒤 호출합니다(서버는 재인증을 요구하지 않음). 성공하면 다른 기기 세션을 포함해 기존 토큰이 모두 401이 되므로 기기에 저장된 토큰·사용자 정보를 지우고 시작 화면으로 보냅니다. 401이면 이미 세션이 없는 것이니 같은 처리를 하고, 5xx·409 `ACCOUNT_CONFLICT`는 탈퇴되지 않은 것입니다. 같은 카카오 계정으로 다시 로그인하면 새 회원으로 가입되고 온보딩이 다시 나오며, 예전 기록은 이어지지 않습니다.',
  'get /api/contents/{contentId}/user-state': '상세 화면에서 하트 초기 상태를 채울 때 내부 contentId로 호출합니다. 상태가 없으면 `watchStatus: null`, `isFavorite: false`입니다.',
  'put /api/contents/{contentId}/user-state': '하트 탭 시 `{"isFavorite": true|false}`로 호출합니다. 그 작품에 시청 상태가 없으면 `WANT_TO_WATCH`(보고싶어요) 상태가 함께 만들어지고, 좋아요를 취소해도 그 상태는 남습니다. 상태가 생긴 작품은 홈 추천에서 빠집니다. 저장 성공 후 하트를 바꾸고, 실패하면 이전 상태로 되돌립니다. 연속 탭은 직렬화하세요.',
  'get /api/contents/tmdb/{contentType}/{tmdbId}/user-state': '내부 contentId 없이 TMDB ID만 있을 때 하트 초기 상태를 조회합니다. 미등록 작품은 `contentId: null`, `isFavorite: false`입니다. 같은 숫자라도 MOVIE와 DRAMA는 다른 작품입니다.',
  'put /api/contents/tmdb/{contentType}/{tmdbId}/user-state': 'TMDB ID만 있을 때 하트 탭에서 호출합니다. 미등록 작품은 TMDB로 검증해 등록한 뒤 저장하고, 응답 `contentId`(내부 ID)를 이후 기록·열람 저장에 씁니다. 내부 ID 경로와 마찬가지로 상태가 없으면 `WANT_TO_WATCH`가 함께 생깁니다.',
  'get /api/favorites': '마이페이지 좋아요 목록 화면에서 호출합니다. 페이지 나누기 없이 전체가 오며 `contents: []`만 정상적인 빈 목록입니다(오류를 빈 목록으로 처리하지 않기).',
  'put /api/contents/{contentId}/view-history': '작품 상세 화면에 작품 정보가 **표시된 뒤** 1회, 상세 응답의 `content.contentId`(내부 ID)로 호출합니다. TMDB ID를 넣지 않습니다. 실패해도 상세 화면은 그대로 두고 사용자에게 오류를 보이지 않습니다. 404는 다른 ID로 재시도하지 않습니다. 저장 시 30일이 지난 내 기록과 100개를 넘는 오래된 기록이 함께 정리됩니다.',
  'get /api/recent-contents': '마이페이지 「최근 본 콘텐츠」 화면에서 호출합니다. 최근 본 순서로 최대 `limit`개(기본 20, 최대 50)가 오고 같은 작품은 한 번만 나옵니다. `posterUrl`은 null일 수 있습니다. 503 `RECENT_CONTENT_DISABLED`면 "준비 중" 안내를 보여 줍니다. 계정 전환·로그아웃 시 화면 캐시를 비워 주세요.',
  'get /api/contents/{contentType}/{contentId}/detail': '작품 상세 화면 진입 시 호출합니다. 미등록 작품이면 서버가 등록한 뒤 응답 `content.contentId`에 내부 ID를 넣어 주므로, 표시가 끝나면 그 ID로 `PUT /api/contents/{contentId}/view-history`를 호출합니다. OTT 로고 영역에는 「시청 제공 정보: JustWatch」 출처 표기가 필요합니다. 예고편은 응답 `videos`를 그대로 쓰면 되며 `GET /api/videos`를 따로 부를 필요가 없습니다. `videos`가 비어 있으면 예고편 영역을 숨깁니다. 영상 열기는 `appUrlAndroid` 실행을 시도하고 실패하면 `webUrl`을 엽니다. OTT 클릭은 `linkUrl`(= `watchUrl`)로 엽니다. 드라마 회차 선택지는 `content.totalEpisodes`(통산 번호)와 `content.seasons`로 만듭니다. "시즌 2 · 5화"를 통산 번호로 바꾸거나 회차 러닝타임(분)이 필요하면 `content.episodes`(absoluteNumber·seasonNumber·episodeNumber·runtime)를 씁니다. 영화 러닝타임은 `content.runtime`.',
  'delete /api/scene-records/{sceneRecordId}': '명장면 상세(편집) 화면의 삭제 아이콘에서 확인 다이얼로그 후 호출합니다. 성공 후 `archive.inArchive`가 false면 기록 탭 목록으로, true면 기록보기 화면으로 돌아가 새로고침합니다. 404는 이미 삭제된 것으로 보고 목록을 새로고침합니다.',
  'delete /api/overall-reviews/{overallReviewId}': '총평 상세 화면의 삭제 아이콘에서 호출합니다. 마지막 총평을 지우고 명장면·회차가 남으면 `archive.archiveStatus`가 IN_PROGRESS(기록 중)로 바뀌고 `completedAt`은 null이 됩니다(영화·드라마 같음, 2026-11-21). 총평을 쓰기 전에 스와이프로 완료한 작품만 COMPLETED로 남습니다. 응답의 `archive` 값으로 목록을 옮기거나 목록을 다시 불러옵니다. 확인·이동·404 처리는 명장면 삭제와 같습니다.',
  'delete /api/episode-records/{episodeRecordId}': '회차 기록 상세 화면의 삭제 아이콘에서 호출합니다. 확인·이동·404 처리는 명장면 삭제와 같습니다.',
  'delete /api/contents/{contentId}/records': '**현재 앱 UI에서 미사용.** 삭제 UX는 각 기록 상세 화면의 단건 삭제만 씁니다. 나중에 작품 단위 삭제가 생기면 이 API를 씁니다(성공 시 `archive.inArchive`는 항상 false, 시청 상태·좋아요는 남음).',
  'get /api/contents/tmdb/{contentType}/{tmdbId}/detail': 'TMDB ID만 있는 작품(유사 콘텐츠 등)을 열 때 호출합니다. 유사 콘텐츠는 항목의 `detailPath`를 그대로 쓰면 됩니다. 응답 `content.contentId`가 내부 ID이므로 이후 기록·찜·열람 API에는 이 값을 씁니다.',
  'get /api/videos': '상세 응답의 `videos`와 별도로 예고편만 필요할 때 호출합니다. **`contentId`에는 상세 응답의 `content.contentId`(내부 ID)를 넣습니다.** TMDB ID만 있으면 `tmdbId`와 `contentType`을 함께 보냅니다. 영상이 없어도 200 `videos: []`이므로 오류로 처리하지 말고 영역을 숨깁니다. 공식 TMDB 영상만 내려가며 YouTube 검색 대체는 없습니다(`source`: TMDB/NONE).',
};

module.exports = (spec) => {
  spec.info.description = guide;
  for (const [key, note] of Object.entries(notes)) {
    const [method, ...rest] = key.split(' ');
    const operation = spec.paths[rest.join(' ')]?.[method];
    if (!operation) throw new Error(`frontGuide: missing operation ${key}`);
    const base = Array.isArray(operation.description) ? operation.description.join('\n\n') : operation.description;
    operation.description = `${base ? `${base}\n\n` : ''}**프론트 안내** ${note}`;
  }
  const recentTag = spec.tags.find((tag) => tag.name === '최근 본 콘텐츠');
  if (recentTag) recentTag.description = '사용자별 작품 열람 이력(최근 30일, 계정당 최대 100개)';
  return Object.keys(notes).length;
};
