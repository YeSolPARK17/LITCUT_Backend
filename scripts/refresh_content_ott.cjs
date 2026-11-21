// content_ott against TMDB's current KR subscription (flatrate) providers, per active content.
// Only --check exists for now: it reads and counts, and writes nothing. Applying the changes is a
// separate step, decided after these counts.
//
// Usage (repository root, on the server):
//   node scripts/refresh_content_ott.cjs --check                 every active content
//   node scripts/refresh_content_ott.cjs --check --limit=300     the first 300 (content_id order), a quick look
//   add --json for JSON
//
// - DB: SELECT only (anything else is refused before it reaches MySQL; each connection is READ ONLY).
// - TMDB: one GET /{movie|tv}/{id}/watch/providers per content, at most 4 per second (about 15 minutes
//   per 3,600 contents). Same provider rule as scripts/backfill_tmdb_content_relations.cjs:
//   results.KR.flatrate, mapped to ott_id with tmdb_ott_provider_mapping (region KR).
// - Prints counts only: no titles and no content IDs (OTT names and TMDB provider IDs are public).
// - "Remove" counts links content_ott has but TMDB no longer lists for KR; TMDB can lag behind, so
//   that number is for review, not an instruction.
const MIN_INTERVAL_MS = 250;
const API_BASE = 'https://api.themoviedb.org/3';

const parseArgs = (argv) => {
  const args = Object.fromEntries(argv.filter((a) => a.startsWith('--')).map((a) => {
    const [key, ...value] = a.slice(2).split('=');
    return [key, value.length ? value.join('=') : true];
  }));
  const usage = '사용법: node scripts/refresh_content_ott.cjs --check [--limit=<개수>] [--json]';
  if (args.check !== true) throw Object.assign(new Error(usage), { code: 'CHECK_FLAG_REQUIRED' });
  const limit = args.limit === undefined ? null : Number(args.limit);
  if (limit !== null && !(Number.isInteger(limit) && limit >= 1)) throw Object.assign(new Error(usage), { code: 'INVALID_LIMIT' });
  return { limit, json: Boolean(args.json) };
};

const createTmdb = ({ apiKey, fetchImpl, sleep, now }) => {
  let last = 0;
  return async (contentType, tmdbId) => {
    const wait = MIN_INTERVAL_MS - (now() - last);
    if (wait > 0) await sleep(wait);
    last = now();
    const url = new URL(`${API_BASE}/${contentType === 'MOVIE' ? 'movie' : 'tv'}/${encodeURIComponent(tmdbId)}/watch/providers`);
    url.searchParams.set('api_key', apiKey);
    for (let attempt = 0; ; attempt += 1) {
      let response;
      try {
        response = await fetchImpl(url, { signal: AbortSignal.timeout(10000) });
      } catch (error) {
        if (attempt < 2) { await sleep(1000 * (attempt + 1)); continue; }
        return { failed: 'NETWORK' };
      }
      if (response.status === 404) return { notFound: true };
      if (response.status === 429 && attempt < 2) { await sleep(2000 * (attempt + 1)); continue; }
      if (!response.ok) return { failed: `HTTP_${response.status}` };
      return { body: await response.json() };
    }
  };
};

const add = (map, key, n = 1) => { map[key] = (map[key] || 0) + n; };

// rows: { contents, mappingRows, linkRows, providerRows }; tmdb(contentType, tmdbId).
const compare = async ({ contents, mappingRows, linkRows, providerRows }, tmdb, { onProgress = () => {} } = {}) => {
  const ottOf = new Map(mappingRows.map((row) => [String(row.tmdb_provider_id), String(row.ott_id)]));
  const nameOf = new Map(providerRows.map((row) => [String(row.ott_id), row.ott_name]));
  const current = new Map();
  for (const row of linkRows) {
    const key = String(row.content_id);
    if (!current.has(key)) current.set(key, new Set());
    current.get(key).add(String(row.ott_id));
  }
  const report = {
    checked: 0, unchanged: 0, contentsToAdd: 0, contentsToRemove: 0, linksToAdd: 0, linksToRemove: 0, linksKept: 0,
    contentsWithoutKrFlatrate: 0, contentsNowWithoutLinks: 0, contentsGainingFirstLink: 0,
    tmdbNotFound: 0, tmdbFailed: {}, addByOtt: {}, removeByOtt: {}, unmappedTmdbProviders: {},
  };
  for (const content of contents) {
    const result = await tmdb(content.content_type, String(content.tmdb_id));
    report.checked += 1;
    onProgress(report.checked, contents.length);
    if (result.notFound) { report.tmdbNotFound += 1; continue; }
    if (result.failed) { add(report.tmdbFailed, result.failed); continue; }
    const flatrate = result.body?.results?.KR?.flatrate || [];
    const providerIds = [...new Set(flatrate.map((p) => p?.provider_id).filter((id) => Number.isSafeInteger(id) && id > 0))];
    if (!providerIds.length) report.contentsWithoutKrFlatrate += 1;
    for (const id of providerIds) if (!ottOf.has(String(id))) add(report.unmappedTmdbProviders, String(id));
    const wanted = new Set(providerIds.map((id) => ottOf.get(String(id))).filter(Boolean));
    const have = current.get(String(content.content_id)) || new Set();
    const toAdd = [...wanted].filter((id) => !have.has(id));
    const toRemove = [...have].filter((id) => !wanted.has(id));
    report.linksKept += [...have].filter((id) => wanted.has(id)).length;
    if (!toAdd.length && !toRemove.length) { report.unchanged += 1; continue; }
    if (toAdd.length) report.contentsToAdd += 1;
    if (toRemove.length) report.contentsToRemove += 1;
    if (have.size && !wanted.size) report.contentsNowWithoutLinks += 1;
    if (!have.size && wanted.size) report.contentsGainingFirstLink += 1;
    report.linksToAdd += toAdd.length;
    report.linksToRemove += toRemove.length;
    for (const id of toAdd) add(report.addByOtt, nameOf.get(id) || `ott_id ${id}`);
    for (const id of toRemove) add(report.removeByOtt, nameOf.get(id) || `ott_id ${id}`);
  }
  return report;
};

const format = (report, { total, limit }) => {
  const byOtt = (map) => Object.entries(map).sort((a, b) => b[1] - a[1]).map(([name, n]) => `${name} ${n}`).join(', ') || '없음';
  const failed = Object.values(report.tmdbFailed).reduce((a, b) => a + b, 0);
  return [
    `확인한 작품 ${report.checked}개${limit ? ` (활성 작품 ${total}개 중 앞쪽 ${limit}개)` : ` (활성 작품 전체 ${total}개)`}`,
    `바뀌는 작품: 추가 ${report.contentsToAdd}개, 삭제 ${report.contentsToRemove}개 / 그대로 ${report.unchanged}개`,
    `바뀌는 연결 수: 추가 ${report.linksToAdd}건, 삭제 ${report.linksToRemove}건, 유지 ${report.linksKept}건`,
    `  추가(OTT별): ${byOtt(report.addByOtt)}`,
    `  삭제(OTT별): ${byOtt(report.removeByOtt)}`,
    `OTT 연결이 처음 생기는 작품 ${report.contentsGainingFirstLink}개, 연결이 모두 없어지는 작품 ${report.contentsNowWithoutLinks}개`,
    `TMDB에 KR 구독형 제공처가 없는 작품 ${report.contentsWithoutKrFlatrate}개`,
    `매핑에 없는 TMDB 제공처(provider_id: 작품 수): ${byOtt(report.unmappedTmdbProviders)}`,
    `TMDB에 없는 작품 ${report.tmdbNotFound}개, 조회 실패 ${failed}개${failed ? ` (${byOtt(report.tmdbFailed)})` : ''}`,
    '아무것도 쓰지 않았어요(--check).',
  ].join('\n');
};

const READ_ONLY_SQL = /^\s*(\(\s*)*(SELECT|WITH|SHOW|SET SESSION TRANSACTION READ ONLY)\b/i;
const guard = (db) => {
  const check = (sql) => {
    if (!READ_ONLY_SQL.test(String(typeof sql === 'string' ? sql : sql?.sql || ''))) {
      throw Object.assign(new Error('refresh_content_ott --check: only SELECT statements are allowed'), { code: 'READ_ONLY_GUARD' });
    }
  };
  for (const method of ['query', 'execute']) {
    const original = db[method].bind(db);
    db[method] = async (sql, ...rest) => { check(sql); return original(sql, ...rest); };
  }
  db.pool?.on?.('connection', (connection) => connection.query('SET SESSION TRANSACTION READ ONLY'));
  return db;
};

const readRows = async (db, limit) => {
  const [mappingRows] = await db.query('SELECT tmdb_provider_id, ott_id FROM tmdb_ott_provider_mapping WHERE region_code = ?', ['KR']);
  if (!mappingRows.length) throw Object.assign(new Error('tmdb_ott_provider_mapping has no KR rows'), { code: 'NO_KR_MAPPING' });
  const [[{ total }]] = await db.query('SELECT COUNT(*) AS total FROM content WHERE deleted_at IS NULL');
  const [contents] = await db.query(
    `SELECT content_id, tmdb_id, content_type FROM content WHERE deleted_at IS NULL ORDER BY content_id${limit ? ' LIMIT ?' : ''}`,
    limit ? [limit] : [],
  );
  const ids = contents.map((row) => row.content_id);
  const linkRows = [];
  for (let i = 0; i < ids.length; i += 500) {
    const batch = ids.slice(i, i + 500);
    const [rows] = await db.query(`SELECT content_id, ott_id FROM content_ott WHERE content_id IN (${batch.map(() => '?').join(',')})`, batch);
    linkRows.push(...rows);
  }
  const [providerRows] = await db.query('SELECT ott_id, ott_name FROM ott_provider');
  return { total: Number(total), contents, mappingRows, linkRows, providerRows };
};

const main = async ({ argv = process.argv.slice(2), env = process.env, getDb = () => require('../config/db'), fetchImpl = fetch,
  log = console.log, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now = Date.now } = {}) => {
  const { limit, json } = parseArgs(argv);
  if (!env.TMDB_API_KEY?.trim()) throw Object.assign(new Error('TMDB_API_KEY가 .env에 없어요.'), { code: 'TMDB_KEY_MISSING' });
  const db = guard(getDb());
  try {
    const rows = await readRows(db, limit);
    if (!json) log(`작품 ${rows.contents.length}개를 TMDB와 비교해요(초당 4건, 약 ${Math.ceil(rows.contents.length / 4 / 60)}분).`);
    const tmdb = createTmdb({ apiKey: env.TMDB_API_KEY.trim(), fetchImpl, sleep, now });
    const report = await compare(rows, tmdb, {
      onProgress: (n, all) => { if (!json && (n % 500 === 0)) log(`진행 ${n}/${all}`); },
    });
    log(json ? JSON.stringify({ total: rows.total, limit, ...report }, null, 2) : format(report, { total: rows.total, limit }));
    return report;
  } finally {
    await db.end?.().catch(() => {});
  }
};

if (require.main === module) {
  require('../config/env').loadEnv();
  main().then(() => process.exit(0), (error) => {
    console.error(error.code ? `${error.code}: ${error.message}` : `실패: ${error.name}`);
    process.exit(1);
  });
}

module.exports = { main, compare, parseArgs, format, guard };
