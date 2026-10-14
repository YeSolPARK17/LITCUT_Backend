"""Regression tests for the controlled rating-weight experiment."""

from __future__ import annotations

import unittest

import pandas as pd

from build_content_features import ROOT
from evaluate_kaggle_personalization import split_holdout
from tune_rating_weights import EXPERIMENTS, experiment_weight, file_sha256


class RatingWeightTuningTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.interactions = pd.read_csv(
            ROOT / "recommendation/output/kaggle_synthetic_user_interactions.csv",
            dtype={"tmdb_id": str},
        )

    def test_requested_weight_combinations_are_applied(self) -> None:
        expected = {
            "W0_BASELINE": (1.0, 0.8, 0.5, 0.25),
            "W1_HIGH_EMPHASIS": (1.0, 0.7, 0.35, 0.1),
            "W2_STRONG_ONLY": (1.0, 0.6, 0.2, 0.0),
            "W3_GENTLE": (1.0, 0.85, 0.65, 0.4),
            "W4_TOP_HEAVY": (1.0, 0.55, 0.15, 0.05),
        }
        actual = {e["experiment_id"]: (e["w9"], e["w8"], e["w7"], e["w6"]) for e in EXPERIMENTS}
        for experiment_id, weights in expected.items():
            self.assertEqual(actual[experiment_id], weights)

    def test_higher_rating_has_greater_influence(self) -> None:
        for experiment in EXPERIMENTS:
            self.assertGreater(experiment_weight(9.0, experiment), experiment_weight(7.0, experiment))

    def test_zero_weight_interaction_is_excluded(self) -> None:
        strong_only = next(e for e in EXPERIMENTS if e["experiment_id"] == "W2_STRONG_ONLY")
        self.assertEqual(experiment_weight(6.9, strong_only), 0.0)
        self.assertGreater(experiment_weight(7.0, strong_only), 0.0)

    def test_train_test_split_is_fixed_and_leak_free(self) -> None:
        first, second = split_holdout(self.interactions), split_holdout(self.interactions)
        self.assertEqual(len(first), 73)
        self.assertEqual(first.keys(), second.keys())
        for user_id in first:
            train_a, test_a = first[user_id]
            train_b, test_b = second[user_id]
            self.assertEqual(set(train_a.tmdb_id), set(train_b.tmdb_id))
            self.assertEqual(set(test_a.tmdb_id), set(test_b.tmdb_id))
            self.assertFalse(set(train_a.tmdb_id) & set(test_a.tmdb_id))

    def test_content_features_remain_unchanged_during_weight_calculation(self) -> None:
        path = ROOT / "recommendation/output/content_features.csv"
        before = file_sha256(path)
        for experiment in EXPERIMENTS:
            for score in (5.0, 6.0, 7.0, 8.0, 9.0, 10.0):
                experiment_weight(score, experiment)
        self.assertEqual(file_sha256(path), before)

    def test_seen_exclusion_policy_is_preserved_in_existing_results(self) -> None:
        recommendations = pd.read_csv(
            ROOT / "recommendation/output/kaggle_user_personalized_recommendations.csv",
            dtype={"recommended_tmdb_id": str},
        )
        seen = set(zip(self.interactions.synthetic_user_id, self.interactions.tmdb_id.astype(str)))
        self.assertFalse(any(
            (row.synthetic_user_id, str(row.recommended_tmdb_id)) in seen
            for row in recommendations.itertuples(index=False)
        ))


if __name__ == "__main__":
    unittest.main()
