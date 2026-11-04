const { execFile } = require('node:child_process');
const path = require('node:path');
const { OpenAiServiceError } = require('../../services/openAiChatService');
const root = path.resolve(__dirname, '../..');

// Caller supplies ONLY the authenticated user's records loaded by the backend.
function recommendForUser({ userId, interactions }, { env = process.env } = {}) {
  if (typeof userId !== 'string' || !userId || !Array.isArray(interactions) || interactions.length > 10000
      || interactions.some((r) => r.user_id !== userId || !/^\d+$/.test(r.tmdb_id)
        || !['MOVIE', 'DRAMA'].includes(r.content_type)
        || !['WATCHED', 'WATCHING', 'WANT_TO_WATCH', 'DROPPED', 'NOT_INTERESTED'].includes(r.interaction_status))) {
    throw new OpenAiServiceError('INVALID_INPUT', 'Supply one authenticated user and typed watch records.');
  }
  return new Promise((resolve, reject) => {
    const child = execFile(env.RECOMMENDATION_PYTHON || path.join(root, 'recommendation/.venv/bin/python'), [
      path.join(root, 'recommendation/algorithm/chat_recommendation_bridge.py'),
      env.RECOMMENDATION_FEATURE_PATH || path.join(root, 'recommendation/output/content_features.csv'),
    ], { timeout: 30000, maxBuffer: 4 * 1024 * 1024,
      // The offline model needs no API keys or DB credentials.
      env: { PATH: process.env.PATH, PYTHONIOENCODING: 'utf-8' } }, (error, stdout) => {
      if (error) return reject(new OpenAiServiceError('RECOMMENDER_UNAVAILABLE', 'Check Python environment and prepared feature CSV.'));
      try {
        const rows = JSON.parse(stdout);
        if (!Array.isArray(rows)) throw new Error();
        resolve(rows);
      } catch { reject(new OpenAiServiceError('RECOMMENDER_INVALID_OUTPUT', 'Invalid recommendation output.')); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ userId, interactions }));
  });
}
module.exports = { recommendForUser };
