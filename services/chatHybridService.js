const { createHybridRecommender } = require('./hybridRecommendationService');
const { createChatHybridRepository } = require('../repositories/chatHybridRepository');
const { withTmdbDetails } = require('./recommendationMetadata');
const { AuthError, fail } = require('../utils/authError');
const { redactText } = require('../utils/redact');

// Dedicated bounded metadata client; no raw upstream errors are logged or returned.
function createChatMetadataClient({ env = process.env, fetchImpl = global.fetch } = {}) {
  const cache = new Map();
  return async function details(c) {
    const key = `${c.contentType}:${c.tmdbId}`;
    const hit = cache.get(key);
    if (hit && hit.expires > Date.now()) return hit.value;
    if (!env.TMDB_API_KEY?.trim()) fail(503, 'CHAT_TMDB_NOT_CONFIGURED');
    const kind = c.contentType === 'MOVIE' ? 'movie' : 'tv';
    const url = new URL(`https://api.themoviedb.org/3/${kind}/${c.tmdbId}`);
    url.searchParams.set('api_key', env.TMDB_API_KEY);
    url.searchParams.set('language', 'ko-KR');
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) fail(502, 'CHAT_TMDB_UNAVAILABLE');
    const d = await response.json();
    if (String(d.id) !== c.tmdbId) fail(502, 'CHAT_TMDB_INVALID_RESPONSE');
    const value = { source: 'TMDB', content: {
      contentId: d.id, contentType: c.contentType, title: d.title || d.name,
      overview: d.overview, genres: d.genres, productionCountries: d.production_countries,
      runtime: d.runtime, episodeRunTime: d.episode_run_time,
    } };
    if (cache.size >= 2000) cache.delete(cache.keys().next().value);
    cache.set(key, { value, expires: Date.now() + 12 * 60 * 60 * 1000 });
    return value;
  };
}

function createChatHybridService({ env = process.env, repository = createChatHybridRepository(),
  details = createChatMetadataClient({ env }), createRecommender = createHybridRecommender } = {}) {
  const configuredLimit = Number(env.CHAT_HYBRID_CANDIDATE_LIMIT || 40);
  if (!Number.isInteger(configuredLimit) || configuredLimit < 1 || configuredLimit > 100) fail(503, 'CHAT_CONFIG_INVALID');
  const generate = createRecommender({ env, loadCatalog: async ({ userId, rows, intent }) => {
    const eligible = rows.filter(r => String(r.user_id) === userId
      && ['MOVIE','DRAMA'].includes(r.recommended_type)
      && /^\d+$/.test(String(r.recommended_tmdb_id))
      && (!intent.contentType || intent.contentType === 'ANY' || r.recommended_type === intent.contentType));
    const keys = [...new Map(eligible.map(r => [`${r.recommended_type}:${r.recommended_tmdb_id}`,
      { contentType: r.recommended_type, tmdbId: String(r.recommended_tmdb_id), score: r.personalized_score }])).values()];
    if (keys.length > 2000) fail(503,'CHAT_CATALOG_TOO_LARGE');
    const mapped = await repository.catalog(keys);
    const scores = new Map(keys.map(k => [`${k.contentType}:${k.tmdbId}`,k.score]));
    const candidates = mapped.sort((a,b) => (scores.get(`${b.contentType}:${b.tmdbId}`) || 0)
      - (scores.get(`${a.contentType}:${a.tmdbId}`) || 0)).slice(0, configuredLimit);
    // Five concurrent requests, maximum 100 candidates. Fail closed on outages.
    const enriched = [];
    for (let offset = 0; offset < candidates.length; offset += 5) {
      enriched.push(...await Promise.all(candidates.slice(offset,offset+5).map(async c => {
        const result = await details(c);
        const value = withTmdbDetails(c,result);
        return { ...value, title: result.content.title || c.title };
      })));
    }
    return enriched;
  } });
  return {
    async chat(userId, { message, limit }) {
      try {
        const interactions = await repository.interactions(userId);
        const result = await generate({ userId, message, limit, interactions });
        return { ...result, success: true,
          intent: { ...result.intent, genres: result.intent.genrePreferences || [], keywords: [] },
          reply: redactText(result.reply),
          recommendations: result.recommendations.map(r => ({ ...r, reason: redactText(r.reason || ''),
            detailPath: `/api/contents/${r.contentType}/${r.contentId}/detail`, source: 'TFIDF_PROFILE' })),
          scoring: { mode: 'HYBRID', candidateLimit: configuredLimit },
        };
      } catch (error) {
        if (error instanceof AuthError) throw error;
        if (error.code === 'OPENAI_NOT_CONFIGURED') fail(503, 'OPENAI_NOT_CONFIGURED');
        if (error.code?.startsWith('OPENAI_')) fail(502, 'OPENAI_UNAVAILABLE');
        fail(503, 'HYBRID_RECOMMENDATIONS_UNAVAILABLE');
      }
    },
  };
}
module.exports = { createChatHybridService, createChatMetadataClient };
