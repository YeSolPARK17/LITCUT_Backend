// scripts/diagnose_explore.cjs with synthetic DB, TMDB and similarity data: the counts add up,
// match what the explore service really served, and the report has no titles or user data.
const test = require('node:test');
const assert = require('node:assert/strict');
const { diagnose, formatRun, comparison, guardPool, parseArgs, createMeter } = require('../scripts/diagnose_explore.cjs');
const { createSimilarByGroup } = require('../services/similarByGroup');

const DROP_KEYS = ['shownOnHome', 'shownEarlier', 'recorded', 'statusOnly', 'notInterested', 'age19', 'notInDb', 'dbMissing', 'noTitle',
  'otherGroup', 'duplicate', 'liked', 'anchorOrOther', 'animation', 'poolCut', 'ottUnavailable', 'candidateCut', 'displayCut', 'belowMinimum'];

const world = () => {
  // First: a work without any usable title (no Hangul, no Latin letters), popular enough to be fetched.
  const contents = [{ content_id: 1900, tmdb_id: 51900, title: 'タイトル', content_type: 'DRAMA', popularity: 2000, genres: '스릴러', genre_ids: [6] }];
  for (let i = 0; i < 160; i += 1) {
    const id = 1000 + i;
    contents.push({ content_id: id, tmdb_id: 50000 + id, title: `비밀작품${id}`, content_type: i % 2 ? 'MOVIE' : 'DRAMA', popularity: 1000 - i, genres: '스릴러', genre_ids: [6] });
  }
  for (const id of [1, 2, 3]) contents.push({ content_id: id, tmdb_id: 90000 + id, title: `기록작${id}`, content_type: 'DRAMA', popularity: 1, genres: '스릴러', genre_ids: [6] });
  const byId = new Map(contents.map((c) => [String(c.content_id), c]));
  const pool = contents.filter((c) => c.content_id >= 1000);
  const rated19 = new Set(['1003', '1011']);
  const recorded = ['1', '2', '3'];
  const status = { 1004: 'NOT_INTERESTED', 1006: 'WANT_TO_WATCH' };
  const liked = ['1008'];

  const homeRepository = {
    async getUserById() { return { user_id: 7, nickname: '비밀닉네임' }; },
    async getUserBirthDate() { return null; },
    async getRecordedContentIds() { return [...recorded, ...Object.keys(status)]; },
    async getCardsByIds(ids) { return ids.map((id) => byId.get(String(id))).filter(Boolean); },
    async getOnboardingCandidates({ contentType, genreIds, excludeIds, limit }) {
      return pool.filter((c) => c.content_type === contentType && c.genre_ids.includes(Number(genreIds[0])) && !excludeIds.map(String).includes(String(c.content_id)))
        .slice(0, limit).map((c) => ({ ...c, matched_genres: '스릴러' }));
    },
    async upsertTmdbContents() { throw new Error('must not write'); },
    async findContentIdsByTmdbIds({ contentType, tmdbIds }) { return contents.filter((c) => c.content_type === contentType && tmdbIds.includes(c.tmdb_id)); },
    async getAnimationGenreIds() { return ['5']; },
    async getContentIdsInGenres() { return []; },
    async getGenreNames(ids) { return ids.map((id) => ({ genre_id: id, genre_name: '스릴러' })); },
    async getContentRefsByIds(ids) { return contents.filter((c) => ids.map(String).includes(String(c.content_id))); },
    async getContentsByIds({ contentType, ids, excludeIds, limit }) {
      return ids.map((id) => byId.get(String(id))).filter((c) => c && c.content_type === contentType && !excludeIds.includes(String(c.content_id))).slice(0, limit);
    },
  };
  const exploreRepository = {
    async getOttProviders() { return []; },
    async getTmdbOttMapping() { return null; },
    async getContentOttRows() { return []; },
    async insertContentOtt() { throw new Error('must not write'); },
    async getGenres(ids) { return ids.map((id) => ({ genre_id: id, genre_name: '스릴러' })); },
    async getTmdbGenreMapping() { return null; },
    async getEmotionRecords() { return [{ content_id: 1, emotion_id: 1, title: '기록작1', content_type: 'DRAMA', source: 'OVERALL', record_id: 1 }]; },
    async getRecordAnchors() { return recorded.map((id) => ({ content_id: id, title: `기록작${id}`, content_type: 'DRAMA' })); },
    async getSeedStatuses() { return recorded.map((id) => ({ content_id: id, watch_status: 'WATCHED', completed_at: null, has_overall_review: 1 })); },
    async getContentGenres(ids) { return ids.map((id) => ({ content_id: Number(id), genre_id: 6, genre_name: '스릴러' })); },
    async getSameGenreContentIds() { return []; },
  };
  // Similar works per group: the first 40 works of each type, two anchors, two people.
  const provider = {
    async getSimilarByGroup({ contentType, group, limit, excludeContentIds = [], excludeAnchorContentIds = [] }) {
      const ex = new Set(excludeContentIds.map(String));
      const anchors = ['1', '2'].filter((a) => !excludeAnchorContentIds.map(String).includes(a));
      if (!anchors.length) return [];
      return pool.filter((c) => c.content_type === contentType).slice(0, 40).filter((c) => !ex.has(String(c.content_id))).slice(0, limit)
        .map((c, i) => ({
          contentId: String(c.content_id), score: 1 - i / 100, anchorContentId: anchors[i % anchors.length], anchorTitle: `기록작${anchors[i % anchors.length]}`,
          reasonDetail: group === 'PEOPLE' ? { personId: `p${i % 2}`, personName: '비밀배우' } : group === 'GENRE' ? { genreNames: ['스릴러'] } : { keywords: ['복수'] },
        }));
    },
  };
  const ages = {
    ruleFor: async () => 'EXCLUDE_19',
    order: async (rows) => rows.filter((row) => !rated19.has(String(row.content_id))),
  };
  const onboarding = { status: 'COMPLETED', preferredContentType: 'BOTH', genreIds: [6], ottIds: [], interestedContentIds: liked };
  return {
    deps: {
      homeRepository, exploreRepository,
      onboardingAdapter: { async getOnboardingPreferences() { return onboarding; } },
      getSimilarByGroup: createSimilarByGroup(provider, { warn: () => {} }),
      similarityActive: () => true,
      ages,
      // Common rows: popular works (some of them also explore candidates); TMDB discover returns a work not in the DB.
      commonRows: { async getRow() { return pool.slice(0, 30); } },
      interestedSimilar: { async getCandidates() { return []; } },
      discover: async ({ contentType }) => [{ contentId: 77777, contentType, title: '없는작품' }, ...pool.filter((c) => c.content_type === contentType).slice(60, 80).map((c) => ({ contentId: c.tmdb_id, contentType, title: c.title }))],
      fetchProviderIds: async () => [],
      userSets: {
        recorded: new Set(recorded),
        notInterested: new Set(['1004']),
        otherStatus: new Set(['1006']),
        liked: new Set(liked),
      },
    },
  };
};

test('diagnose: before/after runs, every section adds up and matches what the service served', async () => {
  const { deps } = world();
  const [before, after] = await diagnose({ userId: '7', deps, compare: 'home' });
  const runs = { before, after };
  assert.deepEqual(runs.before.home.rowCounts.slice(0, 3), [5, 5, 5], 'old home limits: 5 per row');
  assert.deepEqual(runs.after.home.rowCounts.slice(0, 3), [10, 10, 10], 'new home limits: 10 per row');
  assert.ok(runs.after.home.shown > runs.before.home.shown);

  for (const run of [runs.before, runs.after]) {
    for (const section of run.sections) {
      const c = section.counts;
      if (!section.attempts) continue;
      const dropped = DROP_KEYS.reduce((sum, key) => sum + c[key], 0);
      assert.equal(c.initial, dropped + c.final, `${section.key}: initial = drops + final`);
      assert.equal(c.final, section.shownByServer, `${section.key}: final matches the served items`);
      assert.equal(c.check, 0, `${section.key}: the card filter saw exactly the rows left after the exclusions`);
    }
  }
  const byKey = Object.fromEntries(runs.after.sections.map((s) => [s.key, s]));
  assert.ok(byKey.ONBOARDING_GENRE.counts.age19 > 0, '19-rated works are counted');
  assert.ok(byKey.ONBOARDING_GENRE.counts.noTitle > 0, 'a work without a usable title is counted as no info');
  assert.ok(byKey.ONBOARDING_GENRE.counts.notInterested + byKey.ONBOARDING_GENRE.counts.statusOnly + byKey.ONBOARDING_GENRE.counts.liked > 0);
  assert.ok(byKey.RECORD_STORY.counts.shownEarlier > 0, 'works shown by an earlier section are counted');
  assert.ok(byKey.RECORD_PEOPLE.counts.otherGroup + byKey.RECORD_GENRE.counts.otherGroup > 0, 'results of another anchor or person are counted');
  assert.ok(byKey.RECORD_EMOTION.counts.notInDb > 0, 'a TMDB work not in the DB is counted as no info');
  assert.equal(byKey.ONBOARDING_GENRE.shownByServer, 10, 'home works left before the pool cut: still a full section');
  assert.equal(byKey.RECORD_STORY.shownByServer, 10);
  const homeDrops = (run) => run.sections.reduce((sum, s) => sum + s.counts.shownOnHome, 0);
  assert.ok(homeDrops(runs.after) >= homeDrops(runs.before), 'more works on home, at least as many left out of explore');
});

test('report: counts only, no titles, nicknames or person names', async () => {
  const { deps } = world();
  const runs = await diagnose({ userId: '7', deps, compare: 'home' });
  const text = [...runs.map((run) => formatRun(run.label, run)), comparison(runs)].join('\n');
  for (const secret of ['비밀작품', '기록작', '비밀닉네임', '비밀배우', '없는작품', '복수']) assert.ok(!text.includes(secret), secret);
  assert.match(text, /처음 후보 \d+/);
  assert.match(text, /홈에서 보여준 작품 \d+ \| 앞 섹션에서 보여준 작품 \d+ \| 기록함 \d+ \| 관심 없음 \d+ \| 19세 \d+ \| 정보 없음 \d+ \| 기타 \d+/);
  assert.match(text, /섹션별 최종 개수: 홈 10\/5 → 홈 20\/10/);
});

test('read-only guard: anything but SELECT is refused before it reaches the DB; arguments are checked', async () => {
  const sent = [];
  const pool = {
    async query(sql) { sent.push(sql); return [[]]; },
    async execute(sql) { sent.push(sql); return [[]]; },
    async getConnection() { return { async query(sql) { sent.push(sql); return [[]]; }, async execute(sql) { sent.push(sql); return [[]]; } }; },
  };
  const meter = createMeter();
  guardPool(pool, meter);
  await pool.query('SELECT 1');
  await pool.execute({ sql: '\n  (SELECT 1) UNION (SELECT 2)' });
  for (const sql of ['INSERT INTO content VALUES (1)', 'UPDATE user SET nickname = 1', 'DELETE FROM content_ott', 'INSERT IGNORE INTO content_ott (content_id, ott_id) VALUES ?', '  REPLACE INTO x VALUES (1)']) {
    await assert.rejects(pool.query(sql), (e) => e.code === 'READ_ONLY_GUARD', sql);
  }
  const connection = await pool.getConnection();
  await assert.rejects(connection.execute('UPDATE content SET title = 1'), (e) => e.code === 'READ_ONLY_GUARD');
  assert.equal(sent.length, 2, 'only the two SELECTs reached the DB');

  assert.deepEqual(parseArgs(['--user=42']), { userId: '42', json: false, compare: 'story', storyLimits: [30, 100] });
  assert.deepEqual(parseArgs(['--user=42', '--json', '--story-limits=30,50,100']), { userId: '42', json: true, compare: 'story', storyLimits: [30, 50, 100] });
  assert.equal(parseArgs(['--user=42', '--compare=home']).compare, 'home');
  for (const bad of [[], ['--user='], ['--user=abc'], ['--user=0'], ['--user=1;DROP'], ['--user=1', '--compare=x'], ['--user=1', '--story-limits=0'], ['--user=1', '--story-limits=101'], ['--user=1', '--story-limits=a']]) assert.throws(() => parseArgs(bad), JSON.stringify(bad));
});

test('story comparison: RECORD_STORY read 30 vs 100 for the same user, counts add up in both runs', async () => {
  const { deps } = world();
  const runs = await diagnose({ userId: '7', deps });
  assert.deepEqual(runs.map((run) => run.label), ['이야기 조회 30', '이야기 조회 100']);
  const story = runs.map((run) => run.sections.find((s) => s.key === 'RECORD_STORY'));
  assert.ok(story[0].similarLimit >= 30 && story[1].similarLimit === 100, 'the effective read is reported');
  for (const run of runs) {
    for (const section of run.sections) {
      if (!section.attempts) continue;
      const c = section.counts;
      assert.equal(c.initial, DROP_KEYS.reduce((sum, key) => sum + c[key], 0) + c.final, `${run.label} ${section.key}`);
      assert.equal(c.final, section.shownByServer);
    }
  }
  assert.match(comparison(runs), /섹션별 최종 개수: 이야기 조회 30 → 이야기 조회 100/);
  // RECORD_STORY: one line per compared anchor, counts only.
  for (const section of story) {
    assert.ok(section.anchors?.length >= 1);
    assert.equal(section.anchors.filter((a) => a.chosen).length, section.status === 'OK' ? 1 : 0);
    assert.ok(section.anchors.every((a) => a.results >= a.afterFilters && a.left <= 20 && !('contentIds' in a)), 'no IDs kept in the summary');
  }
  const text = formatRun(runs[1].label, runs[1]);
  assert.match(text, /기준작 후보 \d+개/);
  assert.match(text, /1\. 유사작 \d+ → 제목·19세 등 필터 후 \d+ → 남는 후보 \d+/);
});
