const test = require('node:test');
const assert = require('node:assert/strict');
const {
  RECORD_KIND, IMPRESSION, SECTION, createSeedEligibility,
  classifyRecord, contentImpression, isFinished, isSeedEligible, buildSeedPolicy,
} = require('../services/seedEligibility');
const policy = require('../config/seedEmotionPolicy.json');
const emotionMapping = require('../config/emotionMapping.json');
const { createExploreRepository } = require('../repositories/exploreRepository');

// Seed rules for the record-based explore sections. Pure functions, no DB.
// Emotions: 1 설레요, 2 놀랐어요 (POSITIVE), 4 화나요, 5 슬퍼요 (INTENSE), 3 애매해요 (WEAK_NEGATIVE).

let nextId = 1;
const episode = (episodeNumber, emotionIds, extra = {}) => ({ id: nextId++, emotionIds, episodeNumber, createdAt: `2026-11-${String(episodeNumber).padStart(2, '0')}T00:00:00Z`, ...extra });
const overall = (emotionIds, recordedAt = '2026-11-20T00:00:00Z', extra = {}) => ({ id: nextId++, emotionIds, recordedAt, createdAt: recordedAt, ...extra });

const eligible = (records, state = {}) => {
  const { impression, emotionId } = contentImpression(records);
  return {
    impression,
    emotionId,
    emotion: isSeedEligible({ impression, ...state, section: SECTION.EMOTION }),
    other: isSeedEligible({ impression, ...state, section: SECTION.OTHER }),
  };
};

test('policy file: the five emotions are classified and the 0.6 threshold is a setting', () => {
  assert.deepEqual(policy.categories, { 1: 'POSITIVE', 2: 'POSITIVE', 3: 'WEAK_NEGATIVE', 4: 'INTENSE', 5: 'INTENSE' });
  assert.equal(policy.positiveRatioThreshold, 0.6);
  assert.equal(emotionMapping.emotions['3'], undefined, 'emotionMapping.json (chatbot, titles) is unchanged: 애매해요 still has no entry');
});

test('classifyRecord: POS / NEG / MIXED / INTENSE / NONE', () => {
  assert.equal(classifyRecord([1]), RECORD_KIND.POS);
  assert.equal(classifyRecord([2, 5]), RECORD_KIND.POS, 'an intense emotion next to a positive one stays POS');
  assert.equal(classifyRecord([3]), RECORD_KIND.NEG);
  assert.equal(classifyRecord([3, 4]), RECORD_KIND.NEG, '애매해요 without a positive emotion is NEG');
  assert.equal(classifyRecord([4, 5]), RECORD_KIND.INTENSE);
  assert.equal(classifyRecord([]), RECORD_KIND.NONE);
  assert.equal(classifyRecord([99]), RECORD_KIND.NONE, 'an unknown emotion counts as none');
});

test('1. 하차 + 설레요 -> excluded in every section', () => {
  const result = eligible({ episodes: [episode(1, [1])] }, { watchStatus: 'DROPPED' });
  assert.equal(result.impression, IMPRESSION.POSITIVE);
  assert.deepEqual([result.emotion, result.other], [false, false]);
});

test('2. 관심없음 + 설레요 -> excluded in every section', () => {
  const result = eligible({ overall: [overall([1])] }, { watchStatus: 'NOT_INTERESTED', hasOverallReview: true });
  assert.deepEqual([result.emotion, result.other], [false, false]);
});

test('3. overall 설레요 + episode 애매해요 -> the overall review decides, an anchor', () => {
  const result = eligible({ overall: [overall([1])], episodes: [episode(1, [3]), episode(2, [3])] }, { hasOverallReview: true });
  assert.equal(result.impression, IMPRESSION.POSITIVE);
  assert.equal(result.emotionId, 1);
  assert.deepEqual([result.emotion, result.other], [true, true]);
});

test('4. overall 애매해요 + episode 설레요 -> excluded', () => {
  const result = eligible({ overall: [overall([3])], episodes: [episode(1, [1]), episode(2, [1])] }, { watchStatus: 'WATCHED', hasOverallReview: true });
  assert.equal(result.impression, IMPRESSION.UNDECIDED);
  assert.deepEqual([result.emotion, result.other], [false, false]);
});

test('5. no overall, episode 1 설레요, episode 2 애매해요 -> the newest episode is NEG: undecided, excluded', () => {
  const result = eligible({ episodes: [episode(1, [1]), episode(2, [3])] }, { watchStatus: 'WATCHING' });
  assert.equal(result.impression, IMPRESSION.UNDECIDED);
  assert.deepEqual([result.emotion, result.other], [false, false]);
});

test('6. no overall, episodes 애매해요 / 설레요 / 설레요 -> 5/6 >= 0.6, an anchor', () => {
  const result = eligible({ episodes: [episode(1, [3]), episode(2, [1]), episode(3, [1])] }, { watchStatus: 'WATCHING' });
  assert.equal(result.impression, IMPRESSION.POSITIVE);
  assert.deepEqual([result.emotion, result.other], [true, true]);
});

test('7. 화나요 only + 다 봄 -> an anchor, title emotion 화나요 (통쾌함)', () => {
  const result = eligible({ episodes: [episode(1, [4])] }, { watchStatus: 'WATCHED' });
  assert.equal(result.impression, IMPRESSION.INTENSE);
  assert.equal(result.emotionId, 4);
  assert.equal(emotionMapping.emotions[String(result.emotionId)].noun, '통쾌함');
  assert.deepEqual([result.emotion, result.other], [true, true]);
});

test('8. 화나요 only + 보는 중 -> excluded', () => {
  const result = eligible({ episodes: [episode(1, [4])] }, { watchStatus: 'WATCHING' });
  assert.deepEqual([result.emotion, result.other], [false, false]);
});

test('9. 슬퍼요 only + 다 봄 -> an anchor', () => {
  const result = eligible({ episodes: [episode(1, [5]), episode(2, [5])] }, { watchStatus: 'WATCHED' });
  assert.equal(result.impression, IMPRESSION.INTENSE);
  assert.equal(result.emotionId, 5);
  assert.deepEqual([result.emotion, result.other], [true, true]);
});

test('10. one record with 설레요 + 화나요 -> an anchor, title emotion 설렘', () => {
  const result = eligible({ episodes: [episode(1, [4, 1])] }, { watchStatus: 'WATCHING' });
  assert.equal(result.impression, IMPRESSION.POSITIVE);
  assert.equal(result.emotionId, 1);
  assert.equal(emotionMapping.emotions['1'].noun, '설렘');
  assert.deepEqual([result.emotion, result.other], [true, true]);
});

test('11. one record with 설레요 + 애매해요 -> MIXED (alone: undecided, excluded)', () => {
  assert.equal(classifyRecord([1, 3]), RECORD_KIND.MIXED);
  const result = eligible({ episodes: [episode(1, [1, 3])] }, { watchStatus: 'WATCHED' });
  assert.equal(result.impression, IMPRESSION.UNDECIDED);
  assert.deepEqual([result.emotion, result.other], [false, false]);
});

test('12. records without an emotion only -> not for RECORD_EMOTION, still for the other sections and the genre fallback', () => {
  const result = eligible({ episodes: [episode(1, []), episode(2, [])] }, { watchStatus: 'WATCHING' });
  assert.equal(result.impression, IMPRESSION.NONE);
  assert.deepEqual([result.emotion, result.other], [false, true]);

  // Through buildSeedPolicy: a content with records but no emotion rows (only a status row).
  const seeds = buildSeedPolicy({ emotionRows: [], statusRows: [{ content_id: 9, watch_status: 'WATCHING', completed_at: null, has_overall_review: 0 }] });
  assert.deepEqual(seeds.emotionSeeds, []);
  assert.equal(seeds.isAnchorAllowed(9), true);
  assert.deepEqual(seeds.blockedAnchorIds, []);
});

test('13. without overall_review_emotion the episode emotions alone decide', async () => {
  const calls = [];
  const repository = createExploreRepository({
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes('overall_review_emotion')) throw Object.assign(new Error('no table'), { code: 'ER_NO_SUCH_TABLE' });
      return [[
        { content_id: 1, emotion_id: 1, title: '무빙', content_type: 'DRAMA', source: 'EPISODE', record_id: 12, episode_number: 2, created_at: '2026-11-02', recorded_at: '2026-11-02' },
        { content_id: 1, emotion_id: 3, title: '무빙', content_type: 'DRAMA', source: 'EPISODE', record_id: 11, episode_number: 1, created_at: '2026-11-01', recorded_at: '2026-11-01' },
      ]];
    },
  });
  const rows = await repository.getEmotionRecords('7', 2000);
  assert.equal(calls.length, 2, 'retried without the overall reviews');
  assert.deepEqual(calls[1].params, ['7', 2000]);
  assert.ok(!calls[1].sql.includes('overall_review'), 'episode records only');

  // 1화 애매해요 (weight 1), 2화 설레요 (weight 2): 2/3 >= 0.6 -> POSITIVE.
  const seeds = buildSeedPolicy({ emotionRows: rows, statusRows: [] });
  assert.deepEqual(seeds.emotionSeeds.map((s) => [s.content_id, s.emotion_id, s.impression]), [[1, 1, 'POSITIVE']]);
  assert.equal(seeds.isAnchorAllowed(1), true);
});

test('finished rule (INTENSE): 화나요 + no status + overall review -> an anchor', () => {
  const result = eligible({ episodes: [episode(1, [4])] }, { watchStatus: null, hasOverallReview: true });
  assert.deepEqual([result.emotion, result.other], [true, true]);
});

test('finished rule (INTENSE): 화나요 + no status + no overall review + no completed_at -> excluded', () => {
  const result = eligible({ episodes: [episode(1, [4])] }, { watchStatus: null, hasOverallReview: false, completedAt: null });
  assert.deepEqual([result.emotion, result.other], [false, false]);
});

test('finished rule (INTENSE): 화나요 + DROPPED + overall review -> excluded', () => {
  const result = eligible({ overall: [overall([4])] }, { watchStatus: 'DROPPED', hasOverallReview: true });
  assert.deepEqual([result.emotion, result.other], [false, false]);
});

test('isFinished: WATCHED, an overall review or completed_at; nothing else', () => {
  assert.equal(isFinished({ watchStatus: 'WATCHED' }), true);
  assert.equal(isFinished({ hasOverallReview: true }), true);
  assert.equal(isFinished({ watchStatus: 'WATCHING', completedAt: new Date('2026-11-10') }), true);
  assert.equal(isFinished({ watchStatus: 'WATCHING' }), false);
  assert.equal(isFinished({}), false);
});

test('weights: episode order (not input order), exactly 0.6 counts, below does not; the threshold is configurable', () => {
  // MIXED x3 then POS x2: (4 + 5) / 15 = 0.6.
  const records = [episode(5, [1]), episode(1, [1, 3]), episode(4, [2]), episode(3, [1, 3]), episode(2, [1, 3])];
  assert.equal(contentImpression({ episodes: records }).impression, IMPRESSION.POSITIVE);
  // POS, POS, MIXED: 3 / 6 = 0.5.
  const lower = [episode(1, [1]), episode(2, [1]), episode(3, [1, 3])];
  assert.equal(contentImpression({ episodes: lower }).impression, IMPRESSION.UNDECIDED);
  const lenient = createSeedEligibility({ ...policy, positiveRatioThreshold: 0.5 });
  assert.equal(lenient.contentImpression({ episodes: lower }).impression, IMPRESSION.POSITIVE);
});

test('ordering: records without an emotion take no weight; same episode by creation time, then record ID', () => {
  // Newest emotion record is the second record of episode 2 (later creation time): 애매해요 -> undecided.
  const sameEpisode = [
    episode(2, [3], { createdAt: '2026-11-03T00:00:00Z' }),
    episode(2, [1], { createdAt: '2026-11-02T00:00:00Z' }),
    episode(3, []),
  ];
  assert.equal(contentImpression({ episodes: sameEpisode }).impression, IMPRESSION.UNDECIDED,
    'the emotionless episode 3 is not the newest record');
  // Same creation time: the higher record ID is newer.
  const sameTime = [
    { id: 21, emotionIds: [1], episodeNumber: 1, createdAt: '2026-11-01T00:00:00Z' },
    { id: 20, emotionIds: [3], episodeNumber: 1, createdAt: '2026-11-01T00:00:00Z' },
  ];
  // ID 20 애매해요 (weight 1), then ID 21 설레요 (weight 2): 2/3 -> POSITIVE, whatever the input order.
  assert.equal(contentImpression({ episodes: sameTime }).impression, IMPRESSION.POSITIVE);
  assert.equal(contentImpression({ episodes: [...sameTime].reverse() }).impression, IMPRESSION.POSITIVE);
  // Swapped IDs: 애매해요 is now the newest record -> undecided.
  const swapped = sameTime.map((record) => ({ ...record, id: record.id === 21 ? 20 : 21 }));
  assert.equal(contentImpression({ episodes: swapped }).impression, IMPRESSION.UNDECIDED);
});

test('INTENSE with emotionless records stays INTENSE; several overall reviews: only the newest with an emotion counts', () => {
  assert.equal(contentImpression({ episodes: [episode(1, []), episode(2, [5]), episode(3, [4])] }).impression, IMPRESSION.INTENSE);
  const newestNeg = { overall: [overall([1], '2026-11-01T00:00:00Z'), overall([3], '2026-11-05T00:00:00Z'), overall([], '2026-11-09T00:00:00Z')] };
  assert.equal(contentImpression(newestNeg).impression, IMPRESSION.UNDECIDED);
});

test('title emotion: newest positive record; within one record the app display order (설레요 before 놀랐어요, 화나요 before 슬퍼요)', () => {
  assert.equal(contentImpression({ episodes: [episode(1, [1]), episode(2, [2, 1])] }).emotionId, 1);
  assert.equal(contentImpression({ episodes: [episode(1, [1]), episode(2, [2])] }).emotionId, 2);
  assert.equal(contentImpression({ episodes: [episode(1, [5, 4])] }).emotionId, 4);
  assert.equal(contentImpression({ episodes: [episode(1, [4]), episode(2, [5])] }).emotionId, 5);
});

test('buildSeedPolicy: per content, newest first; blocked IDs include dropped status-only contents', () => {
  const rows = [
    // newest first, as the repository returns them
    { content_id: 3, emotion_id: 1, title: 'C3', content_type: 'DRAMA', source: 'EPISODE', record_id: 30, episode_number: 1 },
    { content_id: 1, emotion_id: 3, title: 'C1', content_type: 'DRAMA', source: 'OVERALL', record_id: 10 },
    { content_id: 1, emotion_id: 1, title: 'C1', content_type: 'DRAMA', source: 'EPISODE', record_id: 11, episode_number: 1 },
    { content_id: 2, emotion_id: 4, title: 'C2', content_type: 'MOVIE', source: 'EPISODE', record_id: 20, episode_number: 1 },
    { content_id: 2, emotion_id: 2, title: 'C2', content_type: 'MOVIE', source: 'EPISODE', record_id: 20, episode_number: 1 },
  ];
  const statusRows = [
    { content_id: 3, watch_status: 'DROPPED', completed_at: null, has_overall_review: 0 },
    { content_id: 1, watch_status: 'WATCHED', completed_at: null, has_overall_review: 1 },
    { content_id: 8, watch_status: 'NOT_INTERESTED', completed_at: null, has_overall_review: 0 },
  ];
  const seeds = buildSeedPolicy({ emotionRows: rows, statusRows });
  assert.deepEqual(seeds.emotionSeeds.map((s) => [s.content_id, s.emotion_id]), [[2, 2]],
    '3 dropped, 1 decided by its 애매해요 overall review; 2 has 화나요 + 놀랐어요 in one record -> POS, 놀라움');
  assert.deepEqual(seeds.blockedAnchorIds, ['3', '1', '8']);
  assert.equal(seeds.isAnchorAllowed('2'), true);
  assert.equal(seeds.isAnchorAllowed(8), false);
});

test('policy validation: a broken settings file fails at load', () => {
  assert.throws(() => createSeedEligibility({ ...policy, positiveRatioThreshold: 1.5 }), /positiveRatioThreshold/);
  assert.throws(() => createSeedEligibility({ ...policy, categories: { 1: 'HAPPY' } }), /categories/);
});
