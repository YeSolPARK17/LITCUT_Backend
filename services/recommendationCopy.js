// Titles for home rows and explore sections, read once from config/recommendationCopy.json.
// A broken config throws at load time (the shipped file is checked by a test), so a typo cannot
// silently produce empty titles.
const { PARTICLE_PAIRS, particleFor } = require('../utils/koreanParticle');
const defaultConfig = require('../config/recommendationCopy.json');

const PLACEHOLDERS = new Set(['nickname', 'genre', 'work', 'person', 'emotion', 'ottNames']);
const PLACEHOLDER_PATTERN = /\{(\w+)(?:\|([^}]+))?\}/g;
const SCOPES = ['home', 'explore'];

const placeholdersOf = (template) => new Set([...template.matchAll(PLACEHOLDER_PATTERN)].map(([, name]) => name));

const validateTitles = (titles, where, ids) => {
  if (!Array.isArray(titles) || !titles.length) throw new Error(`recommendationCopy: ${where} needs titles`);
  // Every candidate may use only the placeholders of the first one: callers provide those values.
  const allowed = typeof titles[0]?.template === 'string' ? placeholdersOf(titles[0].template) : new Set();
  for (const entry of titles) {
    if (typeof entry?.id !== 'string' || !entry.id || typeof entry.template !== 'string' || !entry.template.trim()) {
      throw new Error(`recommendationCopy: ${where} has an invalid title`);
    }
    if (ids.has(entry.id)) throw new Error(`recommendationCopy: duplicate title id ${entry.id}`);
    ids.add(entry.id);
    for (const [, name, pair] of entry.template.matchAll(PLACEHOLDER_PATTERN)) {
      if (!PLACEHOLDERS.has(name) || (pair !== undefined && !PARTICLE_PAIRS.includes(pair))) {
        throw new Error(`recommendationCopy: ${entry.id} uses unknown placeholder {${name}${pair ? `|${pair}` : ''}}`);
      }
      if (!allowed.has(name)) throw new Error(`recommendationCopy: ${entry.id} uses {${name}}, which the first title of ${where} does not`);
    }
  }
};

const positiveInteger = (value, name) => {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`recommendationCopy: ${name} must be a positive integer`);
  return value;
};

const render = (template, vars) => template.replace(PLACEHOLDER_PATTERN, (match, name, pair) => {
  const value = vars[name];
  if (value === undefined || value === null || String(value).trim() === '') {
    throw new Error(`recommendationCopy: missing value for {${name}}`);
  }
  return pair ? particleFor(value, pair) : String(value).trim();
});

// Title rotation: with a seed (the user ID) one of the candidates is picked per user and Korean
// calendar day, so a user sees the same title all day and another one the next day. Without a seed
// (or with rotation off) the first title is used. titleId tells which one was shown.
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const kstDay = (time) => new Date(time + KST_OFFSET_MS).toISOString().slice(0, 10);

// FNV-1a, 32 bit: stable across processes and servers.
const hash = (text) => {
  let value = 0x811c9dc5;
  for (const char of text) {
    value ^= char.codePointAt(0);
    value = Math.imul(value, 0x01000193) >>> 0;
  }
  return value;
};

const createRecommendationCopy = (config = defaultConfig, { rotation = config?.titleRotation !== 'off', now = Date.now } = {}) => {
  const ids = new Set();
  const candidateLimit = positiveInteger(config?.candidateLimit, 'candidateLimit');
  const displayLimit = positiveInteger(config?.displayLimit, 'displayLimit');
  if (displayLimit > candidateLimit) throw new Error('recommendationCopy: displayLimit must not exceed candidateLimit');

  for (const scope of SCOPES) {
    for (const [key, entry] of Object.entries(config[scope] || {})) {
      validateTitles(entry?.titles, `${scope}.${key}`, ids);
      for (const [emotionId, override] of Object.entries(entry.byEmotion || {})) {
        validateTitles(override?.titles, `${scope}.${key}.byEmotion.${emotionId}`, ids);
      }
    }
  }

  const pickTitle = (titles, seed, where) => {
    if (!rotation || seed === undefined || seed === null || titles.length === 1) return titles[0];
    return titles[hash(`${seed}|${kstDay(now())}|${where}`) % titles.length];
  };

  // title('explore', 'RECORD_EMOTION', { work: '무빙', emotion: '설렘' }, { emotionId: 1 })
  // -> { title: '〈무빙〉에서 느낀 설렘을 다시', titleId: 'explore.recordEmotion.1' }
  const title = (scope, key, vars = {}, { emotionId, seed } = {}) => {
    const entry = config[scope]?.[key];
    if (!entry) throw new Error(`recommendationCopy: no titles for ${scope}.${key}`);
    const override = emotionId === undefined || emotionId === null ? null : entry.byEmotion?.[String(emotionId)];
    const chosen = pickTitle((override || entry).titles, seed, `${scope}.${key}`);
    return { title: render(chosen.template, vars), titleId: chosen.id };
  };

  // Which of the computed candidates (at most candidateLimit) are shown. Showing a random subset
  // later only changes this function.
  const selectItems = (candidates) => candidates.slice(0, displayLimit);

  const copy = { title, selectItems, candidateLimit, displayLimit };
  // The same interface with the seed bound (one user's request).
  copy.forSeed = (seed) => ({ ...copy, title: (scope, key, vars, options = {}) => title(scope, key, vars, { ...options, seed }) });
  return copy;
};

module.exports = {
  createRecommendationCopy,
  render,
  ...createRecommendationCopy(),
};
