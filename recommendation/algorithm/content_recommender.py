"""Offline content-to-content TF-IDF + cosine-similarity recommender."""

from __future__ import annotations

import argparse
import math
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.sparse import csr_matrix, hstack
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

from build_content_features import OUTPUT_PATH as FEATURE_PATH, ROOT, build_content_features, clean


OUTPUT_DIR = ROOT / "recommendation/output"
RECOMMENDATION_PATH = OUTPUT_DIR / "content_similarity_recommendations.csv"
VERIFIED_PATH = OUTPUT_DIR / "content_similarity_recommendations_verified_high.csv"
SAMPLE_PATH = OUTPUT_DIR / "content_recommendation_sample.csv"
REPORT_PATH = ROOT / "recommendation/reports/content_recommendation_report.md"

MOVIE_WEIGHTS = {"genres": 0.30, "review_text": 0.35, "director": 0.15, "metadata": 0.15}
DRAMA_WEIGHTS = {"synopsis": 0.40, "people": 0.32, "org_net": 0.10, "metadata": 0.13}
YEAR_WEIGHT = 0.05
RANDOM_SEED = 42


def pipe_set(value: object) -> set[str]:
    return {clean(v).lower() for v in str(value or "").split("|") if clean(v)}


def type_documents(frame: pd.DataFrame) -> tuple[dict[str, pd.Series], dict[str, float]]:
    if frame.iloc[0]["content_type"] == "MOVIE":
        docs = {
            "genres": frame["genres"],
            "review_text": frame["review_text"],
            "director": frame["director"],
            "metadata": frame[["country", "rating", "company"]].astype(str).agg(" ".join, axis=1),
        }
        return docs, MOVIE_WEIGHTS
    docs = {
        "synopsis": frame["synopsis"],
        "people": frame[["director", "screenwriter", "actors", "roles"]].astype(str).agg(" ".join, axis=1),
        "org_net": frame["org_net"],
        "metadata": frame[["genres", "country", "rating"]].astype(str).agg(" ".join, axis=1),
    }
    return docs, DRAMA_WEIGHTS


def fit_weighted_tfidf(frame: pd.DataFrame) -> tuple[csr_matrix, dict[str, int], list[str]]:
    """Fit reusable weighted feature space and retain aligned feature names."""
    docs, weights = type_documents(frame)
    blocks: list[csr_matrix] = []
    vocab_sizes: dict[str, int] = {}
    feature_names: list[str] = []
    for name, series in docs.items():
        texts = series.fillna("").astype(str)
        vectorizer = TfidfVectorizer(
            lowercase=True,
            analyzer="word",
            token_pattern=r"(?u)\b\w\w+\b",
            ngram_range=(1, 2),
            min_df=1,
            max_df=0.98,
            sublinear_tf=True,
            max_features=12000 if name in {"review_text", "synopsis"} else 5000,
        )
        try:
            block = vectorizer.fit_transform(texts)
        except ValueError:
            # Uniform or almost-empty categorical fields can be removed by max_df.
            vectorizer.set_params(max_df=1.0)
            block = vectorizer.fit_transform(texts)
        blocks.append(block.multiply(math.sqrt(weights[name])).tocsr())
        vocab_sizes[name] = len(vectorizer.vocabulary_)
        feature_names.extend(f"{name}:{token}" for token in vectorizer.get_feature_names_out())
    return hstack(blocks, format="csr"), vocab_sizes, feature_names


def weighted_tfidf(frame: pd.DataFrame) -> tuple[csr_matrix, dict[str, int]]:
    matrix, vocab_sizes, _ = fit_weighted_tfidf(frame)
    return matrix, vocab_sizes


def feature_quality(frame: pd.DataFrame) -> np.ndarray:
    """Return available weighted-feature coverage to penalize sparse generic rows."""
    docs, weights = type_documents(frame)
    total = sum(weights.values())
    quality = np.zeros(len(frame), dtype=float)
    for name, series in docs.items():
        present = series.fillna("").astype(str).str.strip().ne("").to_numpy(dtype=float)
        quality += weights[name] * present
    return quality / total


def year_bonus(source_year: object, target_year: object) -> float:
    try:
        difference = abs(int(source_year) - int(target_year))
    except (TypeError, ValueError):
        return 0.0
    return YEAR_WEIGHT * max(0.0, 1.0 - difference / 10.0)


def explanation(source: pd.Series, target: pd.Series, base_score: float) -> tuple[str, str, str, str]:
    genres = sorted(pipe_set(source["genres"]) & pipe_set(target["genres"]))
    directors = sorted(pipe_set(source["director"]) & pipe_set(target["director"]))
    actors = sorted(pipe_set(source["actors"]) & pipe_set(target["actors"]))
    reasons: list[str] = []
    if genres:
        reasons.append("같은 장르/유형: " + ", ".join(genres[:3]))
    if directors:
        reasons.append("같은 감독")
    if actors:
        reasons.append(f"배우 {len(actors)}명 공통")
    if base_score >= 0.15:
        reasons.append("텍스트 특징 유사")
    if not reasons:
        reasons.append("메타데이터·텍스트 벡터 유사")
    return "|".join(genres), "|".join(directors), "|".join(actors), "; ".join(reasons)


def recommend_for_frame(frame: pd.DataFrame, top_n: int, experiment_scope: str) -> tuple[pd.DataFrame, dict[str, int]]:
    matrix, vocab = weighted_tfidf(frame)
    similarities = cosine_similarity(matrix, dense_output=True)
    qualities = feature_quality(frame)
    output: list[dict[str, object]] = []
    for source_index in range(len(frame)):
        candidates: list[tuple[float, float, float, int]] = []
        for target_index in range(len(frame)):
            if source_index == target_index:
                continue
            raw_base = float(similarities[source_index, target_index])
            base = raw_base * math.sqrt(qualities[source_index] * qualities[target_index])
            final = min(1.0, (1.0 - YEAR_WEIGHT) * base + year_bonus(frame.iloc[source_index]["release_year"], frame.iloc[target_index]["release_year"]))
            candidates.append((final, base, raw_base, target_index))
        candidates.sort(key=lambda item: (-item[0], str(frame.iloc[item[3]]["tmdb_id"])))
        source = frame.iloc[source_index]
        for rank, (score, base, raw_base, target_index) in enumerate(candidates[:top_n], 1):
            target = frame.iloc[target_index]
            genres, directors, actors, reason = explanation(source, target, base)
            output.append({
                "experiment_scope": experiment_scope,
                "source_tmdb_id": source["tmdb_id"], "source_title": source["kaggle_title"],
                "source_type": source["content_type"], "source_mapping_status": source["mapping_status"],
                "source_mapping_confidence": source["mapping_confidence"], "rank": rank,
                "recommended_tmdb_id": target["tmdb_id"], "recommended_title": target["kaggle_title"],
                "recommended_type": target["content_type"], "recommended_mapping_status": target["mapping_status"],
                "recommended_mapping_confidence": target["mapping_confidence"],
                "similarity_score": round(score, 6), "text_similarity": round(base, 6),
                "raw_text_similarity": round(raw_base, 6),
                "source_feature_quality": round(float(qualities[source_index]), 6),
                "recommended_feature_quality": round(float(qualities[target_index]), 6),
                "year_bonus": round(year_bonus(source["release_year"], target["release_year"]), 6),
                "shared_genres": genres, "shared_director": directors, "shared_actors": actors,
                "recommendation_reason": reason,
            })
    return pd.DataFrame(output), vocab


def evenly_spaced_titles(frame: pd.DataFrame, count: int = 10) -> list[str]:
    ordered = frame.sort_values("kaggle_title", kind="stable").reset_index(drop=True)
    indices = np.linspace(0, len(ordered) - 1, count, dtype=int)
    return ordered.iloc[indices]["kaggle_title"].tolist()


def markdown_examples(results: pd.DataFrame, titles: list[str]) -> str:
    lines: list[str] = []
    for title in titles:
        lines.append(f"### {title}")
        lines.append("")
        subset = results[(results["source_title"] == title) & (results["rank"] <= 5)]
        for row in subset.itertuples(index=False):
            lines.append(f"- {row.rank}. `{row.recommended_title}` — {row.similarity_score:.4f}; {row.recommendation_reason}")
        lines.append("")
    return "\n".join(lines)


def build_report(features: pd.DataFrame, all_results: pd.DataFrame, verified_results: pd.DataFrame, vocabularies: dict[str, dict[str, int]], movie_titles: list[str], drama_titles: list[str]) -> str:
    scores = all_results["similarity_score"]
    top1 = all_results[all_results["rank"] == 1]["similarity_score"]
    movie_top1 = all_results[(all_results["source_type"] == "MOVIE") & (all_results["rank"] == 1)]
    drama_top1 = all_results[(all_results["source_type"] == "DRAMA") & (all_results["rank"] == 1)]
    movie_anomalies = movie_top1[movie_top1["shared_genres"] == ""]
    drama_anomalies = drama_top1[(drama_top1["shared_director"] == "") & (drama_top1["shared_actors"] == "") & (drama_top1["text_similarity"] < 0.10)]
    anomaly_lines = []
    for row in pd.concat([movie_anomalies.head(5), drama_anomalies.head(5)]).itertuples(index=False):
        anomaly_lines.append(f"- `{row.source_title}` → `{row.recommended_title}` ({row.similarity_score:.4f}): 명시적 공통 인물/장르 근거가 약해 텍스트 또는 일반 메타데이터 영향 가능")
    if not anomaly_lines:
        anomaly_lines.append("- 자동 규칙상 뚜렷한 Top-1 이상 추천은 발견되지 않았다. 정답 label이 없으므로 사람의 정성 검토는 계속 필요하다.")
    confidence_counts = features["mapping_status"].value_counts().to_dict()
    return f"""# LITCUT 콘텐츠 기반 추천 오프라인 검증 리포트

> 실행일: 2026-08-15 (Asia/Seoul). DB 저장, 사용자 개인화, Node.js API 변경은 수행하지 않았다.

## A. 사용 콘텐츠

- 영화: {sum(features.content_type == 'MOVIE')}건
- 드라마: {sum(features.content_type == 'DRAMA')}건
- 전체: {len(features)}건
- 유효 tmdb_id, 타입, 제목, `tmdb_id + content_type` 유일성을 모두 확인했다.

## B. 매핑 신뢰도 구성

- MATCHED_HIGH / VERIFIED_HIGH: {confidence_counts.get('MATCHED_HIGH', 0)}건
- TMDB_CANDIDATE: {confidence_counts.get('TMDB_CANDIDATE', 0)}건
- 기타: {len(features) - confidence_counts.get('MATCHED_HIGH', 0) - confidence_counts.get('TMDB_CANDIDATE', 0)}건
- 결과 CSV에 source/recommended 양쪽의 mapping status와 mapping confidence를 보존했다.

### 신뢰도 실험 비교

- 실험 1: 전체 593건, 영화·드라마 분리 모델, {len(all_results)}개 Top-10 관계
- 실험 2: VERIFIED_HIGH 330건만 사용한 드라마 모델, {len(verified_results)}개 Top-10 관계
- 전수 검증 영화가 0건이므로 높은 신뢰도 전용 영화 모델은 구성할 수 없다. 이 비교는 드라마에만 유효하다.

## C. 영화 feature

- 장르, 감독, 국가, 관람등급, 제작사, 개봉연도, 리뷰
- 리뷰는 입력 순서가 안정적인 고유 리뷰 최대 5개를 사용하고, 리뷰당 600자·작품당 총 2,500자로 제한했다.
- 제목, normalized_title, tmdb_id 및 식별자는 TF-IDF feature에서 제외했다.

## D. 드라마 feature

- synopsis, director, screenwriter, country, org_net, year, 배우, 배역, 콘텐츠 유형/등급
- 배우와 배역은 정규화 드라마 제목으로 연결하고 각각 고유값 최대 15개로 제한했다.
- wiki 배우가 없으면 전수 검증 파일의 TMDB top_cast를 보조로 사용했다.

## E. feature 가중치 전략

- 각 feature 그룹을 별도 TF-IDF로 변환한 뒤 `sqrt(weight)`를 곱해 sparse matrix를 결합했다. 따라서 cosine 내적에서 그룹별 기여가 설정 가중치에 대응한다.
- 채워진 feature 그룹의 가중치 비율로 0~1 품질 계수를 계산하고, 두 콘텐츠 품질 계수의 기하평균을 cosine에 곱했다. 결측 콘텐츠가 `Drama`, `South Korea` 같은 일반 메타데이터만으로 cosine 1.0을 얻는 현상을 방지한다.
- 영화: 장르 0.30, 리뷰 0.35, 감독 0.15, 국가·등급·제작사 0.15, 연도 보너스 최대 0.05
- 드라마: synopsis 0.40, 감독·작가·배우·배역 0.32, 방송사 0.10, 유형·국가·등급 0.13, 연도 보너스 최대 0.05
- 연도는 텍스트 토큰으로 넣지 않고 0~0.05의 보조 점수로만 사용했다. 10년 이상 차이는 보너스가 0이다.

## F. TF-IDF 설정

- `lowercase=True`, word analyzer, 한국어/영어 2자 이상 Unicode 단어 토큰
- `ngram_range=(1, 2)`, `min_df=1`, `max_df=0.98`, `sublinear_tf=True`
- synopsis/review 최대 12,000 feature, 기타 그룹 최대 5,000 feature
- 영화 vocabulary: `{vocabularies['MOVIE']}`
- 드라마 vocabulary: `{vocabularies['DRAMA']}`

기본 tokenizer는 공백 기준의 한국어 어절과 영어 단어를 보존하지만 조사/어미를 분해하지 않는다. 이번 기본 실험에서는 별도 형태소 분석기를 설치하지 않았다.

## G. 추천 방식

- 영화와 드라마 feature 구조 차이가 크므로 **타입별 분리 TF-IDF 모델(방식 B)**을 채택했다.
- 통합 모델(방식 A)은 하나의 인덱스 관리가 쉽지만, 영화 리뷰와 드라마 synopsis처럼 길이·어휘 성격이 다른 feature가 같은 공간에서 경쟁하며 교차 타입 추천을 유발하기 쉽다.
- 각 타입 내부 cosine similarity에 작은 연도 보너스를 더하고 자기 자신을 제외한 Top 10을 생성했다.
- 동일 점수는 tmdb_id로 안정 정렬해 재현성을 유지한다(seed {RANDOM_SEED}; 현재 추천 생성에는 무작위 샘플링 없음).

## H. 영화 대표 추천 결과

{markdown_examples(all_results, movie_titles)}

## I. 드라마 대표 추천 결과

{markdown_examples(all_results, drama_titles)}

## J. similarity score 분포

- 전체 Top-10 평균: {scores.mean():.4f}
- 중앙값: {scores.median():.4f}
- 최소: {scores.min():.4f}
- 최대: {scores.max():.4f}
- Top-1 평균: {top1.mean():.4f}
- 영화 Top-1 평균: {movie_top1.similarity_score.mean():.4f}
- 드라마 Top-1 평균: {drama_top1.similarity_score.mean():.4f}

## K. 이상 추천 사례

{chr(10).join(anomaly_lines)}

- 낮은 점수 추천도 숨기지 않고 전체 CSV에 남겼다.
- 장르/유형이 넓거나 synopsis·리뷰가 짧은 콘텐츠는 일반 토큰과 연도 보너스 영향이 상대적으로 커질 수 있다.

## L. 현재 한계

- 정답 추천 label이 없어 precision/recall을 계산하지 않았다.
- 영화 204건과 드라마 389건만 대상으로 하므로 전체 Kaggle 카탈로그를 대표하지 않는다.
- 기존 TMDB_CANDIDATE 263건은 VERIFIED_HIGH와 동일한 전수 검증 등급이 아니다.
- 한국어 형태소 분석 없이 어절 n-gram을 사용하므로 활용형과 조사를 정교하게 통합하지 못한다.
- 영화 리뷰 1건이 비어 있고, 일부 드라마는 synopsis/인물 메타데이터가 부족하다.
- 이번 평가는 콘텐츠↔콘텐츠 유사도만 다루며 사용자 행동·감정·시청 기록은 사용하지 않았다.
"""


def run(top_n: int = 10) -> tuple[pd.DataFrame, pd.DataFrame]:
    if top_n < 1:
        raise ValueError("top_n must be positive")
    features = build_content_features(FEATURE_PATH)
    all_parts: list[pd.DataFrame] = []
    vocabularies: dict[str, dict[str, int]] = {}
    for content_type in ("MOVIE", "DRAMA"):
        frame = features[features["content_type"] == content_type].reset_index(drop=True)
        result, vocab = recommend_for_frame(frame, top_n, "ALL_593")
        all_parts.append(result)
        vocabularies[content_type] = vocab
    all_results = pd.concat(all_parts, ignore_index=True)
    verified = features[features["mapping_confidence"] == "VERIFIED_HIGH"].reset_index(drop=True)
    verified_results, verified_vocab = recommend_for_frame(verified, top_n, "VERIFIED_HIGH_ONLY")
    vocabularies["VERIFIED_HIGH_DRAMA"] = verified_vocab

    if len(all_results) != len(features) * top_n:
        raise ValueError("Top-N result count mismatch")
    if (all_results["source_tmdb_id"] == all_results["recommended_tmdb_id"]).any():
        raise ValueError("Self recommendation detected")
    if (all_results["source_type"] != all_results["recommended_type"]).any():
        raise ValueError("Cross-type recommendation detected")
    rank_counts = all_results.groupby(["source_type", "source_tmdb_id"])["rank"].nunique()
    if not (rank_counts == top_n).all():
        raise ValueError("Incomplete or duplicate ranks")

    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    all_results.to_csv(RECOMMENDATION_PATH, index=False, encoding="utf-8-sig")
    verified_results.to_csv(VERIFIED_PATH, index=False, encoding="utf-8-sig")
    movie_titles = evenly_spaced_titles(features[features.content_type == "MOVIE"])
    drama_titles = evenly_spaced_titles(features[features.content_type == "DRAMA"])
    sample_titles = set(movie_titles + drama_titles)
    sample = all_results[(all_results.source_title.isin(sample_titles)) & (all_results["rank"] <= 5)].copy()
    sample.to_csv(SAMPLE_PATH, index=False, encoding="utf-8-sig")
    report = build_report(features, all_results, verified_results, vocabularies, movie_titles, drama_titles)
    REPORT_PATH.write_text(report, encoding="utf-8")
    print(f"features={len(features)} recommendations={len(all_results)} verified_recommendations={len(verified_results)} sample={len(sample)}")
    return all_results, sample


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--top-n", type=int, default=10, help="recommendations per content (default: 10)")
    args = parser.parse_args()
    run(args.top_n)


if __name__ == "__main__":
    main()
