# TF-IDF 추천 운영 적용 (SIMILARITY_PROVIDER=tfidf)

추천 탭의 기록 기반 섹션(RECORD_PEOPLE·STORY·GENRE)을 TF-IDF 모델로 채운다. Node만 쓴다(Python 불필요).

## 구성

| 파일 | 역할 |
|---|---|
| `scripts/build-tfidf-model.js` | 모델 생성 배치. `.env`의 `DB_*`(백엔드와 같은 로더·`config/db.js`)로 활성 작품을 읽고(읽기 전용 세션, SELECT 1개), TMDB에서 줄거리(ko-KR)·장르·키워드·출연(상위 15명)을 받아 모델을 만든다 |
| `recommendation/tfidf/model.js` | TF-IDF·코사인 유사도·이웃 계산(순수 함수). `feat/tfidf-pipeline`의 `tmdb_group_neighbors.py`(scikit-learn)와 같은 결과 |
| `recommendation/integration/groupModelCache.js` | 모델 파일 로딩·체크섬 검증 |
| `recommendation/integration/groupRecommendationStore.js` | 모델 + 앱 DB 풀(`config/db.js`)로 사용자 기록 조회(SELECT만) |
| `services/tasteScores.js` | `getSimilarByGroup` 구현(점수·추천 근거는 `feat/tfidf-pipeline`과 동일) |

모델 폴더: `recommendation/output/tfidf`(git 제외) 또는 `TFIDF_MODEL_DIR`.

```
recommendation/output/tfidf/
  CURRENT.json                      현재 버전 + neighbors.json의 sha256
  features.json                     마지막 TMDB 수집 결과(--from-features로 재생성 가능)
  versions/<version>/neighbors.json 모델(최근 3개 버전만 유지)
```

## 동작

- 서버는 시작할 때 모델을 한 번 읽는다. 모델을 새로 만들면 재시작해야 반영된다.
- 모델 파일이 없음 → `MODEL_NOT_FOUND`, 깨짐(체크섬·JSON·포인터) → 초기화 실패, DB 확인 실패 → `TFIDF_DB_UNAVAILABLE`. 어느 경우든 서버는 정상 기동하고, 해당 섹션은 빈 결과(EMPTY), `/health`의 `similarityProvider`는 `unavailable`. 원인은 시작 로그 `Similarity provider: tfidf ...` 한 줄에 나온다.
- 모델의 작품 ID는 그 DB의 `content_id`다. 런타임은 DB에서 `content_type`·`tmdb_id`가 모델과 같은 작품만 쓰므로, 다른 DB로 만든 모델이 잘못 매칭되지 않는다.
- 근거 규칙(`services/seedEligibility.js`)이 제외한 작품은 `excludeAnchorContentIds`로 전달되어 기준작이 되지 않는다. `REVIEW_SENTIMENT_USE_IN_RECO=true`이면 아이콘 없는 기록의 감상평 텍스트 판정(NEG 등)도, `REVIEW_SENTIMENT_OVERRIDE_ICON=true`이면 긍정 아이콘과 반대로 확실히 부정인 텍스트도 이 제외에 들어간다([REVIEW_TEXT_SENTIMENT.md](REVIEW_TEXT_SENTIMENT.md)).

## 서버 실행 순서

1. 코드 반영 후 `npm ci` (새 npm 패키지 없음).
2. `node scripts/build-tfidf-model.js --check` — DB·TMDB 연결만 확인, 파일 안 씀.
3. `node scripts/build-tfidf-model.js --confirm-tmdb` — 모델 생성(작품 약 2천 개 기준 수 분).
4. `.env`에 `SIMILARITY_PROVIDER=tfidf` 추가 → pm2 재시작.
5. 시작 로그에 `Similarity provider: tfidf ready`, `/health`에 `"similarityProvider":"available"` 확인.
6. 끄기: `.env`에서 `SIMILARITY_PROVIDER=stub`(또는 줄 삭제) → 재시작. 모델 파일은 남아도 무방.

작품이 많이 바뀌었을 때는 3번을 다시 실행하고 재시작한다.
