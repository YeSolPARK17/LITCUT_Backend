# 백엔드 연결용 추천·LLM 모듈

> 백엔드 저장소로 옮긴 문서입니다(원본: Android 저장소 `login-app-team/login-app` 커밋 `cc83b42`, `binge-backend/`). 본문의 `binge-backend/` 경로와 `cd binge-backend`는 이 저장소의 루트를 뜻합니다. 이 모듈은 아직 어떤 API에도 연결되지 않았습니다.

채팅 HTTP API는 백엔드 담당자가 구현한다. 이번 변경은 로그인, DB 테이블, API 라우트, Android UI를 수정하지 않는다.

먼저 [파일 분류와 팀 인수인계](docs/HYBRID_MODULE_GUIDE.md)를 읽으면 담당별 연결 순서와 테스트 범위를 확인할 수 있다.

## 호출 방법

백엔드에서 인증된 사용자 ID로 기록과 DB 작품 목록을 조회한 뒤 호출한다. 반환된 `type`, `reply`, `recommendations`를 채팅 API 응답에 담고, `intent`를 해당 대화 상태로 저장한다. `conversationId` 소유권 검사와 대화 저장도 백엔드 담당이다.

```js
const { createHybridRecommender } = require('./services/hybridRecommendationService');
const generateRecommendation = createHybridRecommender(); // 서버 시작 때 한 번: 작품 임베딩 캐시 재사용

const result = await generateRecommendation({
  userId: authenticatedUserIdString,
  message: userMessage,
  interactions: userWatchRecords,
  catalog: databaseContents,
  previousIntent: savedConversationIntent || null,
  conversationHistory: savedMessages, // [{ role: 'user' | 'assistant', content: '...' }]
  limit: 5,
});
```

`userId`, `contentId`, `tmdbId`는 BIGINT 손실을 막도록 문자열로 전달한다. 이 모듈은 인증을 수행하지 않는다. 요청 본문 userId를 믿지 말고, DB 조회에서 인증된 사용자와 삭제 여부를 필터링한다.

시청 기록 형식:

```js
{ user_id: '123', tmdb_id: '66082', content_type: 'DRAMA', interaction_status: 'WATCHED' }
```

상태는 `WATCHED`, `WATCHING`, `WANT_TO_WATCH`, `DROPPED`, `NOT_INTERESTED`. 동일 사용자·작품의 현재 상태만 전달한다. 외부 CSV의 사용자 ID를 앱 기록으로 사용하지 않는다.

작품 형식(아래 메타데이터는 형식 설명용이며 실제 작품 정보로 복사하면 안 됨):

```js
{
  contentId: '456', // content 테이블 PK
  tmdbId: '66082', // TMDB ID. 위 PK와 별개
  contentType: 'DRAMA', title: 'DB 작품명', overview: '확인한 줄거리', posterUrl: null,
  tmdbMetadata: {
    source: 'TMDB', tmdbId: '66082', contentType: 'DRAMA',
    genreIds: [35, 18], countryCodes: ['KR'], runtimeMinutes: 60,
  },
}
```

`tmdbMetadata`는 서버에서 검증한 TMDB 결과로 구성한다. 없으면 작품 유형 조건만 평가할 수 있다. 기존 클라이언트 연결 방법:

```js
const { getContentDetailsFromTmdb } = require('./services/tmdbClient');
const { withTmdbDetails } = require('./services/recommendationMetadata');
const details = await getContentDetailsFromTmdb({
  contentId: dbContent.tmdbId, // 기존 함수에서는 인자명이 TMDB ID를 뜻함
  contentType: dbContent.contentType,
});
const enrichedContent = withTmdbDetails(dbContent, details);
```

매 채팅마다 전체 작품을 TMDB에서 조회하지 말고 서버 준비 작업/캐시에 적재한다. 기존 TMDB 캐시는 12시간이다. 영화 길이와 드라마 회당 길이를 구분하며 회당 길이 목록에서는 최댓값을 사용한다. 메타데이터를 사용자 요청 본문에서 받지 않는다.

## 계산 규칙 v1

1. 기존 Python `fit_weighted_tfidf → personalization_matrix → build_profiles_for_type → recommend_profile`을 재사용한다. 기존 모델 파일은 변경하지 않았다.
2. 기존 `personalized_score`(0~1)를 100배 하여 취향 점수로 사용한다. 기존 이유, 원본 유사도, 프로필 품질, 매핑 신뢰도를 보존한다.
3. 사용자 상황 요약과 작품명·유형·줄거리의 임베딩을 같은 모델로 생성한다. `max(0, cosine) × 100`이 상황 점수다. 기본 모델은 `text-embedding-3-small`이다.
4. 작품 유형, 필수/선호/제외 장르, 제작 국가(여러 국가는 OR), 최대 길이를 검사한다. 필수 조건 위반 또는 필요한 정보가 없는 후보는 제외한다. 선호 장르 불일치는 제외하지 않고 점수에 반영한다.
5. 조건 점수는 `충족한 조건 수 / 활성 조건 수 × 100`. 유형·국가·길이는 각각 한 조건, 장르는 ID별 한 조건이다. 중복 장르 ID는 한 번만 계산한다. 유형만 지정하면 모두 100이므로 이 성분은 순위 차이를 만들지 않는다.
6. 최종 점수 = `취향 × 0.5 + 상황 × 0.3 + 조건 × 0.2`. 반영 점수는 소수 넷째 자리로 반올림하고 그 합을 최종 점수로 반환한다. 합산 후 순위를 정해 상위 `limit`개를 LLM에 전달한다.
7. LLM은 전달된 작품·이유·점수로 한국어 답변을 생성한다. 순위 및 숫자는 코드에서 계산한다.

예: 취향 80, 상황 60, 조건 100 → `40 + 18 + 20 = 78점`.

**50/30/20은 반영 비중이며 만족 확률이 아니다.** 원점수 분포는 보정하지 않았다. 초기 제품 규칙으로, 이용자 평가 데이터로 비중과 품질을 검증해야 한다. 상황 유사도는 줄거리와 문장의 의미 유사도이지 감정 적합성 보장이 아니다.

기록이 없으면 점수를 만들지 않고 `CLARIFICATION / PREFERENCE_PROFILE_REQUIRED`를 반환한다. 조건이 전혀 없으면 영화/드라마 등을 묻는다. 가중치를 몰래 재분배하지 않는다. OTT, 배우, 연령 등 평가할 수 없는 필수 조건은 확인 질문으로 돌려준다.

이미 기록한 작품은 모든 상태에서 제외한다. 영화와 드라마의 TMDB 숫자가 같아도 별개로 처리하도록 새 연결 코드에서 기록을 유형별로 분리했다. 모델에 있어도 DB 목록에 없으면 노출하지 않는다. DB에 있어도 특징 파일에 없는 작품은 개인화 후보가 아니다.

## 반환값과 오류

- `type`: `RECOMMENDATION`, `CLARIFICATION`, `NO_RESULTS`
- `reply`: 추천일 때 OpenAI 생성 문장. 입력 부족/결과 없음 안내는 고정 문장일 수 있음
- `recommendations[]`: `contentId`, `tmdbId`, `contentType`, `title`, `overview`, `posterUrl`, 기존 모델 `reason`, `scoreBreakdown`, `evidence`
- `scoreBreakdown`: `version`, `weights`, `scores`, `contributions`, `finalScore`
- `evidence`: 기존 점수·프로필 품질·매핑 신뢰도, 임베딩 모델·코사인 값, 조건별 `known/matched/hard`
- `intent`: 다음 대화의 `previousIntent`. 서버가 대화 소유권 확인 후 저장
- `code`: 확인 질문/결과 없음의 사유

OpenAI/Python 실패는 예외로 전달한다. 백엔드는 안전한 오류 코드와 재시도 안내로 변환한다. 오류를 성공 답변으로 위장하지 않는다. 키, 사용자 메시지, 기록을 로그에 남기지 않는다. LLM에는 사용자 ID나 시청 기록 전체를 보내지 않고 메시지, 제한된 대화 맥락, 추출 조건, 추천 근거를 보낸다.

## 환경과 데이터 준비

서버 환경에 `OPENAI_API_KEY`, `OPENAI_TEXT_MODEL`을 설정한다. `OPENAI_EMBEDDING_MODEL` 기본값은 `text-embedding-3-small`. 실제 키가 든 `.env`는 공유하지 않는다.

```sh
cd binge-backend
python3 -m venv recommendation/.venv
recommendation/.venv/bin/python -m pip install -r recommendation/requirements.txt
python3 recommendation/preprocessing/test_preprocess.py
recommendation/.venv/bin/python recommendation/algorithm/build_content_features.py
```

전처리 전에 받은 원본 5개 CSV를 `recommendation/data/raw/`, 매핑 CSV 2개를 `recommendation/mapping/`에 둔다. 현재 로컬은 593개(영화 204, 드라마 389) 준비 완료. 원본과 생성 데이터는 Git 제외 대상이라 팀원 환경에서는 별도 준비가 필요하다. 다운로드 원본은 수정하지 않았다.

`RECOMMENDATION_PYTHON`, `RECOMMENDATION_FEATURE_PATH`로 경로를 지정할 수 있다. Python 브리지는 30초 제한으로 요청별 계산한다. 소규모 카탈로그용이며 트래픽이 증가하면 모델 상주 프로세스/작업 큐가 필요하다. 작품 임베딩은 인스턴스당 최대 2,000개 메모리 캐시하고 모델/텍스트 변경 시 다시 생성한다. 사용자 상황은 캐시에 저장하지 않는다.

## 직접 확인

브라우저 테스트 화면:

```sh
cd binge-backend
npm run demo:hybrid
```

`http://127.0.0.1:4177`을 연다. 본 작품을 최대 5개 선택하고 메시지를 입력하면 실제 추천·OpenAI 답변과 점수가 표시된다. 시청 기록 비우기로 신규 사용자 안내도 확인할 수 있다. 드라마만 지원하며, 유형 외 TMDB 조건은 메타데이터가 없어 결과 없음이 나올 수 있다. 상위 후보 20개로 비용을 제한하고 각 입력은 독립적으로 처리한다. 결과 JSON 다운로드도 지원한다. Ctrl+C로 종료한다.

이 서버는 loopback에서만 여는 개발용 테스트 도구이며 앱의 채팅 API가 아니다. 실제 DB를 조회/수정하지 않고 기록과 작품 PK는 테스트용이다. 메시지는 OpenAI에 전송되며 소액의 사용료가 발생한다. 배포용 서버에 이 도구를 노출하지 않는다.

```sh
cd binge-backend
npm test
recommendation/.venv/bin/python recommendation/algorithm/test_chat_bridge.py
node scripts/smoke-hybrid.js
```

마지막 명령은 소량의 유료 API 호출을 한다. 실제 모델로 전체 카탈로그 점수를 계산한 뒤 비용 제한용 상위 드라마 8개에 OpenAI를 연결한다. 가상 사용자가 `Our Beloved Summer`를 봤다고 가정하고, `contentId`도 테스트용이다. DB를 조회/수정하지 않는다. 작품·기존 점수·임베딩·LLM 문장은 실시간 계산 결과다. 기본 조건은 드라마 유형만 검사하며 TMDB 네트워크 검증은 아니다.

```sh
node scripts/smoke-hybrid.js "주말에 볼 드라마를 추천해줘. 장르는 상관없어."
```

테스트 카탈로그에는 TMDB 장르·국가·길이가 없으므로 해당 조건을 요구하면 결과 없음이 나올 수 있다. 운영 연결 시 `withTmdbDetails`로 실제 메타데이터를 전달한다.

## 검증 범위와 팀 작업

2026-10-17: Node 테스트 46개, 실제 593개 특징 파일을 사용하는 Python 연결 테스트 2개 통과. 실제 OpenAI 임베딩 및 답변 생성 성공. 테스트 기록을 사용했으며 실제 사용자 만족도나 개인화 정확도 검증은 아니다.

백엔드는 인증된 기록 조회, DB 작품 매핑, TMDB 데이터 준비, 채팅 API, 대화 저장/오류 매핑/배포 환경을 연결한다. UI 담당자는 API 호출과 답변·카드·점수·확인 질문·오류 표시를 연결한다. 현재 로컬에는 DB 접속 설정과 TMDB 키가 없어 해당 실연동은 검증하지 않았다. `TMDB_CANDIDATE` 매핑은 팀에서 검수하거나 백엔드 카탈로그에서 제외해야 한다.

임베딩 요청은 [OpenAI 공식 API 문서](https://developers.openai.com/api/reference/resources/embeddings/methods/create)를 기준으로 구현했다.

한국어 테스트 제목: 검증 CSV의 SAFE/한국어 원제와 TMDB ID를 연결한다. 줄거리와 검증된 한국어 제목이 모두 있는 드라마 327개를 노출하며 한국어·영문 별칭 및 공백을 무시한 검색을 지원한다. 한국어 제목 미확인 작품은 임의 번역하지 않고 테스트 목록에서 제외한다. 추천 결과와 LLM에도 같은 한국어 제목을 전달한다.
