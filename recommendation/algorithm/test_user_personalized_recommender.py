"""Offline tests for separated user-profile recommendations."""

from __future__ import annotations

import unittest

import pandas as pd

from build_content_features import build_content_features
from content_recommender import fit_weighted_tfidf
from user_personalized_recommender import SYNTHETIC_USERS, build_synthetic_interactions, jaccard_by_user, recommend_profile
from user_profile_builder import INTERACTION_WEIGHTS, build_profiles_for_type, personalization_matrix


class UserPersonalizedRecommenderTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.features = build_content_features()
        cls.interactions = build_synthetic_interactions(cls.features)
        cls.profiles = []
        cls.frames = {}
        cls.matrices = {}
        for content_type in ("MOVIE", "DRAMA"):
            frame = cls.features[cls.features.content_type == content_type].reset_index(drop=True)
            matrix, _, names = fit_weighted_tfidf(frame)
            matrix = personalization_matrix(matrix, names, content_type)
            cls.frames[content_type], cls.matrices[content_type] = frame, matrix
            cls.profiles += build_profiles_for_type(cls.features, matrix, names, cls.interactions, SYNTHETIC_USERS, "SYNTHETIC_TEST", content_type)
        parts = [recommend_profile(p, cls.frames[p.content_type], cls.matrices[p.content_type], 10) for p in cls.profiles if p.vector is not None]
        cls.results = pd.concat(parts, ignore_index=True)

    def test_weight_policy_and_profile_separation(self) -> None:
        self.assertEqual(INTERACTION_WEIGHTS["WATCHED"], 1.0)
        self.assertEqual(INTERACTION_WEIGHTS["DROPPED"], 0.0)
        self.assertTrue(any(p.profile_type == "MOVIE_PROFILE" for p in self.profiles))
        self.assertTrue(any(p.profile_type == "DRAMA_PROFILE" for p in self.profiles))

    def test_cold_start_and_sparse(self) -> None:
        cold = [p for p in self.profiles if p.user_id == "USER_F_COLD_START"]
        self.assertEqual(len(cold), 2)
        self.assertTrue(all(p.profile_type == "COLD_START" and p.vector is None for p in cold))
        sparse = [p for p in self.profiles if p.user_id == "USER_E_SPARSE" and p.content_type == "DRAMA"][0]
        self.assertEqual(sparse.profile_quality, "SPARSE")
        self.assertEqual(sparse.interaction_count, 1)

    def test_seen_exclusion_type_and_top_n(self) -> None:
        interacted = set(zip(self.interactions.user_id, self.interactions.tmdb_id.astype(str)))
        self.assertFalse(any((r.user_id, str(r.recommended_tmdb_id)) in interacted for r in self.results.itertuples(index=False)))
        self.assertTrue(all(r.profile_type.split("_")[0] == r.recommended_type for r in self.results.itertuples(index=False)))
        self.assertTrue((self.results.groupby(["user_id", "profile_type"])["rank"].nunique() == 10).all())

    def test_users_receive_different_results(self) -> None:
        overlaps = jaccard_by_user(self.results)
        self.assertLess(overlaps.jaccard.mean(), 0.75)
        romance = set(self.results[self.results.user_id == "USER_A_ROMANCE"].recommended_tmdb_id)
        crime = set(self.results[self.results.user_id == "USER_B_CRIME"].recommended_tmdb_id)
        self.assertNotEqual(romance, crime)


if __name__ == "__main__":
    unittest.main()
