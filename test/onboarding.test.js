const test = require('node:test');
const assert = require('node:assert/strict');
const { createOnboardingRepository } = require('../repositories/onboardingRepository');
const { createOnboardingService, normalizeOptionFilters, normalizePreferences } = require('../services/onboardingService');
const { createOnboardingController } = require('../controllers/onboardingController');
const createOnboardingRouter = require('../routes/onboardingRoutes').createOnboardingRouter;
const { createAuthenticate } = require('../middleware/authenticate');

const validPreferences = {
  preferredContentType: 'BOTH',
  interestedContentIds: ['1201', '2388'],
  genreIds: ['3', '8'],
  moodCodes: ['IMMERSIVE', 'WARM'],
  ottIds: ['2', '5'],
};

const fakeResponse = () => ({
  statusCode: 200,
  headers: {},
  setHeader(name, value) { this.headers[name] = value; },
  status(value) { this.statusCode = value; return this; },
  json(value) { this.body = value; return this; },
});

test('validation preserves BIGINT IDs as strings and accepts the Android content type options', () => {
  const input = { ...validPreferences, interestedContentIds: ['9007199254740993'] };
  assert.deepEqual(normalizePreferences(input), input);
  for (const type of ['MOVIE', 'DRAMA', 'BOTH']) {
    assert.equal(normalizePreferences({ ...validPreferences, preferredContentType: type }).preferredContentType, type);
  }
});

test('validation rejects missing selections, duplicate IDs, numeric IDs, unknown moods and client userId', () => {
  const cases = [
    { ...validPreferences, genreIds: [] },
    { ...validPreferences, genreIds: ['3', '3'] },
    { ...validPreferences, interestedContentIds: [1201] },
    { ...validPreferences, moodCodes: ['NOT_A_MOOD'] },
    { ...validPreferences, userId: '5' },
    { ...validPreferences, preferredContentType: 'ANY' },
    { ...validPreferences, ottIds: ['18446744073709551616'] },
  ];
  for (const input of cases) assert.throws(() => normalizePreferences(input), { status: 400, code: 'INVALID_REQUEST' });
});

test('GET maps absent profiles to REQUIRED and retains legacy exemption', async () => {
  const service = createOnboardingService({ repository: {
    async getOnboarding(userId) {
      assert.equal(userId, '7');
      return null;
    },
    async getOptions() { return { genres: [], moods: [], ottProviders: [] }; },
    async replacePreferences() { throw new Error('not expected'); },
  } });
  assert.deepEqual(await service.get('7'), { status: 'REQUIRED', preferences: null });
  const legacy = createOnboardingService({ repository: {
    async getOnboarding() { return { status: 'LEGACY_SKIPPED', preferences: null }; },
  } });
  assert.deepEqual(await legacy.get('8'), { status: 'LEGACY_SKIPPED', preferences: null });
});

test('GET returns COMPLETED state with saved preferences', async () => {
  const completed = {
    status: 'COMPLETED', completedAt: '2026-10-16T01:00:00Z', preferences: validPreferences,
  };
  const service = createOnboardingService({ repository: { async getOnboarding(id) { assert.equal(id, '11'); return completed; } } });
  assert.deepEqual(await service.get('11'), completed);
});

test('options use DB-backed genre and OTT IDs with Android display labels and fixed moods', async () => {
  const service = createOnboardingService({ repository: {
    async getOptions() {
      return {
        genres: [{ genre_id: 3n, genre_name: 'Action' }, { genre_id: 88n, genre_name: 'Documentary' }],
        moods: [{ mood_code: 'IMMERSIVE', display_name: '몰입감 있는' }],
        ottProviders: [{ ott_id: 5n, ott_name: 'Netflix' }, { ott_id: 9n, ott_name: 'Unknown Service' }],
        interestedContents: {
          contents: [{ content_id: 9007199254740993n, title: 'Film', content_type: 'MOVIE', release_year: 2024, poster_url: null }],
          page: 0, size: 20, totalElements: 1, totalPages: 1, hasNext: false,
        },
      };
    },
  }, popularContents: null });
  const options = await service.options('7');
  assert.deepEqual(options.preferredContentTypes.map(item => item.code), ['MOVIE', 'DRAMA', 'BOTH']);
  assert.deepEqual(options.genres, [
    { id: '3', name: 'Action', displayName: '액션' },
    { id: '88', name: 'Documentary', displayName: 'Documentary' },
  ]);
  assert.deepEqual(options.moodCodes, [{ code: 'IMMERSIVE', displayName: '몰입감 있는' }]);
  assert.deepEqual(options.ottProviders, [
    { id: '5', name: 'Netflix', displayName: '넷플릭스' },
    { id: '9', name: 'Unknown Service', displayName: 'Unknown Service' },
  ]);
  assert.deepEqual(options.interestedContents, {
    contents: [{ contentId: '9007199254740993', title: 'Film', contentType: 'MOVIE', releaseYear: 2024, posterUrl: null }],
    page: 0, size: 20, totalElements: 1, totalPages: 1, hasNext: false,
  });
});

test('option query validation normalizes search and bounds pagination', () => {
  assert.deepEqual(normalizeOptionFilters({ contentQuery: '  film  ', contentType: 'MOVIE', page: '2', size: '10' }), {
    contentQuery: 'film', contentType: 'MOVIE', page: 2, size: 10,
  });
  for (const input of [
    { page: '-1' }, { size: '51' }, { contentType: 'BOTH' }, { userId: '9' }, { contentQuery: 'x'.repeat(101) },
  ]) assert.throws(() => normalizeOptionFilters(input), { status: 400, code: 'INVALID_REQUEST' });
});

test('options Repository returns DB-only page of live contents with bound filters and count', async () => {
  const calls = [];
  const repository = createOnboardingRepository({
    async execute(options, values) {
      calls.push({ sql: options.sql, values });
      if (options.sql.includes('SELECT content_id, title')) return [[{
        content_id: '9007199254740993', title: 'Film', content_type: 'MOVIE', release_year: 2024, poster_url: null,
      }], []];
      if (options.sql.includes('COUNT(*)')) return [[{ totalElements: 22 }], []];
      if (options.sql.includes('FROM genre')) return [[], []];
      if (options.sql.includes('FROM onboarding_mood')) return [[], []];
      if (options.sql.includes('FROM ott_provider')) return [[], []];
      throw new Error('unexpected query');
    },
  });
  const options = await repository.getOptions({ contentQuery: 'film', contentType: 'MOVIE', page: 2, size: 10 });
  const contentQuery = calls.find(call => call.sql.includes('SELECT content_id, title'));
  const countQuery = calls.find(call => call.sql.includes('COUNT(*)'));
  assert.match(contentQuery.sql, /deleted_at IS NULL/);
  assert.match(contentQuery.sql, /title LIKE \?/);
  assert.match(contentQuery.sql.trim(), /^SELECT/i);
  assert.doesNotMatch(contentQuery.sql, /TMDB/i);
  assert.deepEqual(contentQuery.values, ['%film%', 'MOVIE', 10, 20]);
  assert.deepEqual(countQuery.values, ['%film%', 'MOVIE']);
  assert.deepEqual(options.interestedContents, {
    contents: [{ content_id: '9007199254740993', title: 'Film', content_type: 'MOVIE', release_year: 2024, poster_url: null }],
    page: 2, size: 10, totalElements: 22, totalPages: 3, hasNext: true,
  });
});

test('repository GET is scoped to authenticated ID and returns all saved choices', async () => {
  const calls = [];
  const pool = {
    async execute(options, values) {
      calls.push({ sql: options.sql, values });
      if (options.sql.includes('FROM user_onboarding_profile')) return [[{
        onboarding_status: 'COMPLETED', preferred_content_type: 'BOTH', completed_at: '2026-10-16T01:00:00Z',
      }], []];
      if (options.sql.includes('FROM user_preferred_genre')) return [[{ genre_id: '3' }], []];
      if (options.sql.includes('FROM user_interested_content')) return [[{ content_id: '9007199254740993' }], []];
      if (options.sql.includes('FROM user_preferred_mood')) return [[{ mood_code: 'WARM' }], []];
      if (options.sql.includes('FROM user_preferred_ott')) return [[{ ott_id: '5' }], []];
      throw new Error('unexpected query');
    },
  };
  const result = await createOnboardingRepository(pool).getOnboarding('42');
  assert.deepEqual(result.preferences, {
    preferredContentType: 'BOTH',
    interestedContentIds: ['9007199254740993'],
    genreIds: ['3'],
    moodCodes: ['WARM'],
    ottIds: ['5'],
  });
  assert(calls.every(call => call.values[0] === '42'));
});

test('recommendation preference repository helper returns selected string IDs and moods for only that user', async () => {
  const calls = [];
  const repository = createOnboardingRepository({
    async execute(options, values) {
      calls.push({ sql: options.sql, values });
      if (options.sql.includes('FROM user_onboarding_profile')) return [[{ onboarding_status: 'COMPLETED' }], []];
      if (options.sql.includes('FROM user_preferred_genre')) return [[{ genre_id: 9007199254740993n }], []];
      if (options.sql.includes('FROM user_preferred_ott')) return [[{ ott_id: 7n }], []];
      if (options.sql.includes('FROM user_preferred_mood')) return [[{ mood_code: 'WARM' }], []];
      throw new Error('unexpected query');
    },
  });
  assert.deepEqual(await repository.getRecommendationPreferences('42'), {
    genreIds: ['9007199254740993'], ottIds: ['7'], moodCodes: ['WARM'],
  });
  assert(calls.every(call => call.values[0] === '42'));
});

test('recommendation preference helper returns empty selections for REQUIRED and LEGACY_SKIPPED users', async () => {
  for (const status of [null, 'LEGACY_SKIPPED']) {
    const calls = [];
    const repository = createOnboardingRepository({
      async execute(options, values) {
        calls.push(options.sql);
        if (options.sql.includes('FROM user_onboarding_profile')) return [status ? [{ onboarding_status: status }] : [], []];
        throw new Error('preference tables should not be queried');
      },
    });
    assert.deepEqual(await repository.getRecommendationPreferences('9'), { genreIds: [], ottIds: [], moodCodes: [] });
    assert.equal(calls.length, 1);
  }
});

const makeTransactionalPool = ({ missingReference = null, failOn = null } = {}) => {
  const state = { calls: [], committed: 0, rolledBack: 0, released: 0 };
  const connection = {
    async beginTransaction() { state.calls.push('BEGIN'); },
    async commit() { state.committed += 1; state.calls.push('COMMIT'); },
    async rollback() { state.rolledBack += 1; state.calls.push('ROLLBACK'); },
    release() { state.released += 1; },
    async execute(options, values = []) {
      const sql = options.sql;
      state.calls.push({ sql, values });
      if (failOn && sql.includes(failOn)) throw new Error('synthetic write failure');
      if (sql.startsWith('SELECT') && sql.includes('AS selected_id')) {
        const table = /FROM `([^`]+)`/.exec(sql)?.[1];
        if (table === missingReference) return [[], []];
        return [values.map(selected_id => ({ selected_id })), []];
      }
      if (sql.includes('SELECT completed_at')) return [[{ completed_at: '2026-10-16T01:00:00Z' }], []];
      return [{ affectedRows: 1 }, []];
    },
  };
  return {
    state,
    pool: {
      async getConnection() { return connection; },
      async execute() { throw new Error('transaction connection expected'); },
    },
  };
};

test('PUT validates reference rows and atomically replaces profile plus four relation sets', async () => {
  const { pool, state } = makeTransactionalPool();
  const result = await createOnboardingRepository(pool).replacePreferences('7', validPreferences);
  assert.equal(result.status, 'COMPLETED');
  assert.equal(state.committed, 1);
  assert.equal(state.rolledBack, 0);
  assert.equal(state.released, 1);
  assert.equal(state.calls.filter(call => typeof call === 'object' && call.sql.startsWith('DELETE FROM')).length, 4);
  assert.equal(state.calls.filter(call => typeof call === 'object' && call.sql.startsWith('INSERT INTO `user_')).length, 4);
  assert(state.calls.some(call => typeof call === 'object' && call.sql.includes('FROM `content`') && call.sql.includes('deleted_at IS NULL')));
  const writes = state.calls.filter(call => typeof call === 'object' && !call.sql.startsWith('SELECT'));
  assert(writes.every(call => call.values.includes('7')));
  assert(state.calls.every(call => typeof call === 'string' || !call.sql.includes('userId')));
});

test('repeating the same PUT safely replaces relations and remains COMPLETED', async () => {
  const { pool, state } = makeTransactionalPool();
  const repository = createOnboardingRepository(pool);
  const first = await repository.replacePreferences('7', validPreferences);
  const second = await repository.replacePreferences('7', validPreferences);
  assert.equal(first.status, 'COMPLETED');
  assert.equal(second.status, 'COMPLETED');
  assert.equal(state.committed, 2);
  assert.equal(state.rolledBack, 0);
  assert.equal(state.calls.filter(call => typeof call === 'object' && call.sql.startsWith('DELETE FROM')).length, 8);
});

test('PUT rejects unknown references and rolls back without writes', async () => {
  const { pool, state } = makeTransactionalPool({ missingReference: 'genre' });
  await assert.rejects(createOnboardingRepository(pool).replacePreferences('7', validPreferences), {
    status: 400, code: 'UNKNOWN_REFERENCE_ID',
  });
  assert.equal(state.committed, 0);
  assert.equal(state.rolledBack, 1);
  assert.equal(state.released, 1);
  assert.equal(state.calls.filter(call => typeof call === 'object' && !call.sql.startsWith('SELECT')).length, 0);
});

test('PUT rolls back all preference writes on a later insert failure', async () => {
  const { pool, state } = makeTransactionalPool({ failOn: 'INSERT INTO `user_preferred_mood`' });
  await assert.rejects(createOnboardingRepository(pool).replacePreferences('7', validPreferences), /synthetic write failure/);
  assert.equal(state.committed, 0);
  assert.equal(state.rolledBack, 1);
  assert.equal(state.released, 1);
});

test('controller takes identity from req.user and never reads query userId', async () => {
  const seen = [];
  const controller = createOnboardingController({ getService: () => ({
    async get(id) { seen.push(id); return { status: 'REQUIRED', preferences: null }; },
  }) });
  const res = fakeResponse();
  await controller.get({ user: { id: '42' }, query: { userId: '99' } }, res, error => { throw error; });
  assert.deepEqual(seen, ['42']);
  assert.equal(res.body.status, 'REQUIRED');
});

test('routes put authentication middleware before every handler', () => {
  const authenticate = (_req, _res, next) => next();
  const router = createOnboardingRouter({
    authenticate,
    getService: () => ({
      async get() { return { status: 'REQUIRED', preferences: null }; },
      async save() { return { status: 'COMPLETED', preferences: validPreferences }; },
      async options() { return {}; },
    }),
  });
  const routes = router.stack.filter(layer => layer.route);
  assert.deepEqual(routes.map(layer => [layer.route.path, Object.keys(layer.route.methods)[0]]), [
    ['/options', 'get'], ['/', 'get'], ['/', 'put'],
  ]);
  assert(routes.every(layer => layer.route.stack[0].handle === authenticate));
});

test('missing Bearer authentication is rejected with 401 before onboarding handler access', async () => {
  const middleware = createAuthenticate(() => ({ async authenticate() { throw new Error('must not authenticate without a token'); } }));
  let received;
  await middleware({ get() { return undefined; } }, {}, error => { received = error; });
  assert.equal(received.status, 401);
  assert.equal(received.code, 'AUTHENTICATION_REQUIRED');
});

test('every seeded OTT name maps to its Android label (Disney+ keeps the plus sign key)', async () => {
  const seeded = ['Netflix', 'TVING', 'Coupang Play', 'Disney+', 'WATCHA', 'Wavve', 'Laftel', 'Apple TV+', 'Amazon Prime Video'];
  const service = createOnboardingService({ repository: {
    async getOptions() {
      return {
        genres: [], moods: [],
        ottProviders: seeded.map((name, index) => ({ ott_id: BigInt(index + 1), ott_name: name })),
        interestedContents: { contents: [], page: 0, size: 20, totalElements: 0, totalPages: 0, hasNext: false },
      };
    },
  } });
  const options = await service.options('7');
  assert.deepEqual(options.ottProviders.map(item => item.displayName),
    ['넷플릭스', '티빙', '쿠팡플레이', '디즈니+', '왓챠', '웨이브', '라프텔', 'Apple TV', '아마존 프라임']);
});

// Onboarding genre visibility (genre.is_onboarding_visible): hidden genres are for classification only.
const visibilityPool = ({ hasColumn, hiddenGenreIds = [] }) => {
  const calls = [];
  const missing = () => Object.assign(new Error("Unknown column 'is_onboarding_visible'"), { code: 'ER_BAD_FIELD_ERROR' });
  const execute = async (options, values = []) => {
    const sql = options.sql;
    calls.push({ sql, values });
    if (sql.includes('is_onboarding_visible') && !hasColumn) throw missing();
    if (sql.includes('FROM genre') && !sql.includes('selected_id')) {
      const rows = [{ genre_id: '1', genre_name: '액션' }, { genre_id: '10', genre_name: '휴먼·드라마' }];
      return [sql.includes('is_onboarding_visible = 1') ? rows.filter((r) => !hiddenGenreIds.includes(r.genre_id)) : rows, []];
    }
    if (sql.includes('AS selected_id')) {
      const visibleOnly = sql.includes('FROM `genre`') && sql.includes('is_onboarding_visible = 1');
      return [values.filter((v) => !(visibleOnly && hiddenGenreIds.includes(v))).map((selected_id) => ({ selected_id })), []];
    }
    if (sql.includes('COUNT(*)')) return [[{ totalElements: 0 }], []];
    if (sql.includes('SELECT completed_at')) return [[{ completed_at: '2026-10-23T01:00:00Z' }], []];
    if (sql.startsWith('SELECT')) return [[], []];
    return [{ affectedRows: 1 }, []];
  };
  const connection = {
    async beginTransaction() {}, async commit() {}, async rollback() {}, release() {}, execute,
  };
  return { calls, pool: { execute, async getConnection() { return connection; } } };
};

test('options list only onboarding-visible genres; before the migration every genre, as before', async () => {
  const withColumn = visibilityPool({ hasColumn: true, hiddenGenreIds: ['10'] });
  const visible = await createOnboardingRepository(withColumn.pool).getOptions({});
  assert.deepEqual(visible.genres.map((g) => g.genre_name), ['액션']);
  assert.ok(withColumn.calls.some((c) => /FROM genre WHERE is_onboarding_visible = 1 ORDER BY genre_name/.test(c.sql)));

  const noColumn = visibilityPool({ hasColumn: false });
  const all = await createOnboardingRepository(noColumn.pool).getOptions({});
  assert.deepEqual(all.genres.map((g) => g.genre_name), ['액션', '휴먼·드라마']);
});

test('saving a hidden genre id is rejected like an unknown id; without the column any genre is accepted', async () => {
  const prefs = { ...validPreferences, genreIds: ['1', '10'] };
  const hidden = visibilityPool({ hasColumn: true, hiddenGenreIds: ['10'] });
  await assert.rejects(createOnboardingRepository(hidden.pool).replacePreferences('7', prefs), (error) => error.status === 400);

  const visibleOnly = visibilityPool({ hasColumn: true, hiddenGenreIds: ['10'] });
  const saved = await createOnboardingRepository(visibleOnly.pool).replacePreferences('7', { ...validPreferences, genreIds: ['1'] });
  assert.equal(saved.status, 'COMPLETED');

  const noColumn = visibilityPool({ hasColumn: false });
  const legacy = await createOnboardingRepository(noColumn.pool).replacePreferences('7', prefs);
  assert.equal(legacy.status, 'COMPLETED');
  assert.ok(noColumn.calls.some((c) => c.sql.includes('FROM `genre`') && !c.sql.includes('is_onboarding_visible')), 'retried without the condition');
});
