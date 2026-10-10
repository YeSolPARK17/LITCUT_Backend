"""Leakage, grouping, weighting, and output tests for Kaggle synthetic users."""

from __future__ import annotations

import inspect
import unittest

import pandas as pd

import build_kaggle_synthetic_users as builder_module
import evaluate_kaggle_personalization as evaluator_module
from build_content_features import ROOT
from build_kaggle_synthetic_users import prepare_interactions, rating_policy
from evaluate_kaggle_personalization import HOLDOUT_PATH, RECOMMENDATION_PATH, split_holdout


class KagglePersonalizationTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.features = pd.read_csv(ROOT / "recommendation/output/content_features.csv", dtype=str, keep_default_na=False)
        cls.reviews = pd.read_csv(ROOT / "recommendation/data/processed/reviews_processed.csv", dtype=str, keep_default_na=False)
        cls.interactions, cls.stats = prepare_interactions(cls.reviews, cls.features)
        cls.recommendations = pd.read_csv(RECOMMENDATION_PATH, dtype={"recommended_tmdb_id": str})
        cls.holdout = pd.read_csv(HOLDOUT_PATH, dtype={"hidden_tmdb_id": str})

    def test_user_grouping_and_separation(self) -> None:
        mapping = self.interactions[["synthetic_user_id", "source_user_hash"]].drop_duplicates()
        self.assertFalse(mapping.synthetic_user_id.duplicated().any())
        self.assertFalse(mapping.source_user_hash.duplicated().any())
        self.assertEqual(self.interactions.synthetic_user_id.nunique(), 1882)

    def test_duplicate_user_content_is_averaged(self) -> None:
        drama_titles = set(self.features[self.features.content_type == "DRAMA"].normalized_title)
        source = self.reviews[self.reviews.normalized_title.isin(drama_titles)].iloc[0].copy()
        low, high = source.copy(), source.copy()
        low["overall_score"], high["overall_score"] = "2.0", "10.0"
        interactions, stats = prepare_interactions(pd.DataFrame([low, high]), self.features)
        self.assertEqual(len(interactions), 1)
        self.assertEqual(float(interactions.iloc[0].overall_score), 6.0)
        self.assertEqual(stats["duplicate_user_content_rows"], 1)

    def test_rating_weight_and_low_score_policy(self) -> None:
        self.assertEqual(rating_policy(9.0), ("STRONG_LIKE", 1.0, True))
        self.assertEqual(rating_policy(8.0), ("LIKE", 0.8, True))
        self.assertEqual(rating_policy(7.0), ("MILD_LIKE", 0.5, True))
        self.assertEqual(rating_policy(6.0), ("WEAK_POSITIVE", 0.25, True))
        self.assertEqual(rating_policy(5.9), ("LOW_SCORE_EXCLUDED", 0.0, False))

    def test_unmapped_excluded_and_mapping_status_preserved(self) -> None:
        self.assertEqual(self.stats["mapped_reviews"], 3240)
        self.assertEqual(self.stats["unmapped_reviews"], 7385)
        self.assertTrue(set(self.recommendations.recommended_mapping_status) <= {"MATCHED_HIGH", "TMDB_CANDIDATE"})

    def test_holdout_has_no_profile_leak_and_is_candidate(self) -> None:
        splits = split_holdout(self.interactions)
        self.assertEqual(len(splits), 73)
        catalog = set(self.features[self.features.content_type == "DRAMA"].tmdb_id.astype(str))
        for train, test in splits.values():
            self.assertFalse(set(train.tmdb_id.astype(str)) & set(test.tmdb_id.astype(str)))
            self.assertTrue(set(test.tmdb_id.astype(str)) <= catalog)

    def test_seen_content_excluded_and_top_n_sorted(self) -> None:
        seen = set(zip(self.interactions.synthetic_user_id, self.interactions.tmdb_id.astype(str)))
        self.assertFalse(any((row.synthetic_user_id, str(row.recommended_tmdb_id)) in seen for row in self.recommendations.itertuples(index=False)))
        self.assertFalse(self.recommendations.duplicated(["synthetic_user_id", "rank"]).any())
        self.assertTrue((self.recommendations.groupby("synthetic_user_id")["rank"].nunique() == 10).all())
        for _, group in self.recommendations.groupby("synthetic_user_id"):
            self.assertEqual(group.personalized_score.tolist(), sorted(group.personalized_score, reverse=True))

    def test_offline_modules_contain_no_db_write_statements(self) -> None:
        source = inspect.getsource(builder_module) + inspect.getsource(evaluator_module)
        for statement in ("INSERT INTO", "UPDATE user", "DELETE FROM", "CREATE TABLE", "ALTER TABLE", "DROP TABLE"):
            self.assertNotIn(statement, source.upper())


if __name__ == "__main__":
    unittest.main()
