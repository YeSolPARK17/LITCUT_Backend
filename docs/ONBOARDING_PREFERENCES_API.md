# 온보딩 취향 API 계약 및 Android 인계

상태: 독립 API와 `/api/onboarding` 라우트 마운트, Swagger, 오프라인 테스트 작성 완료. 실제 DB 적용/연동은 검증되지 않음.

## 인증 및 사용자 식별

모든 경로는 기존 JWT Bearer 인증 미들웨어를 사용한다. 사용자 ID는 인증 결과 `req.user.id`에서만 가져온다. Body, query, path의 `userId`는 사용하지 않으며 PUT Body에 포함하면 `400 INVALID_REQUEST`로 거부한다. API는 `/api/onboarding` prefix로 별도 마운트하도록 작성했고, `app.js` 변경은 별도 승인 대기다.

## GET `/api/onboarding`

온보딩 상태와 현재 계정의 취향을 반환한다.

신규 계정 또는 프로필이 없는 사용자:

```json
{
  "success": true,
  "status": "REQUIRED",
  "preferences": null
}
```

완료 사용자:

```json
{
  "success": true,
  "status": "COMPLETED",
  "completedAt": "2026-10-16T01:00:00.000Z",
  "preferences": {
    "preferredContentType": "BOTH",
    "interestedContentIds": ["1201", "2388"],
    "genreIds": ["3", "8"],
    "moodCodes": ["IMMERSIVE", "WARM"],
    "ottIds": ["2", "5"]
  }
}
```

도입 전 계정은 `status: "LEGACY_SKIPPED"`, `preferences: null`이다. 이 상태는 이후 로그인 때 온보딩을 강제하지 않는다.

## PUT `/api/onboarding`

전체 취향 스냅샷을 원자적으로 저장한다. 성공 시 `COMPLETED`와 저장된 취향을 반환한다. 이미 완료된 사용자의 재호출은 전체 취향 수정이며 완료 상태와 최초 완료 시각을 유지한다.

```json
{
  "preferredContentType": "BOTH",
  "interestedContentIds": ["1201", "2388"],
  "genreIds": ["3", "8"],
  "moodCodes": ["IMMERSIVE", "WARM"],
  "ottIds": ["2", "5"]
}
```

현재 Android 화면은 작품 유형 한 가지, 관심 작품 1개 이상, 장르 1개 이상, 분위기 1개 이상, OTT 1개 이상을 요구하고 건너뛰기 버튼을 제공하지 않는다. Android 화면에 최대 선택 수는 없다. API는 요청 과다를 막기 위해 작품 50개, 장르 20개, 분위기 12개, OTT 20개의 서버 한도를 둔다. 배열 중복, 숫자형 ID, 0/선행 0/uint64 범위 초과, 알 수 없는 분위기 코드, 잘못된 작품/장르/OTT ID는 `400`이다. ID는 BIGINT 정밀도를 위해 문자열로 유지한다.

## GET `/api/onboarding/options`

인증 후 아래 값을 반환한다. 장르와 OTT는 각각 `genre`와 `ott_provider` 테이블에서 읽는다. 응답의 `id`는 문자열이며 `name`은 DB 원문, `displayName`은 앱 표시용이다. 현재 Android에서 알려진 이름은 한글 표시명으로 매핑하고, 미등록 이름은 원문을 반환한다. `interestedContents`는 soft delete되지 않은 DB 콘텐츠를 페이지로 제공하며 ID를 문자열로 보장한다. 후보 검색에는 `contentQuery`, `contentType`, `page`, `size` query를 사용할 수 있다. 기본 크기는 20, 최대 크기는 50이다.

```json
{
  "success": true,
  "options": {
    "preferredContentTypes": [
      {"code":"MOVIE","displayName":"영화"},
      {"code":"DRAMA","displayName":"드라마"},
      {"code":"BOTH","displayName":"둘 다 즐겨봐요"}
    ],
    "genres": [{"id":"3","name":"Action","displayName":"액션"}],
    "moodCodes": [{"code":"IMMERSIVE","displayName":"몰입감 있는"}],
    "ottProviders": [{"id":"2","name":"Netflix","displayName":"넷플릭스"}],
    "interestedContents": {
      "contents": [{"contentId":"1201","title":"작품 제목","contentType":"MOVIE","releaseYear":2024,"posterUrl":null}],
      "page": 0, "size": 20, "totalElements": 1, "totalPages": 1, "hasNext": false
    }
  }
}
```

분위기 코드와 문구는 현재 화면의 12개 선택지를 기준으로 고정했다. 작품 후보는 onboarding options 자체에서 DB만 조회하므로 TMDB fallback 저장이 발생하지 않는다. 일반 `GET /api/contents`는 DB 결과가 없으면 TMDB에서 가져온 작품을 `content`에 저장하는 기존 동작이 있고, Android `ContentSummary.contentId`는 `Int`다. BIGINT 문자열 계약을 위해 onboarding options의 문자열 `contentId`를 사용한다. 앱의 정적 포스터 9개는 DB ID가 없고 현재 선택값도 저장되지 않으므로, Android는 실제 후보 응답 기반 선택으로 바꿔야 한다.

현재 Android 장르 목록의 `히어로`에 대응하는 DB genre 행이 있는지는 스키마/참조 데이터만으로 확인할 수 없다. 실제 옵션 결과를 본 뒤 앱 목록과 매핑을 합의해야 한다. 옵션의 ID·명칭은 실제 DB에 따라 달라진다.

## 완료 상태 및 기존 사용자

마이그레이션 마지막 단계에서 그 시점의 `user` 전체를 `LEGACY_SKIPPED`로 스냅샷한다. 이후 생성된 사용자에게 프로필 행은 자동 생성하지 않으며 GET 결과는 `REQUIRED`다. 기존 사용자가 설정에서 직접 저장하면 `COMPLETED`로 전환된다. SharedPreferences는 계정과 연결되어 있지 않아 서버로 자동 이전하지 않는다.

## 추천 연동 repository 계약

`createOnboardingRepository()`는 `getRecommendationPreferences(userId)`도 제공한다. 반환값은 `{ genreIds: string[], ottIds: string[], moodCodes: string[] }`이며, 프로필이 없거나 `LEGACY_SKIPPED`면 각 값은 빈 배열이다. 사용자 ID는 호출자가 인증된 사용자 ID만 전달해야 한다. 홈 파일은 이 구현에서 변경하지 않았다.

## DB 마이그레이션 및 롤백 검토

`scripts/migrations/proposed_add_user_onboarding_preferences.sql`은 일회성 초안이다. `CREATE TABLE`과 레거시 스냅샷 `INSERT`가 포함되며 재실행 안전하지 않다. MySQL DDL은 문장별 자동 커밋될 수 있으므로 오류가 나면 즉시 멈추고 객체를 조사한 뒤 별도 복구 승인을 받아야 한다. 배포 전에는 대상 객체가 모두 없는지, 기준 `user`/`content`/`genre`/`ott_provider`의 소문자 테이블명·`BIGINT UNSIGNED` 키·InnoDB 엔진이 일치하는지 확인해야 한다. `scripts/seeds/reference-data.sql`에는 genre/OTT seed가 없으므로 실제 배포 DB에 선택지가 있는지는 별도 사전 확인 사항이다. 이 초안은 임의의 genre/OTT를 만들어 넣지 않는다.

LEGACY 스냅샷 INSERT 시점이 온보딩 기준 시각이다. 그 시점의 모든 `user`가 `LEGACY_SKIPPED`가 되고, 이후 가입자는 프로필 행이 없어 `REQUIRED`가 된다. 가입과 스냅샷이 동시에 일어나지 않도록 적용 창을 정하고, 롤백을 위해 사전 백업이 필요하다.

롤백은 앱에서 이 라우트를 먼저 비활성화한 뒤, 저장된 모든 취향이 삭제됨을 승인받고 아래 순서의 SQL을 별도 작업으로 실행하는 방식이다. **실행하지 말 것:**

```sql
DROP TABLE `user_preferred_ott`;
DROP TABLE `user_preferred_mood`;
DROP TABLE `user_interested_content`;
DROP TABLE `user_preferred_genre`;
DROP TABLE `onboarding_mood`;
DROP TABLE `user_onboarding_profile`;
```

## Android 화면과 API 필드 대응

| Android 화면 | 선택 방식 | API 필드 | 후보/값 출처 |
| --- | --- | --- | --- |
| 콘텐츠 유형 | 단일, 필수 | `preferredContentType` | `MOVIE` / `DRAMA` / `BOTH` |
| 관심 작품 | 복수, 최소 1개 | `interestedContentIds` | `GET /api/onboarding/options`의 `interestedContents.contents[].contentId` |
| 장르 | 복수, 최소 1개 | `genreIds` | `options.genres[].id` |
| 분위기 | 복수, 최소 1개 | `moodCodes` | `options.moodCodes[].code` |
| OTT | 복수, 최소 1개 | `ottIds` | `options.ottProviders[].id` |

Android의 관심 작품은 현재 정적 포스터 선택이라 실제 content ID를 갖지 않는다. 화면은 options API 결과로 바꾸어야 한다. Android가 저장한 기존 라벨은 계정으로 자동 이전하지 않는다.

## 구현 상태 및 적용 제한

- 독립 Route, Controller, Service, Repository, Mock 테스트와 마이그레이션 초안을 추가했다.
- 라우트는 현재 `app.js`에 `app.use('/api/onboarding', require('./routes/onboardingRoutes'))`로 마운트되어 있다. 이 앱 변경은 이번 온보딩 worktree에만 적용됐다.
- 마이그레이션은 신규 빈 대상 객체를 전제로 한 일회성 초안이다. MySQL DDL 전체가 트랜잭션으로 롤백된다고 가정하면 안 된다. 기존 객체 확인, 스냅샷 기준 시각 확정, 백업 및 적용 계획 승인이 필요하다.
- Android은 로그인/가입 완료 후 GET 상태를 확인하고 REQUIRED에서 온보딩을 표시해야 한다. COMPLETED와 LEGACY_SKIPPED는 반복 표시하지 않는다. 설정 수정 화면은 GET 응답으로 초기 선택값을 채우고 PUT으로 전체 교체한다.
- 실제 DB 스키마, 실제 `genre`/`ott_provider` 명칭, FK/권한, 실제 Android 연결은 아직 확인하지 않았다. 실제 MySQL 검증 전 운영 적용 가능으로 판단하지 않는다.
