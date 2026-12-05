# LITCUT Backend

> 감상 기록이 다음 추천으로 이어지는 영화·드라마 기록 서비스, **릿컷**(LITCUT)의 백엔드 API 서버입니다.

기존 OTT는 감상을 남길 곳이 없고, 추천은 시청 이력과 별점에만 기대고 있습니다.
릿컷은 회차별 감정, 명장면, 총평 같은 **감상 기록을 추천의 재료**로 삼습니다.
이 저장소는 그 기록을 저장하고, 홈 화면 추천과 콘텐츠 상세 정보를 제공하는 REST API를 담고 있습니다.

- **프로젝트:** 2026 캡스톤디자인 · 한이음 · 5인 팀 (2026.03 ~ )
- **담당:** 서비스 기획, 백엔드 (REST API 개발 · DB 설계 · AWS 배포)

<br>

## 기술 스택

| 구분 | 사용 기술 |
| --- | --- |
| Runtime | Node.js (CommonJS) |
| Framework | Express 5 |
| Database | MySQL (`mysql2`) |
| API 문서 | Swagger (`swagger-jsdoc`, `swagger-ui-express`), OpenAPI JSON |
| 테스트 | Node.js 내장 테스트 러너 (`node --test`) |
| 외부 API | TMDB (콘텐츠 정보), YouTube (관련 영상) |
| 배포 | AWS EC2 · RDS(MySQL) · S3 |

<br>

## 폴더 구조

요청이 `routes → controllers → services / repositories` 순서로 흐르도록 역할을 나눴습니다.

```
LITCUT_Backend
├── app.js                 # Express 앱 진입점
├── config/                # DB 연결, 환경변수, CORS 등 보안 설정
├── routes/                # URL과 컨트롤러 연결
├── controllers/           # 요청 검증, 응답 형식 처리
├── services/              # 비즈니스 로직, 외부 API(TMDB·YouTube) 연동, 메모리 캐시
├── repositories/          # DB 조회 쿼리
├── utils/                 # 공통 에러 응답, 로거
├── swagger/               # Swagger 문서 설정
├── scripts/               # DB 스키마(schema.sql), 마이그레이션 SQL, OpenAPI 생성
├── test/                  # 라우트·컨트롤러·TMDB 클라이언트 테스트
└── *_API_SPEC.md          # 화면별 API 명세
```

<br>

## 주요 API

모든 API는 `/api`로 시작합니다. 요청과 응답 예시는 Swagger(`/api-docs`)와 각 명세 문서에서 볼 수 있습니다.

| 기능 | Method | Endpoint | 명세 |
| --- | --- | --- | --- |
| 홈 화면 (최근 기록 · 추천 · 신규 콘텐츠) | GET | `/home` | [HOME_API_SPEC](HOME_API_SPEC.md) |
| 콘텐츠 목록 · 검색 필터 | GET | `/contents` | [SEARCH_FILTER_API_SPEC](SEARCH_FILTER_API_SPEC.md) |
| 검색어 자동완성 | GET | `/contents/autocomplete` | [CONTENT_API_SPEC](CONTENT_API_SPEC.md) |
| 콘텐츠 상세 | GET | `/contents/:contentType/:contentId/detail` | [CONTENT_DETAIL_API_SPEC](CONTENT_DETAIL_API_SPEC.md) |
| 시청 상태 변경 | PUT | `/contents/:contentId/watch-status` | [WATCH_STATUS_API_SPEC](WATCH_STATUS_API_SPEC.md) |
| 감정 목록 | GET | `/emotions` | [RECORD_API_SPEC](RECORD_API_SPEC.md) |
| 기록한 콘텐츠 목록 (아카이빙) | GET | `/records/contents` | [RECORD_API_SPEC](RECORD_API_SPEC.md) |
| 콘텐츠별 기록 모아보기 | GET | `/contents/:contentId/records` | [CONTENT_RECORDS_BY_CONTENT_API_SPEC](CONTENT_RECORDS_BY_CONTENT_API_SPEC.md) |
| 회차 기록 | POST · GET · PATCH · DELETE | `/contents/:contentId/episode-records`, `/episode-records/:id` | [RECORD_API_SPEC](RECORD_API_SPEC.md) |
| 명장면 기록 | POST · GET · PATCH · DELETE | `/contents/:contentId/scene-records`, `/scene-records/:id` | [RECORD_API_SPEC](RECORD_API_SPEC.md) |
| 총평 | POST · GET · PATCH · DELETE | `/contents/:contentId/overall-reviews`, `/overall-reviews/:id` | [RECORD_API_SPEC](RECORD_API_SPEC.md) |
| 관련 영상 | GET | `/videos` | |

에러 응답은 모든 API에서 `{ success, code, message }` 형식으로 통일했습니다. → [ERROR_RESPONSE_SPEC](ERROR_RESPONSE_SPEC.md)

<br>

## 설계하며 고민한 점

**1. 기록이 추천으로 돌아오는 홈 화면**
홈 API 하나로 최근 기록, 영화·드라마 추천, 신규 콘텐츠를 함께 내려줍니다.
최근 기록은 회차 기록 · 명장면 · 총평 중 가장 최근 것을 골라 보여 줍니다.
추천 데이터가 아직 없는 사용자에게는 인기 콘텐츠를 대신 보여 줘 홈 화면이 비지 않게 했습니다.

**2. 영화와 드라마를 함께 다루는 기록 구조**
드라마는 회차마다 감정이 달라진다는 점을 반영해, 회차 기록 · 명장면 기록 · 총평을 따로 저장합니다.
기록마다 감정 칩을 남길 수 있습니다.

**3. 믿을 수 있는 콘텐츠 데이터**
TMDB는 영화와 TV의 장르 체계가 달라, 기본 장르 9개로 묶는 매핑 테이블을 설계했습니다.
제목 언어가 달라 연결되지 않는 드라마는 대체 제목으로 다시 조회하고 국가와 제작연도를 대조해 오매칭을 걸러냈습니다.
그 결과 영화·드라마 593건(드라마 330건 포함)의 검증된 데이터를 확보했습니다.

**4. 보안 정보 분리**
DB 접속 정보와 외부 API 키는 코드에 넣지 않고 환경변수(`.env`)로 관리합니다. `.env`는 저장소에 올리지 않습니다.

<br>

## 실행 방법

```bash
# 1. 패키지 설치
npm install

# 2. 환경변수 설정 (.env.example을 복사해 값 채우기)
cp .env.example .env

# 3. DB 스키마 생성
mysql -u <user> -p < scripts/schema.sql

# 4. 서버 실행
npm start

# 5. 테스트
npm test

# 6. OpenAPI 문서 다시 만들기
npm run docs:openapi
```

서버를 실행한 뒤 `http://localhost:3000/api-docs`에서 Swagger 문서를 볼 수 있습니다.

### 환경변수

| 이름 | 설명 |
| --- | --- |
| `DB_HOST`, `DB_USER`, `DB_NAME` 등 | MySQL 접속 정보 |
| `TMDB_API_KEY` | TMDB API 키 |
| `YOUTUBE_API_KEY` | YouTube Data API 키 |
| `CORS_ORIGINS`, `CORS_CREDENTIALS` | 허용할 프론트엔드 주소 |
| `LOG_DIR`, `LOG_FILE_ENABLED`, `LOG_CONSOLE_ENABLED` | 로그 설정 |

<br>

## 배포 구조

```
[모바일 앱] ──HTTP──▶ [AWS EC2 · Node.js 서버] ──▶ [AWS RDS · MySQL]
                              │
                              ├──▶ [AWS S3 · 이미지 파일]
                              └──▶ [TMDB · YouTube API]
```
