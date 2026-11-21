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
    // A particle is written right after its word: "〈{work}〉{work|을를}", never "〈{work}〉 {work|을를}".
    if (/\s\{\w+\|/.test(entry.template)) throw new Error(`recommendationCopy: ${entry.id} has a space before a particle`);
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

// Runs of spaces (in the template or a value such as a title) become one space; the ends are trimmed.
const render = (template, vars) => template.replace(PLACEHOLDER_PATTERN, (match, name, pair) => {
  const value = vars[name];
  if (value === undefined || value === null || String(value).trim() === '') {
    throw new Error(`recommendationCopy: missing value for {${name}}`);
  }
  return pair ? particleFor(value, pair) : String(value).trim();
}).replace(/\s+/g, ' ').trim();

// Rotation ('random'): every request picks one title candidate at random, leaving out the titleIds
// the app showed last time (prevTitleIds) when another candidate is left, and shows displayLimit of
// the candidate items at random. With rotation off: the first title and the first displayLimit items.
const ROTATIONS = ['random', 'off'];

// candidateLimit/displayLimit at the top apply to every scope; scopeLimits.<scope> overrides both for
// one scope (2026-11-21: explore computes 20 and shows 10, home stays 10/5).
const readLimits = (value, where) => {
  const candidateLimit = positiveInteger(value?.candidateLimit, `${where}candidateLimit`);
  const displayLimit = positiveInteger(value?.displayLimit, `${where}displayLimit`);
  if (displayLimit > candidateLimit) throw new Error(`recommendationCopy: ${where}displayLimit must not exceed candidateLimit`);
  return { candidateLimit, displayLimit };
};

const createRecommendationCopy = (config = defaultConfig, { rotation = config?.titleRotation !== 'off', random = Math.random } = {}) => {
  const ids = new Set();
  const { candidateLimit, displayLimit } = readLimits(config, '');
  const scopeLimits = {};
  for (const [scope, value] of Object.entries(config?.scopeLimits || {})) {
    if (!SCOPES.includes(scope)) throw new Error(`recommendationCopy: scopeLimits.${scope} is not a scope`);
    scopeLimits[scope] = readLimits(value, `scopeLimits.${scope}.`);
  }
  if (config.titleRotation !== undefined && !ROTATIONS.includes(config.titleRotation)) {
    throw new Error(`recommendationCopy: titleRotation must be one of ${ROTATIONS.join(', ')}`);
  }
  const pickIndex = (length) => Math.min(length - 1, Math.floor(random() * length));

  for (const scope of SCOPES) {
    for (const [key, entry] of Object.entries(config[scope] || {})) {
      validateTitles(entry?.titles, `${scope}.${key}`, ids);
      for (const [emotionId, override] of Object.entries(entry.byEmotion || {})) {
        validateTitles(override?.titles, `${scope}.${key}.byEmotion.${emotionId}`, ids);
      }
    }
  }

  const pickTitle = (titles, excludeTitleIds) => {
    if (!rotation || titles.length === 1) return titles[0];
    const fresh = titles.filter((entry) => !excludeTitleIds.has(entry.id));
    const pool = fresh.length ? fresh : titles;
    return pool[pickIndex(pool.length)];
  };

  // title('explore', 'RECORD_EMOTION', { work: '무빙', emotion: '설렘' }, { emotionId: 1 })
  // -> { title: '〈무빙〉에서 느낀 설렘을 다시', titleId: 'explore.recordEmotion.1' }
  const title = (scope, key, vars = {}, { emotionId, excludeTitleIds = new Set() } = {}) => {
    const entry = config[scope]?.[key];
    if (!entry) throw new Error(`recommendationCopy: no titles for ${scope}.${key}`);
    const override = emotionId === undefined || emotionId === null ? null : entry.byEmotion?.[String(emotionId)];
    const chosen = pickTitle((override || entry).titles, excludeTitleIds);
    return { title: render(chosen.template, vars), titleId: chosen.id };
  };

  // Which of the computed candidates (at most candidateLimit) are shown: displayLimit of them at
  // random, in their original order; all of them when there are no more than displayLimit.
  const selectorFor = (limit) => (candidates) => {
    if (!rotation || candidates.length <= limit) return candidates.slice(0, limit);
    const indexes = candidates.map((_, index) => index);
    for (let i = 0; i < limit; i += 1) {
      const j = i + pickIndex(indexes.length - i);
      [indexes[i], indexes[j]] = [indexes[j], indexes[i]];
    }
    return indexes.slice(0, limit).sort((a, b) => a - b).map((index) => candidates[index]);
  };

  const withLimits = (base, limits) => {
    const copy = { ...base, ...limits, selectItems: selectorFor(limits.displayLimit) };
    // The same interface for one request: titles leave out the titleIds the app sent as prevTitleIds.
    copy.forRequest = ({ excludeTitleIds = [] } = {}) => {
      const excluded = new Set(excludeTitleIds);
      return { ...copy, title: (scope, key, vars, options = {}) => title(scope, key, vars, { ...options, excludeTitleIds: excluded }) };
    };
    // The limits of one scope (scopeLimits.<scope>, else the top-level ones).
    copy.forScope = (scope) => withLimits(copy, scopeLimits[scope] || { candidateLimit, displayLimit });
    return copy;
  };
  return withLimits({ title }, { candidateLimit, displayLimit });
};

module.exports = {
  createRecommendationCopy,
  render,
  ...createRecommendationCopy(),
};
