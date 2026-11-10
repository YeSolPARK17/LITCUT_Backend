const { createHybridRecommender, validateIntent } = require('./hybridRecommendationService');
const { createChatHybridRepository } = require('../repositories/chatHybridRepository');
const { createPreparedChatData } = require('./chatPreparedData');
const { extractWatchIntent, generateGroundedReply } = require('./openAiChatService');
const { AuthError, fail } = require('../utils/authError');
const { redactText } = require('../utils/redact');
const onboardingAdapter = require('./homeOnboardingAdapter');
const homeRepository = require('../repositories/homeRepository');

function validateChatIntent(value) {
  try { validateIntent(value); } catch { fail(502, 'OPENAI_INVALID_RESPONSE'); }
  const bounded = (items, count, length) => Array.isArray(items) && items.length <= count
    && items.every(s => typeof s === 'string' && s.trim() && s.length <= length);
  if (!bounded(value.genrePreferences, 5, 80) || !bounded(value.keywords, 5, 80)
    || !bounded(value.moodPreferences, 10, 200) || !bounded(value.avoidGenres, 10, 80)
    || !bounded(value.mustHave, 20, 200) || !bounded(value.mustAvoid, 20, 200)
    || !bounded(value.missingInfo, 20, 200) || !(value.clarificationQuestion === null
      || (typeof value.clarificationQuestion === 'string' && value.clarificationQuestion.trim()
        && value.clarificationQuestion.length <= 2000))) fail(502, 'OPENAI_INVALID_RESPONSE');
  return { ...value, contentType: value.contentType || 'ANY' };
}

function validateExplanation(value, recommendations) {
  if (!value || typeof value.reply !== 'string' || !value.reply.trim() || value.reply.length > 2000
    || !Array.isArray(value.reasons) || value.reasons.length !== recommendations.length) fail(502, 'OPENAI_INVALID_RESPONSE');
  const ids = new Set(recommendations.map(r => r.contentId));
  const reasons = new Map();
  for (const r of value.reasons) {
    if (!r || !ids.has(r.contentId) || reasons.has(r.contentId) || typeof r.reason !== 'string'
      || !r.reason.trim() || r.reason.length > 500) fail(502, 'OPENAI_INVALID_RESPONSE');
    reasons.set(r.contentId, redactText(r.reason));
  }
  if (/(?:습니다|ㅂ니다|습니까)(?:[.!?\s]|$)/u.test([value.reply, ...reasons.values()].join(' '))) fail(502, 'OPENAI_INVALID_RESPONSE');
  return { reply: redactText(value.reply), reasons };
}

function createChatHybridService({ env = process.env, repository = createChatHybridRepository(),
  prepared = createPreparedChatData({ env }), extract = extractWatchIntent,
  onboarding = onboardingAdapter, genreRepository = homeRepository,
  explain = (args, options) => generateGroundedReply({ ...args, structured: true }, options),
  createRecommender = createHybridRecommender } = {}) {
  const configuredLimit = Number(env.CHAT_HYBRID_CANDIDATE_LIMIT || 40);
  if (!Number.isInteger(configuredLimit) || configuredLimit < 1 || configuredLimit > 100) fail(503, 'CHAT_CONFIG_INVALID');
  const generate = createRecommender({ env, preparedOnly: true,
    recommend: prepared.recommend,
    extract: async (args, options) => validateChatIntent(await extract(args, options)),
    // Explanation is validated and joined by internal ID after deterministic ranking.
    reply: async () => '',
    loadCatalog: async ({ userId, rows, intent }) => {
      const eligible = rows.filter(r => String(r.user_id) === userId
        && (intent.contentType === 'ANY' || r.recommended_type === intent.contentType));
      const keys = eligible.map(r => ({ contentType: r.recommended_type,
        tmdbId: String(r.recommended_tmdb_id), score: r.personalized_score }));
      if (keys.length > 2000) fail(503, 'CHAT_CATALOG_TOO_LARGE');
      const mapped = await repository.catalog(keys);
      const scores = new Map(keys.map(k => [`${k.contentType}:${k.tmdbId}`, k.score]));
      const ranked = mapped.sort((a, b) => (scores.get(`${b.contentType}:${b.tmdbId}`) || 0)
        - (scores.get(`${a.contentType}:${a.tmdbId}`) || 0));
      const shortlist = intent.contentType === 'ANY'
        ? [...ranked.filter(c => c.contentType === 'MOVIE').slice(0, Math.ceil(configuredLimit / 2)),
          ...ranked.filter(c => c.contentType === 'DRAMA').slice(0, Math.ceil(configuredLimit / 2))]
            .sort((a,b) => (scores.get(`${b.contentType}:${b.tmdbId}`) || 0) - (scores.get(`${a.contentType}:${a.tmdbId}`) || 0))
        : ranked.slice(0, configuredLimit);
      return prepared.enrich(shortlist);
    },
  });
  return {
    async chat(userId, { message, limit }) {
      try {
        const [interactions, preferences, animationIds] = await Promise.all([
          repository.interactions(userId), onboarding.getOnboardingPreferences(userId), genreRepository.getAnimationGenreIds(),
        ]);
        const allowAnimation = preferences.genreIds.some(id => animationIds.map(String).includes(String(id)));
        const result = await generate({ userId, message, limit, interactions,
          allowAnimation, preferKorean: true });
        const explanation = result.recommendations.length
          ? validateExplanation(await explain({ userMessage: message, intent: result.intent,
            recommendations: result.recommendations }, { env }), result.recommendations) : null;
        return { ...result, success: true,
          intent: { ...result.intent, contentType: result.intent.contentType || 'ANY',
            genres: result.intent.genrePreferences, keywords: result.intent.keywords },
          reply: explanation?.reply || redactText(result.reply),
          recommendations: result.recommendations.map(r => ({ ...r, title: r.title.slice(0, 300),
            algorithmReason: redactText(String(r.reason || '').slice(0, 500)),
            reason: explanation.reasons.get(r.contentId),
            detailPath: `/api/contents/${r.contentType}/${r.contentId}/detail`, source: 'TFIDF_PROFILE' })),
          scoring: { mode: 'HYBRID', candidateLimit: configuredLimit },
        };
      } catch (error) {
        if (error instanceof AuthError) throw error;
        if (error.code === 'OPENAI_NOT_CONFIGURED') fail(503, 'OPENAI_NOT_CONFIGURED');
        if (error.status === 429 && error.code?.startsWith('OPENAI_')) fail(503, 'OPENAI_RATE_LIMITED');
        if (['OPENAI_INVALID_RESPONSE', 'OPENAI_INVALID_OUTPUT', 'OPENAI_EMPTY_RESPONSE'].includes(error.code)) fail(502, 'OPENAI_INVALID_RESPONSE');
        if (error.code?.startsWith('OPENAI_')) fail(502, 'OPENAI_UNAVAILABLE');
        if (error.code === 'CHAT_CATALOG_INVALID') fail(503, error.code);
        fail(503, 'HYBRID_RECOMMENDATIONS_UNAVAILABLE');
      }
    },
  };
}
module.exports = { createChatHybridService, validateChatIntent, validateExplanation };
