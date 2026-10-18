// Real recommender + real OpenAI. Watch history and content IDs are TEST fixtures.
require('../config/env').loadEnv();
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { recommendForUser } = require('../services/existingRecommendationService');
const { createHybridRecommender } = require('../services/hybridRecommendationService');
const root = path.resolve(__dirname, '..');

async function main() {
  const python = process.env.RECOMMENDATION_PYTHON || path.join(root, 'recommendation/.venv/bin/python');
  const features = process.env.RECOMMENDATION_FEATURE_PATH || path.join(root, 'recommendation/output/content_features.csv');
  const catalog = JSON.parse(execFileSync(python, [path.join(__dirname, 'load_demo_catalog.py'), features], { encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024 }));
  if (!catalog.length) throw new Error('No prepared drama synopsis data.');
  const seed = catalog.find((r) => r.tmdbId === '135897') || catalog[0];
  const userId = 'SMOKE_TEST_USER';
  const interactions = [{ user_id: userId, tmdb_id: seed.tmdbId, content_type: 'DRAMA', interaction_status: 'WATCHED' }];
  const rows = await recommendForUser({ userId, interactions });
  // Small real-model shortlist bounds the live smoke cost; production uses full DB catalog.
  const keys = new Set(rows.filter((r) => r.recommended_type === 'DRAMA' && catalog.some((c) => c.tmdbId === r.recommended_tmdb_id)).slice(0, 8).map((r) => r.recommended_tmdb_id));
  const run = createHybridRecommender({ recommend: async () => rows });
  console.log(`TEST ONLY: synthetic WATCHED record = ${seed.title}; contentId values are fixture IDs, not DB IDs.`);
  const result = await run({ userId, interactions, catalog: catalog.filter((c) => keys.has(c.tmdbId)),
    message: process.argv[2] || '퇴근 후 편안하게 볼 드라마를 추천해줘. 장르 제한은 없어.', limit: 3 });
  console.log(JSON.stringify(result, null, 2));
  if (result.type !== 'RECOMMENDATION' && !process.argv[2]) throw new Error('Default smoke did not return recommendations.');
}
main().catch((error) => { console.error(error.code || 'HYBRID_SMOKE_FAILED'); process.exitCode = 1; });
