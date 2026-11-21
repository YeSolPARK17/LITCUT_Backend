// scripts/refresh_content_ott.cjs --check: counts what would change in content_ott against TMDB's
// KR flatrate providers. Synthetic DB and TMDB; nothing is written.
const test = require('node:test');
const assert = require('node:assert/strict');
const { main, parseArgs } = require('../scripts/refresh_content_ott.cjs');

// ott_id 1 Netflix (TMDB 8), 2 TVING (TMDB 1883), 3 Wavve (TMDB 356).
const makeDb = ({ contents, links }) => {
  const sent = [];
  const db = {
    sent,
    ended: false,
    async query(sql, params = []) {
      sent.push(sql);
      if (/FROM tmdb_ott_provider_mapping/.test(sql)) return [[{ tmdb_provider_id: 8, ott_id: 1 }, { tmdb_provider_id: 1883, ott_id: 2 }, { tmdb_provider_id: 356, ott_id: 3 }]];
      if (/COUNT\(\*\) AS total/.test(sql)) return [[{ total: contents.length }]];
      if (/FROM content WHERE/.test(sql)) return [params.length ? contents.slice(0, params[0]) : contents];
      if (/FROM content_ott/.test(sql)) return [links.filter((l) => params.includes(l.content_id))];
      if (/FROM ott_provider/.test(sql)) return [[{ ott_id: 1, ott_name: 'Netflix' }, { ott_id: 2, ott_name: 'TVING' }, { ott_id: 3, ott_name: 'Wavve' }]];
      throw new Error(`unexpected SQL ${sql}`);
    },
    async execute(sql) { return db.query(sql); },
    async end() { db.ended = true; },
  };
  return db;
};
const provider = (...ids) => ({ results: { KR: { flatrate: ids.map((provider_id) => ({ provider_id })) } } });
const ok = (body) => ({ ok: true, status: 200, json: async () => body });

const fixture = () => {
  const contents = [10, 11, 12, 13, 14, 15].map((id) => ({ content_id: id, tmdb_id: 500 + id, content_type: id % 2 ? 'MOVIE' : 'DRAMA' }));
  const links = [
    { content_id: 10, ott_id: '1' }, // unchanged (Netflix)
    { content_id: 11, ott_id: '1' }, // Netflix gone, TVING added
    { content_id: 12, ott_id: '3' }, // TMDB has no KR flatrate any more: removed
    // 13: no link yet, TMDB lists Netflix + an unmapped provider (9999)
    // 14: not found on TMDB; 15: TMDB fails
  ];
  const bodies = { 510: provider(8), 511: provider(1883), 512: { results: { US: { flatrate: [{ provider_id: 8 }] } } }, 513: provider(8, 9999) };
  const requested = [];
  const fetchImpl = async (url) => {
    requested.push(url.pathname);
    const id = Number(url.pathname.split('/')[3]);
    if (id === 514) return { ok: false, status: 404, json: async () => ({}) };
    if (id === 515) return { ok: false, status: 500, json: async () => ({}) };
    return ok(bodies[id]);
  };
  return { db: makeDb({ contents, links }), fetchImpl, requested };
};

test('--check counts additions and removals per content and per OTT; writes nothing; prints no titles or IDs', async () => {
  const { db, fetchImpl, requested } = fixture();
  const logs = [];
  const report = await main({ argv: ['--check'], env: { TMDB_API_KEY: 'synthetic' }, getDb: () => db, fetchImpl, log: (line) => logs.push(line), sleep: async () => {}, now: () => 0 });
  assert.equal(report.checked, 6);
  assert.equal(report.unchanged, 1);
  assert.equal(report.contentsToAdd, 2, '11 (TVING), 13 (Netflix)');
  assert.equal(report.contentsToRemove, 2, '11 (Netflix), 12 (Wavve)');
  assert.deepEqual([report.linksToAdd, report.linksToRemove, report.linksKept], [2, 2, 1]);
  assert.deepEqual(report.addByOtt, { TVING: 1, Netflix: 1 });
  assert.deepEqual(report.removeByOtt, { Netflix: 1, Wavve: 1 });
  assert.equal(report.contentsGainingFirstLink, 1);
  assert.equal(report.contentsNowWithoutLinks, 1);
  assert.equal(report.contentsWithoutKrFlatrate, 1, 'US-only providers do not count');
  assert.deepEqual(report.unmappedTmdbProviders, { 9999: 1 });
  assert.equal(report.tmdbNotFound, 1);
  assert.deepEqual(report.tmdbFailed, { HTTP_500: 1 });
  assert.ok(requested.every((path) => /^\/3\/(movie|tv)\/\d+\/watch\/providers$/.test(path)));
  assert.ok(db.sent.every((sql) => /^\s*SELECT/i.test(sql)), 'SELECT only');
  assert.ok(db.ended);
  const text = logs.join('\n');
  assert.match(text, /추가 2건, 삭제 2건, 유지 1건/);
  assert.ok(!/\b51\d\b/.test(text) && !/\b1[0-5]\b개?\s*\(/.test(text.replace(/\d+개/g, '')), 'no TMDB or content IDs of works');
});

test('--limit reads only the first contents; --check is required; non-SELECT is refused', async () => {
  const { db, fetchImpl, requested } = fixture();
  const report = await main({ argv: ['--check', '--limit=2'], env: { TMDB_API_KEY: 'k' }, getDb: () => db, fetchImpl, log: () => {}, sleep: async () => {}, now: () => 0 });
  assert.equal(report.checked, 2);
  assert.equal(requested.length, 2);
  assert.throws(() => parseArgs([]), (e) => e.code === 'CHECK_FLAG_REQUIRED');
  assert.throws(() => parseArgs(['--apply']), (e) => e.code === 'CHECK_FLAG_REQUIRED');
  assert.throws(() => parseArgs(['--check', '--limit=0']), (e) => e.code === 'INVALID_LIMIT');
  await assert.rejects(main({ argv: ['--check'], env: {}, getDb: () => db }), (e) => e.code === 'TMDB_KEY_MISSING');
  const guarded = require('../scripts/refresh_content_ott.cjs').guard(makeDb({ contents: [], links: [] }));
  await assert.rejects(guarded.query('INSERT IGNORE INTO content_ott VALUES (1, 1)'), (e) => e.code === 'READ_ONLY_GUARD');
  await assert.rejects(guarded.query('DELETE FROM content_ott'), (e) => e.code === 'READ_ONLY_GUARD');
});

test('TMDB 429 is retried; the requests are paced at 4 per second', async () => {
  const { db } = fixture();
  let calls = 0;
  const waits = [];
  let clock = 0;
  const fetchImpl = async () => { calls += 1; return calls === 1 ? { ok: false, status: 429, json: async () => ({}) } : ok(provider(8)); };
  const report = await main({ argv: ['--check', '--limit=2'], env: { TMDB_API_KEY: 'k' }, getDb: () => db, fetchImpl, log: () => {},
    sleep: async (ms) => { waits.push(ms); clock += ms; }, now: () => clock });
  assert.equal(report.checked, 2);
  assert.equal(Object.keys(report.tmdbFailed).length, 0);
  assert.ok(waits.includes(2000), '429 backoff');
  assert.ok(waits.includes(250), 'pacing');
});
