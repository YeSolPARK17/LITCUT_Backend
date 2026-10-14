"""Structural tests for the offline content recommender."""

from __future__ import annotations

import unittest

from build_content_features import build_content_features
from content_recommender import feature_quality, recommend_for_frame, weighted_tfidf


class ContentRecommenderTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.features = build_content_features()

    def test_expected_content_counts_and_ids(self) -> None:
        self.assertEqual(len(self.features), 593)
        self.assertEqual((self.features.content_type == "MOVIE").sum(), 204)
        self.assertEqual((self.features.content_type == "DRAMA").sum(), 389)
        self.assertFalse(self.features.tmdb_id.eq("").any())
        self.assertFalse(self.features.duplicated(["content_type", "tmdb_id"]).any())

    def test_feature_matrices_are_nonempty(self) -> None:
        for content_type in ("MOVIE", "DRAMA"):
            frame = self.features[self.features.content_type == content_type].reset_index(drop=True)
            matrix, vocab = weighted_tfidf(frame)
            self.assertEqual(matrix.shape[0], len(frame))
            self.assertGreater(matrix.shape[1], 0)
            self.assertTrue(all(size > 0 for size in vocab.values()))
            self.assertTrue((matrix.getnnz(axis=1) > 0).all())
            quality = feature_quality(frame)
            self.assertTrue(((quality > 0) & (quality <= 1)).all())

    def test_top_n_is_sorted_same_type_and_excludes_self(self) -> None:
        frame = self.features[self.features.content_type == "DRAMA"].head(25).reset_index(drop=True)
        results, _ = recommend_for_frame(frame, 10, "TEST")
        self.assertEqual(len(results), 250)
        self.assertFalse((results.source_tmdb_id == results.recommended_tmdb_id).any())
        self.assertTrue((results.source_type == results.recommended_type).all())
        for _, group in results.groupby("source_tmdb_id"):
            self.assertEqual(group["rank"].tolist(), list(range(1, 11)))
            self.assertEqual(group.similarity_score.tolist(), sorted(group.similarity_score, reverse=True))


if __name__ == "__main__":
    unittest.main()
