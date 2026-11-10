// Offline only. Reads DB/TMDB; writes one local artifact, never content or genre tables.
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createPreparedChatData, embeddingText, embeddingHash } = require('../services/chatPreparedData');
const { withTmdbDetails } = require('../services/recommendationMetadata');
const { embedTexts } = require('../services/openAiEmbeddingService');

async function prepareCatalog({ contents, env, fetchImpl = global.fetch, embed = embedTexts }) {
  if (!env.TMDB_API_KEY?.trim() || !env.OPENAI_API_KEY?.trim()) throw Error('BATCH_KEYS_REQUIRED');
  if (!contents.length || contents.length > 2000) throw Error('BATCH_CATALOG_SIZE');
  const output = [];
  for (const c of contents) {
    const kind = c.contentType === 'MOVIE' ? 'movie' : 'tv';
    const url = new URL(`https://api.themoviedb.org/3/${kind}/${c.tmdbId}`);
    url.searchParams.set('api_key', env.TMDB_API_KEY);
    url.searchParams.set('language', 'ko-KR');
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw Error('BATCH_TMDB_FAILED');
    const d = await response.json();
    const value = withTmdbDetails(c, { source: 'TMDB', content: { contentId: d.id,
      contentType: c.contentType, overview: d.overview, genres: d.genres,
      productionCountries: d.production_countries, runtime: d.runtime ?? null,
      episodeRunTime: d.episode_run_time } });
    value.tmdbMetadata.originalLanguage = d.original_language || null;
    if (!value.overview.trim()) continue; // Missing plot cannot yield a situation embedding.
    output.push({ contentType: c.contentType, tmdbId: c.tmdbId, title: c.title,
      overview: value.overview, tmdbMetadata: value.tmdbMetadata });
  }
  if (!output.length) throw Error('BATCH_EMPTY_CATALOG');
  const model = env.OPENAI_EMBEDDING_MODEL || 'text-embedding-3-small';
  for (let offset = 0; offset < output.length; offset += 64) {
    const batch = output.slice(offset, offset + 64);
    const vectors = await embed(batch.map(embeddingText), { env, fetchImpl });
    batch.forEach((c, index) => {
      c.embedding = vectors[index]; c.embeddingHash = embeddingHash(model, embeddingText(c));
    });
  }
  return { version: 'chat-catalog-v1', generatedAt: new Date().toISOString(), embeddingModel: model, contents: output };
}

async function main() {
  require('../config/env').loadEnv();
  const env = process.env;
  if (!process.argv.includes('--confirm-live')) throw Error('BATCH_REQUIRES_CONFIRM_LIVE');
  if (!env.CHAT_RECOMMENDATIONS_CSV || !env.CHAT_HYBRID_CATALOG_PATH) throw Error('BATCH_PATHS_REQUIRED');
  if (path.resolve(env.CHAT_RECOMMENDATIONS_CSV) === path.resolve(env.CHAT_HYBRID_CATALOG_PATH)) throw Error('BATCH_PATHS_MUST_DIFFER');
  const { readAlgorithmRows } = require('../services/chatRecommendationService');
  const { createChatHybridRepository } = require('../repositories/chatHybridRepository');
  const pool = require('../config/db');
  let temporary;
  try {
    const rows = await readAlgorithmRows(env.CHAT_RECOMMENDATIONS_CSV);
    const keys = [...new Map(rows.filter(r => r.user_source === 'REAL_DB'
      && ['MOVIE','DRAMA'].includes(r.recommended_type) && /^[1-9]\d*$/.test(r.recommended_tmdb_id))
      .map(r => [`${r.recommended_type}:${r.recommended_tmdb_id}`, { contentType: r.recommended_type, tmdbId: r.recommended_tmdb_id }])).values()];
    if (!keys.length || keys.length > 2000) throw Error('BATCH_CATALOG_SIZE');
    const contents = await createChatHybridRepository().catalog(keys);
    const artifact = await prepareCatalog({ contents, env });
    const serialized = JSON.stringify(artifact);
    if (Buffer.byteLength(serialized) > 64 * 1024 * 1024) throw Error('BATCH_CATALOG_SIZE');
    // Use the same validation as the API before replacing a known-good artifact.
    await createPreparedChatData({ env, readRows: async () => rows,
      readFile: async () => serialized }).recommend({ userId: '1' });
    const destination = path.resolve(env.CHAT_HYBRID_CATALOG_PATH);
    await fs.mkdir(path.dirname(destination), { recursive: true });
    temporary = `${destination}.${randomUUID()}.tmp`;
    await fs.writeFile(temporary, serialized, { mode: 0o600, flag: 'wx' });
    await fs.rename(temporary, destination);
    console.log(`Prepared chat catalog: ${artifact.contents.length} works. Restart server after deployment.`);
  } finally {
    if (temporary) await fs.rm(temporary, { force: true });
    await pool.end();
  }
}
if (require.main === module) main().catch(() => {
  // Upstream request errors can include credentials; log only this fixed message.
  console.error('Chat catalog batch failed. Check paths, approved credentials and input data; previous artifact retained.');
  process.exitCode = 1;
});
module.exports = { prepareCatalog };
