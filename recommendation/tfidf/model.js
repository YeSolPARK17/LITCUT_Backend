'use strict';
// TF-IDF neighbor model for services/tasteScores.js, in plain Node (no Python, no DB, no network).
// A port of LITCUT_Backend_tfidf recommendation/algorithm/tmdb_group_neighbors.py + fit_blocks():
//   - per content type (MOVIE, DRAMA) and per block (overview, keywords, genres, people = actors only)
//     a TF-IDF matrix like scikit-learn TfidfVectorizer(lowercase, token_pattern (?u)\b\w\w+\b,
//     ngram_range (1,2) for overview else (1,1), min_df 1, max_df .98, sublinear_tf, smooth idf,
//     l2 norm, max_features 12000 overview / 5000 others), cosine similarity between contents;
//   - STORY = .6 overview + .4 keywords (a missing block counts 0), PEOPLE = people, GENRE = genres;
//   - per anchor and group the 50 best neighbors with a score > 0 and a reason (a shared actor for
//     PEOPLE, a shared genre for GENRE), ordered by score (GENRE: then story score), then content ID.
// Difference from scikit-learn: ties at the max_features cut keep the alphabetically first terms
// (scikit-learn's order there is unspecified). Scores are rounded to 8 decimals like the Python model.
const crypto = require('node:crypto');

const GROUPS = Object.freeze(['PEOPLE', 'STORY', 'GENRE']);
const CONTENT_TYPES = Object.freeze(['MOVIE', 'DRAMA']);
const TOP_N = 50;
const STORY_WEIGHTS = Object.freeze({ overview: 0.6, keywords: 0.4 });
const BLOCKS = Object.freeze({
  overview: { ngramMax: 2, maxFeatures: 12000 },
  keywords: { ngramMax: 1, maxFeatures: 5000 },
  genres: { ngramMax: 1, maxFeatures: 5000 },
  people: { ngramMax: 1, maxFeatures: 5000 },
});
const MAX_DF = 0.98;
// Display translations of TMDB genres (same table as the Python model); sourceName keeps the original.
const GENRE_KO = {
  12: '모험', 14: '판타지', 16: '애니메이션', 18: '드라마', 27: '공포', 28: '액션', 35: '코미디', 36: '역사', 37: '서부', 53: '스릴러',
  80: '범죄', 99: '다큐멘터리', 878: 'SF', 9648: '미스터리', 10402: '음악', 10749: '로맨스', 10751: '가족', 10752: '전쟁',
  10759: '액션 & 모험', 10762: '어린이', 10763: '뉴스', 10764: '리얼리티', 10765: 'SF & 판타지', 10766: '연속극', 10767: '토크',
  10768: '전쟁 & 정치', 10770: 'TV 영화',
};
const ALGORITHM = Object.freeze({
  name: 'TMDB_GROUP_V2', implementation: 'node', genreLabels: 'TMDB_KO_DISPLAY_V1', actorsOnly: true,
  storyWeights: STORY_WEIGHTS, missingBlock: 'ZERO', topN: TOP_N,
});

// Python's \w (Unicode letters, numbers, underscore), runs of two or more.
const TOKEN = /[\p{L}\p{N}_]{2,}/gu;
const tokenize = (text) => String(text || '').toLowerCase().match(TOKEN) || [];
const terms = (text, ngramMax) => {
  const tokens = tokenize(text);
  if (ngramMax < 2) return tokens;
  const result = [...tokens];
  for (let i = 0; i + 1 < tokens.length; i += 1) result.push(`${tokens[i]} ${tokens[i + 1]}`);
  return result;
};

const documents = (row) => ({
  overview: row.overview || '',
  keywords: (row.keywords || []).map((k) => `keywordid_${k.id} ${k.name}`).join(' '),
  genres: (row.genres || []).map((g) => `genreid_${g.id}`).join(' '),
  people: (row.actors || []).map((p) => `actorid_${p.id}`).join(' '),
});

// Rows of sparse l2-normalized vectors: Map(termIndex -> weight). Empty vocabulary -> all empty.
const fitBlock = (texts, { ngramMax, maxFeatures }) => {
  const counted = texts.map((text) => {
    const counts = new Map();
    for (const term of terms(text, ngramMax)) counts.set(term, (counts.get(term) || 0) + 1);
    return counts;
  });
  const df = new Map();
  const tf = new Map();
  for (const counts of counted) {
    for (const [term, n] of counts) {
      df.set(term, (df.get(term) || 0) + 1);
      tf.set(term, (tf.get(term) || 0) + n);
    }
  }
  const select = (maxDf) => {
    const limit = maxDf * texts.length;
    const kept = [...df.keys()].filter((term) => df.get(term) <= limit);
    if (kept.length <= maxFeatures) return kept;
    return kept.sort((a, b) => tf.get(b) - tf.get(a) || (a < b ? -1 : a > b ? 1 : 0)).slice(0, maxFeatures);
  };
  // As scikit-learn: no term left after max_df -> retry with max_df 1.0; still none -> zero block.
  let vocabulary = select(MAX_DF);
  if (!vocabulary.length) vocabulary = select(1);
  const index = new Map(vocabulary.map((term, i) => [term, i]));
  const n = texts.length;
  const idf = vocabulary.map((term) => Math.log((1 + n) / (1 + df.get(term))) + 1);
  return counted.map((counts) => {
    const vector = new Map();
    let norm = 0;
    for (const [term, count] of counts) {
      const i = index.get(term);
      if (i === undefined) continue;
      const value = (1 + Math.log(count)) * idf[i];
      vector.set(i, value);
      norm += value * value;
    }
    norm = Math.sqrt(norm);
    if (norm > 0) for (const [i, value] of vector) vector.set(i, value / norm);
    return vector;
  });
};

// Cosine of every pair through an inverted index: one Float64Array per row.
const cosineRows = (vectors) => {
  const postings = new Map();
  vectors.forEach((vector, row) => {
    for (const [term, value] of vector) {
      if (!postings.has(term)) postings.set(term, []);
      postings.get(term).push([row, value]);
    }
  });
  return vectors.map((vector) => {
    const scores = new Float64Array(vectors.length);
    for (const [term, value] of vector) {
      for (const [other, weight] of postings.get(term)) scores[other] += value * weight;
    }
    return scores;
  });
};

const round8 = (value) => Math.round(value * 1e8) / 1e8;
const clamp01 = (value) => Math.min(1, Math.max(0, value));

const named = (value) => typeof value?.name === 'string' && value.name.trim();
const commonNamed = (left = [], right = []) => left.filter((a) => named(a) && right.some((b) => named(b)
  && (a.id && b.id ? String(a.id) === String(b.id) : !a.id && !b.id && a.name.trim() === b.name.trim())));
const hasReason = (group, anchor, candidate) => {
  if (group === 'PEOPLE') return commonNamed(anchor.actors, candidate.actors).length > 0;
  if (group === 'GENRE') return commonNamed(anchor.genres, candidate.genres).length > 0;
  return true;
};

const canonical = (value) => (Array.isArray(value) ? value.map(canonical)
  : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]))
    : value);
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

const ID = /^[1-9][0-9]*$/;
const validateRows = (rows) => {
  const seen = new Set();
  for (const row of rows) {
    const contentId = String(row?.content_id ?? '');
    if (!ID.test(contentId) || !ID.test(String(row.tmdb_id ?? '')) || !CONTENT_TYPES.includes(row.content_type)
      || typeof row.title !== 'string' || seen.has(contentId)) {
      throw Object.assign(new Error('TFIDF_INPUT_INVALID'), { code: 'TFIDF_INPUT_INVALID' });
    }
    seen.add(contentId);
  }
};

const localizeGenres = (row) => ({
  ...row,
  genres: (row.genres || []).map((g) => ({
    ...g,
    sourceName: g.sourceName ?? g.name ?? '',
    name: String(g.name ?? '').trim() ? (GENRE_KO[Number(g.id)] || g.name) : '',
  })),
});

// rows: { content_id, tmdb_id, content_type, title, overview, genres, keywords, actors, tv_type }
// (ids as decimal strings, named lists as { id, name }). Returns the artifact services/tasteScores.js reads.
const buildModel = (inputRows, { createdAt = new Date().toISOString(), source = 'TMDB_ACTIVE' } = {}) => {
  validateRows(inputRows);
  const rows = inputRows
    .map((row) => localizeGenres({ ...row, content_id: String(row.content_id), tmdb_id: String(row.tmdb_id) }))
    .sort((a, b) => (a.content_type < b.content_type ? -1 : a.content_type > b.content_type ? 1 : 0)
      || (BigInt(a.content_id) < BigInt(b.content_id) ? -1 : 1));
  const version = sha256(JSON.stringify(canonical({ rows, algorithm: ALGORITHM })));
  const neighbors = [];
  const zeroVectors = {};
  for (const contentType of CONTENT_TYPES) {
    const typed = rows.filter((row) => row.content_type === contentType);
    const docs = typed.map(documents);
    const cos = {};
    zeroVectors[contentType] = {};
    for (const [block, options] of Object.entries(BLOCKS)) {
      const vectors = fitBlock(docs.map((doc) => doc[block]), options);
      zeroVectors[contentType][block] = vectors.filter((v) => !v.size).length;
      cos[block] = cosineRows(vectors);
    }
    typed.forEach((anchor, i) => {
      for (const group of GROUPS) {
        const ranked = [];
        typed.forEach((candidate, j) => {
          if (i === j) return;
          const story = round8(clamp01(STORY_WEIGHTS.overview * cos.overview[i][j] + STORY_WEIGHTS.keywords * cos.keywords[i][j]));
          const score = group === 'STORY' ? story : round8(clamp01(cos[group === 'PEOPLE' ? 'people' : 'genres'][i][j]));
          if (!(score > 0) || !Number.isFinite(score) || !hasReason(group, anchor, candidate)) return;
          ranked.push({ group, contentType, anchorContentId: anchor.content_id, contentId: candidate.content_id, score, storyScore: story });
        });
        ranked.sort((a, b) => b.score - a.score || (group === 'GENRE' ? b.storyScore - a.storyScore : 0)
          || (BigInt(a.contentId) < BigInt(b.contentId) ? -1 : 1));
        neighbors.push(...ranked.slice(0, TOP_N));
      }
    });
  }
  return {
    schemaVersion: 1,
    version,
    algorithm: ALGORITHM,
    createdAt,
    source,
    storyWeights: STORY_WEIGHTS,
    missingStoryBlockPolicy: 'ZERO_NO_REDISTRIBUTION',
    stats: { rows: rows.length, zeroVectors, neighborCounts: Object.fromEntries(GROUPS.map((g) => [g, neighbors.filter((n) => n.group === g).length])) },
    rows,
    neighbors,
  };
};

module.exports = { GROUPS, TOP_N, ALGORITHM, tokenize, terms, documents, fitBlock, cosineRows, buildModel, canonical, sha256 };
