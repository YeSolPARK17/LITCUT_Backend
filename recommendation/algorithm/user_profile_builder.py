"""Build separate movie/drama taste vectors from existing content vectors."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd
from scipy.sparse import csr_matrix
from sklearn.preprocessing import normalize

from build_content_features import clean
from content_recommender import feature_quality, pipe_set


# Values come from the live user_content_status.watch_status enum inspected on 2026-08-15.
INTERACTION_WEIGHTS = {
    "WATCHED": 1.00,
    "WATCHING": 0.75,
    "WANT_TO_WATCH": 0.35,
    "DROPPED": 0.00,
    "NOT_INTERESTED": 0.00,
}

PERSONALIZATION_FEATURE_MULTIPLIERS = {
    "MOVIE": {"genres": 1.40, "review_text": 1.20, "director": 1.00, "metadata": 0.40},
    "DRAMA": {"synopsis": 1.60, "people": 1.20, "org_net": 0.35, "metadata": 0.20},
}
PROFILE_STOPWORDS = {
    "a", "an", "and", "as", "at", "by", "for", "from", "he", "her", "his",
    "in", "is", "it", "of", "on", "she", "that", "the", "their", "to", "with",
}


@dataclass
class UserProfile:
    user_id: str
    user_source: str
    content_type: str
    profile_type: str
    interaction_count: int
    profile_quality: str
    vector: csr_matrix | None
    top_features: list[str]
    source_content_ids: list[str]
    source_content_titles: list[str]
    excluded_content_ids: set[str]
    preferred_genres: set[str]
    preferred_directors: set[str]
    preferred_actors: set[str]


def quality_label(count: int) -> str:
    if count == 0:
        return "COLD_START"
    if count == 1:
        return "SPARSE"
    if count <= 4:
        return "LIMITED"
    return "NORMAL"


def personalization_matrix(matrix: csr_matrix, feature_names: list[str], content_type: str) -> csr_matrix:
    """Reweight existing TF-IDF columns for user intent, without refitting features."""
    multipliers = PERSONALIZATION_FEATURE_MULTIPLIERS[content_type]
    column_weights = []
    for name in feature_names:
        block, token = name.split(":", 1)
        weight = multipliers[block]
        # The movie source labels most non-comedies simply as "드라마"; it is not
        # discriminative enough to dominate review semantics in a user profile.
        if content_type == "MOVIE" and block == "genres" and token == "드라마":
            weight = 0.15
        if content_type == "DRAMA" and block == "synopsis" and token in PROFILE_STOPWORDS:
            weight *= 0.05
        column_weights.append(weight)
    column_weights = np.array(column_weights, dtype=float)
    return normalize(matrix.multiply(column_weights), norm="l2", axis=1).tocsr()


def _top_features(vector: csr_matrix, names: list[str], limit: int = 10) -> list[str]:
    if vector.nnz == 0:
        return []
    dense = vector.toarray().ravel()
    indices = np.argsort(-dense, kind="stable")
    return [names[index] for index in indices[:limit] if dense[index] > 0]


def top_profile_features(vector: csr_matrix, names: list[str], limit: int = 10) -> list[str]:
    """Public feature-name extractor shared by offline profile evaluators."""
    return _top_features(vector, names, limit)


def weighted_profile_vector(matrix: csr_matrix, indices: list[int], weights: np.ndarray, qualities: np.ndarray) -> csr_matrix:
    """Create an L2-normalized weighted centroid from existing content rows."""
    if not indices or len(indices) != len(weights):
        raise ValueError("Profile indices/weights must be non-empty and aligned")
    effective_weights = np.asarray(weights, dtype=float) * qualities[indices]
    if effective_weights.sum() <= 0:
        raise ValueError("Profile must contain at least one positive effective weight")
    weighted = matrix[indices].multiply(effective_weights[:, None]).sum(axis=0) / effective_weights.sum()
    return normalize(csr_matrix(weighted), norm="l2")


def build_profiles_for_type(
    features: pd.DataFrame,
    matrix: csr_matrix,
    feature_names: list[str],
    interactions: pd.DataFrame,
    users: list[str],
    user_source: str,
    content_type: str,
) -> list[UserProfile]:
    frame = features[features.content_type == content_type].reset_index(drop=True)
    if len(frame) != matrix.shape[0]:
        raise ValueError("Feature frame and vector matrix row count differ")
    index_by_tmdb = {str(value): index for index, value in enumerate(frame.tmdb_id)}
    qualities = feature_quality(frame)
    profiles: list[UserProfile] = []
    for user_id in users:
        user_rows = interactions[interactions.user_id.astype(str) == str(user_id)].copy()
        excluded = {str(value) for value in user_rows.tmdb_id if clean(value)}
        typed = user_rows[user_rows.content_type == content_type].copy()
        typed["interaction_weight"] = typed.interaction_status.map(INTERACTION_WEIGHTS).fillna(0.0)
        positive = typed[(typed.interaction_weight > 0) & typed.tmdb_id.astype(str).isin(index_by_tmdb)].copy()
        count = len(positive)
        if count == 0:
            global_positive = interactions[(interactions.user_id.astype(str) == str(user_id)) & interactions.interaction_status.map(INTERACTION_WEIGHTS).fillna(0).gt(0)]
            cold = len(global_positive) == 0
            profiles.append(UserProfile(
                str(user_id), user_source, content_type,
                "COLD_START" if cold else f"NO_{content_type}_PROFILE",
                0, "COLD_START" if cold else "NO_PROFILE", None, [], [], [], excluded,
                set(), set(), set(),
            ))
            continue
        indices = [index_by_tmdb[str(value)] for value in positive.tmdb_id]
        weights = positive.interaction_weight.to_numpy(dtype=float)
        vector = weighted_profile_vector(matrix, indices, weights, qualities)
        source_rows = frame.iloc[indices]
        profiles.append(UserProfile(
            str(user_id), user_source, content_type, f"{content_type}_PROFILE", count,
            quality_label(count), vector, _top_features(vector, feature_names),
            source_rows.tmdb_id.astype(str).tolist(), source_rows.kaggle_title.tolist(), excluded,
            set().union(*(pipe_set(value) for value in source_rows.genres)) - {"drama", "드라마"},
            set().union(*(pipe_set(value) for value in source_rows.director)),
            set().union(*(pipe_set(value) for value in source_rows.actors)),
        ))
    return profiles


def profiles_to_frame(profiles: list[UserProfile]) -> pd.DataFrame:
    return pd.DataFrame([{
        "user_id": p.user_id, "user_source": p.user_source, "profile_type": p.profile_type,
        "content_type": p.content_type, "interaction_count": p.interaction_count,
        "profile_quality": p.profile_quality, "top_features": " | ".join(p.top_features),
        "source_content_ids": " | ".join(p.source_content_ids),
        "source_content_titles": " | ".join(p.source_content_titles),
    } for p in profiles])
