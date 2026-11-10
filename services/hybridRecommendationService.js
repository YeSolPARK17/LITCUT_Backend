const { createHash } = require('node:crypto');
const { extractWatchIntent, generateGroundedReply, OpenAiServiceError } = require('./openAiChatService');
const { embedTexts, cosineSimilarity } = require('./openAiEmbeddingService');
const { createPreparedChatData, validVector } = require('./chatPreparedData');
const { matchesGenres } = require('./chatGenres');
const { interleaveByType, koreanFirst } = require('./chatRanking');

const WEIGHTS = Object.freeze({ preference: 0.5, situation: 0.3, conditions: 0.2 });
const round = (n) => Math.round(n * 10000) / 10000;
const keyOf = (r) => `${r.contentType}:${r.tmdbId}`;
const invalid = (message) => { throw new OpenAiServiceError('INVALID_INPUT', message); };

function validateIntent(intent) {
  const c = intent?.conditions;
  if (!intent || !['MOVIE', 'DRAMA', 'ANY', null].includes(intent.contentType)
      || typeof intent.situationSummary !== 'string' || intent.situationSummary.length > 4000
      || !Array.isArray(intent.mustHave) || !Array.isArray(intent.mustAvoid) || !c
      || ['requiredGenreIds', 'preferredGenreIds', 'excludedGenreIds'].some((k) => !Array.isArray(c[k])
        || c[k].length > 20 || c[k].some((n) => !Number.isInteger(n) || n <= 0))
      || !Array.isArray(c.countryCodes) || c.countryCodes.length > 10 || c.countryCodes.some((s) => !/^[A-Z]{2}$/.test(s))
      || !(c.maxRuntimeMinutes === null || (Number.isInteger(c.maxRuntimeMinutes) && c.maxRuntimeMinutes > 0 && c.maxRuntimeMinutes <= 1440))) {
    invalid('Invalid structured recommendation intent.');
  }
  return intent;
}

// Hard requirements filter candidates first. Unknown facts do not pass.
// Each active criterion gets equal weight inside the conditions component.
function scoreConditions(content, intent) {
  const c = intent.conditions;
  const checks = [];
  const add = (name, known, matched, hard, source) => checks.push({ name, known, matched: known && matched, hard, ...(source ? { source } : {}) });
  if (intent.contentType && intent.contentType !== 'ANY') add('contentType', true, content.contentType === intent.contentType, true);
  const m = content.tmdbMetadata;
  const verified = m?.source === 'TMDB' && String(m.tmdbId) === content.tmdbId && m.contentType === content.contentType;
  const genresKnown = verified && Array.isArray(m.genreIds) && m.genreIds.every(Number.isInteger);
  const genreCheck = (id, kind, hard, excluded = false) => {
    // TV romance/history/thriller are team-canonical genres (including keyword backfill),
    // not raw TMDB TV genre IDs. Do not pretend they were present in a TMDB response.
    const label = content.contentType === 'DRAMA' && ({10749:'로맨스',36:'역사·시대극',53:'스릴러'})[id];
    const useDb = Boolean(label && content.genreSource === 'DB');
    const known = useDb ? Boolean(content.genres?.trim()) : genresKnown;
    const matched = useDb ? matchesGenres(content.genres, [label]) : genresKnown && m.genreIds.includes(id);
    add(`${kind}:${id}`, known, excluded ? !matched : matched, hard, useDb ? 'DB_CANONICAL_GENRE' : 'TMDB');
  };
  for (const id of [...new Set(c.requiredGenreIds)]) genreCheck(id, 'requiredGenre', true);
  for (const id of [...new Set(c.excludedGenreIds)]) genreCheck(id, 'excludedGenre', true, true);
  for (const id of [...new Set(c.preferredGenreIds)]) genreCheck(id, 'preferredGenre', false);
  if (c.countryCodes.length) {
    const known = verified && Array.isArray(m.countryCodes) && m.countryCodes.length > 0;
    add('country', known, known && c.countryCodes.some((s) => m.countryCodes.includes(s)), true);
  }
  if (c.maxRuntimeMinutes !== null) {
    const known = verified && Number.isFinite(m.runtimeMinutes) && m.runtimeMinutes > 0;
    add(content.contentType === 'DRAMA' ? 'episodeRuntime' : 'runtime', known, known && m.runtimeMinutes <= c.maxRuntimeMinutes, true);
  }
  return {
    eligible: checks.every((r) => r.known && (!r.hard || r.matched)),
    score: checks.length ? 100 * checks.filter((r) => r.matched).length / checks.length : null,
    checks,
  };
}

function combineScores(preference, situation, conditions) {
  const scores = { preference, situation, conditions };
  if (Object.values(scores).some((n) => !Number.isFinite(n) || n < 0 || n > 100)) invalid('All three scores must be known and between 0 and 100.');
  const contributions = Object.fromEntries(Object.entries(scores).map(([k, n]) => [k, round(n * WEIGHTS[k])]));
  return { version: 'hybrid-v1', weights: WEIGHTS, scores: Object.fromEntries(Object.entries(scores).map(([k, n]) => [k, round(n)])),
    contributions, finalScore: round(Object.values(contributions).reduce((a, b) => a + b, 0)) };
}

function validateCatalog(catalog) {
  if (!Array.isArray(catalog) || catalog.length > 2000) invalid('Catalog must contain at most 2000 DB-linked works.');
  const keys = new Set();
  for (const c of catalog) {
    if (typeof c.contentId !== 'string' || !/^\d+$/.test(c.contentId)
      || typeof c.tmdbId !== 'string' || !/^\d+$/.test(c.tmdbId)
      || !['MOVIE', 'DRAMA'].includes(c.contentType) || typeof c.title !== 'string' || !c.title.trim()
      || keys.has(keyOf(c))) invalid('Catalog requires unique typed TMDB IDs and database content IDs (strings).');
    keys.add(keyOf(c));
  }
}

function createHybridRecommender({ env = process.env, fetchImpl = global.fetch,
  recommend = createPreparedChatData({ env }).recommend, extract = extractWatchIntent, reply = generateGroundedReply,
  embed = embedTexts, loadCatalog = null, preparedOnly = false } = {}) {
  // Public work descriptions only. User messages/vectors are never cached here.
  const cache = new Map();
  const options = { env, fetchImpl };
  const clarify = (code, text, intent) => ({ type: 'CLARIFICATION', code, reply: text, recommendations: [], intent });
  return async function generateRecommendation({ userId, message, interactions, catalog = [],
    previousIntent = null, conversationHistory = [], limit = 5, allowAnimation = true, preferKorean = false }) {
    if (typeof message !== 'string' || !message.trim() || message.length > 4000
        || typeof userId !== 'string' || !userId || !Array.isArray(interactions)
        || interactions.some((r) => r.user_id !== userId)
        || !Number.isInteger(limit) || limit < 1 || limit > 10) invalid('Invalid message, user records or limit.');
    validateCatalog(catalog);
    const intent = validateIntent(await extract({ message, previousIntent }, options));
    if (intent.mustHave.length || intent.mustAvoid.length || intent.clarificationQuestion) {
      return clarify('UNRESOLVED_CONDITIONS', intent.clarificationQuestion || '현재 확인할 수 없는 필수 조건이 있어요. 조건을 조정해도 될까요?', intent);
    }
    const active = scoreConditions({ contentType: 'MOVIE' }, intent).score;
    if (active === null) return clarify('CONDITION_REQUIRED', '영화와 드라마 중 무엇을 찾으세요? 장르나 길이 조건을 알려주셔도 좋아요.', intent);
    const rows = await recommend({ userId, interactions }, { env });
    if (!Array.isArray(rows)) invalid('Invalid model results.');
    if (!rows.length) return clarify(interactions.length ? 'PREFERENCE_BATCH_PENDING' : 'PREFERENCE_PROFILE_REQUIRED',
      interactions.length ? '기록의 취향 점수가 아직 준비되지 않았어요. 잠시 후 다시 시도해 주세요.' : '취향 점수를 계산하려면 먼저 좋아하거나 본 작품을 기록해 주세요.', intent);
    if (loadCatalog) {
      catalog = await loadCatalog({ userId, rows, intent });
      validateCatalog(catalog);
    }
    const byKey = new Map(catalog.map((c) => [keyOf(c), c]));
    const seen = new Set();
    const excluded = new Set(interactions.map((r) => `${r.content_type}:${r.tmdb_id}`));
    const candidates = [];
    for (const row of rows) {
      const key = `${row.recommended_type}:${row.recommended_tmdb_id}`;
      if (String(row.user_id) !== userId || !Number.isFinite(row.personalized_score)
          || row.personalized_score < 0 || row.personalized_score > 1 || seen.has(key)) invalid('Invalid personalized recommendation score or owner.');
      seen.add(key);
      const c = byKey.get(key);
      if (!c || excluded.has(key)) continue;
      if (!allowAnimation && (c.tmdbMetadata?.genreIds?.includes(16) || matchesGenres(c.genres, ['Animation']))) continue;
      if (intent.keywords?.length && !intent.keywords.some(k => c.title.toLocaleLowerCase().includes(k.toLocaleLowerCase()))) continue;
      const condition = scoreConditions(c, intent);
      // No fabricated plot: caller must provide a DB/TMDB overview.
      if (!condition.eligible || typeof c.overview !== 'string' || !c.overview.trim()) continue;
      candidates.push({ c, row, condition, text: `${c.title}\n${c.contentType}\n${c.overview}`.slice(0, 5000) });
    }
    if (!candidates.length) return { type: 'NO_RESULTS', code: 'NO_VERIFIABLE_CANDIDATES',
      reply: '현재 취향 기록과 확인 가능한 작품 정보에서 조건에 맞는 결과를 찾지 못했어요. 조건을 조정해 볼까요?', recommendations: [], intent };
    const model = env.OPENAI_EMBEDDING_MODEL || 'text-embedding-3-small';
    const vectors = new Map();
    const missing = [];
    for (const candidate of candidates) {
      candidate.hash = createHash('sha256').update(`${model}\0${candidate.text}`).digest('hex');
      const saved = candidate.c.preparedEmbedding;
      if (saved?.model === model && saved.hash === candidate.hash && validVector(saved.vector)) vectors.set(candidate.hash, saved.vector);
      else if (preparedOnly) throw new OpenAiServiceError('CHAT_CATALOG_INVALID', 'Prepared content embedding is missing or stale.');
      else if (cache.has(candidate.hash)) vectors.set(candidate.hash, cache.get(candidate.hash));
      else missing.push(candidate);
    }
    const [queryVector] = await embed([intent.situationSummary.trim() || message.trim()], options);
    for (let offset = 0; offset < missing.length; offset += 64) {
      const batch = missing.slice(offset, offset + 64);
      const embeddings = await embed(batch.map((c) => c.text), options);
      if (embeddings.length !== batch.length) invalid('Incomplete content embeddings.');
      batch.forEach((c, i) => {
        if (cache.size >= 2000) cache.delete(cache.keys().next().value);
        cache.set(c.hash, embeddings[i]); vectors.set(c.hash, embeddings[i]);
      });
    }
    const recommendations = candidates.map(({ c, row, condition, hash }) => {
      if (!validVector(queryVector) || queryVector.length !== vectors.get(hash)?.length) {
        throw new OpenAiServiceError('OPENAI_INVALID_RESPONSE', 'Query embedding dimensions do not match the prepared catalog.');
      }
      const similarity = cosineSimilarity(queryVector, vectors.get(hash));
      return { contentId: c.contentId, tmdbId: c.tmdbId, contentType: c.contentType,
        title: c.title, overview: c.overview, posterUrl: c.posterUrl || null, genres: c.genres || '',
        reason: row.recommendation_reason,
        scoreBreakdown: combineScores(row.personalized_score * 100, Math.max(0, similarity) * 100, condition.score),
        evidence: { personalizedScore: row.personalized_score, rawProfileSimilarity: row.raw_profile_similarity,
          profileQuality: row.profile_quality, mappingConfidence: row.recommended_mapping_confidence,
          situationCosine: round(similarity), embeddingModel: model, conditionChecks: condition.checks,
          origin: { originalLanguage: c.tmdbMetadata?.originalLanguage || null,
            countryCodes: c.tmdbMetadata?.countryCodes || null } } };
    }).sort((a, b) => b.scoreBreakdown.finalScore - a.scoreBreakdown.finalScore
      || keyOf(a).localeCompare(keyOf(b)));
    const ordered = preferKorean && !intent.conditions.countryCodes.length ? koreanFirst(recommendations) : recommendations;
    const selected = intent.contentType === 'ANY' ? interleaveByType(ordered, limit) : ordered.slice(0, limit);
    const text = await reply({ userMessage: message, conversationHistory, intent, recommendations: selected }, options);
    return { type: 'RECOMMENDATION', reply: text, recommendations: selected, intent };
  };
}

module.exports = { createHybridRecommender, combineScores, scoreConditions, validateIntent };
