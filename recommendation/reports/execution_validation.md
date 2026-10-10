# 추천 코드 공유 준비 및 실행 검증

검증일: 2026-10-10 (Asia/Seoul). Python 3.12.10 / Node.js v24.14.1. Python 패키지: NumPy 2.5.2, pandas 3.0.5, SciPy 1.18.0, scikit-learn 1.9.0. 기존 설치 환경으로 검증했으며 `pip install` 및 새 가상환경 설치는 실행하지 않았다.

## 실행 결과

기존 데이터/결과를 덮어쓰지 않도록 저장소 밖 복사본에서 실행했다. 아래 Python 명령은 저장소 루트 기준 경로이며 종료 코드 0만 성공으로 기록한다.

| 명령 | 결과 |
| --- | --- |
| `python recommendation/preprocessing/test_preprocess.py` | 성공. 원본 5개 전처리 및 출력 검증 |
| `python recommendation/algorithm/build_content_features.py` | 성공. 영화 204/드라마 389, 총 593개 |
| `python recommendation/algorithm/content_recommender.py --top-n 10` | 성공. 추천 5,930건 / 검증 드라마 비교 3,300건 / 샘플 100건 |
| `python recommendation/algorithm/build_kaggle_synthetic_users.py` | 성공. 평점 interaction 3,240건 / 외부 오프라인 사용자 1,882명 |
| `python recommendation/algorithm/evaluate_kaggle_personalization.py --top-n 10` | 성공. 추천 16,190건 / hold-out 사용자 73명 |
| `python recommendation/algorithm/tune_rating_weights.py` | 성공. 실험 6개 / hold-out 사용자 73명 / 선택 W2_STRONG_ONLY. 운영 가중치 적용 없음 |
| `python -m unittest discover -s recommendation/algorithm -p "test_*.py" -v` | 성공. 기존 테스트 20개 통과 |
| `python recommendation/algorithm/user_personalized_recommender.py --use-synthetic --top-n 10` | 실패, 종료 코드 1. `DB_READ_FAILED:ECONNREFUSED` |
| `python recommendation/algorithm/user_personalized_recommender.py --top-n 10` | 실패, 종료 코드 1. `DB_READ_FAILED:ECONNREFUSED` |

DB 모드에는 `.env`/환경변수의 접속 정보에 맞는 MySQL 서버와 `user`, `content`, `user_content_status`, `episode_record`, `overall_review`, `scene_record` 테이블이 필요하다. 접속 거부는 설정한 DB 주소/포트에서 연결을 수락하지 않았다는 의미다. 서버 실행 상태와 주소/포트를 확인해야 한다. DB를 연결해도 실제 interaction이 없으면 실제 사용자 모드는 실패한다. `--use-synthetic` 역시 DB 스냅샷을 먼저 읽으므로 DB 연결이 필요하다. 실제 사용자 개인화 품질은 검증하지 못했다.

추가 확인:

- 수정한 JavaScript 브리지 2개 `node --check` 통과.
- 커밋된 HEAD와 로컬 `config/env.js` 각각에 대해 유효 설정/누락 설정/잘못된 포트, 브리지 2개를 mock DB로 검사: **12개 통과**. SELECT 실행, JSON 스냅샷, pool 종료를 확인했다. 실제 DB 성공을 뜻하지 않는다.
- 콘텐츠 추천 CSV 5행을 pandas `to_json(orient="records", force_ascii=False)`로 변환하고 JSON 파싱 성공. 기존 JSON 추천 API가 있다는 의미는 아니다.
- 테스트 도구 최초 실행에서 검증 도구의 stdout 디코딩(cp949/UTF-8 불일치) 오류가 발생했다. 도구에 UTF-8을 지정해 재실행했으며 위 결과는 재실행 기준이다. 추천 알고리즘은 수정하지 않았다.
- 외부 TMDB API 매핑 실행, 데이터 전체 재구축, 챗봇 API 호출, Git 과거 이력 전체 비밀값 감사는 수행하지 않았다.

## 변경 및 보안 확인

시작 시 현재 브랜치 `main`, HEAD `d3de4af`, 원격 `https://github.com/YeSolPARK17/LITCUT_Backend.git`를 확인했다. 추천 폴더 전체는 untracked였고 백엔드에는 기존 사용자 변경이 다수 있었다. 인덱스에 기존 staged 변경은 없었다.

이번 변경은 README/requirements/추천 전용 ignore/데이터 준비 안내/이 보고서 추가와 추천 DB 브리지 2개의 `validateEnv` 호환 처리뿐이다. 추천 방식·가중치·기존 경로를 유지했고 파일을 삭제하지 않았다. 작업 전 해시와 비교해 기존 파일 중 바뀐 것은 브리지 2개뿐이며 루트 `.gitignore`와 백엔드 파일은 작업 시작 시 내용 그대로다. 원본 데이터, 기존 결과/보고서와 캐시도 보존했다.

현재 `.env`는 추적되지 않으며 루트 ignore에 포함되어 있다. 업로드 후보의 텍스트에서 개인키/GitHub 토큰/AWS 키/JWT/긴 하드코딩 비밀값 패턴과 로컬 `.env`의 주요 비밀값 일치 여부를 검사했고 발견된 항목은 없었다. 이는 알려진 패턴과 로컬 비밀값 기준의 검사이며 모든 종류의 비밀정보 부재를 보장하는 검사는 아니다.

CSV 최대 크기는 `reviews_processed.csv` 약 21.6MB다. 원본/processed CSV와 매핑 CSV, 생성 output, 캐시, 가상환경, 모델 바이너리 및 기존 데이터 기반 보고서는 추천 전용 `.gitignore`로 제외했다. 모델 바이너리는 확인되지 않았다. 데이터 출처 URL/버전/라이선스는 프로젝트 내 확인되지 않아 재배포 가능 여부는 **미확인**이며 코드 공유에 포함하지 않는다. 동일 데이터와 검증 매핑 스냅샷을 이용 권한 확인 후 별도 준비해야 한다.

## 업로드 후보 전체 목록 — 23개

아래 파일만 승인 후 커밋한다. 모두 `recommendation/` 아래의 신규 Git 등록 대상이다. 기존 파일은 로컬에 이미 존재하던 코드이며 이 작업에서 새 알고리즘을 작성한 것이 아니다.

```text
recommendation/.gitignore
recommendation/README.md
recommendation/requirements.txt
recommendation/data/raw/README.md
recommendation/data/processed/README.md
recommendation/reports/execution_validation.md
recommendation/preprocessing/test_preprocess.py
recommendation/algorithm/build_content_features.py
recommendation/algorithm/build_kaggle_synthetic_users.py
recommendation/algorithm/content_recommender.py
recommendation/algorithm/evaluate_kaggle_personalization.py
recommendation/algorithm/read_user_interactions_db.js
recommendation/algorithm/test_content_recommender.py
recommendation/algorithm/test_kaggle_personalization.py
recommendation/algorithm/test_rating_weight_tuning.py
recommendation/algorithm/test_user_personalized_recommender.py
recommendation/algorithm/tune_rating_weights.py
recommendation/algorithm/user_personalized_recommender.py
recommendation/algorithm/user_profile_builder.py
recommendation/mapping/analyze_drama_unmatched.py
recommendation/mapping/build_content_mapping.py
recommendation/mapping/build_drama_secondary_mapping.py
recommendation/mapping/read_content_db.js
```

로컬 브랜치: `recommendation/chatbot-integration`. 커밋·push는 사용자 승인 전이므로 미실행이다. 예정 커밋 메시지: `docs: prepare recommendation algorithm for chatbot integration`. main 직접 push 및 강제 push는 사용하지 않는다.
