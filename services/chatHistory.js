// Recent conversation the app sends with POST /api/chat (stateless: the server stores nothing).
// history: [{ role: 'user', text }, { role: 'assistant', text?, recommendedContentIds?, intent? }], oldest first,
// without the current message.
//   - More than MAX_ITEMS: only the latest MAX_ITEMS are kept (no error).
//   - Shape errors -> 400 INVALID_CHAT_HISTORY; text or total size over the limit -> 400 CHAT_HISTORY_LIMIT_EXCEEDED.
// Only these reach the model: user texts (redacted, as data) and the latest assistant intent (validated
// enums/short strings). Assistant text is checked and dropped: it never reaches any model call, so an
// edited history cannot put instructions in the server's mouth.
const { fail } = require('../utils/authError');
const { redactText } = require('../utils/redact');

const MAX_ITEMS = 6;
const MAX_USER_TEXT = 500;
const MAX_ASSISTANT_TEXT = 2000;
const MAX_IDS_PER_ITEM = 10;
const MAX_BYTES = 16 * 1024;
const MAX_TERMS = 5;
const MAX_TERM_LENGTH = 80;
const CONTENT_TYPES = ['ANY', 'MOVIE', 'DRAMA'];
const ID = /^[1-9][0-9]{0,19}$/;

const invalid = () => fail(400, 'INVALID_CHAT_HISTORY');
const tooLarge = () => fail(400, 'CHAT_HISTORY_LIMIT_EXCEEDED');
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const terms = (value) => {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_TERMS
    || !value.every((t) => typeof t === 'string' && t.trim() && t.length <= MAX_TERM_LENGTH)) invalid();
  return value.map((t) => redactText(t.trim()));
};

// The public intent the server returned earlier ({ contentType, genres, keywords }); null when absent.
const toIntent = (value) => {
  if (value === undefined || value === null) return null;
  if (!isObject(value) || !CONTENT_TYPES.includes(value.contentType)) invalid();
  return { contentType: value.contentType, genres: terms(value.genres), keywords: terms(value.keywords) };
};

const toIds = (value) => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) invalid();
  if (value.length > MAX_IDS_PER_ITEM) tooLarge();
  return value.map((id) => {
    const text = typeof id === 'number' && Number.isSafeInteger(id) ? String(id) : id;
    if (typeof text !== 'string' || !ID.test(text)) invalid();
    return text;
  });
};

// Returns { requests, previousIntent, shownContentIds }; empty for an absent history.
function parseChatHistory(raw) {
  const empty = { requests: [], previousIntent: null, shownContentIds: [] };
  if (raw === undefined || raw === null) return empty;
  if (!Array.isArray(raw)) invalid();
  const items = raw.slice(-MAX_ITEMS);
  for (const item of items) {
    if (!isObject(item) || !['user', 'assistant'].includes(item.role)) invalid();
    if (item.role === 'user') {
      if (typeof item.text !== 'string' || !item.text.trim()) invalid();
      if (item.text.length > MAX_USER_TEXT) tooLarge();
      if (item.recommendedContentIds !== undefined || item.intent !== undefined) invalid();
    } else if (item.text !== undefined && item.text !== null) {
      if (typeof item.text !== 'string') invalid();
      if (item.text.length > MAX_ASSISTANT_TEXT) tooLarge();
    }
  }
  if (Buffer.byteLength(JSON.stringify(items)) > MAX_BYTES) tooLarge();

  const requests = items.filter((i) => i.role === 'user').map((i) => redactText(i.text.trim()));
  let previousIntent = null;
  const shown = [];
  for (const item of items) {
    if (item.role !== 'assistant') continue;
    const intent = toIntent(item.intent);
    if (intent) previousIntent = intent;
    shown.push(...toIds(item.recommendedContentIds));
  }
  return { requests, previousIntent, shownContentIds: [...new Set(shown)] };
}

const hasHistory = (history) => history.requests.length > 0 || history.previousIntent !== null;

module.exports = { parseChatHistory, hasHistory, MAX_ITEMS, MAX_USER_TEXT, MAX_ASSISTANT_TEXT, MAX_IDS_PER_ITEM, MAX_BYTES };
