# LITCUT 오프라인 개인화 콘텐츠 추천

챗봇 담당자가 기존 추천 코드를 이해하고 재사용하기 위한 문서다. 현재 구현은 **Python 배치 추천 및 CSV 출력**이며, 이 폴더에는 자연어 감정 분석이나 챗봇 HTTP API가 없다(사용자 감상평 텍스트의 긍부정 분석은 Node 서버에 있다: `docs/REVIEW_TEXT_SENTIMENT.md`, 2026-12-01). 이번 정리에서는 알고리즘과 폴더 경로를 유지했다. DB 읽기 브리지 2개만 커밋된 백엔드의 `loadEnv` 단독 export와 로컬의 `validateEnv` export를 모두 지원하도록 보완했다.

## 1. 추천 방식과 처리 과정

1. `preprocessing/test_preprocess.py`: 원본 CSV 인코딩 확인, 중복 제거, 결측값 처리, HTML/공백 정리, 제목 정규화, 날짜/연도 및 평점 정리. Python 표준 라이브러리만 사용한다. 파일명에 test가 있지만 unittest가 아닌 전처리 실행 스크립트다.
2. `mapping/`: 외부 콘텐츠를 LITCUT DB/TMDB ID와 매핑한다. 제목·연도·감독 및 TMDB 대체 제목을 이용하며 DB 브리지는 SELECT만 실행한다. TMDB 조회에는 키와 네트워크가 필요하다.
3. `algorithm/build_content_features.py`: 매핑 상태 `MATCHED_HIGH`/`TMDB_CANDIDATE`인 작품만 사용해 영화 리뷰, 드라마 줄거리, 감독·배우·배역·국가·방송사 등의 feature를 만든다. **영화 204 / 드라마 389 / 총 593개**를 코드에서 강제 검사한다. 카탈로그를 임의로 변경하면 실패한다. 영화 리뷰는 처음 등장하는 고유 리뷰 최대 5개, 각 600자, 합계 2,500자로 제한한다. 배우/배역은 최대 15개다.
4. `algorithm/content_recommender.py`: 영화와 드라마를 별도 TF-IDF 공간으로 변환해 코사인 유사도를 계산한다. 제목/ID는 feature에 포함하지 않는다. 단어 1~2그램, 2글자 이상 Unicode 토큰, `max_df=0.98`(필요시 1.0), `sublinear_tf=True`를 사용한다. 형태소 분석기·임베딩·협업 필터링 모델은 사용하지 않는다.
5. `algorithm/user_profile_builder.py`와 `user_personalized_recommender.py`: 같은 콘텐츠 벡터를 재사용해 감상 상태별 가중 평균 사용자 벡터를 L2 정규화하고 후보와 비교한다. 영화/드라마 프로필을 분리하고 사용자가 이미 기록한 작품을 추천 후보에서 제외한다.
6. 별도 Kaggle 리뷰 실험은 외부 평점을 오프라인 사용자 ID로 변환하고 hold-out 지표 및 평점 가중치 실험을 수행한다. LITCUT 실제 사용자와 연결하지 않는다.

콘텐츠 유사도 feature 가중치:

| 유형 | feature 가중치 |
| --- | --- |
| MOVIE | 장르 .30, 리뷰 .35, 감독 .15, 국가/등급/제작사 .15 |
| DRAMA | 줄거리 .40, 감독/작가/배우/배역 .32, 방송사 .10, 유형/국가/등급 .13 |

각 TF-IDF 블록에 `sqrt(weight)`를 곱해 합친다. feature 채움 비율 Q로 보정한 텍스트 유사도는 `cosine × sqrt(Q_source × Q_target)`이다. 최종 콘텐츠 점수는 `min(1, .95 × 보정 유사도 + 연도 보너스)`이며 연도 보너스는 최대 .05, 연도 차이 10년 이상이면 0이다. 같은 유형 내에서 자기 자신을 제외하고 점수 내림차순, 동점이면 문자열 TMDB ID 순으로 정렬한다.

개인화에서는 기존 feature 열에 추가 multiplier를 적용한다. 영화: 장르 1.40/리뷰 1.20/감독 1.00/metadata .40(일반적인 `드라마` 장르 토큰은 .15). 드라마: 줄거리 1.60/인물 1.20/방송사 .35/metadata .20, 일부 영어 불용어를 감쇠한다. 감상 상태 가중치는 `WATCHED=1`, `WATCHING=.75`, `WANT_TO_WATCH=.35`, `DROPPED=0`, `NOT_INTERESTED=0`이다. 음수 취향 벡터는 만들지 않는다. 프로필은 `Σ(벡터 × 상태 가중치 × feature 품질) / Σ(상태 가중치 × feature 품질)`를 정규화한다. 후보 점수는 `cosine(profile, candidate) × sqrt(Q_candidate)`이며 연도 보너스는 없다.

Kaggle 평점 실험의 기본 가중치는 9점 이상 1.0, 8점 이상 .8, 7점 이상 .5, 6점 이상 .25, 6점 미만 0이다. 가중치 튜닝은 별도 실험이며 운영 감상 상태 가중치를 자동 변경하지 않는다.

## 2. 기술과 폴더

검증 환경: Python 3.12.10, NumPy, pandas, SciPy, scikit-learn. DB 작업에는 Node.js와 저장소의 `mysql2`, MySQL이 필요하다. 정확한 Python 버전은 `requirements.txt` 참조. 설정은 Python 파일의 상수와 CLI 옵션에 있으며 별도 모델 설정 파일은 없다. 학습 모델 파일을 저장하거나 불러오는 기능도 없다.

```text
recommendation/
├── README.md
├── requirements.txt
├── .gitignore
├── preprocessing/test_preprocess.py
├── algorithm/                         # 기존 경로 유지
│   ├── build_content_features.py       # 추천 feature 전처리
│   ├── content_recommender.py          # 콘텐츠 유사도 모델 + 배치 CLI
│   ├── user_profile_builder.py         # 사용자 프로필 구성
│   ├── user_personalized_recommender.py # 개인화 모델 + 배치 CLI
│   ├── read_user_interactions_db.js    # DB SELECT → JSON 브리지
│   ├── build_kaggle_synthetic_users.py # 외부 평점 실험 입력 생성
│   ├── evaluate_kaggle_personalization.py
│   ├── tune_rating_weights.py
│   └── test_*.py                       # 기존 회귀 테스트 4개
├── mapping/                           # 매핑/검증 스크립트 3개와 DB 브리지
├── data/raw/                          # 원본 데이터, CSV 공유 제외
├── data/processed/                    # 전처리 데이터, CSV 공유 제외
├── output/                            # 생성 CSV, 공유 제외
└── reports/                           # 실행 검증 문서; 기존 리포트는 로컬 보존
```

`scripts/`, `models/`를 새로 만들거나 코드를 이동하지 않았다. 기존 상대 경로와 파일 간 import를 보존하기 위해 실행 스크립트와 모델 함수가 있는 `algorithm/`을 유지한다. `mapping/build_content_mapping.py`는 1차 매핑, `analyze_drama_unmatched.py`는 미매핑 분석, `build_drama_secondary_mapping.py`는 TMDB 대체 제목 기반 2차 후보 검증이다. 2차 후보를 최종 매핑에 안전 병합하거나 전체 수동 검증 CSV를 생성하는 실행 스크립트는 현재 폴더에서 확인되지 않는다.

## 3. 실행 환경 설치

아래 명령은 **LITCUT_Backend 저장소 루트**에서 실행한다. 승인 후 GitHub에 push된 브랜치를 내려받는 경우:

```bash
git clone --branch recommendation/chatbot-integration https://github.com/YeSolPARK17/LITCUT_Backend.git
cd LITCUT_Backend
python -m venv recommendation/.venv
```

Windows PowerShell:

```powershell
.\recommendation\.venv\Scripts\Activate.ps1
python -m pip install -r recommendation/requirements.txt
```

macOS/Linux:

```bash
source recommendation/.venv/bin/activate
python -m pip install -r recommendation/requirements.txt
```

Python 3.12를 권장한다. 여기서는 기존 설치 환경으로 실행 검증했으며 새 가상환경에서 패키지 다운로드/설치는 검증하지 않았다. DB 경로를 사용할 때는 추가로 `npm ci` 및 로컬 `.env` 또는 환경변수 `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`이 필요하다. `.env`를 Git에 올리지 않는다. 매핑 API 경로에는 `TMDB_API_KEY`와 네트워크가 필요하며 일부 매핑 스크립트는 `.env`와 Windows `curl.exe`에 의존한다. 외부 API 매핑은 이번 테스트에서 실행하지 않았다.

## 4. 데이터 준비와 재현 범위

**코드만 내려받으면 즉시 추천을 실행할 수 없다.** 기존 CSV의 원본 URL·버전·라이선스 증빙이 없어 재배포 가능 여부는 미확인이다. 원본과 파생 CSV, 기존 데이터 기반 리포트는 Git에서 제외하고 로컬에 보존한다. 백엔드 `package.json`의 ISC 표기는 외부 데이터 이용 허가를 입증하지 않는다.

1. 데이터 관리자에게 각 데이터셋의 제공자/URL/버전/이용 조건을 확인하고 허용된 방식으로 원본 5개를 `data/raw/`에 준비한다. 상세 파일명은 해당 폴더 README 참조.
2. 전처리를 실행해 `data/processed/`를 만든다.
3. 데이터 관리자에게 **이 코드와 일치하는 승인된 매핑 스냅샷** `mapping/content_mapping.csv`, `mapping/drama_alt_title_high_full_validation.csv`를 요청해 원래 경로에 준비한다. 함께 공유할 권한도 별도로 확인한다. 전자는 유형·TMDB ID·매핑 상태, 후자는 `kdrama_id`와 `top_cast`를 포함한다.
4. 적격 매핑이 영화 204개/드라마 389개인지 확인한다. 검증 스냅샷 없이 매핑 재실행만으로 동일 593개 구성이 재현된다고 보장할 수 없다. 2차 병합/전체 검증 파일 생성 스크립트가 없으므로 완전한 데이터 재구축은 현재 코드만으로 불가능하다.

주요 입력 스키마(추가 컬럼은 유지 가능):

| 입력 | 코드에서 사용하는 주요 컬럼 |
| --- | --- |
| 영화 processed | `normalized_title, OPN_DE, DRCTR_NM, GENRE_NM, NLTY_NM, GRAD_NM, MAKR_NM, review`, 선택 `genre_list` |
| 드라마 processed | `kdrama_id, normalized_title, synopsis, director, screenwriter, country, type, content_rt, org_net` |
| 배우 processed | `normalized_drama_title, actor_name, character_name` |
| content_mapping.csv | `content_type, tmdb_id, match_status, kaggle_id, kaggle_title, normalized_title, kaggle_year, kaggle_director` |
| 전체 검증 CSV | `kdrama_id, top_cast` |
| Kaggle 리뷰 processed | `user_id, title, normalized_title, overall_score` |
| 사용자 interaction DataFrame | `user_id, tmdb_id, content_title, content_type, interaction_status` |

`content_type`은 `MOVIE`/`DRAMA`, TMDB ID와 사용자 ID는 문자열로 취급한다. 원본 필수 컬럼 및 전처리 규칙의 최종 기준은 `preprocessing/test_preprocess.py`의 `FILE_CONFIGS`다. 원본 reviews의 user_id는 LITCUT 사용자 식별자가 아니다.

## 5. 기존 실행 명령

데이터/매핑을 준비한 후 실행한다. 스크립트는 해당 CSV 및 리포트를 덮어쓰므로 보존할 결과는 먼저 별도 복사한다.

```bash
python recommendation/preprocessing/test_preprocess.py
python recommendation/algorithm/build_content_features.py
python recommendation/algorithm/content_recommender.py --top-n 10
```

위 콘텐츠 추천은 준비된 CSV로 동작하며 DB나 TMDB 연결은 필요 없다. `content_recommender.py`는 feature를 다시 생성한다.

감상 상태 기반 개인화(DB 연결 필요):

```bash
python recommendation/algorithm/user_personalized_recommender.py --top-n 10
python recommendation/algorithm/user_personalized_recommender.py --use-synthetic --top-n 10
```

`--use-synthetic`도 `run()`에서 DB 스냅샷을 먼저 읽는다. DB 없는 독립 실행 옵션이 아니다. 실제 DB 모드는 interaction이 없으면 오류를 낸다. 양의 기록이 없는 사용자는 `COLD_START`, 해당 유형 기록이 없으면 `NO_MOVIE_PROFILE`/`NO_DRAMA_PROFILE`로 표시하고 추천을 생성하지 않는다. 양의 기록 1개는 SPARSE, 2~4개 LIMITED, 5개 이상 NORMAL이다. 카탈로그 밖 작품은 프로필 생성에 사용할 수 없다.

DB 없는 Kaggle 오프라인 개인화 평가(feature 생성 후):

```bash
python recommendation/algorithm/build_kaggle_synthetic_users.py
python recommendation/algorithm/evaluate_kaggle_personalization.py --top-n 10
python recommendation/algorithm/tune_rating_weights.py
python -m unittest discover -s recommendation/algorithm -p "test_*.py" -v
```

평가 스크립트는 Top 5/10 지표 때문에 `--top-n 10`만 허용한다. 회귀 테스트 일부는 생성된 Kaggle 추천/hold-out 결과를 읽으므로 위 순서가 필요하다. 테스트 성공은 실제 사용자 만족도 검증을 뜻하지 않는다.

## 6. 출력 데이터

출력 CSV는 `output/`에 UTF-8 BOM, 헤더 포함, 인덱스 없이 생성된다.

| 파일 | 의미/핵심 필드 |
| --- | --- |
| `content_features.csv` | 593개 feature; `content_type, tmdb_id, kaggle_title, mapping_status, mapping_confidence` 및 텍스트 feature |
| `content_similarity_recommendations.csv` | `source_tmdb_id, source_type, rank, recommended_tmdb_id, recommended_title, recommended_type, similarity_score, recommendation_reason` 및 양쪽 매핑 상태/신뢰도, 품질/유사도 진단 필드 |
| `content_similarity_recommendations_verified_high.csv` | VERIFIED_HIGH만 사용한 드라마 비교 실험; 영화 결과 없음 |
| `content_recommendation_sample.csv` | 샘플 작품별 Top 5 |
| `user_personalized_recommendations.csv` | `user_id, user_source, profile_type, profile_quality, interaction_count, rank, recommended_tmdb_id, recommended_title, recommended_type, personalized_score, raw_profile_similarity, recommendation_reason` 및 추천 매핑 상태/신뢰도 |
| `user_preference_profiles.csv` | 사용자/유형별 품질·기록 수·주요 feature·입력 작품 |
| `synthetic_user_interactions.csv` | 합성 사용자 감상 상태; 실제 사용자 데이터 아님 |
| `kaggle_synthetic_user_interactions.csv` | 외부 평점 파생 오프라인 입력, synthetic ID/평점/가중치/적격 여부 |
| `kaggle_user_personalized_recommendations.csv` | Kaggle 사용자 추천; 식별자 `synthetic_user_id` |
| `kaggle_personalization_holdout_results.csv`, `kaggle_personalization_metrics.csv` | hold-out 추천 및 precision/recall/NDCG 등 평가 |
| `rating_weight_*.csv` | 가중치 실험/그룹별 지표/선택된 실험 결과 |

점수는 유사도 기반 값이며 감정 적합도나 성공 확률이 아니다. `VERIFIED_HIGH`는 `MATCHED_HIGH` 상태에서 변환되며 후보 등급을 운영에서 같은 신뢰도로 취급하지 않는다. ID는 반드시 유형과 함께 사용한다. 현재 프로필 내부 제외 집합과 일부 검증은 TMDB ID만 사용하므로 영화/드라마 간 동일 숫자 ID가 있는 경우 과잉 제외 가능성이 있다.

## 7. 챗봇 활용 가능 여부

| 요청/기능 | 현재 상태 |
| --- | --- |
| “우울한데 위로받을 드라마”, “기분 좋아지는 영화”의 자연어/감정 입력 | **미구현**. 감정→콘텐츠 적합도/장르 매핑 및 감정 모델 없음 |
| “좋아했던 작품과 비슷한 드라마” | 콘텐츠 유사도와 감상 기록 기반 프로필 추천 지원. 자연어 작품명 해석은 **미구현** |
| 사용자 감상 기록 입력 | DB `user_content_status` 읽기 및 DataFrame 프로필 함수 지원. CLI CSV/JSON 입력 옵션은 **미구현** |
| JSON 추천 결과 자동 반환 | **미구현**. Python 함수는 DataFrame, CLI는 CSV/요약 로그 출력 |
| 챗봇 호출 함수 | Python 저수준 함수 존재. Node/Express 챗봇 엔드포인트 및 요청 검증/인증은 **미구현** |
| episode/scene/review 감정/본문 반영 | **미구현**. DB 브리지는 테이블 건수만 읽고 추천에는 감상 상태 사용 |
| 실시간 온라인 추천, DB 결과 저장, 모델 영속화, cold-start fallback | **미구현** |

기존 함수:

- `fit_weighted_tfidf(frame)` → `(sparse_matrix, vocab_sizes, feature_names)`
- `recommend_for_frame(frame, top_n, experiment_scope)` → `(추천 DataFrame, vocab_sizes)`; frame은 한 유형의 콘텐츠다. 한 작품 ID만 넣어 호출하는 함수가 아니다.
- `personalization_matrix(matrix, feature_names, content_type)` → 개인화용 희소행렬
- `build_profiles_for_type(features, matrix, feature_names, interactions, users, user_source, content_type)` → `UserProfile` 목록
- `recommend_profile(profile, frame, matrix, top_n)` → 추천 DataFrame; 프로필과 후보 행렬은 같은 유형/행 순서를 사용한다.

함수는 `algorithm/`의 형제 import를 사용한다. Python에서 import할 때 해당 폴더를 모듈 검색 경로에 넣거나 그 폴더에서 실행해야 한다. 데이터와 모델을 준비한 Python 프로세스에서 재사용할 수 있으나 Node.js에서 바로 import할 수 없다.

가장 간단한 연결은 **오프라인 생성 CSV를 챗봇 서비스에서 읽고 필터링하는 방식**이다. 콘텐츠 유사도는 `(source_type, source_tmdb_id)`, 실제 사용자 개인화는 `(user_id, profile_type)`로 조회하고 `rank` 순으로 제공한다. LITCUT의 `content_id`와 TMDB ID는 다르므로 `(content_type, tmdb_id)`로 DB 작품을 찾는다. 인증된 사용자에 해당하는 결과만 사용하고 Kaggle/합성 사용자 결과를 실제 사용자에게 연결하지 않는다. Node 챗봇과 연동하는 어댑터는 이번 작업에서 구현하지 않았다.

DataFrame을 확보한 뒤 JSON으로 직렬화하는 예시(아래는 기존 JSON API가 아니라 표준 pandas 활용 예시):

```python
# results: recommend_profile(...) 또는 recommend_for_frame(...)[0]의 반환값
json_text = results.to_json(orient="records", force_ascii=False)
```

CLI stdout을 JSON으로 파싱하면 안 된다. DB 브리지의 JSON은 추천 결과가 아닌 DB 스냅샷이다.

### 향후 입출력 인터페이스 설계안 — 미구현

다음은 챗봇 담당자와 합의할 계약 예시이며 실행 가능한 함수/엔드포인트가 아니다.

```json
{
  "mode": "similar_content",
  "content_type": "DRAMA",
  "source_tmdb_id": "<카탈로그 내 ID>",
  "top_n": 5
}
```

개인화 모드는 `mode: "user_profile"`, 인증된 `user_id`, `content_type`, `top_n`을 사용하거나 신뢰할 수 있는 감상 기록 목록을 받아 위 DataFrame 스키마로 변환하는 설계를 고려한다. 현재 CLI가 이 JSON을 읽지는 않는다.

응답 설계는 `items` 배열 안에 기존 필드 `rank`, `recommended_tmdb_id`, `recommended_type`, `recommended_title`, `recommendation_reason`, 해당 모드의 `similarity_score` 또는 `personalized_score`, `recommended_mapping_confidence`를 유지하는 방향을 권장한다. 감정 요청은 현재 알고리즘으로 처리할 수 없다고 명시해야 한다. COLD_START/미매핑 작품에 대한 응답 정책과 캐시 갱신 정책도 별도 구현이 필요하다.

## 8. 테스트·보안·공유 안내

실제 실행 결과와 제한은 [실행 검증 보고서](reports/execution_validation.md)에 기록한다. 과거 리포트의 날짜/DB 현황/성능 수치를 이번 테스트 결과로 사용하지 않는다. 새 패키지 설치, 외부 TMDB 매핑, 챗봇 API 호출, 실제 사용자 추천 품질은 별도 검증 대상이다.

`recommendation/.gitignore`에서 CSV, 생성 output, 기존 데이터 기반 보고서, 캐시, 가상환경, 모델 바이너리, `.env`를 제외한다. 루트 `.gitignore`는 기존 사용자 변경을 보존하기 위해 수정하지 않았다. 로컬 최고 크기 CSV는 약 21.6MB이며 업로드하지 않는다. 모델 바이너리는 현재 없음. 비밀값 검사는 업로드 후보의 현재 내용 기준이며 Git 과거 이력 전체 감사는 아니다.

팀원 전달 문구:

> recommendation/chatbot-integration 브랜치의 recommendation/README.md를 확인해 주세요. 기존 추천은 TF-IDF 콘텐츠 유사도와 감상 상태 기반 사용자 프로필 방식입니다. 데이터셋 이용 권한과 동일 매핑 스냅샷을 먼저 준비한 후 README 순서로 실행하세요. 결과는 CSV이며 챗봇에서는 유형+TMDB ID 또는 사용자+프로필 유형으로 조회해 활용할 수 있습니다. 감정 문장 처리와 챗봇 API/JSON 요청 어댑터는 아직 구현되지 않았습니다. Kaggle 사용자 결과는 실사용자에게 연결하지 마세요.
