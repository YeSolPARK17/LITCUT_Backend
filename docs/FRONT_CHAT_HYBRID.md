# 앱 담당자에게: 기존 Chat API와 hybrid 차이

`POST /api/chat` (`/chat` 별칭), 로그인 Bearer 토큰, `{message,limit?}` 요청은 같다. message는 1~2000자, limit는 1~10(기본 5). 서버가 JWT로 사용자를 확인한다. 프론트에서 키나 계산 점수를 보내지 않는다.

## 기존 필드 유지

`success`, `reply`, `intent:{contentType,genres,keywords}`, `recommendations`를 그대로 사용한다. 유형은 ANY/MOVIE/DRAMA, genres와 keywords는 최대 5개×80자. keywords는 명시한 제목 검색어다.

작품의 `contentId`는 DB 내부 ID 문자열, `title`은 DB 제목(최대 300자), `genres`는 팀 공통 순서의 DB 장르, `posterUrl`은 nullable, 상세 이동은 `detailPath`다. `reason`은 작품별 LLM 한국어 설명(최대 500자). `source=TFIDF_PROFILE`은 기존 개인화 결과가 출처임을 뜻한다.

서버가 `CHAT_RECOMMENDATION_MODE=hybrid`일 때만 다음 필드가 추가된다. 기존 필드를 다른 의미로 교체하지 않는다. 기존 앱은 추가 필드를 무시할 수 있다.

| 추가 필드 | 의미 / 표시 |
|---|---|
| `type=RECOMMENDATION` | reply와 추천 카드 표시 |
| `type=CLARIFICATION` | reply 질문/안내만 표시, 빈 카드 목록 |
| `type=NO_RESULTS` | reply 결과 없음 안내, 빈 카드 목록 |
| `code` | 안내 원인. 사용자에게 원문 코드를 출력할 필요 없음 |
| `scoring.mode=HYBRID` | 하이브리드 모드 구분 |
| `scoring.candidateLimit` | 비교 후보 최대 수(기본 40) |
| 작품 `tmdbId` | 외부 ID. 상세 이동에 사용하지 않음 |
| 작품 `scoreBreakdown` | 계산 점수/가중치/기여분/총점 |
| 작품 `algorithmReason` | 기존 모델의 원래 근거. reason과 구분 |
| 작품 `evidence` | 개발/검증용 계산 근거. 앱에 그대로 노출할 필요 없음 |
| intent의 추가 필드 | 조건/분위기. 기존 3개 필드도 유지 |

예시 점수: scores가 preference=80, situation=60, conditions=100이면 contributions는 40/18/20, finalScore=78이다. 표시하려면 “취향 80점 × 50% + 상황 60점 × 30% + 조건 100점 × 20% = 78점”처럼 보여준다. **만족 확률 78%로 표시하면 안 된다.**

## 안내와 오류

- CLARIFICATION의 PREFERENCE_PROFILE_REQUIRED: 기록 추가 안내.
- PREFERENCE_BATCH_PENDING: 기록은 있으나 해당 사용자의 배치 점수가 준비되지 않음. 기록 추가를 강요하지 않고 잠시 후 재시도 안내.
- UNRESOLVED_CONDITIONS: OTT/배우 등 지원되지 않는 필수 조건 조정 질문.
- NO_RESULTS: 후보의 확인 가능한 정보에서 조건을 만족하지 못함. 장르/시간 완화를 안내할 수 있음.
- 409 CHAT_IN_PROGRESS: 직전 응답을 기다림.
- 429 CHAT_RATE_LIMITED: 사용자 요청 한도. 잠시 후 재시도.
- 503 OPENAI_RATE_LIMITED / CHAT_BUSY: 잠시 후 재시도.
- 503 CHAT_BATCH_NOT_READY / CHAT_CATALOG_INVALID / CHAT_SCORES_INVALID / HYBRID_RECOMMENDATIONS_UNAVAILABLE: 서버 데이터 준비/장애. “시청 기록을 추가하세요”로 바꾸지 않음.
- 502 OPENAI_INVALID_RESPONSE / OPENAI_UNAVAILABLE: AI 응답 실패. 성공 카드나 가짜 답변을 만들지 않음.
- 기존 400/401/403/413 오류와 `{success:false,code,message}` 형식 유지. 전체 오류 목록은 Swagger 참고.

hybrid는 매 요청 독립이며 conversationId/대화 이력 저장은 없다. legacy의 `history`(대화 이어가기, docs/FRONT_CHAT_HISTORY.md)는 hybrid에서 검사만 하고 쓰지 않는다. 이전 메시지를 자동으로 기억한다고 표시하면 안 된다. 새 화면/앱 코드는 이 PR에 포함하지 않는다. hybrid 활성화 전 운영 데이터 준비와 채팅 요청 중 재정렬 정책 리뷰가 필요하다.

## 2026-11-10 추천 품질 수정

legacy 모드에서도 영문 장르 요청은 응답에서 한국어로 표시하고, DB content_genre에 연결된 장르 후보를 개인화 결과 다음, 일반 인기 후보 전에 조회한다. 조건에 맞는 후보가 부족하면 요청 개수보다 적게 반환한다. 삭제되지 않은 시청 상태/좋아요, 총평, 명장면 기록의 작품 ID를 제외한다. `overview`는 DB 줄거리(없으면 빈 문자열), `ottProviders`는 DB content_ott 연결 결과이며 `name`, nullable `logoUrl`/`watchUrl`을 포함한다. 플랫폼의 현재 시청 가능 여부는 별도 확인이 필요하다.

온보딩에서 애니메이션을 선택하지 않았으면 애니메이션 후보를 제외한다. ANY 유형에서 양쪽 유형 후보가 있으면 영화/드라마를 번갈아 배치한다. 하이브리드는 준비된 TMDB 제작국가 정보가 확인되는 한국 작품을 먼저 배치한다. legacy도 앱과 동일한 TMDB 상세 정보에서 원어/제작국가를 준비한 파일(`CHAT_TMDB_ORIGINS_PATH`)을 읽어 한국 작품을 우선한다. 온보딩 관심작에 확인된 외국 작품이 있으면 기존 순위를 유지한다. 국가 우선순위 안에서 유형을 섞고, 정보가 없는 작품은 한국 작품으로 추정하지 않는다. 파일 준비 및 서버 재시작이 필요하다.

서버는 사용자별 한국 시간 하루 기본 50회(`CHAT_DAILY_LIMIT`)를 초과하면 429 `CHAT_DAILY_LIMITED`를 반환한다. 이 한도는 프로세스 메모리에 있으므로 서버 재시작/다중 인스턴스에 걸쳐 공유되지 않는다. 운영에서 엄격한 결제 보호가 필요하면 공유 저장소 기반 제한을 추가해야 한다.
