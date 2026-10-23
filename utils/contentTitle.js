// Display title for recommendation cards: the Korean title, else an English title, else none
// (the card is dropped). TMDB ko-KR falls back to the original title when there is no Korean
// translation, so "Korean" means the title contains Hangul.
const hasHangul = (title) => /[가-힣]/.test(String(title ?? ''));

// Latin letters with digits, punctuation and symbols only: used as "English" when TMDB gave no
// separate English title (e.g. "Judging Amy").
const isLatinTitle = (title) => {
  const text = String(title ?? '').trim();
  return Boolean(text) && /\p{Script=Latin}/u.test(text) && /^[\p{Script=Latin}\p{N}\p{P}\p{S}\s]+$/u.test(text);
};

// title: the stored (ko-KR request) title; englishTitle: TMDB en-US title when known.
const pickDisplayTitle = ({ title, englishTitle = null }) => {
  if (hasHangul(title)) return String(title).trim();
  if (isLatinTitle(englishTitle)) return String(englishTitle).trim();
  if (isLatinTitle(title)) return String(title).trim();
  return null;
};

module.exports = { hasHangul, isLatinTitle, pickDisplayTitle };
