// prevTitleIds=home.popular.1,explore.recordStory.2: the titleIds the app showed last time
// (GET /home?layout=rows, GET /recommendations/explore). Optional; malformed entries are ignored
// (never a 400) and at most MAX_PREV_TITLE_IDS are used.
const MAX_PREV_TITLE_IDS = 30;
const TITLE_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

const parsePrevTitleIds = (value) => {
  const raw = (Array.isArray(value) ? value : [value]).filter((part) => typeof part === 'string').join(',');
  return [...new Set(raw.split(',').map((part) => part.trim()).filter((part) => TITLE_ID_PATTERN.test(part)))].slice(0, MAX_PREV_TITLE_IDS);
};

module.exports = { MAX_PREV_TITLE_IDS, parsePrevTitleIds };
