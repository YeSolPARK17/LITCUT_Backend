# 전처리 데이터 준비

저장소 루트에서 `python recommendation/preprocessing/test_preprocess.py`를 실행하면 원본 5개 CSV에 대응하는 `*_processed.csv`가 생성된다. 이 파일들도 원본 데이터의 이용 조건을 따르므로 Git에서 제외한다.

콘텐츠 추천에는 `Koreanmovie_review_processed.csv`, `korean_drama_processed.csv`, `wiki_actors_processed.csv`가 필요하다. Kaggle 개인화 평가에는 `reviews_processed.csv`도 필요하다. 전처리는 Kaggle 검증 데이터용이며 실제 LITCUT 사용자 데이터에 적용하면 안 된다.

실행하려면 추가로 승인된 `mapping/content_mapping.csv`와 `mapping/drama_alt_title_high_full_validation.csv`를 원래 위치에 준비해야 한다. 자세한 준비 절차와 고정 카탈로그 제한은 `../../README.md` 참조.
