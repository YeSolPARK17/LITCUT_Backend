"""Integration checks using the prepared real catalog and synthetic watch records."""
import unittest
from pathlib import Path
import pandas as pd
from chat_recommendation_bridge import recommend

FEATURES = Path(__file__).resolve().parents[1] / 'output/content_features.csv'


class BridgeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.frame = pd.read_csv(FEATURES, dtype=str).fillna('')
        cls.seed = cls.frame[cls.frame.content_type == 'DRAMA'].iloc[0].tmdb_id

    def payload(self):
        return dict(userId='test', interactions=[dict(user_id='test', tmdb_id=self.seed,
                    content_type='DRAMA', interaction_status='WATCHED')])

    def test_real_model_and_typed_exclusions(self):
        payload = self.payload()
        base = recommend(payload, FEATURES)
        self.assertTrue(base)
        self.assertTrue(all(r['recommended_type'] == 'DRAMA' for r in base))
        self.assertTrue(all(r['recommended_tmdb_id'] != self.seed for r in base))
        self.assertTrue(all(0 <= r['personalized_score'] <= 1 for r in base))
        top = base[0]['recommended_tmdb_id']
        # A movie with the same number must not exclude a TV result.
        payload['interactions'].append(dict(user_id='test', tmdb_id=top, content_type='MOVIE', interaction_status='NOT_INTERESTED'))
        again = recommend(payload, FEATURES)
        self.assertEqual(base, again)
        payload['interactions'][-1]['content_type'] = 'DRAMA'
        self.assertFalse(any(r['recommended_tmdb_id'] == top for r in recommend(payload, FEATURES)))

    def test_cold_start_and_owner(self):
        self.assertEqual(recommend(dict(userId='test', interactions=[]), FEATURES), [])
        payload = self.payload()
        payload['interactions'][0]['user_id'] = 'someone-else'
        with self.assertRaises(ValueError):
            recommend(payload, FEATURES)


if __name__ == '__main__':
    unittest.main()
