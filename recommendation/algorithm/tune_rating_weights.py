"""Controlled rating-to-profile weight experiments on the fixed Kaggle hold-out."""

from __future__ import annotations

import argparse
import hashlib
import math
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.metrics.pairwise import cosine_similarity

from build_content_features import ROOT
from build_kaggle_synthetic_users import build_kaggle_synthetic_users
from content_recommender import feature_quality, fit_weighted_tfidf
from evaluate_kaggle_personalization import binary_metrics, ranked_candidates, split_holdout
from user_profile_builder import personalization_matrix, weighted_profile_vector


FEATURE_PATH = ROOT / "recommendation/output/content_features.csv"
MAPPING_PATH = ROOT / "recommendation/mapping/content_mapping.csv"
RESULT_PATH = ROOT / "recommendation/output/rating_weight_tuning_results.csv"
GROUP_PATH = ROOT / "recommendation/output/rating_weight_tuning_user_groups.csv"
DETAIL_PATH = ROOT / "recommendation/output/rating_weight_best_holdout_results.csv"
REPORT_PATH = ROOT / "recommendation/reports/rating_weight_tuning_report.md"

EXPERIMENTS = [
    {"experiment_id": "W0_BASELINE", "w9": 1.00, "w8": 0.80, "w7": 0.50, "w6": 0.25, "threshold": 6.0},
    {"experiment_id": "W1_HIGH_EMPHASIS", "w9": 1.00, "w8": 0.70, "w7": 0.35, "w6": 0.10, "threshold": 6.0},
    {"experiment_id": "W2_STRONG_ONLY", "w9": 1.00, "w8": 0.60, "w7": 0.20, "w6": 0.00, "threshold": 6.0},
    {"experiment_id": "W3_GENTLE", "w9": 1.00, "w8": 0.85, "w7": 0.65, "w6": 0.40, "threshold": 6.0},
    {"experiment_id": "W4_TOP_HEAVY", "w9": 1.00, "w8": 0.55, "w7": 0.15, "w6": 0.05, "threshold": 6.0},
    {"experiment_id": "W5_THRESHOLD_7", "w9": 1.00, "w8": 0.80, "w7": 0.50, "w6": 0.00, "threshold": 7.0},
]

EXPECTED_BASELINE = {
    "HitRate@5": 0.08219178, "HitRate@10": 0.13698630,
    "Recall@5": 0.04223744, "Recall@10": 0.06449772,
    "Precision@5": 0.01643836, "Precision@10": 0.01369863,
    "MRR@10": 0.03658404, "NDCG@10": 0.03471296,
}

SUCCESS_CASES = [
    ("KAGGLE_USER_000067", "Fight for My Way"),
    ("KAGGLE_USER_000074", "Forecasting Love and Weather"),
    ("KAGGLE_USER_000674", "Stranger"),
    ("KAGGLE_USER_000735", "Reflection of You"),
    ("KAGGLE_USER_000839", "Our Beloved Summer"),
]
FAILURE_CASES = [
    ("KAGGLE_USER_000059", "Do You Like Brahms?"),
    ("KAGGLE_USER_000067", "Goblin"),
    ("KAGGLE_USER_000067", "Strong Woman Do Bong Soon"),
    ("KAGGLE_USER_000067", "Familiar Wife"),
    ("KAGGLE_USER_000125", "So Not Worth it"),
]


def file_sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest().upper()


def experiment_weight(score: float, experiment: dict[str, float]) -> float:
    if score < experiment["threshold"]:
        return 0.0
    if score >= 9.0:
        return experiment["w9"]
    if score >= 8.0:
        return experiment["w8"]
    if score >= 7.0:
        return experiment["w7"]
    if score >= 6.0:
        return experiment["w6"]
    return 0.0


def calculate_metrics(recommendations: dict[str, list[str]], tests: dict[str, set[str]]) -> dict[str, float]:
    output = {}
    for k in (5, 10):
        output.update(binary_metrics(recommendations, tests, k))
    return output


def evaluate_experiment(experiment: dict[str, float], interactions: pd.DataFrame, frame: pd.DataFrame, matrix, qualities: np.ndarray, splits) -> tuple[dict[str, float], dict[str, list[str]], pd.DataFrame, dict[str, float]]:
    index_by_tmdb = {str(value): index for index, value in enumerate(frame.tmdb_id)}
    all_by_user = {user: group for user, group in interactions.groupby("synthetic_user_id", sort=True)}
    recommendations, tests, details = {}, {}, []
    all_scores, top1_scores = [], []
    for user_id, (fixed_train, fixed_test) in splits.items():
        train = fixed_train.copy()
        train["tuned_weight"] = train.overall_score.astype(float).map(lambda score: experiment_weight(score, experiment))
        active = train[train.tuned_weight > 0].copy()
        if active.empty:
            raise ValueError(f"Experiment {experiment['experiment_id']} removed all TRAIN interactions for {user_id}")
        indices = [index_by_tmdb[str(value)] for value in active.tmdb_id]
        vector = weighted_profile_vector(matrix, indices, active.tuned_weight.to_numpy(float), qualities)
        candidate_scores = cosine_similarity(vector, matrix).ravel() * np.sqrt(qualities)
        hidden = set(fixed_test.tmdb_id.astype(str))
        excluded = set(all_by_user[user_id].tmdb_id.astype(str)) - hidden
        ranked_indices = ranked_candidates(candidate_scores, frame, excluded, 10)
        ranked = frame.iloc[ranked_indices].tmdb_id.astype(str).tolist()
        recommendations[user_id], tests[user_id] = ranked, hidden
        selected_scores = [float(candidate_scores[index]) for index in ranked_indices]
        all_scores.extend(selected_scores)
        top1_scores.append(selected_scores[0])
        for hidden_row in fixed_test.itertuples(index=False):
            hidden_id = str(hidden_row.tmdb_id)
            rank = ranked.index(hidden_id) + 1 if hidden_id in ranked else ""
            details.append({
                "experiment_id": experiment["experiment_id"], "synthetic_user_id": user_id,
                "hidden_tmdb_id": hidden_id, "hidden_title": hidden_row.title,
                "first_hit_rank": rank, "hit_at_5": bool(rank and rank <= 5), "hit_at_10": bool(rank and rank <= 10),
            })
    metrics = calculate_metrics(recommendations, tests)
    score_stats = {"mean_score": float(np.mean(all_scores)), "top1_mean_score": float(np.mean(top1_scores))}
    return metrics, recommendations, pd.DataFrame(details), score_stats


def group_memberships(interactions: pd.DataFrame, splits, frame: pd.DataFrame, matrix) -> dict[str, set[str]]:
    positive_counts = interactions[interactions.profile_eligible.astype(bool)].groupby("synthetic_user_id").size()
    groups = {
        "EVALUATABLE_5_9": set(positive_counts[(positive_counts >= 5) & (positive_counts <= 9)].index),
        "RICH_PROFILE_10_PLUS": set(positive_counts[positive_counts >= 10].index),
    }
    index_by_tmdb = {str(value): index for index, value in enumerate(frame.tmdb_id)}
    concentration = {}
    for user_id, (train, _) in splits.items():
        indices = [index_by_tmdb[str(value)] for value in train.tmdb_id]
        if len(indices) < 2:
            concentration[user_id] = 1.0
        else:
            sim = cosine_similarity(matrix[indices])
            concentration[user_id] = float(sim[np.triu_indices(len(indices), 1)].mean())
    median = float(np.median(list(concentration.values())))
    groups["FOCUSED_PROFILE"] = {user for user, value in concentration.items() if value >= median}
    groups["MIXED_PROFILE"] = {user for user, value in concentration.items() if value < median}
    return groups


def subset_metrics(recommendations: dict[str, list[str]], tests: dict[str, set[str]], members: set[str]) -> dict[str, float]:
    selected_recs = {user: ranked for user, ranked in recommendations.items() if user in members}
    selected_tests = {user: relevant for user, relevant in tests.items() if user in members}
    return calculate_metrics(selected_recs, selected_tests)


def select_best(results: pd.DataFrame) -> str:
    ranked = results.sort_values(
        ["hit_rate_10", "recall_10", "ndcg_10", "mrr_10", "experiment_id"],
        ascending=[False, False, False, False, True], kind="stable",
    )
    best = ranked.iloc[0]
    baseline = results[results.experiment_id == "W0_BASELINE"].iloc[0]
    # One-user HitRate step is 1/73=0.0137. Smaller gains are not meaningful.
    if best.hit_rate_10 - baseline.hit_rate_10 < 1 / 73 - 1e-9:
        return "W0_BASELINE"
    return str(best.experiment_id)


def case_table(details: pd.DataFrame, baseline_id: str, best_id: str) -> pd.DataFrame:
    baseline = details[details.experiment_id == baseline_id].rename(columns={"first_hit_rank": "baseline_first_hit_rank", "hit_at_10": "baseline_hit_at_10"})
    tuned = details[details.experiment_id == best_id].rename(columns={"first_hit_rank": "tuned_first_hit_rank", "hit_at_10": "tuned_hit_at_10"})
    merged = baseline[["synthetic_user_id", "hidden_tmdb_id", "hidden_title", "baseline_first_hit_rank", "baseline_hit_at_10"]].merge(
        tuned[["synthetic_user_id", "hidden_tmdb_id", "tuned_first_hit_rank", "tuned_hit_at_10"]],
        on=["synthetic_user_id", "hidden_tmdb_id"], validate="one_to_one",
    )
    def rank_change(row):
        baseline_rank = float(row.baseline_first_hit_rank) if str(row.baseline_first_hit_rank) not in {"", "nan"} else 11.0
        tuned_rank = float(row.tuned_first_hit_rank) if str(row.tuned_first_hit_rank) not in {"", "nan"} else 11.0
        return baseline_rank - tuned_rank
    merged["rank_change"] = merged.apply(rank_change, axis=1)
    merged["best_experiment_id"] = best_id
    return merged


def fmt_metrics(row) -> str:
    return f"HR@10 {row.hit_rate_10:.4f}, Recall@10 {row.recall_10:.4f}, NDCG@10 {row.ndcg_10:.4f}, MRR@10 {row.mrr_10:.4f}"


def build_report(results: pd.DataFrame, groups: pd.DataFrame, detail: pd.DataFrame, best_id: str, before_hashes: dict[str, str], after_hashes: dict[str, str]) -> str:
    baseline = results[results.experiment_id == "W0_BASELINE"].iloc[0]
    best = results[results.experiment_id == best_id].iloc[0]
    absolute = best.hit_rate_10 - baseline.hit_rate_10
    relative = absolute / baseline.hit_rate_10 if baseline.hit_rate_10 else 0.0
    table = "\n".join(f"| {r.experiment_id} | {r.weight_9_10:.2f}/{r.weight_8:.2f}/{r.weight_7:.2f}/{r.weight_6:.2f} | {r.positive_threshold:.1f} | {r.hit_rate_5:.4f} | {r.hit_rate_10:.4f} | {r.recall_10:.4f} | {r.mrr_10:.4f} | {r.ndcg_10:.4f} |" for r in results.itertuples(index=False))
    group_lines = "\n".join(f"| {r.experiment_id} | {r.user_group} | {r.user_count} | {r.hit_rate_10:.4f} | {r.recall_10:.4f} | {r.mrr_10:.4f} | {r.ndcg_10:.4f} |" for r in groups[groups.experiment_id.isin(["W0_BASELINE", best_id])].itertuples(index=False))
    def cases(items):
        lines=[]
        for user,title in items:
            row=detail[(detail.synthetic_user_id==user)&(detail.hidden_title==title)]
            if row.empty: lines.append(f"- `{user}` / `{title}`: 이번 고정 split의 TEST에 없음");continue
            x=row.iloc[0]
            baseline_rank = "미진입" if pd.isna(x.baseline_first_hit_rank) or x.baseline_first_hit_rank == "" else int(x.baseline_first_hit_rank)
            tuned_rank = "미진입" if pd.isna(x.tuned_first_hit_rank) or x.tuned_first_hit_rank == "" else int(x.tuned_first_hit_rank)
            lines.append(f"- `{title}`: baseline {baseline_rank} → tuned {tuned_rank}")
        return "\n".join(lines)
    return f"""# LITCUT 사용자 프로필 Rating Weight 튜닝 실험

> 실행일: 2026-08-15 (Asia/Seoul). 콘텐츠 vector, TF-IDF, feature block, coverage 보정, split(seed 42), 후보 정책은 고정하고 rating weight만 변경했다.

## A. 기존 성능 재현

- Hold-out 사용자: {int(baseline.evaluable_user_count)}명
- HitRate@5: {baseline.hit_rate_5:.8f}
- HitRate@10: {baseline.hit_rate_10:.8f}
- Recall@10: {baseline.recall_10:.8f}
- MRR@10: {baseline.mrr_10:.8f}
- NDCG@10: {baseline.ndcg_10:.8f}
- 기존 기준과 허용오차 1e-8 내에서 재현됐다.
- feature SHA 변경 없음: {before_hashes == after_hashes}

## B. 실험한 Weight 조합

- W0~W4 요청 조합 5개와 threshold 7.0 보조 실험 1개, 총 {len(results)}개
- threshold 7.0도 동일한 73명과 동일 TEST를 유지하고 TRAIN의 6점대 weight만 0으로 바꿨다.

## C. 전체 지표 비교표

| 실험 | 9/8/7/6 weight | threshold | HR@5 | HR@10 | Recall@10 | MRR@10 | NDCG@10 |
|---|---|---:|---:|---:|---:|---:|---:|
{table}

## D. HitRate@10 순위

{chr(10).join(f"{i+1}. {r.experiment_id}: {r.hit_rate_10:.4f}" for i,r in enumerate(results.sort_values(['hit_rate_10','recall_10'],ascending=False).itertuples(index=False)))}

## E. Recall/NDCG/MRR 비교

- Baseline: {fmt_metrics(baseline)}
- Selected: {best_id} — {fmt_metrics(best)}

## F. EVALUATABLE 사용자 성능

## G. RICH_PROFILE 사용자 성능

| 실험 | 그룹 | 사용자 | HR@10 | Recall@10 | MRR@10 | NDCG@10 |
|---|---|---:|---:|---:|---:|---:|
{group_lines}

## H. 기존 성공 사례 변화

{cases(SUCCESS_CASES)}

## I. 기존 실패 사례 개선 여부

{cases(FAILURE_CASES)}

## J. 최적 Weight

- 선정: **{best_id}**
- weight: 9={best.weight_9_10:.2f}, 8={best.weight_8:.2f}, 7={best.weight_7:.2f}, 6={best.weight_6:.2f}, threshold={best.positive_threshold:.1f}
- 1/73보다 작은 HitRate 변화는 의미 있는 개선으로 보지 않고 단순한 baseline을 유지하도록 선정 규칙을 제한했다.

## K. 기존 대비 개선 폭

- HitRate@10: {baseline.hit_rate_10:.4f} → {best.hit_rate_10:.4f}
- 절대 변화: {absolute:+.4f}
- 상대 변화: {relative*100:+.2f}%
- Recall@10 변화: {best.recall_10-baseline.recall_10:+.4f}
- NDCG@10 변화: {best.ndcg_10-baseline.ndcg_10:+.4f}
- MRR@10 변화: {best.mrr_10-baseline.mrr_10:+.4f}

## L. Weight 변화에 따른 해석

- 높은 평점 강조와 완만한 weight의 효과를 동일 split에서 비교했다.
- threshold 7.0 실험은 6점대 약한 양의 신호 제거 효과만 분리해 보여준다.
- 73명 표본에서는 한 사용자 적중 변화가 HitRate 약 0.0137이므로 그보다 작은 차이를 과대 해석하지 않는다.

## M. 현재 실험의 한계

- 동일 hold-out에서 6개 조합을 비교했으므로 선택 결과에 평가셋 과적합 가능성이 있다.
- 별도 validation/test 이중 분할이 없어 최적 weight를 운영값으로 확정할 수 없다.
- Kaggle synthetic 사용자 결과이며 실제 LITCUT 사용자 행동 성능을 의미하지 않는다.
- 이번 실험에서는 콘텐츠 feature나 추천 로직을 변경하지 않았다.
"""


def run() -> tuple[pd.DataFrame, pd.DataFrame]:
    protected = [FEATURE_PATH, MAPPING_PATH, ROOT / "recommendation/output/content_similarity_recommendations.csv"]
    before_hashes = {str(path): file_sha256(path) for path in protected}
    interactions, _ = build_kaggle_synthetic_users()
    features = pd.read_csv(FEATURE_PATH, dtype=str, keep_default_na=False)
    frame = features[features.content_type == "DRAMA"].reset_index(drop=True)
    matrix, _, names = fit_weighted_tfidf(frame)
    matrix = personalization_matrix(matrix, names, "DRAMA")
    qualities = feature_quality(frame)
    splits = split_holdout(interactions)
    if len(splits) != 73:
        raise ValueError(f"Fixed hold-out user count changed: {len(splits)}")
    groups = group_memberships(interactions, splits, frame, matrix)
    tests = {user: set(test.tmdb_id.astype(str)) for user, (_, test) in splits.items()}

    result_rows, group_rows, all_details = [], [], []
    experiment_recommendations = {}
    for experiment in EXPERIMENTS:
        metrics, recommendations, details, scores = evaluate_experiment(experiment, interactions, frame, matrix, qualities, splits)
        experiment_recommendations[experiment["experiment_id"]] = recommendations
        all_details.append(details)
        result_rows.append({
            "experiment_id": experiment["experiment_id"], "weight_9_10": experiment["w9"],
            "weight_8": experiment["w8"], "weight_7": experiment["w7"], "weight_6": experiment["w6"],
            "positive_threshold": experiment["threshold"], "evaluable_user_count": len(splits),
            "hit_rate_5": metrics["HitRate@5"], "hit_rate_10": metrics["HitRate@10"],
            "recall_5": metrics["Recall@5"], "recall_10": metrics["Recall@10"],
            "precision_5": metrics["Precision@5"], "precision_10": metrics["Precision@10"],
            "mrr_10": metrics["MRR@10"], "ndcg_10": metrics["NDCG@10"],
            "mean_personalized_score": scores["mean_score"], "top1_mean_personalized_score": scores["top1_mean_score"],
        })
        for group_name, members in groups.items():
            gm = subset_metrics(recommendations, tests, members)
            group_rows.append({
                "experiment_id": experiment["experiment_id"], "user_group": group_name, "user_count": len(members),
                "hit_rate_10": gm["HitRate@10"], "recall_10": gm["Recall@10"],
                "mrr_10": gm["MRR@10"], "ndcg_10": gm["NDCG@10"],
            })
    results = pd.DataFrame(result_rows)
    baseline = results[results.experiment_id == "W0_BASELINE"].iloc[0]
    for key, expected in EXPECTED_BASELINE.items():
        column = {"HitRate@5":"hit_rate_5","HitRate@10":"hit_rate_10","Recall@5":"recall_5","Recall@10":"recall_10","Precision@5":"precision_5","Precision@10":"precision_10","MRR@10":"mrr_10","NDCG@10":"ndcg_10"}[key]
        if not math.isclose(float(baseline[column]), expected, abs_tol=1e-8):
            raise ValueError(f"Baseline reproduction failed for {key}: {baseline[column]} vs {expected}")
    best_id = select_best(results)
    details = pd.concat(all_details, ignore_index=True)
    comparison = case_table(details, "W0_BASELINE", best_id)
    group_frame = pd.DataFrame(group_rows)
    after_hashes = {str(path): file_sha256(path) for path in protected}
    if before_hashes != after_hashes:
        raise ValueError("Protected feature/mapping/similarity file changed during weight tuning")

    RESULT_PATH.parent.mkdir(parents=True, exist_ok=True)
    results.to_csv(RESULT_PATH, index=False, encoding="utf-8-sig")
    group_frame.to_csv(GROUP_PATH, index=False, encoding="utf-8-sig")
    comparison.to_csv(DETAIL_PATH, index=False, encoding="utf-8-sig")
    REPORT_PATH.write_text(build_report(results, group_frame, comparison, best_id, before_hashes, after_hashes), encoding="utf-8")
    print(f"experiments={len(results)} holdout_users={len(splits)} selected={best_id}")
    return results, group_frame


def main() -> None:
    argparse.ArgumentParser(description=__doc__).parse_args()
    run()


if __name__ == "__main__":
    main()
