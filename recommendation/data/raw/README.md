# 원본 데이터 준비

현재 코드에 필요한 파일명은 다음과 같다.

- `Koreanmovie_review.csv`: 영화 메타데이터와 리뷰
- `korean_drama.csv`: 드라마 메타데이터와 줄거리
- `recommendations.csv`: 외부 추천 데이터; 현 추천 모델의 직접 입력은 아님
- `reviews.csv`: 외부 사용자 평점과 리뷰; Kaggle 오프라인 평가용
- `wiki_actors.csv`: 배우/배역 정보

기존 프로젝트에 원본 다운로드 URL, 데이터셋 버전, 라이선스 증빙이 없어 재배포 가능 여부는 **미확인**이다. CSV는 Git에서 제외한다. 팀 데이터 관리자로부터 원본 출처와 접근 권한을 확인하고, 해당 제공자의 조건에 따라 내려받아 이 위치에 준비한다. 임의의 동명 데이터로 대체하면 컬럼이나 ID가 맞지 않을 수 있다.

스키마는 `../../preprocessing/test_preprocess.py`의 `FILE_CONFIGS`와 `../../README.md` 참조. 전처리 실행에는 위 5개 파일이 모두 필요하다.
