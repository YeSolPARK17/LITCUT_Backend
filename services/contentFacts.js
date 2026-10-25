// Per-content facts seen in TMDB lists (display title, animation genre) kept by internal content_id,
// so rows read back from the DB can use them. Contents never seen in a TMDB list fall back to the
// stored title and to content_genre.
const memoryCache = require('./memoryCache');
const { hasHangul, isLatinTitle, pickDisplayTitle } = require('../utils/contentTitle');

const TMDB_ANIMATION_GENRE = 16;
const TTL_MS = 1000 * 60 * 60 * 24 * 7;
const key = (contentId) => `content-facts:v1:${contentId}`;

const createContentFacts = ({ cache = memoryCache } = {}) => {
  // content: a TMDB list item (title, englishTitle, genreIds).
  const remember = (contentId, content) => {
    cache.set(key(contentId), {
      title: pickDisplayTitle(content),
      animation: Array.isArray(content.genreIds) && content.genreIds.includes(TMDB_ANIMATION_GENRE),
    }, TTL_MS);
  };

  // The title to show for a DB row, or null when it has neither a Korean nor an English title.
  const displayTitle = (row) => {
    if (hasHangul(row.title)) return String(row.title).trim();
    const facts = cache.get(key(row.content_id));
    if (facts) return facts.title;
    return isLatinTitle(row.title) ? String(row.title).trim() : null;
  };

  const isAnimation = (contentId) => cache.get(key(contentId))?.animation === true;

  return { displayTitle, isAnimation, remember };
};

module.exports = { TMDB_ANIMATION_GENRE, createContentFacts, ...createContentFacts() };
