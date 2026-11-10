const fs = require('node:fs/promises');
const { createHash } = require('node:crypto');
const { readAlgorithmRows } = require('./chatRecommendationService');
const { fail } = require('../utils/authError');

const keyOf = c => `${c.contentType}:${c.tmdbId}`;
const embeddingText = c => `${c.title}\n${c.contentType}\n${c.overview}`.slice(0, 5000);
const embeddingHash = (model, text) => createHash('sha256').update(`${model}\0${text}`).digest('hex');
const validVector = v => Array.isArray(v) && v.length > 0 && v.length <= 4096
  && v.every(Number.isFinite) && v.some(n => n !== 0);

// Batch artifacts are immutable during one process lifetime. Restart after atomic replacement.
// Never fall back to synthetic users, a child process, or a network metadata lookup.
function createPreparedChatData({ env = process.env, readRows = readAlgorithmRows,
  readFile = async filename => {
    if ((await fs.stat(filename)).size > 64 * 1024 * 1024) fail(503, 'CHAT_CATALOG_INVALID');
    return fs.readFile(filename, 'utf8');
  } } = {}) {
  let loaded;
  async function load() {
    if (!env.CHAT_RECOMMENDATIONS_CSV || !env.CHAT_HYBRID_CATALOG_PATH) fail(503, 'CHAT_BATCH_NOT_READY');
    loaded ||= (async () => {
      const [rows, text] = await Promise.all([
        readRows(env.CHAT_RECOMMENDATIONS_CSV), readFile(env.CHAT_HYBRID_CATALOG_PATH),
      ]);
      const artifact = JSON.parse(text);
      const model = env.OPENAI_EMBEDDING_MODEL || 'text-embedding-3-small';
      if (artifact.version !== 'chat-catalog-v1' || artifact.embeddingModel !== model
        || !Number.isFinite(Date.parse(artifact.generatedAt)) || !Array.isArray(artifact.contents)
        || !artifact.contents.length || artifact.contents.length > 2000) fail(503, 'CHAT_CATALOG_INVALID');
      const catalog = new Map(); let dimensions;
      for (const c of artifact.contents) {
        const m = c.tmdbMetadata;
        if (!['MOVIE', 'DRAMA'].includes(c.contentType) || !/^[1-9]\d*$/.test(c.tmdbId)
          || typeof c.tmdbId !== 'string' || typeof c.title !== 'string' || !c.title.trim()
          || typeof c.overview !== 'string' || !c.overview.trim() || c.overview.length > 10000
          || !validVector(c.embedding) || (dimensions && dimensions !== c.embedding.length)
          || c.embeddingHash !== embeddingHash(model, embeddingText(c)) || catalog.has(keyOf(c))
          || m?.source !== 'TMDB' || m.tmdbId !== c.tmdbId || m.contentType !== c.contentType
          || !(m.genreIds === null || (Array.isArray(m.genreIds) && m.genreIds.every(n => Number.isInteger(n) && n > 0)))
          || !(m.countryCodes === null || (Array.isArray(m.countryCodes) && m.countryCodes.every(s => /^[A-Z]{2}$/.test(s))))
          || !(m.originalLanguage === undefined || m.originalLanguage === null || /^[a-z]{2}$/.test(m.originalLanguage))
          || !(m.runtimeMinutes === null || (Number.isFinite(m.runtimeMinutes) && m.runtimeMinutes > 0))) fail(503, 'CHAT_CATALOG_INVALID');
        dimensions = c.embedding.length;
        catalog.set(keyOf(c), c);
      }
      const byUser = new Map();
      for (const r of rows) {
        if (r.user_source !== 'REAL_DB') continue;
        if (!/^[1-9]\d{0,19}$/.test(r.user_id) || !['MOVIE','DRAMA'].includes(r.recommended_type)
          || !/^[1-9]\d*$/.test(r.recommended_tmdb_id) || String(r.personalized_score).trim() === ''
          || !Number.isFinite(Number(r.personalized_score)) || Number(r.personalized_score) < 0
          || Number(r.personalized_score) > 1 || !Number.isInteger(Number(r.rank)) || Number(r.rank) < 1) fail(503, 'CHAT_SCORES_INVALID');
        const list = byUser.get(String(r.user_id)) || [];
        if (list.length >= 2000 || list.some(x => x.recommended_type === r.recommended_type
          && x.recommended_tmdb_id === r.recommended_tmdb_id)) fail(503, 'CHAT_SCORES_INVALID');
        list.push({ ...r, user_id: String(r.user_id), personalized_score: Number(r.personalized_score) });
        byUser.set(String(r.user_id), list);
      }
      if (!byUser.size) fail(503, 'CHAT_BATCH_NOT_READY');
      return { catalog, byUser };
    })().catch(error => {
      loaded = null;
      if (error.status === 503) throw error;
      fail(503, 'CHAT_BATCH_NOT_READY');
    });
    return loaded;
  }
  return {
    async recommend({ userId }) { return (await load()).byUser.get(userId) || []; },
    async enrich(contents) {
      const { catalog } = await load();
      return contents.flatMap(c => {
        const saved = catalog.get(keyOf(c));
        // Retain current DB identity/title/genre display; require a refreshed batch if title changed.
        if (!saved || saved.title !== c.title) return [];
        return [{ ...c, genreSource: 'DB', overview: saved.overview, tmdbMetadata: saved.tmdbMetadata,
          preparedEmbedding: { model: env.OPENAI_EMBEDDING_MODEL || 'text-embedding-3-small',
            hash: saved.embeddingHash, vector: saved.embedding } }];
      });
    },
  };
}
module.exports = { createPreparedChatData, embeddingText, embeddingHash, validVector };
