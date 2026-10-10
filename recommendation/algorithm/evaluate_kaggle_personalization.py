"""Evaluate Kaggle review-user personalization with leakage-safe hold-outs."""

from __future__ import annotations

import argparse
import math
from itertools import combinations
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.metrics.pairwise import cosine_similarity

from build_content_features import ROOT
from build_kaggle_synthetic_users import OUTPUT_PATH as INTERACTION_PATH, POSITIVE_THRESHOLD, build_kaggle_synthetic_users, profile_quality
from content_recommender import feature_quality, fit_weighted_tfidf, pipe_set
from user_personalized_recommender import recommendation_reason
from user_profile_builder import UserProfile, personalization_matrix, top_profile_features, weighted_profile_vector


FEATURE_PATH = ROOT / "recommendation/output/content_features.csv"
PROFILE_PATH = ROOT / "recommendation/output/kaggle_user_preference_profiles.csv"
RECOMMENDATION_PATH = ROOT / "recommendation/output/kaggle_user_personalized_recommendations.csv"
HOLDOUT_PATH = ROOT / "recommendation/output/kaggle_personalization_holdout_results.csv"
METRICS_PATH = ROOT / "recommendation/output/kaggle_personalization_metrics.csv"
REPORT_PATH = ROOT / "recommendation/reports/kaggle_user_personalization_report.md"
SEED = 42


def ranked_candidates(scores: np.ndarray, frame: pd.DataFrame, excluded: set[str], top_n: int) -> list[int]:
    candidates = [(float(score), str(frame.iloc[index].tmdb_id), index) for index, score in enumerate(scores) if str(frame.iloc[index].tmdb_id) not in excluded]
    candidates.sort(key=lambda value: (-value[0], value[1]))
    return [index for _, _, index in candidates[:top_n]]


def user_profile_object(user_id: str, source_rows: pd.DataFrame, vector, names: list[str], mapped_count: int) -> UserProfile:
    return UserProfile(
        user_id=user_id, user_source="KAGGLE_SYNTHETIC", content_type="DRAMA",
        profile_type="DRAMA_PROFILE", interaction_count=len(source_rows), profile_quality=profile_quality(mapped_count),
        vector=vector, top_features=top_profile_features(vector, names),
        source_content_ids=source_rows.tmdb_id.astype(str).tolist(), source_content_titles=source_rows.title.tolist(),
        excluded_content_ids=set(),
        preferred_genres=set(), preferred_directors=set(), preferred_actors=set(),
    )


def attach_preferences(profile: UserProfile, frame: pd.DataFrame, indices: list[int]) -> None:
    rows = frame.iloc[indices]
    profile.preferred_genres = set().union(*(pipe_set(value) for value in rows.genres)) - {"drama", "드라마"}
    profile.preferred_directors = set().union(*(pipe_set(value) for value in rows.director))
    profile.preferred_actors = set().union(*(pipe_set(value) for value in rows.actors))


def score_profile(vector, matrix, qualities: np.ndarray) -> np.ndarray:
    return cosine_similarity(vector, matrix).ravel() * np.sqrt(qualities)


def split_holdout(interactions: pd.DataFrame) -> dict[str, tuple[pd.DataFrame, pd.DataFrame]]:
    rng = np.random.default_rng(SEED)
    splits = {}
    positive = interactions[interactions.profile_eligible.astype(bool)]
    for user_id, group in positive.groupby("synthetic_user_id", sort=True):
        if len(group) < 5:
            continue
        ordered = group.sort_values("tmdb_id", kind="stable")
        test_count = max(1, math.ceil(len(ordered) * 0.20))
        test_positions = set(rng.choice(len(ordered), size=test_count, replace=False).tolist())
        mask = np.array([index in test_positions for index in range(len(ordered))])
        test = ordered.iloc[mask].copy()
        train = ordered.iloc[~mask].copy()
        if len(train) < 1:
            continue
        splits[user_id] = (train, test)
    return splits


def binary_metrics(recommendations: dict[str, list[str]], tests: dict[str, set[str]], k: int) -> dict[str, float]:
    hit_rates, recalls, precisions, reciprocal, ndcgs = [], [], [], [], []
    for user_id, relevant in tests.items():
        ranked = recommendations[user_id][:k]
        hits = [index + 1 for index, item in enumerate(ranked) if item in relevant]
        hit_rates.append(float(bool(hits)))
        recalls.append(len(hits) / len(relevant))
        precisions.append(len(hits) / k)
        reciprocal.append(1 / hits[0] if hits else 0.0)
        dcg = sum(1 / math.log2(rank + 1) for rank in hits)
        ideal = sum(1 / math.log2(rank + 1) for rank in range(1, min(len(relevant), k) + 1))
        ndcgs.append(dcg / ideal if ideal else 0.0)
    return {
        f"HitRate@{k}": float(np.mean(hit_rates)), f"Recall@{k}": float(np.mean(recalls)),
        f"Precision@{k}": float(np.mean(precisions)), f"MRR@{k}": float(np.mean(reciprocal)),
        f"NDCG@{k}": float(np.mean(ndcgs)),
    }


def evaluate_models(interactions: pd.DataFrame, frame: pd.DataFrame, matrix, names: list[str], qualities: np.ndarray) -> tuple[pd.DataFrame, pd.DataFrame, dict[str, dict[str, list[str]]]]:
    index_by_tmdb = {str(value): index for index, value in enumerate(frame.tmdb_id)}
    positive = interactions[interactions.profile_eligible.astype(bool)]
    splits = split_holdout(interactions)
    hidden_pairs = {(user_id, str(row.tmdb_id)) for user_id, (_, test) in splits.items() for row in test.itertuples(index=False)}
    popularity_train = positive[[
        (str(row.synthetic_user_id), str(row.tmdb_id)) not in hidden_pairs for row in positive.itertuples(index=False)
    ]]
    popularity = popularity_train.groupby("tmdb_id", as_index=False).agg(positive_count=("synthetic_user_id", "nunique"), mean_score=("overall_score", "mean"))
    popularity = popularity.sort_values(["positive_count", "mean_score", "tmdb_id"], ascending=[False, False, True])
    popularity_order = popularity.tmdb_id.astype(str).tolist()
    recs: dict[str, dict[str, list[str]]] = {model: {} for model in ("USER_PROFILE", "POPULARITY_BASELINE", "CONTENT_NEAREST_BASELINE")}
    tests: dict[str, set[str]] = {}
    detail_rows = []
    all_by_user = {user: group for user, group in interactions.groupby("synthetic_user_id", sort=True)}
    for user_id, (train, test) in splits.items():
        train_indices = [index_by_tmdb[str(value)] for value in train.tmdb_id]
        vector = weighted_profile_vector(matrix, train_indices, train.interaction_weight.to_numpy(float), qualities)
        hidden = set(test.tmdb_id.astype(str))
        all_rated = set(all_by_user[user_id].tmdb_id.astype(str))
        excluded = all_rated - hidden
        user_indices = ranked_candidates(score_profile(vector, matrix, qualities), frame, excluded, 10)
        user_ranked = frame.iloc[user_indices].tmdb_id.astype(str).tolist()
        pop_ranked = [item for item in popularity_order if item not in excluded][:10]
        best = train.sort_values(["overall_score", "tmdb_id"], ascending=[False, True]).iloc[0]
        best_index = index_by_tmdb[str(best.tmdb_id)]
        nearest_scores = cosine_similarity(matrix[best_index], matrix).ravel() * np.sqrt(qualities)
        nearest_indices = ranked_candidates(nearest_scores, frame, excluded | {str(best.tmdb_id)}, 10)
        nearest_ranked = frame.iloc[nearest_indices].tmdb_id.astype(str).tolist()
        ranked_by_model = {"USER_PROFILE": user_ranked, "POPULARITY_BASELINE": pop_ranked, "CONTENT_NEAREST_BASELINE": nearest_ranked}
        tests[user_id] = hidden
        for model, ranked in ranked_by_model.items():
            recs[model][user_id] = ranked
            for hidden_row in test.itertuples(index=False):
                hidden_id = str(hidden_row.tmdb_id)
                rank = ranked.index(hidden_id) + 1 if hidden_id in ranked else ""
                detail_rows.append({
                    "model": model, "synthetic_user_id": user_id, "train_count": len(train), "test_count": len(test),
                    "hidden_tmdb_id": hidden_id, "hidden_title": hidden_row.title,
                    "hit_at_5": bool(rank and rank <= 5), "hit_at_10": bool(rank and rank <= 10), "first_hit_rank": rank,
                })
    metric_rows = []
    for model, recommendations in recs.items():
        metrics = {}
        metrics.update(binary_metrics(recommendations, tests, 5))
        metrics.update(binary_metrics(recommendations, tests, 10))
        # Requested MRR/NDCG focus is @10; retain @5 too for transparent comparison.
        for metric, value in metrics.items():
            metric_rows.append({"model": model, "metric": metric, "value": round(value, 8)})
    return pd.DataFrame(detail_rows), pd.DataFrame(metric_rows), recs


def full_profiles_and_recommendations(interactions: pd.DataFrame, frame: pd.DataFrame, matrix, names: list[str], qualities: np.ndarray, top_n: int) -> tuple[pd.DataFrame, pd.DataFrame]:
    index_by_tmdb = {str(value): index for index, value in enumerate(frame.tmdb_id)}
    profile_rows, recommendation_rows = [], []
    for user_id, all_rows in interactions.groupby("synthetic_user_id", sort=True):
        positive = all_rows[all_rows.profile_eligible.astype(bool)]
        mapped_count = all_rows.tmdb_id.nunique()
        if positive.empty:
            profile_rows.append({
                "synthetic_user_id": user_id, "mapped_interaction_count": mapped_count, "positive_interaction_count": 0,
                "profile_quality": profile_quality(mapped_count), "top_features": "", "source_content_titles": "",
            })
            continue
        indices = [index_by_tmdb[str(value)] for value in positive.tmdb_id]
        vector = weighted_profile_vector(matrix, indices, positive.interaction_weight.to_numpy(float), qualities)
        profile = user_profile_object(user_id, positive, vector, names, mapped_count)
        attach_preferences(profile, frame, indices)
        all_rated = set(all_rows.tmdb_id.astype(str))
        candidate_indices = ranked_candidates(score_profile(vector, matrix, qualities), frame, all_rated, top_n)
        profile_rows.append({
            "synthetic_user_id": user_id, "mapped_interaction_count": mapped_count,
            "positive_interaction_count": len(positive), "profile_quality": profile.profile_quality,
            "top_features": " | ".join(profile.top_features), "source_content_titles": " | ".join(profile.source_content_titles),
        })
        scores = score_profile(vector, matrix, qualities)
        for rank, index in enumerate(candidate_indices, 1):
            item = frame.iloc[index]
            score = float(scores[index])
            recommendation_rows.append({
                "synthetic_user_id": user_id, "user_source": "KAGGLE_SYNTHETIC", "profile_quality": profile.profile_quality,
                "rank": rank, "recommended_tmdb_id": str(item.tmdb_id), "recommended_title": item.kaggle_title,
                "recommended_mapping_status": item.mapping_status, "recommended_mapping_confidence": item.mapping_confidence,
                "personalized_score": round(score, 6), "recommendation_reason": recommendation_reason(profile, item, score),
            })
    return pd.DataFrame(profile_rows), pd.DataFrame(recommendation_rows)


def jaccard_sample(recommendations: pd.DataFrame, user_limit: int = 100) -> tuple[float, float, float]:
    users = sorted(recommendations.synthetic_user_id.unique())[:user_limit]
    sets = {user: set(recommendations[recommendations.synthetic_user_id == user].recommended_tmdb_id.astype(str)) for user in users}
    values = []
    for left, right in combinations(users, 2):
        union = sets[left] | sets[right]
        values.append(len(sets[left] & sets[right]) / len(union) if union else 0.0)
    return float(np.mean(values)), float(np.median(values)), float(np.max(values))


def metric(metrics: pd.DataFrame, model: str, name: str) -> float:
    return float(metrics[(metrics.model == model) & (metrics.metric == name)].iloc[0].value)


def build_report(raw_reviews: pd.DataFrame, interactions: pd.DataFrame, stats: dict[str, int], profiles: pd.DataFrame, recommendations: pd.DataFrame, holdout: pd.DataFrame, metrics: pd.DataFrame, recs: dict[str, dict[str, list[str]]]) -> str:
    raw_counts = raw_reviews.groupby("user_id").normalized_title.nunique()
    mapped_counts = interactions.groupby("synthetic_user_id").tmdb_id.nunique()
    positive_counts = interactions[interactions.profile_eligible.astype(bool)].groupby("synthetic_user_id").tmdb_id.nunique()
    quality_counts = profiles.profile_quality.value_counts().to_dict()
    jac_mean, jac_median, jac_max = jaccard_sample(recommendations)
    representative = profiles[profiles.positive_interaction_count >= 5].sort_values(["positive_interaction_count", "synthetic_user_id"], ascending=[False, True]).head(10)
    rep_lines = []
    for profile in representative.itertuples(index=False):
        rep_lines += [f"### {profile.synthetic_user_id}", "", f"- 입력: {profile.source_content_titles}", f"- feature: {profile.top_features}"]
        for row in recommendations[(recommendations.synthetic_user_id == profile.synthetic_user_id) & (recommendations["rank"] <= 5)].itertuples(index=False):
            rep_lines.append(f"- 추천 {row.rank}. `{row.recommended_title}` ({row.personalized_score:.4f}) — {row.recommendation_reason}")
        rep_lines.append("")
    successes = holdout[(holdout.model == "USER_PROFILE") & holdout.hit_at_10.astype(bool)].head(10)
    failures = holdout[(holdout.model == "USER_PROFILE") & ~holdout.hit_at_10.astype(bool)].head(10)
    success_lines = "\n".join(f"- `{r.synthetic_user_id}`: 숨김 `{r.hidden_title}`을 rank {r.first_hit_rank}에서 복원" for r in successes.itertuples(index=False)) or "- Hit@10 성공 사례 없음"
    failure_lines = "\n".join(f"- `{r.synthetic_user_id}`: 숨김 `{r.hidden_title}`이 Top 10에 없음" for r in failures.itertuples(index=False)) or "- 실패 사례 없음"
    score = recommendations.personalized_score
    comparison = {model: metric(metrics, model, "HitRate@10") for model in metrics.model.unique()}
    best_model = max(comparison, key=comparison.get)
    return f"""# LITCUT Kaggle 리뷰 사용자 기반 개인화 추천 오프라인 평가

> 실행일: 2026-08-15 (Asia/Seoul). Kaggle user_id는 `KAGGLE_SYNTHETIC` 오프라인 사용자로만 사용했으며 DB와 연결하지 않았다.

## A. 전체 Kaggle 리뷰 현황

- 리뷰: {len(raw_reviews):,}건
- 고유 user_id: {raw_reviews.user_id.nunique():,}명
- 고유 title: {raw_reviews.title.nunique():,}개
- user_id/title/overall_score 결측: {int(raw_reviews.user_id.eq('').sum())}/{int(raw_reviews.title.eq('').sum())}/{int(raw_reviews.overall_score.eq('').sum())}

## B. 고유 사용자 수

- 원본: {raw_reviews.user_id.nunique():,}명
- 현재 389개 드라마에 1건 이상 매핑 성공: {interactions.synthetic_user_id.nunique():,}명
- 원본 ID는 출력하지 않고 SHA-256 기반 16자리 source hash와 순번 synthetic ID만 기록했다.

## C. 사용자별 평가 작품 수 분포

- 원본 1작품: {int((raw_counts == 1).sum()):,}명
- 원본 2작품: {int((raw_counts == 2).sum()):,}명
- 원본 3작품: {int((raw_counts == 3).sum()):,}명
- 원본 4작품: {int((raw_counts == 4).sum()):,}명
- 원본 5작품 이상: {int((raw_counts >= 5).sum()):,}명
- 원본 10작품 이상: {int((raw_counts >= 10).sum()):,}명
- 매핑 후 2작품 이상: {int((mapped_counts >= 2).sum()):,}명
- 매핑 후 5작품 이상: {int((mapped_counts >= 5).sum()):,}명
- 매핑 후 10작품 이상: {int((mapped_counts >= 10).sum()):,}명

## D. LITCUT/TMDB 매핑 성공 리뷰 수

- 전체 리뷰: {stats['total_reviews']:,}건
- 매핑 성공: {stats['mapped_reviews']:,}건
- 매핑 실패: {stats['unmapped_reviews']:,}건
- 매핑 성공률: {stats['mapped_reviews']/stats['total_reviews']*100:.2f}%
- 사용자×작품 중복 리뷰: {stats['duplicate_user_content_rows']}건
- 중복이 생기면 timestamp가 없으므로 평균 overall_score로 한 interaction으로 정규화한다.

## E. 개인화 가능한 사용자 수

- positive interaction 1개 이상: {int((positive_counts >= 1).sum()):,}명
- positive 5개 이상 hold-out 가능: {int((positive_counts >= 5).sum()):,}명
- 이번 positive threshold 6.0은 전체 매핑 interaction {len(interactions):,}건 중 {int(interactions.profile_eligible.astype(bool).sum()):,}건을 유지한다.

## F. Rating → Weight 정책

- 9.0~10.0 STRONG_LIKE: 1.00
- 8.0~8.9 LIKE: 0.80
- 7.0~7.9 MILD_LIKE: 0.50
- 6.0~6.9 WEAK_POSITIVE: 0.25
- 6.0 미만 LOW_SCORE_EXCLUDED: 0.00
- 평균 평점은 {pd.to_numeric(raw_reviews.overall_score).mean():.2f}이고 이 기준은 매핑 interaction의 {interactions.profile_eligible.astype(bool).mean()*100:.2f}%를 positive로 유지하므로 조정하지 않았다.

## G. 사용자 프로필 생성 방법

- 기존 드라마 weighted TF-IDF와 개인화 열 multiplier를 그대로 재사용했다.
- `Σ(vector × rating weight × feature quality) / Σ(weight)` 후 L2 정규화했다.
- 낮은 평점은 positive profile에서 제외하지만 이미 본 콘텐츠로 추천 후보에서 제외했다.

## H. Sparse / Limited / Evaluable / Rich 사용자 수

- SPARSE: {quality_counts.get('SPARSE', 0):,}명
- LIMITED: {quality_counts.get('LIMITED', 0):,}명
- EVALUATABLE: {quality_counts.get('EVALUATABLE', 0):,}명
- RICH_PROFILE: {quality_counts.get('RICH_PROFILE', 0):,}명

## I. Hold-out 평가 대상 사용자 수

- positive 작품 5개 이상: {holdout.synthetic_user_id.nunique():,}명
- 사용자별 positive interaction을 seed {SEED}로 80% TRAIN / 20% TEST 분리했다.
- TEST vector는 profile에서 제외하고 추천 후보에는 유지했다.

## J. USER_PROFILE 평가 지표

- HitRate@5: {metric(metrics,'USER_PROFILE','HitRate@5'):.4f}
- HitRate@10: {metric(metrics,'USER_PROFILE','HitRate@10'):.4f}
- Recall@5: {metric(metrics,'USER_PROFILE','Recall@5'):.4f}
- Recall@10: {metric(metrics,'USER_PROFILE','Recall@10'):.4f}
- Precision@5: {metric(metrics,'USER_PROFILE','Precision@5'):.4f}
- Precision@10: {metric(metrics,'USER_PROFILE','Precision@10'):.4f}
- MRR@10: {metric(metrics,'USER_PROFILE','MRR@10'):.4f}
- NDCG@10: {metric(metrics,'USER_PROFILE','NDCG@10'):.4f}

HitRate는 사용자별 하나 이상 적중 비율, Recall은 숨긴 작품 중 복원 비율, Precision은 추천 K개 중 적중 비율, MRR은 첫 적중 역순위, NDCG는 상위 적중에 더 큰 값을 준다.

## K. POPULARITY_BASELINE 평가 지표

- HitRate@5: {metric(metrics,'POPULARITY_BASELINE','HitRate@5'):.4f}
- HitRate@10: {metric(metrics,'POPULARITY_BASELINE','HitRate@10'):.4f}
- Recall@10: {metric(metrics,'POPULARITY_BASELINE','Recall@10'):.4f}
- MRR@10: {metric(metrics,'POPULARITY_BASELINE','MRR@10'):.4f}
- NDCG@10: {metric(metrics,'POPULARITY_BASELINE','NDCG@10'):.4f}

## L. CONTENT_NEAREST_BASELINE 평가 지표

- HitRate@5: {metric(metrics,'CONTENT_NEAREST_BASELINE','HitRate@5'):.4f}
- HitRate@10: {metric(metrics,'CONTENT_NEAREST_BASELINE','HitRate@10'):.4f}
- Recall@10: {metric(metrics,'CONTENT_NEAREST_BASELINE','Recall@10'):.4f}
- MRR@10: {metric(metrics,'CONTENT_NEAREST_BASELINE','MRR@10'):.4f}
- NDCG@10: {metric(metrics,'CONTENT_NEAREST_BASELINE','NDCG@10'):.4f}

## M. 모델별 성능 비교

- HitRate@10 최고 모델: **{best_model}** ({comparison[best_model]:.4f})
- 비교값: {comparison}
- USER_PROFILE이 baseline보다 높은지는 지표 결과를 기준으로 판단하며 synthetic 결과를 실제 LITCUT 성능으로 확대 해석하지 않는다.

## N. 사용자별 추천 다양성

- synthetic ID 순 첫 100명의 Top-10 pairwise Jaccard 평균: {jac_mean:.4f}
- 중앙값: {jac_median:.4f}
- 최대: {jac_max:.4f}

## O. Personalized Score 분포

- 전체 추천: {len(recommendations):,}건
- 평균: {score.mean():.4f}
- 중앙값: {score.median():.4f}
- 최소: {score.min():.4f}
- 최대: {score.max():.4f}
- Top-1 평균: {recommendations[recommendations['rank']==1].personalized_score.mean():.4f}
- 낮은 점수를 제거하지 않았다. 실제 feedback이 축적된 후 0.10 전후 threshold를 재검토한다.

## P. 대표 사용자 10명의 입력 작품

## Q. 대표 사용자 10명의 Top 5 추천

{chr(10).join(rep_lines)}

## R. 추천 성공 사례

{success_lines}

## S. 추천 실패 사례

{failure_lines}

## T. 현재 데이터의 한계

- 10,625리뷰 중 현재 추천 카탈로그와 연결되는 리뷰는 {stats['mapped_reviews']:,}건뿐이다.
- 드라마 유형이 대부분 일반 `Drama`라 synopsis와 인물 feature 의존도가 높다.
- Hold-out의 미관측 작품이 반드시 당시 사용자가 실제로 원한 추천 후보였다는 보장은 없다.
- 기존 TMDB_CANDIDATE 드라마 59건은 전수 검증 등급이 아니다.

## U. 실제 LITCUT 사용자 적용 시 주의사항

- Kaggle synthetic ID를 LITCUT user_id와 연결하거나 DB에 저장하면 안 된다.
- Kaggle 평점 행동과 실제 LITCUT 시청 상태의 의미가 다르므로 weight를 그대로 운영에 복사하지 않는다.
- 실제 데이터에서는 시간 순 split과 최신 취향 변화, 노출 편향을 별도로 검증해야 한다.

## V. 다음 단계 권장사항

1. 모델별 hold-out 결과에 따라 synopsis/인물 가중치와 rating threshold를 조정한다.
2. 매핑되지 않은 인기 리뷰 작품을 안전 검증해 평가 카탈로그 범위를 늘린다.
3. 실제 LITCUT 상호작용이 생기면 별도 cohort에서 재평가한다.
4. 실제 사용자 검증 전에는 recommendation DB 연동이나 감정 가중치를 진행하지 않는다.
"""


def run(top_n: int = 10) -> tuple[pd.DataFrame, pd.DataFrame]:
    if top_n != 10:
        raise ValueError("Hold-out metrics are defined for Top 5/10; use --top-n 10")
    interactions, stats = build_kaggle_synthetic_users(INTERACTION_PATH)
    features = pd.read_csv(FEATURE_PATH, dtype=str, keep_default_na=False)
    frame = features[features.content_type == "DRAMA"].reset_index(drop=True)
    matrix, _, names = fit_weighted_tfidf(frame)
    matrix = personalization_matrix(matrix, names, "DRAMA")
    qualities = feature_quality(frame)
    profiles, recommendations = full_profiles_and_recommendations(interactions, frame, matrix, names, qualities, top_n)
    holdout, metrics, recs = evaluate_models(interactions, frame, matrix, names, qualities)
    raw_reviews = pd.read_csv(ROOT / "recommendation/data/processed/reviews_processed.csv", dtype=str, keep_default_na=False)

    seen = set(zip(interactions.synthetic_user_id, interactions.tmdb_id.astype(str)))
    if any((r.synthetic_user_id, str(r.recommended_tmdb_id)) in seen for r in recommendations.itertuples(index=False)):
        raise ValueError("Rated content leaked into full recommendations")
    if not set(recommendations.recommended_mapping_status).issubset({"MATCHED_HIGH", "TMDB_CANDIDATE"}):
        raise ValueError("Mapping status was not preserved")
    if recommendations.duplicated(["synthetic_user_id", "rank"]).any():
        raise ValueError("Duplicate user rank")
    if not (recommendations.groupby("synthetic_user_id")["rank"].nunique() == top_n).all():
        raise ValueError("Incomplete Top-N recommendations")

    profiles.to_csv(PROFILE_PATH, index=False, encoding="utf-8-sig")
    recommendations.to_csv(RECOMMENDATION_PATH, index=False, encoding="utf-8-sig")
    holdout.to_csv(HOLDOUT_PATH, index=False, encoding="utf-8-sig")
    metrics.to_csv(METRICS_PATH, index=False, encoding="utf-8-sig")
    REPORT_PATH.write_text(build_report(raw_reviews, interactions, stats, profiles, recommendations, holdout, metrics, recs), encoding="utf-8")
    print(f"users={profiles.synthetic_user_id.nunique()} recommendations={len(recommendations)} holdout_users={holdout.synthetic_user_id.nunique()}")
    return recommendations, metrics


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--top-n", type=int, default=10)
    args = parser.parse_args()
    run(args.top_n)


if __name__ == "__main__":
    main()
