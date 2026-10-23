// Korean particles that depend on whether the preceding word ends in a final consonant (받침).
// The pair lists the form used after a final consonant first: '과와' -> 과 after 받침, otherwise 와.
const PAIRS = Object.freeze({
  과와: ['과', '와'],
  을를: ['을', '를'],
  이가: ['이', '가'],
  은는: ['은', '는'],
});

// A trailing digit is read in Korean (1988 -> 팔 -> 과); 영 일 삼 육 칠 팔 end in a final consonant.
const DIGITS_WITH_FINAL = new Set(['0', '1', '3', '6', '7', '8']);
const HANGUL_START = 0xac00;
const HANGUL_END = 0xd7a3;

// Trailing spaces and punctuation are not read ("기생충!" -> 충). Latin letters and other
// non-Hangul endings count as no final consonant.
const hasFinalConsonant = (word) => {
  const text = String(word ?? '').replace(/[^\p{L}\p{N}]+$/u, '');
  const last = text.slice(-1);
  if (!last) return false;
  const code = last.charCodeAt(0);
  if (code >= HANGUL_START && code <= HANGUL_END) return (code - HANGUL_START) % 28 !== 0;
  return DIGITS_WITH_FINAL.has(last);
};

const particleFor = (word, pair) => {
  const forms = PAIRS[pair];
  if (!forms) throw new Error(`Unknown particle pair: ${pair}`);
  return hasFinalConsonant(word) ? forms[0] : forms[1];
};

// "사랑의 불시착" + '과와' -> "사랑의 불시착과"
const withParticle = (word, pair) => {
  const text = String(word ?? '').trim();
  return `${text}${particleFor(text, pair)}`;
};

module.exports = {
  PARTICLE_PAIRS: Object.keys(PAIRS),
  hasFinalConsonant,
  particleFor,
  withParticle,
};
