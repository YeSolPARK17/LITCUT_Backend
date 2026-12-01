// scripts/verify_sentiment_reco.cjs: read-only check of the review sentiment rules for one user.
// Fake DB, repository, OpenAI and explore run; no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseArgs, verify, format, injectExplore, exploreFor, simulatedData, SIM_ID,
} = require('../scripts/verify_sentiment_reco.cjs');

const SECRET_TEXT = '정말 지루하고 시간 아까웠다 a.b@example.com';

// User 7: content 1 = overall 설레요 + text NEG 0.9; content 2 = episodes 설레요 x2;
// content 3 = 설레요 but DROPPED; content 4 = scene record only (no emotion).
const world = ({ sentimentRows } = {}) => {
  const queries = [];
  const exploreRepository = {
    async getEmotionRecords() {
      return [
        { content_id: 1, emotion_id: 1, source: 'OVERALL', record_id: 11, created_at: '2026-11-20T00:00:00Z', recorded_at: '2026-11-20T00:00:00Z', title: 'A', content_type: 'DRAMA', tmdb_id: 1 },
        { content_id: 2, emotion_id: 1, source: 'EPISODE', record_id: 22, episode_number: 2, created_at: '2026-11-19T00:00:00Z', recorded_at: '2026-11-19T00:00:00Z', title: 'B', content_type: 'DRAMA', tmdb_id: 2 },
        { content_id: 2, emotion_id: 1, source: 'EPISODE', record_id: 21, episode_number: 1, created_at: '2026-11-18T00:00:00Z', recorded_at: '2026-11-18T00:00:00Z', title: 'B', content_type: 'DRAMA', tmdb_id: 2 },
        { content_id: 3, emotion_id: 1, source: 'EPISODE', record_id: 31, episode_number: 1, created_at: '2026-11-17T00:00:00Z', recorded_at: '2026-11-17T00:00:00Z', title: 'C', content_type: 'DRAMA', tmdb_id: 3 },
      ];
    },
    async getSeedStatuses() {
      return [{ content_id: 1, watch_status: 'WATCHED', has_overall_review: 1 }, { content_id: 3, watch_status: 'DROPPED' }];
    },
    async getTextSentimentRecords(userId, limit, options) {
      assert.deepEqual(options, { includeIconRecords: true });
      return sentimentRows ?? [{ content_id: 1, label: 'NEG', confidence: 0.9, source: 'OVERALL', record_id: 11, has_icon: 1 }];
    },
  };
  const db = {
    async query(sql, params) {
      queries.push(sql);
      assert.match(sql, /^\s*SELECT/);
      if (sql.includes('UNION SELECT content_id FROM scene_record')) return [[1, 2, 3, 4].map((id) => ({ content_id: id }))];
      if (sql.includes('FROM content WHERE content_id IN')) return [params.map((id) => ({ content_id: Number(id), title: `작품${id}`, content_type: 'DRAMA', tmdb_id: Number(id) }))];
      if (sql.includes('TIMESTAMPDIFF')) return [[{ lag_seconds: 3 }, { lag_seconds: 5 }, { lag_seconds: 9 }, { lag_seconds: 86400 }]];
      if (sql.includes('MAX(episode_number)')) return [[{ max_episode: 2 }]];
      throw new Error(`unexpected ${sql}`);
    },
  };
  const classified = [];
  const classifier = { async classify(text) { classified.push(text); return { label: 'NEG', confidence: 0.95, model: 'gpt-5.4-mini' }; } };
  const exploreRuns = [];
  const runExplore = async ({ flags, sim }) => {
    exploreRuns.push({ flags, sim });
    const blocked = sim ? ['1', '2', '3'] : ['1', '3'];
    return {
      sections: { RECORD_STORY: { status: 'OK', anchorContentId: sim ? '4' : '2' }, RECORD_EMOTION: { status: sim ? 'EMPTY' : 'OK', anchorContentId: sim ? null : '2' } },
      blockedAnchorIds: blocked, emotionSeedIds: sim ? [] : ['2'], storyAnchorIds: sim ? ['4'] : ['2', '4'], storyChosen: sim ? '4' : '2',
    };
  };
  return { deps: { exploreRepository, db, classifier, runExplore, similarityProvider: () => 'available' }, queries, classified, exploreRuns };
};
const options = (extra = {}) => ({ userId: '7', contentId: null, simulate: null, forceFlags: false, explore: true, json: false, ...extra });
const byId = (report, id) => report.contents.find((c) => c.contentId === id);

test('parseArgs: user required; --text needs --content; --emotion/--type only with --text; --assume format', () => {
  assert.deepEqual(parseArgs(['--user=7']), { userId: '7', contentId: null, simulate: null, forceFlags: false, explore: true, json: false });
  const sim = parseArgs(['--user=7', '--content=3', '--text=별로였다', '--emotion=1', '--type=episode', '--episode=4', '--force-flags', '--no-explore']);
  assert.deepEqual(sim.simulate, { text: '별로였다', emotionId: 1, type: 'EPISODE', episode: 4, assume: null });
  assert.equal(sim.forceFlags, true);
  assert.equal(sim.explore, false);
  assert.deepEqual(parseArgs(['--user=7', '--content=3', '--assume=NEG:0.92']).simulate.assume, { label: 'NEG', confidence: 0.92 });
  for (const bad of [[], ['--user=x'], ['--user=7', '--text=a'], ['--user=7', '--emotion=1'], ['--user=7', '--content=1', '--text=a', '--emotion=9'],
    ['--user=7', '--content=1', '--text=a', '--type=SCENE'], ['--user=7', '--content=1', '--text=a', '--episode=2'], ['--user=7', '--content=1', '--assume=BAD'],
    ['--user=7', '--content=1', '--text']]) {
    assert.throws(() => parseArgs(bad), { code: 'USAGE' }, bad.join(' '));
  }
});

test('--user: flags from .env; with OVERRIDE_ICON the overridden overall review excludes content 1 (reason shown, changed by sentiment)', async () => {
  const w = world();
  const report = await verify({ options: options(), deps: w.deps, env: { REVIEW_SENTIMENT_OVERRIDE_ICON: 'true' } });
  assert.deepEqual([report.flags.useInReco, report.flags.overrideIcon, report.flags.forced], [false, true, false]);
  const c1 = byId(report, '1');
  assert.equal(c1.impression, 'UNDECIDED');
  assert.equal(c1.anchorAllowed, false);
  assert.deepEqual(c1.reasons, ['POSITIVE_RATIO_LOW', 'SENTIMENT_OVERRIDE']);
  assert.equal(c1.changedBySentiment, true);
  assert.deepEqual(c1.withoutSentiment, { impression: 'POSITIVE', anchorAllowed: true, emotionAnchor: true });
  assert.deepEqual(c1.records.map((r) => [r.source, r.iconKind, r.text, r.overridden, r.kind, r.weight]), [['OVERALL', 'POS', { label: 'NEG', confidence: 0.9 }, true, 'MIXED', 1]]);

  assert.equal(byId(report, '2').anchorAllowed, true);
  assert.equal(byId(report, '2').emotionAnchor, true);
  assert.deepEqual(byId(report, '3').reasons, ['WATCH_STATUS:DROPPED']);
  const c4 = byId(report, '4');
  assert.deepEqual([c4.impression, c4.anchorAllowed, c4.emotionAnchor, c4.emotionReasons], ['NONE', true, false, ['NO_EMOTION_ICON']]);
  assert.deepEqual(report.summary, { contents: 4, anchorAllowed: 2, emotionAnchors: 1, changedBySentiment: 1 });
  assert.deepEqual(report.lag, { analyzed: 4, realtime: 3, medianSeconds: 5, p90Seconds: 9, maxSeconds: 9, other: 1 });
  assert.equal(w.exploreRuns.length, 0, 'no explore run without --content');
  const text = format(report);
  assert.match(text, /감상평 보정/);
  assert.match(text, /작품1/);
});

test('--user with flags off: the same records keep content 1; --force-flags assumes both flags on', async () => {
  const off = await verify({ options: options(), deps: world().deps, env: {} });
  assert.equal(byId(off, '1').anchorAllowed, true);
  assert.equal(byId(off, '1').changedBySentiment, false);
  assert.equal(byId(off, '1').records[0].text.label, 'NEG', 'the stored result is shown even when not used');
  const forced = await verify({ options: options({ forceFlags: true }), deps: world().deps, env: {} });
  assert.deepEqual([forced.flags.useInReco, forced.flags.overrideIcon, forced.flags.forced], [true, true, true]);
  assert.equal(byId(forced, '1').anchorAllowed, false);
  assert.match(format(forced), /--force-flags/);
});

test('below REVIEW_SENTIMENT_OVERRIDE_MIN_CONFIDENCE nothing changes', async () => {
  const report = await verify({
    options: options({ forceFlags: true }),
    deps: world({ sentimentRows: [{ content_id: 1, label: 'NEG', confidence: 0.8, source: 'OVERALL', record_id: 11, has_icon: 1 }] }).deps,
    env: {},
  });
  assert.equal(byId(report, '1').anchorAllowed, true);
  assert.equal(byId(report, '1').records[0].overridden, false);
});

test('--content: detail with weights and ratio, explore run once (current)', async () => {
  const w = world();
  const report = await verify({ options: options({ contentId: '2' }), deps: w.deps, env: { REVIEW_SENTIMENT_OVERRIDE_ICON: 'true' } });
  const c2 = report.target.before;
  assert.deepEqual([c2.decidedBy, c2.rule, c2.pos, c2.total, c2.ratio], ['EPISODES', 'RATIO', 3, 3, 1]);
  assert.deepEqual(c2.records.map((r) => [r.episodeNumber, r.weight]).sort(), [[1, 1], [2, 2]]);
  assert.equal(w.exploreRuns.length, 1);
  assert.deepEqual(report.explore.before, {
    blocked: false, emotionSeedRank: 1, emotionSeedCount: 1, storyCandidate: true, storyCandidateIds: ['2', '4'],
    anchorIn: ['RECORD_STORY', 'RECORD_EMOTION'],
    sections: { RECORD_STORY: { status: 'OK', anchorContentId: '2' }, RECORD_EMOTION: { status: 'OK', anchorContentId: '2' } },
  });
  assert.equal(report.explore.after, null);
  assert.match(format(report), /긍정 3\/3 = 1\.00/);
});

test('--text: OpenAI gets only the masked text, nothing is printed or stored; before/after of judgement and explore', async () => {
  const w = world();
  const report = await verify({
    options: options({ contentId: '2', simulate: { text: SECRET_TEXT, emotionId: 1, type: 'OVERALL', episode: null, assume: null } }),
    deps: w.deps,
    env: { REVIEW_SENTIMENT_OVERRIDE_ICON: 'true' },
  });
  assert.deepEqual(w.classified, ['정말 지루하고 시간 아까웠다 [EMAIL]'], 'one call, e-mail masked');
  assert.deepEqual(report.simulation.sentiment, { label: 'NEG', confidence: 0.95, source: 'openai', model: 'gpt-5.4-mini' });
  const after = report.simulation.after;
  assert.equal(after.decidedBy, 'OVERALL_ICON', 'the new overall review decides alone');
  assert.equal(after.anchorAllowed, false);
  assert.ok(after.reasons.includes('SENTIMENT_OVERRIDE'));
  assert.equal(report.target.before.anchorAllowed, true);
  assert.equal(w.exploreRuns.length, 2);
  assert.equal(w.exploreRuns[1].sim.emotionRows[0].record_id, SIM_ID);
  assert.deepEqual(report.explore.after.anchorIn, []);
  assert.equal(report.explore.after.blocked, true);
  for (const out of [format(report), JSON.stringify(report)]) {
    assert.doesNotMatch(out, /지루하고|아까웠다|example\.com|EMAIL/, 'neither the input text nor the masked text is printed');
  }
  assert.ok(w.queries.every((sql) => /^\s*SELECT/.test(sql)), 'SELECT only');
});

test('--assume: no OpenAI call; EPISODE gets the next episode number; short text -> NONE without a call', async () => {
  let w = world();
  let report = await verify({
    options: options({ contentId: '2', explore: false, simulate: { text: null, emotionId: 1, type: 'EPISODE', episode: null, assume: { label: 'NEG', confidence: 0.9 } } }),
    deps: w.deps,
    env: { REVIEW_SENTIMENT_OVERRIDE_ICON: 'true' },
  });
  assert.equal(w.classified.length, 0);
  assert.equal(report.simulation.episodeNumber, 3);
  // Episodes 1, 2 POS and 3 MIXED (override): 3/6 = 0.5 -> excluded.
  assert.deepEqual([report.simulation.after.pos, report.simulation.after.total, report.simulation.after.anchorAllowed], [3, 6, false]);
  assert.equal(report.explore, undefined);

  w = world();
  report = await verify({
    options: options({ contentId: '2', explore: false, simulate: { text: '굿', emotionId: 1, type: 'OVERALL', episode: null, assume: null } }),
    deps: w.deps,
    env: {},
  });
  assert.equal(w.classified.length, 0);
  assert.deepEqual(report.simulation.sentiment, { label: 'NONE', confidence: null, source: 'short-text', model: null });
});

test('simulated content without records: noted that the similarity model does not read it as an anchor', async () => {
  const report = await verify({
    options: options({ contentId: '99', simulate: { text: null, emotionId: 1, type: 'OVERALL', episode: null, assume: { label: 'POS', confidence: 0.9 } } }),
    deps: world().deps,
    env: {},
  });
  assert.equal(report.target.recorded, false);
  assert.equal(report.target.before, null);
  assert.equal(report.simulation.after.anchorAllowed, true);
  assert.match(report.explore.note, /기록이 없어/);
});

test('injectExplore / simulatedData: the simulated rows replace the reads; icon rows only with includeIconRecords', async () => {
  const data = { emotionRows: [], statusRows: [], sentimentRows: [], recordedIds: [] };
  const sim = simulatedData(data, { contentId: '5', info: { title: 'T' }, type: 'OVERALL', emotionId: 1, episode: null, sentiment: { label: 'NEG', confidence: 0.9 } });
  assert.equal(sim.emotionRows[0].record_id, SIM_ID);
  assert.deepEqual(sim.statusRows, [{ content_id: 5, watch_status: null, completed_at: null, has_overall_review: 1 }]);
  const repo = injectExplore({ getContentGenres: async () => ['g'], getEmotionRecords: async () => ['real'] }, sim);
  assert.deepEqual(await repo.getEmotionRecords('7', 2000), sim.emotionRows);
  assert.deepEqual(await repo.getTextSentimentRecords('7', 2000), [], 'icon row hidden from the icon-less read');
  assert.equal((await repo.getTextSentimentRecords('7', 2000, { includeIconRecords: true })).length, 1);
  assert.deepEqual(await repo.getContentGenres(), ['g'], 'other reads pass through');
  assert.equal(exploreFor(null, '1'), null);
});
