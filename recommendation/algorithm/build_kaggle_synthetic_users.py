"""Convert Kaggle review users into isolated offline-only synthetic interactions."""

from __future__ import annotations

import hashlib
from pathlib import Path

import pandas as pd

from build_content_features import ROOT


REVIEWS_PATH = ROOT / "recommendation/data/processed/reviews_processed.csv"
FEATURE_PATH = ROOT / "recommendation/output/content_features.csv"
OUTPUT_PATH = ROOT / "recommendation/output/kaggle_synthetic_user_interactions.csv"
POSITIVE_THRESHOLD = 6.0


def rating_policy(score: float) -> tuple[str, float, bool]:
    if score >= 9.0:
        return "STRONG_LIKE", 1.00, True
    if score >= 8.0:
        return "LIKE", 0.80, True
    if score >= 7.0:
        return "MILD_LIKE", 0.50, True
    if score >= POSITIVE_THRESHOLD:
        return "WEAK_POSITIVE", 0.25, True
    return "LOW_SCORE_EXCLUDED", 0.00, False


def profile_quality(mapped_count: int) -> str:
    if mapped_count >= 10:
        return "RICH_PROFILE"
    if mapped_count >= 5:
        return "EVALUATABLE"
    if mapped_count >= 2:
        return "LIMITED"
    return "SPARSE"


def safe_source_hash(raw_user_id: str) -> str:
    return hashlib.sha256(f"LITCUT_KAGGLE_OFFLINE:{raw_user_id}".encode("utf-8")).hexdigest()[:16]


def prepare_interactions(reviews: pd.DataFrame, features: pd.DataFrame) -> tuple[pd.DataFrame, dict[str, int]]:
    raw = reviews.copy()
    raw["overall_score_numeric"] = pd.to_numeric(raw["overall_score"], errors="coerce")
    valid = raw[(raw.user_id != "") & (raw.normalized_title != "") & raw.overall_score_numeric.notna()].copy()
    dramas = features[features.content_type == "DRAMA"].copy()
    if dramas.normalized_title.duplicated().any():
        raise ValueError("Eligible drama normalized_title is not unique")
    catalog = dramas.set_index("normalized_title")
    valid["mapped"] = valid.normalized_title.isin(catalog.index)
    mapped = valid[valid.mapped].copy()
    duplicate_count = len(mapped) - len(mapped.drop_duplicates(["user_id", "normalized_title"]))
    # Mean is stable when timestamps are unavailable and prevents duplicate interactions.
    deduplicated = mapped.groupby(["user_id", "normalized_title"], as_index=False, sort=True).agg(
        overall_score=("overall_score_numeric", "mean"), title=("title", "first")
    )
    users = sorted(deduplicated.user_id.unique())
    synthetic_ids = {raw_id: f"KAGGLE_USER_{index:06d}" for index, raw_id in enumerate(users, 1)}
    rows = []
    for item in deduplicated.itertuples(index=False):
        content = catalog.loc[item.normalized_title]
        preference, weight, eligible = rating_policy(float(item.overall_score))
        rows.append({
            "synthetic_user_id": synthetic_ids[item.user_id],
            "source_user_hash": safe_source_hash(item.user_id),
            "tmdb_id": str(content.tmdb_id), "title": content.kaggle_title,
            "normalized_title": item.normalized_title, "overall_score": round(float(item.overall_score), 4),
            "preference_class": preference, "interaction_weight": weight,
            "mapping_status": content.mapping_status, "profile_eligible": eligible,
            "user_source": "KAGGLE_SYNTHETIC",
        })
    output = pd.DataFrame(rows)
    counts = output.groupby("synthetic_user_id").tmdb_id.nunique()
    output["profile_quality"] = output.synthetic_user_id.map(counts.map(profile_quality))
    stats = {
        "total_reviews": len(raw), "valid_reviews": len(valid),
        "mapped_reviews": len(mapped), "unmapped_reviews": len(valid) - len(mapped),
        "mapped_users": deduplicated.user_id.nunique(), "duplicate_user_content_rows": duplicate_count,
    }
    return output, stats


def build_kaggle_synthetic_users(output_path: Path = OUTPUT_PATH) -> tuple[pd.DataFrame, dict[str, int]]:
    reviews = pd.read_csv(REVIEWS_PATH, dtype=str, keep_default_na=False)
    features = pd.read_csv(FEATURE_PATH, dtype=str, keep_default_na=False)
    interactions, stats = prepare_interactions(reviews, features)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    interactions.to_csv(output_path, index=False, encoding="utf-8-sig")
    return interactions, stats


if __name__ == "__main__":
    frame, summary = build_kaggle_synthetic_users()
    print(f"interactions={len(frame)} users={frame.synthetic_user_id.nunique()} stats={summary}")
