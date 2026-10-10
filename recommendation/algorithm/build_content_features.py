"""Build one deterministic recommendation-feature row per mapped content item."""

from __future__ import annotations

import ast
from collections import defaultdict
from pathlib import Path
from typing import Iterable

import pandas as pd


ROOT = Path(__file__).resolve().parents[2]
MAPPING_PATH = ROOT / "recommendation/mapping/content_mapping.csv"
MOVIE_PATH = ROOT / "recommendation/data/processed/Koreanmovie_review_processed.csv"
DRAMA_PATH = ROOT / "recommendation/data/processed/korean_drama_processed.csv"
ACTOR_PATH = ROOT / "recommendation/data/processed/wiki_actors_processed.csv"
VALIDATION_PATH = ROOT / "recommendation/mapping/drama_alt_title_high_full_validation.csv"
OUTPUT_PATH = ROOT / "recommendation/output/content_features.csv"


def clean(value: object) -> str:
    if value is None or pd.isna(value):
        return ""
    return " ".join(str(value).strip().split())


def list_text(value: object) -> str:
    """Flatten Python-list-like cells without leaking brackets and quotes."""
    text = clean(value)
    if not text:
        return ""
    try:
        parsed = ast.literal_eval(text)
    except (ValueError, SyntaxError):
        return text
    if isinstance(parsed, (list, tuple, set)):
        return " ".join(clean(item) for item in parsed if clean(item))
    return clean(parsed)


def unique_join(values: Iterable[object], limit: int | None = None, separator: str = " ") -> str:
    seen: set[str] = set()
    output: list[str] = []
    for value in values:
        text = clean(value)
        if text and text not in seen:
            seen.add(text)
            output.append(text)
            if limit and len(output) >= limit:
                break
    return separator.join(output)


def aggregate_reviews(values: Iterable[object], max_reviews: int = 5, per_review_chars: int = 600, total_chars: int = 2500) -> str:
    """Use the first five unique non-empty reviews, with stable length caps."""
    selected: list[str] = []
    seen: set[str] = set()
    for value in values:
        text = clean(value)
        if not text or text in seen:
            continue
        seen.add(text)
        selected.append(text[:per_review_chars])
        if len(selected) >= max_reviews:
            break
    return " ".join(selected)[:total_chars]


def movie_key(normalized_title: object, year: object, director: object) -> str:
    return f"{clean(normalized_title)}|{clean(year)[:4]}|{clean(director).lower()}"


def mapping_confidence(status: str) -> str:
    return "VERIFIED_HIGH" if status == "MATCHED_HIGH" else "TMDB_CANDIDATE"


def build_movie_features(mapping: pd.DataFrame, raw: pd.DataFrame) -> list[dict[str, object]]:
    raw = raw.copy()
    raw["release_year"] = raw["OPN_DE"].astype(str).str.extract(r"((?:18|19|20|21)\d{2})", expand=False).fillna("")
    raw["_key"] = [movie_key(t, y, d) for t, y, d in zip(raw["normalized_title"], raw["release_year"], raw["DRCTR_NM"])]
    grouped = {key: group for key, group in raw.groupby("_key", sort=False)}
    rows: list[dict[str, object]] = []
    for item in mapping.itertuples(index=False):
        key = movie_key(item.normalized_title, item.kaggle_year, item.kaggle_director)
        group = grouped.get(key)
        if group is None:
            raise ValueError(f"Movie metadata join failed: {item.kaggle_title} ({item.kaggle_year})")
        first = group.iloc[0]
        genres = unique_join(group["GENRE_NM"].tolist() + [list_text(first.get("genre_list", ""))], separator=" | ")
        rows.append({
            "source": "movie",
            "content_type": "MOVIE",
            "kaggle_id": "",
            "kaggle_title": clean(item.kaggle_title),
            "normalized_title": clean(item.normalized_title),
            "tmdb_id": str(item.tmdb_id),
            "release_year": clean(item.kaggle_year),
            "mapping_status": clean(item.match_status),
            "mapping_confidence": mapping_confidence(clean(item.match_status)),
            "genres": genres,
            "director": unique_join(group["DRCTR_NM"], limit=3, separator=" | "),
            "country": unique_join(group["NLTY_NM"], limit=3, separator=" | "),
            "rating": unique_join(group["GRAD_NM"], limit=3, separator=" | "),
            "company": unique_join(group["MAKR_NM"], limit=5, separator=" | "),
            "review_text": aggregate_reviews(group["review"]),
            "synopsis": "", "screenwriter": "", "org_net": "", "actors": "", "roles": "",
        })
    return rows


def build_drama_features(mapping: pd.DataFrame, raw: pd.DataFrame, actors: pd.DataFrame, validation: pd.DataFrame) -> list[dict[str, object]]:
    drama_by_id = raw.drop_duplicates("kdrama_id").set_index("kdrama_id", drop=False)
    actor_groups: dict[str, pd.DataFrame] = {key: group for key, group in actors.groupby("normalized_drama_title", sort=False)}
    validated_cast = validation.set_index("kdrama_id")["top_cast"].to_dict()
    rows: list[dict[str, object]] = []
    for item in mapping.itertuples(index=False):
        if item.kaggle_id not in drama_by_id.index:
            raise ValueError(f"Drama metadata join failed: {item.kaggle_title} ({item.kaggle_id})")
        meta = drama_by_id.loc[item.kaggle_id]
        cast = actor_groups.get(clean(meta.get("normalized_title", "")))
        actor_names = unique_join(cast["actor_name"] if cast is not None else [], limit=15, separator=" | ")
        role_names = unique_join(cast["character_name"] if cast is not None else [], limit=15, separator=" | ")
        if not actor_names:
            actor_names = " | ".join(clean(validated_cast.get(item.kaggle_id, "")).split("|")[:15])
        rows.append({
            "source": "drama",
            "content_type": "DRAMA",
            "kaggle_id": clean(item.kaggle_id),
            "kaggle_title": clean(item.kaggle_title),
            "normalized_title": clean(item.normalized_title),
            "tmdb_id": str(item.tmdb_id),
            "release_year": clean(item.kaggle_year),
            "mapping_status": clean(item.match_status),
            "mapping_confidence": mapping_confidence(clean(item.match_status)),
            "genres": clean(meta.get("type", "")),
            "director": list_text(meta.get("director", "")),
            "country": clean(meta.get("country", "")),
            "rating": clean(meta.get("content_rt", "")),
            "company": "",
            "review_text": "",
            "synopsis": clean(meta.get("synopsis", "")),
            "screenwriter": list_text(meta.get("screenwriter", "")),
            "org_net": list_text(meta.get("org_net", "")),
            "actors": actor_names,
            "roles": role_names,
        })
    return rows


def build_content_features(output_path: Path = OUTPUT_PATH) -> pd.DataFrame:
    mapping = pd.read_csv(MAPPING_PATH, dtype=str, keep_default_na=False)
    eligible = mapping[(mapping["tmdb_id"] != "") & mapping["match_status"].isin(["MATCHED_HIGH", "TMDB_CANDIDATE"])].copy()
    movies = eligible[eligible["content_type"] == "MOVIE"]
    dramas = eligible[eligible["content_type"] == "DRAMA"]
    if (len(movies), len(dramas), len(eligible)) != (204, 389, 593):
        raise ValueError(f"Expected movie/drama/total 204/389/593, got {len(movies)}/{len(dramas)}/{len(eligible)}")
    duplicate_keys = eligible.duplicated(["content_type", "tmdb_id"], keep=False)
    if duplicate_keys.any():
        raise ValueError("Duplicate content_type + tmdb_id in eligible mapping")

    movie_raw = pd.read_csv(MOVIE_PATH, dtype=str, keep_default_na=False)
    drama_raw = pd.read_csv(DRAMA_PATH, dtype=str, keep_default_na=False)
    actor_raw = pd.read_csv(ACTOR_PATH, dtype=str, keep_default_na=False)
    validation = pd.read_csv(VALIDATION_PATH, dtype=str, keep_default_na=False)
    rows = build_movie_features(movies, movie_raw) + build_drama_features(dramas, drama_raw, actor_raw, validation)
    features = pd.DataFrame(rows)
    if features["tmdb_id"].eq("").any() or features["kaggle_title"].eq("").any():
        raise ValueError("Blank identifier/title in feature dataset")
    feature_columns = ["genres", "director", "country", "rating", "company", "review_text", "synopsis", "screenwriter", "org_net", "actors", "roles"]
    if features[feature_columns].fillna("").apply(lambda row: not any(clean(v) for v in row), axis=1).any():
        raise ValueError("Content with entirely empty recommendation features")
    output_path.parent.mkdir(parents=True, exist_ok=True)
    features.to_csv(output_path, index=False, encoding="utf-8-sig")
    return features


if __name__ == "__main__":
    frame = build_content_features()
    print(f"Wrote {len(frame)} content feature rows to {OUTPUT_PATH}")
