const test = require('node:test');
const assert = require('node:assert/strict');
const { createHomeRepository } = require('../repositories/homeRepository');
const { createChatRecommendationService } = require('../services/chatRecommendationService');

test('recent-record query unions the three record types and sorts by numeric ID with a stable type tie-break', async () => {
  let call;
  const repository = createHomeRepository({
    async query(sql, params) {
      if (String(sql?.sql ?? sql).includes('information_schema')) return [[]]; // schema detection: not part of these SQL checks
      call = { sql, params };
      return [[{
        record_id: 9007199254740993n,
        record_type: 'OVERALL',
        created_at: '2026-10-15 10:00:00',
        updated_at: '2026-10-16 10:00:00',
        recent_record_at: '2026-10-16 10:00:00',
      }]];
    },
  });

  const row = await repository.getRecentRecord('user-1');
  assert.equal(row.record_id, 9007199254740993n);
  assert.deepEqual(call.params, ['user-1', 'user-1', 'user-1']);
  assert.match(call.sql, /'OVERALL' AS record_type/);
  assert.match(call.sql, /'SCENE' AS record_type/);
  assert.match(call.sql, /'EPISODE' AS record_type/);
  assert.match(call.sql, /COALESCE\(updated_at, created_at\) AS recent_record_at/);
  assert.match(call.sql, /ORDER BY\s+records\.recent_record_at DESC,\s+records\.record_id DESC,\s+records\.record_type ASC/);
  assert.match(call.sql, /overall_review_id AS record_id[\s\S]*scene_record_id AS record_id[\s\S]*episode_record_id AS record_id/);
  assert.match(call.sql, /deleted_at IS NULL/);
});

test('recent-record query returns null when no active record exists', async () => {
  const repository = createHomeRepository({ async query() { return [[]]; } });
  assert.equal(await repository.getRecentRecord('user-1'), null);
});

test('recommendation SQL excludes deleted recommendation, content and status rows', async () => {
  const calls = [];
  const repository = createHomeRepository({
    async query(sql, params) {
      if (String(sql?.sql ?? sql).includes('information_schema')) return [[]]; // schema detection: not part of these SQL checks
      calls.push({ sql, params });
      return [[]];
    },
  });

  await repository.getRecommendedContents({ userId: '7', contentType: 'MOVIE', limit: 10 });
  await repository.getPopularContents({ contentType: 'DRAMA', limit: 10 });
  assert.match(calls[0].sql, /r\.deleted_at IS NULL/);
  assert.match(calls[0].sql, /c\.deleted_at IS NULL/);
  assert.deepEqual(calls[0].params, ['7', 'MOVIE', 10]);
  assert.match(calls[1].sql, /LEFT JOIN user_content_status ucs[\s\S]*ON ucs\.content_id = c\.content_id\s+AND ucs\.deleted_at IS NULL/);
  const mainWhere = calls[1].sql.slice(calls[1].sql.lastIndexOf('WHERE c.deleted_at IS NULL'));
  assert.match(mainWhere, /WHERE c\.deleted_at IS NULL[\s\S]*AND c\.content_type = \?/);
  assert.doesNotMatch(mainWhere, /ucs\.deleted_at/);
  assert.deepEqual(calls[1].params, ['DRAMA', 10]);
});

// Chat now has its own stored/popular queries that read overview (services/chatRecommendationService.js).
// Home-contract rows carry no overview, so chat drops them instead of showing cards without a plot.
test('chat recommendation service drops home-contract rows without an overview', async () => {
  const calls = [];
  const repository = createHomeRepository({
    async query(sql, params) {
      if (String(sql?.sql ?? sql).includes('information_schema')) return [[]]; // schema detection: not part of these SQL checks
      calls.push({ sql, params });
      if (sql.includes('FROM recommendation r')) return [[]];
      if (sql.includes('LEFT JOIN user_content_status')) {
        return [[{ content_id: '25', title: 'Synthetic movie', content_type: 'MOVIE', genres: 'Drama' }]];
      }
      return [[]];
    },
  });
  const service = createChatRecommendationService({birthDateFor:async()=>'1990-01-01',
    repository,
    excludedIds: async () => [],
    genreCandidates: async () => [],
    ottFor: async () => new Map(),
    overviewsFor: async () => new Map(),
    onboarding: { getOnboardingPreferences: async () => ({ genreIds: [] }) },
    genreRepository: { getAnimationGenreIds: async () => [] },
    db: { async query() { return [[]]; } },
    readRows: async () => [],
    env: {},
  });

  const result = await service.recommend({
    userId: '1',
    intent: { contentType: 'MOVIE', genres: [], keywords: [] },
    limit: 5,
  });
  assert.deepEqual(result, []);
  assert.equal(calls.length, 2);
});
