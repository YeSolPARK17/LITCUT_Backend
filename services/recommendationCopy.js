// Titles for home rows and explore sections, read once from config/recommendationCopy.json.
// A broken config throws at load time (the shipped file is checked by a test), so a typo cannot
// silently produce empty titles.
const { PARTICLE_PAIRS, particleFor } = require('../utils/koreanParticle');
const defaultConfig = require('../config/recommendationCopy.json');

const PLACEHOLDERS = new Set(['nickname', 'genre', 'work', 'person', 'emotion', 'ottNames']);
const PLACEHOLDER_PATTERN = /\{(\w+)(?:\|([^}]+))?\}/g;
const SCOPES = ['home', 'explore'];

const validateTitles = (titles, where, ids) => {
  if (!Array.isArray(titles) || !titles.length) throw new Error(`recommendationCopy: ${where} needs titles`);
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

// Rotation (several titles per key) is a later feature: the first title is always used for now,
// and titleId lets the app and logs tell which one was shown.
const pickTitle = (titles) => titles[0];

const createRecommendationCopy = (config = defaultConfig) => {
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

  // title('explore', 'RECORD_EMOTION', { work: '무빙', emotion: '설렘' }, { emotionId: 1 })
  // -> { title: '〈무빙〉에서 느낀 설렘을 다시', titleId: 'explore.recordEmotion.1' }
  const title = (scope, key, vars = {}, { emotionId } = {}) => {
    const entry = config[scope]?.[key];
    if (!entry) throw new Error(`recommendationCopy: no titles for ${scope}.${key}`);
    const override = emotionId === undefined || emotionId === null ? null : entry.byEmotion?.[String(emotionId)];
    const chosen = pickTitle((override || entry).titles);
    return { title: render(chosen.template, vars), titleId: chosen.id };
  };

  // Which of the computed candidates (at most candidateLimit) are shown. Showing a random subset
  // later only changes this function.
  const selectItems = (candidates) => candidates.slice(0, displayLimit);

  return { title, selectItems, candidateLimit, displayLimit };
};

module.exports = {
  createRecommendationCopy,
  render,
  ...createRecommendationCopy(),
};
