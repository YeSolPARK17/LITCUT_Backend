# 찜 저장 흐름 점검·수정 (2026-10-06)

## 확인한 원인과 DB 상태

- DramaDetailActivity의 기존 클릭 핸들러는 Boolean과 drawable만 변경했다. API 요청과 재조회 코드가 없어서 서버 저장/앱 종료 후 복원이 불가능했다.
- ContentDetailActivity는 PUT을 호출했으나 응답 전에 아이콘을 변경하고 실패 시 단순 반전만 했다. 연속 클릭 시 요청/실패 순서에 따라 UI가 어긋날 수 있고 오류 안내가 없었다. GET 실패도 안내하지 않았다.
- 기존 Backend PUT/GET은 DB content_id를 전제로 한다. /contents 검색은 TMDB 결과를 DB에 저장한 후 DB ID와 tmdbId를 반환하므로 모든 검색 결과가 잘못된 ID라는 주장은 하지 않는다. 다만 DB에 없는 TMDB ID를 기존 PUT에 직접 전달하면 등록 과정 없이 FK 오류 또는 숫자가 일치하는 다른 콘텐츠를 가리킬 위험이 있다. 영화와 드라마를 포함한 명시적 TMDB identity API를 추가했다.
- 실제 MySQL에서 SHOW CREATE TABLE user_content_status와 SELECT 집계만 수행했다. is_favorite tinyint(1) NOT NULL DEFAULT 0, 활성 회원/콘텐츠 generated UNIQUE, user/content FK가 존재한다. 현재 상태 행 1건, 활성 찜 1건. DB 저장 기능 자체가 항상 실패한다는 증거는 없다. 회원별 개인 값이나 secret은 출력하지 않았다.
- auth 신규 테이블은 아직 없으므로 현재 로컬 DB에서 정상 로그인부터 시작하는 실제 E2E는 별도 auth migration 적용 후 필요하다. 이번 작업은 DB/API 쓰기 및 migration을 실행하지 않았다. 공개 검색/상세 GET도 현재 구현상 콘텐츠 DB write를 할 수 있어 실제 서버에 호출하지 않았다.

## 변경된 흐름

| 요청 | 용도 |
|---|---|
| GET /api/contents/:contentId/user-state | 기존 DB ID의 개인 상태 조회 |
| PUT /api/contents/:contentId/user-state | 기존 DB ID의 찜 등록/해제; body isFavorite:Boolean |
| GET /api/contents/tmdb/:contentType/:tmdbId/user-state | MOVIE/DRAMA + TMDB ID로 찜 조회; 조회 자체는 DB 등록하지 않음 |
| PUT /api/contents/tmdb/:contentType/:tmdbId/user-state | 없는 콘텐츠를 서버가 TMDB로 확인·등록한 뒤 찜 저장 |
| GET /api/favorites | 인증 사용자별 활성 찜 목록; 별도 목록 화면은 이번 변경에서 추가하지 않음 |

모두 Bearer 인증과 authorizeUser를 거친다. 저장 기준은 req.user.id이며 클라이언트 userId가 identity가 되지 않는다. 기존 일반 콘텐츠 생성 admin 차단도 유지한다. TMDB 경로는 임의 제목/타입을 클라이언트에서 신뢰해 등록하는 admin 우회가 아니라 서버의 확인된 TMDB 콘텐츠만 처리한다.

TMDB 경로는 먼저 type/tmdb_id로 조회한다. 신규 찜에서만 필요한 upstream 상세를 가져와 ID·타입·제목을 확인하고 transaction 안에서 content INSERT와 user_content_status UPSERT를 수행한다. content의 (tmdb_id,content_type) UNIQUE로 중복 등록을 방지하며 기존 row 내용을 덮어쓰거나 soft-delete 콘텐츠를 부활시키지 않는다. 신규 상태는 WANT_TO_WATCH로 시작하고, 기존 상태에서는 is_favorite만 갱신하여 watch_status와 기록 시각을 유지한다. DB 실패 시 새 콘텐츠 등록도 rollback한다. 미등록 콘텐츠의 해제 요청은 false 성공으로 반환하며 콘텐츠를 생성하지 않는다.

Android 영화·드라마는 FavoriteButton/FavoriteModel을 공유한다. 요청 중 연속 클릭을 막고 서버가 확인한 isFavorite만 표시한다. 실패 시 직전 확인 상태를 유지하고 Toast로 오류를 안내한다. 실패한 초기 조회는 저장을 막고 다음 클릭에서 재조회한다. 로그인하지 않았거나 demo 계정 흐름이면 찜을 저장하지 않고 로그인 안내를 표시한다. 화면 onResume마다 서버를 다시 조회하여 앱 재실행 시 메모리 Boolean에 의존하지 않는다. 늦게 돌아온 과거 조회 응답은 최신 요청 상태를 덮어쓰지 않는다. 검색 화면은 tmdbId를 전달하고 값이 있는 경우 typed endpoint를 사용한다. 기존 Home DB ID 링크도 계속 지원한다. 사용자 세션 변경 시 기존 LitcutApi generation 검사로 이전 요청 callback은 차단한다.

## 수정 파일

Backend: controllers/favoriteController.js, routes/contentRoutes.js, swagger/favoriteSwagger.js, swagger/index.js, swagger/authorizationSwagger.js, test/favorites.test.js, test/authorization.test.js, scripts/preflight/inspect-transfer-dependencies.js, 이 문서.

Android: network/FavoriteButton.kt, network/FavoriteModel.kt, network/ApiAccessPolicy.kt, home/detail/ContentDetailActivity.kt, home/detail/DramaDetailActivity.kt, search/SearchActivity.kt, test/network/FavoriteModelTest.kt. auth 가입/로그인/토큰 저장 코드는 변경하지 않았다.

## 검증 범위

Backend HTTP/SQL-contract 모의 테스트: 영화/드라마 신규 등록·찜·해제·재조회·다른 회원 조회/목록 분리, DB ID 경로, 타입/ID 충돌 방지, 비로그인/위조 토큰/다른 userId 차단, upstream/DB 실패와 rollback, soft-delete 보존. 기존 로그인/가입/refresh/logout 테스트도 유지한다.

Android JVM 테스트: 서버 확인 전 UI 상태 유지, 연속 토글 방지, 실패 보존/재시도 조건, 영화·드라마 상태의 새 모델 생성 후 재조회, 신규 endpoint 인증 분류. 새 모델 테스트는 실제 Android 프로세스 종료/기기 네트워크 E2E를 대체하지 않는다. 최종 결과: Backend 107/107, Android 10/10 통과; Debug/Release 빌드 성공. 기존 Android deprecated API 경고는 남아 있다.

## 사용자가 직접 확인할 순서 (향후 로컬 write 테스트)

1. 별도 승인된 auth migration/환경 준비 후 로컬 Backend를 development Mock SMS로 실행한다. Android Debug는 emulator http://10.0.2.2:3000/api 또는 실기기 PC LAN URL을 사용한다. 일반 로그인으로 회원 A를 사용하고 demo 액션은 사용하지 않는다.
2. 기존 영화 상세에서 찜 → 서버 200 이후 아이콘 변경 → 상세 나갔다 돌아오기 → 앱 강제 종료/재시작·세션 복원 → 찜 유지 확인. 해제하고 같은 재조회/재시작을 반복한다.
3. 드라마에서도 같은 과정을 수행한다. 찜 전 시청 상태가 있다면 변경되지 않았는지 확인한다.
4. 검색 결과에서 tmdbId를 전달한 영화/드라마를 찜한다. 현재 검색 API는 검색 시 이미 등록할 수 있으므로 검색 결과만으로 미등록 등록 경로를 검증했다고 판단하지 않는다. 진짜 미등록 케이스는 로컬에 없는 검증된 TMDB ID로 typed PUT을 별도 호출하고 content row 생성 및 찜 row 연결을 확인한다. title/개인정보는 테스트 값만 사용한다.
5. 회원 B로 로그인하여 A의 찜 상태/목록이 보이지 않는지 확인한다. GET /api/favorites 결과가 사용자별로 분리되어야 한다. logout 후 찜 클릭은 로그인 안내, 비로그인 직접 PUT은 401이어야 한다.
6. 네트워크 끊김/Backend 중지/TMDB 오류에서 저장 성공처럼 바뀌지 않고 오류 안내가 나오는지 확인한다. 응답이 유실된 경우 서버 commit 여부가 불명확할 수 있으므로 연결 복구 후 재조회로 확인한다.
7. MySQL에서는 SELECT/SHOW만으로 user_content_status.is_favorite, 해당 user_id/content_id, content.tmdb_id/content_type, 시청 상태를 확인한다. content/user/기록을 DELETE/TRUNCATE하거나 인증을 우회하는 고정 userId를 사용하지 않는다.

미검증: 실제 MySQL INSERT/rollback/동시 transaction, 실제 TMDB 신규 등록, 실제 기기 클릭·앱 프로세스 재시작·세션 복원 및 UI 네트워크 E2E. DB write 금지 조건을 지켰으므로 이 항목들을 실측 완료로 보고하지 않는다.
