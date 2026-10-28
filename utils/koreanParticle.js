// Korean particles that depend on whether the preceding word ends in a final consonant (받침).
// The pair lists the form used after a final consonant first: '과와' -> 과 after 받침, otherwise 와.
// '으로로' -> 으로 after 받침, but 로 after ㄹ 받침 (서울로) and after no 받침 (부산으로 / 도쿄로).
const PAIRS = Object.freeze({
  과와: ['과', '와'],
  을를: ['을', '를'],
  이가: ['이', '가'],
  은는: ['은', '는'],
  으로로: ['으로', '로'],
});

// A trailing digit is read in Korean (1988 -> 팔 -> 과); 영 일 삼 육 칠 팔 end in a final consonant,
// 일 칠 팔 in ㄹ.
const DIGITS_WITH_FINAL = new Set(['0', '1', '3', '6', '7', '8']);
const DIGITS_WITH_RIEUL = new Set(['1', '7', '8']);
const HANGUL_START = 0xac00;
const HANGUL_END = 0xd7a3;
const RIEUL = 8; // index of ㄹ among the final consonants

const FINAL = Object.freeze({ NONE: 'none', RIEUL: 'rieul', OTHER: 'other' });

// Trailing spaces and punctuation are not read ("기생충!" -> 충). Latin letters and other
// non-Hangul endings count as no final consonant.
const finalConsonantOf = (word) => {
  const text = String(word ?? '').replace(/[^\p{L}\p{N}]+$/u, '');
  const last = text.slice(-1);
  if (!last) return FINAL.NONE;
  const code = last.charCodeAt(0);
  if (code >= HANGUL_START && code <= HANGUL_END) {
    const final = (code - HANGUL_START) % 28;
    if (!final) return FINAL.NONE;
    return final === RIEUL ? FINAL.RIEUL : FINAL.OTHER;
  }
  if (DIGITS_WITH_RIEUL.has(last)) return FINAL.RIEUL;
  return DIGITS_WITH_FINAL.has(last) ? FINAL.OTHER : FINAL.NONE;
};

const hasFinalConsonant = (word) => finalConsonantOf(word) !== FINAL.NONE;

const particleFor = (word, pair) => {
  const forms = PAIRS[pair];
  if (!forms) throw new Error(`Unknown particle pair: ${pair}`);
  const final = finalConsonantOf(word);
  if (pair === '으로로') return final === FINAL.OTHER ? forms[0] : forms[1];
  return final === FINAL.NONE ? forms[1] : forms[0];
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
