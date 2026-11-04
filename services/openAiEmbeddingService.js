const { OpenAiServiceError } = require('./openAiChatService');

async function embedTexts(texts, { env = process.env, fetchImpl = global.fetch } = {}) {
  if (!Array.isArray(texts) || !texts.length || texts.length > 128
      || texts.some((s) => typeof s !== 'string' || !s.trim() || s.length > 6000)) {
    throw new OpenAiServiceError('INVALID_INPUT', 'Embedding inputs must be 1–128 nonempty texts, each at most 6000 characters.');
  }
  if (!env.OPENAI_API_KEY?.trim()) throw new OpenAiServiceError('OPENAI_NOT_CONFIGURED', 'Server API key is missing.');
  const model = env.OPENAI_EMBEDDING_MODEL || 'text-embedding-3-small';
  const configured = Number(env.OPENAI_REQUEST_TIMEOUT_MS || 20000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Number.isFinite(configured) && configured > 0 ? configured : 20000);
  try {
    const response = await fetchImpl('https://api.openai.com/v1/embeddings', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, input: texts, encoding_format: 'float' }),
      signal: controller.signal,
    });
    if (!response.ok) throw new OpenAiServiceError('OPENAI_EMBEDDING_FAILED', `Embedding request failed (${response.status}).`, response.status);
    let body;
    try { body = await response.json(); }
    catch { throw new OpenAiServiceError('OPENAI_INVALID_RESPONSE', 'Embedding request did not produce valid vectors.'); }
    const rows = body?.data;
    const invalid = () => { throw new OpenAiServiceError('OPENAI_INVALID_RESPONSE', 'Embedding request did not produce valid vectors.'); };
    if (!Array.isArray(rows) || rows.length !== texts.length || rows.some(r => !r)) invalid();
    const ordered = [...rows].sort((a, b) => a.index - b.index);
    const size = ordered[0]?.embedding?.length;
    if (!size || ordered.some((r, i) => r.index !== i || !Array.isArray(r.embedding)
      || r.embedding.length !== size || r.embedding.some((n) => !Number.isFinite(n))
      || !r.embedding.some((n) => n !== 0))) invalid();
    return ordered.map((r) => r.embedding);
  } catch (error) {
    if (error instanceof OpenAiServiceError) throw error;
    throw new OpenAiServiceError(controller.signal.aborted ? 'OPENAI_TIMEOUT' : 'OPENAI_EMBEDDING_UNAVAILABLE', 'Embedding request did not produce valid vectors.');
  } finally { clearTimeout(timer); }
}

function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !a.length || !Array.isArray(b) || a.length !== b.length
      || [...a, ...b].some((n) => !Number.isFinite(n))) throw new Error('Invalid embedding dimensions.');
  const normA = Math.hypot(...a);
  const normB = Math.hypot(...b);
  if (!normA || !normB) throw new Error('Zero embedding vector.');
  return Math.max(-1, Math.min(1, a.reduce((s, n, i) => s + n * b[i], 0) / normA / normB));
}

module.exports = { embedTexts, cosineSimilarity };
