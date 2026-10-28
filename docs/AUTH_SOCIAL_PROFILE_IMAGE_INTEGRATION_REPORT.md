# 소셜 프로필 이미지 로컬 통합 검증 보고서

검증일: 2026-10-26  
Worktree: `C:\Users\YESOL\LITCUT_Backend_qa`  
브랜치: `feature/qa-1018`

## 1. Migration 사전 검증

검토 파일: `scripts/migrations/proposed_20261026_social_profile_image.sql`(2026-10-28에 `20261028-social-profile-image.sql`로 바뀜, 아래 재실행 항목 참고). 격리 로컬 MySQL에만 적용했다.

| 항목 | 결과 |
| --- | --- |
| `user` 호환성 | 기존 `profile_image_url varchar(500)` 뒤에 `profile_image_source ENUM('USER','KAKAO','NAVER') NULL DEFAULT NULL` 추가. `user` 테이블과 `profile_image_url`이 선행 조건이다. |
| `auth_social_grant` 호환성 | 기존 `email` 뒤에 `profile_image_url VARCHAR(500) NULL DEFAULT NULL` 추가. `email`은 `20261021-social-email-and-scene-end-time.sql` 선행 적용이 필요하다. |
| 기존 행 | 두 컬럼 모두 NULL 기본값으로 추가되며 기존 이미지 URL이나 사용자 행을 업데이트하지 않는다. 출처가 불확실한 기존 비NULL URL은 source가 NULL이어서 소셜 로그인으로 덮어쓰지 않는다. |
| 반복 실행 | (2026-10-28 이후) `20261028-social-profile-image.sql`은 `information_schema`로 컬럼이 없을 때만 추가해 다시 실행해도 안전하다. 아래는 그 전 초안의 기록이다: 비멱등. 격리 DB에서 재실행 시 첫 ALTER가 MySQL 1060(`Duplicate column name 'profile_image_source'`)으로 중단됐고 기존 두 컬럼과 사용자 3행은 유지됐다. 적용 전 `information_schema.columns`로 각각 존재 여부를 확인해야 한다. |
| 부분 적용 | MySQL DDL은 문장별 자동 커밋이다. 첫 ALTER 성공 후 두 번째가 실패하면 첫 컬럼은 남는다. 재실행 전에 실제 컬럼 상태를 확인해야 한다. |
| 기존 API 영향 | migration 전 현재 코드의 `createUser`는 새 user 컬럼을, `addGrant`는 새 grant 컬럼을 항상 INSERT하므로 신규 가입 흐름이 실패한다. 코드 배포 전에 두 컬럼이 필요하다. `GET /api/auth/me`는 기존 사용자 이미지 조회를 유지한다. |
| Rollback | 이 작업에서는 수행하지 않았다. 운영 rollback은 코드 버전을 먼저 되돌리고, 저장된 출처·대기 이미지의 손실 범위를 검토한 뒤 백업 기반 복구 계획을 세워야 한다. DDL 전체를 하나의 트랜잭션으로 되돌릴 수 없다. |

## 2. 실제 DB 테스트 여부

**PASS.** MySQL 8.0.46 실행 파일로 고유한 임시 데이터 디렉터리에 독립 서버를 초기화했다. `--no-defaults`, `--skip-networking`, 고유 named pipe로 실행했으며, 검증 쿼리에서 `DATABASE() = litcut_social_profile_verify_bbe6c2dd`, `CURRENT_USER() = root@localhost`, `@@skip_networking = 1`, `@@named_pipe = 1`을 확인했다. root 계정은 이 격리 인스턴스의 계정이며 기존 MySQL80 서비스의 계정이나 데이터 디렉터리를 사용하지 않았다. QA `.env`와 프로세스 환경에는 DB 접속 값이 없어 재사용하지 않았다. 운영 DB, AWS, `login_db`, 다른 worktree의 DB에는 접근하지 않았다.

새 빈 DB에 `scripts/schema.sql`, `20261004-auth.sql`을 적용했다. `20261021-social-email-and-scene-end-time.sql`은 `auth_social_grant.email` 추가까지 성공하고, 기본 스키마에 이미 존재하는 `scene_record.scene_end_time`에서 1060으로 멈췄다. 이 부분 적용 상태를 읽기 전용으로 확인했고 `email`이 존재하며 두 이미지 출처 컬럼이 없는 것을 확인했다. 그 뒤 제안 migration 두 ALTER를 격리 DB에 적용했다. 다른 DB에는 적용하지 않았다. 격리 DB는 원래 빈 DB이므로 기존 실사용자 행 보존은 정적 검토 결과이며 실사용자 데이터를 복제하지 않았다.

## 3. 카카오·네이버 이미지 저장과 기존 사용자 보호

카카오·네이버 API 응답은 모의 데이터만 사용했다. 실제 MySQL Repository를 거치는 격리 DB 통합 테스트와 메모리 Repository 기반 Node 테스트에서 다음을 확인했다.

| 시나리오 | 모의 테스트 | 실 DB |
| --- | --- | --- |
| 카카오·네이버 신규 가입 이미지 저장 | PASS | PASS |
| 로그인 응답과 `/me` 이미지 일치 | PASS | PASS |
| 같은 제공사의 이미지 갱신 | PASS | PASS |
| 사진 미동의·누락 시 새 사용자 `null`, 기존 이미지 유지 | PASS | PASS |
| 직접 설정한 사진 및 출처 불명의 기존 사진 보존 | PASS | PASS |
| 로그아웃 후 재로그인 시 사진 유지 | PASS | PASS |
| 같은 이메일의 다른 제공사 자동 연결 방지 및 사용자별 격리 | PASS | NOT_RUN |

DB Repository의 `updateSocialProfileImage` SQL은 `user_id`, 활성 상태, 미삭제 상태, 빈 사진 또는 같은 제공사 출처를 조건으로 사용한다. 실제 MySQL에서 소셜 갱신, 직접 설정 사진 보호, 출처 불명 사진 보호를 확인했다. 실제 제공사 네트워크 호출은 하지 않았다.

## 4. API 및 Android 계약

기존 경로는 `POST /api/auth/social/kakao`, `POST /api/auth/social/naver`, `POST /api/auth/social/signup`, `GET /api/auth/me`이다. 기존 로그인 토큰 응답의 `user`에 nullable `profileImageUrl`이 추가되었고 `/me`에도 같은 필드가 있다. `null`은 제공 이미지가 없거나 URL이 거부된 경우이며 Android는 로컬 기본 이미지를 표시해야 한다. 이미지 로딩 실패 시에도 기본 이미지를 표시한다. 앱 재실행 뒤에는 저장된 토큰으로 `/me`를 다시 조회해 표시할 수 있다. 사용자가 `PATCH /api/auth/me`로 직접 설정한 사진은 소셜 로그인으로 덮어쓰지 않는다.

```json
{"accessToken":"<access-token>","refreshToken":"<refresh-token>","tokenType":"Bearer","expiresIn":900,"user":{"id":"123","nickname":"litcut","profileImageUrl":"https://images.example.com/avatar.jpg"}}
```

```json
{"user":{"id":"123","nickname":"litcut","email":null,"name":null,"birthDate":null,"gender":null,"profileImageUrl":null}}
```

Android 프로젝트 소스는 확인한 로컬 작업 위치에서 발견되지 않아 **기존 DTO의 실제 필드명·nullable 선언과 직접 비교는 NOT_RUN**이다. 로그인 응답 DTO의 `user.profileImageUrl`을 nullable 문자열로 수용해야 한다. `/me` DTO에 이 필드가 이미 있다면 재사용하면 된다. Android 소스는 수정하지 않았다. 백엔드 Swagger `User`·`Me` 스키마와 `docs/AUTH_SOCIAL_PROFILE_IMAGE_ANDROID.md`는 이 계약을 표시한다.

## 5. 테스트 결과

| 검사 | 결과 |
| --- | --- |
| Migration 정적 검토 | PASS |
| `node --test --test-isolation=none` | 592 PASS / 0 FAIL / 1 SKIP (통합 테스트는 격리 pipe 환경 변수가 없으면 자동 SKIP) |
| 독립 MySQL DB migration 적용 | PASS — 제안 migration 적용 성공, 재실행은 예상대로 1060 |
| `node --test --test-isolation=none test/socialProfileImageDb.integration.test.js` (격리 pipe·DB 환경 변수 지정) | 1 PASS / 0 FAIL / 0 SKIP |
| 실 DB를 통한 소셜 가입·갱신·조회 | PASS — 모의 제공사 응답, 실제 MySQL Repository |
| Android DTO 직접 비교 | NOT_RUN — Android 소스 미확인 |

## 6. 운영 적용 전 필요한 작업

1. 운영 대상의 `user`와 `auth_social_grant` 실제 컬럼, 선행 `email` 컬럼, 새 컬럼 부재를 검증한다. 이번 격리 DB에서 확인된 것처럼 선행 migration 파일은 일부 컬럼이 이미 있으면 중간에 멈출 수 있다.
2. 적용 대상 DB의 백업·복구 계획을 검증하고, 두 ALTER가 문장별 커밋된다는 점을 반영해 배포 순서를 정한다.
3. Android DTO 원본을 대조하고 nullable 필드 및 기본 이미지 fallback을 앱에서 시험한다.
4. 운영 적용은 별도 승인 뒤 결정한다. 이 보고서는 운영 DB 적용 승인이 아니다.

## 7. 변경 파일

이번 검증에서 새로 작성한 파일: `docs/AUTH_SOCIAL_PROFILE_IMAGE_INTEGRATION_REPORT.md`, `test/socialProfileImageDb.integration.test.js`. 기존 인증 구현·migration·Android 문서 및 미커밋·미추적 파일은 수정하거나 삭제하지 않았다. 격리 MySQL 인스턴스는 정상 종료하고 데이터는 임시 디렉터리에 보존했다. 기존 MySQL80 서비스는 계속 실행 중이며 손대지 않았다.
