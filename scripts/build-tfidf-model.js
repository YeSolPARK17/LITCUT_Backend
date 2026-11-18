// Builds the TF-IDF model services/tasteScores.js reads (SIMILARITY_PROVIDER=tfidf). Node only.
// 1. DB (the .env DB_* values, config/db.js; read-only session, one SELECT): active contents.
// 2. TMDB (TMDB_API_KEY): overview (ko-KR), genres, keywords and top-15 cast per content.
// 3. recommendation/tfidf/model.js: per-type TF-IDF neighbors (PEOPLE/STORY/GENRE).
// 4. Writes <dir>/features.json, <dir>/versions/<version>/neighbors.json, then <dir>/CURRENT.json
//    (each through a temporary file and a rename). <dir>: --out, TFIDF_MODEL_DIR or
//    recommendation/output/tfidf (git-ignored). The running server reads the model at startup only.
//
// Usage (repository root):
//   node scripts/build-tfidf-model.js --check                    DB + first 3 TMDB lookups, writes nothing
//   node scripts/build-tfidf-model.js --confirm-tmdb             full build
//   node scripts/build-tfidf-model.js --from-features=<file>     rebuild from a features.json, no DB/TMDB
//   add --out=<dir> to write somewhere else
// On failure prints the stage and a code only (never the key, DB values or TMDB bodies); the
// previous model stays in place.
if (require.main === module) require('../config/env').loadEnv();
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { buildModel, TOP_N } = require('../recommendation/tfidf/model');
const { modelRoot } = require('../recommendation/integration/groupRecommendationStore');

const CONCURRENCY = 4;
const REQUEST_TIMEOUT_MS = 15000;
const MAX_RETRIES = 3;
const MAX_FAILURE_RATIO = 0.05;
const KEEP_VERSIONS = 3;
const MAX_ACTORS = 15;
const MAX_KEYWORDS = 40;
const FATAL = new Set(['TMDB_HTTP_401', 'TMDB_HTTP_403']);

const fail = (stage, code, extra = {}) => {
  throw Object.assign(new Error(`${stage}:${code}`), { buildStage: stage, buildCode: code, ...extra });
};
const safeCode = (value) => (typeof value === 'string' && /^[A-Z][A-Z0-9_]{1,59}$/.test(value) ? value : null);
const tmdbCode = (error) => {
  if (Number.isInteger(error?.status)) return `TMDB_HTTP_${error.status}`;
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return 'NETWORK_TIMEOUT';
  const network = safeCode(error?.cause?.code) || safeCode(error?.code);
  return network ? `NETWORK_${network}` : 'TMDB_REQUEST_FAILED';
};
const isRetryable = (error, code) => error?.status === 429 || error?.status >= 500 || code.startsWith('NETWORK_');
const backoffMs = (error, attempt) => Math.min(error?.retryAfterMs ?? 1000 * 2 ** attempt, 10000);

const text = (value) => (typeof value === 'string' ? value.trim() : '');
const idOf = (value) => (/^[1-9][0-9]*$/.test(String(value ?? '')) ? String(value) : null);
const namedList = (values) => (Array.isArray(values) ? values : [])
  .map((v) => ({ id: idOf(v?.id), name: text(v?.name) })).filter((v) => v.id);

// TMDB detail (+ keywords, credits) -> model input row. null when keywords or credits are missing.
const toFeatureRow = (content, detail) => {
  const movie = content.contentType === 'MOVIE';
  const credits = movie ? detail?.credits : detail?.aggregate_credits;
  const keywords = movie ? detail?.keywords?.keywords : detail?.keywords?.results;
  if (!Array.isArray(credits?.cast) || !Array.isArray(keywords)) return null;
  const actors = [...credits.cast]
    .sort((a, b) => (a.order ?? 9999) - (b.order ?? 9999) || Number(a.id) - Number(b.id))
    .slice(0, MAX_ACTORS)
    .map((p) => ({ id: idOf(p.id), name: text(p.name) })).filter((p) => p.id);
  return {
    content_id: content.contentId,
    tmdb_id: content.tmdbId,
    content_type: content.contentType,
    title: content.title,
    overview: text(detail.overview),
    genres: namedList(detail.genres),
    keywords: namedList(keywords).slice(0, MAX_KEYWORDS),
    actors,
    tv_type: movie ? null : (detail.type ?? null),
  };
};

const createTmdbFetcher = ({ apiKey, fetchImpl = fetch }) => async ({ tmdbId, contentType }) => {
  const url = new URL(`https://api.themoviedb.org/3/${contentType === 'MOVIE' ? 'movie' : 'tv'}/${tmdbId}`);
  url.searchParams.set('api_key', apiKey);
  url.searchParams.set('language', 'ko-KR');
  url.searchParams.set('append_to_response', contentType === 'MOVIE' ? 'keywords,credits' : 'keywords,aggregate_credits');
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!response.ok) {
    const retryAfter = Number(response.headers?.get?.('retry-after'));
    throw Object.assign(new Error('TMDB_HTTP'), { status: response.status, retryAfterMs: Number.isFinite(retryAfter) ? retryAfter * 1000 : null });
  }
  return response.json();
};

// contents: { contentId, tmdbId, contentType, title }. Returns { rows, missing, failures }.
async function collectFeatures(contents, getDetail, {
  concurrency = CONCURRENCY, sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  maxFailureRatio = MAX_FAILURE_RATIO, onProgress = () => {},
} = {}) {
  const rows = new Array(contents.length).fill(null);
  const failures = {};
  let missing = 0;
  let incomplete = 0;
  let next = 0;
  let done = 0;
  let stopped = false;
  const lookup = async (content) => {
    for (let attempt = 0; ; attempt += 1) {
      try { return await getDetail(content); } catch (error) {
        if (error?.status === 404) return null;
        const code = tmdbCode(error);
        if (FATAL.has(code)) { stopped = true; fail('TMDB', code); }
        if (isRetryable(error, code) && attempt < MAX_RETRIES) { await sleep(backoffMs(error, attempt)); continue; }
        return { failed: code };
      }
    }
  };
  const worker = async () => {
    while (!stopped && next < contents.length) {
      const index = next;
      next += 1;
      const content = contents[index];
      const detail = await lookup(content);
      if (detail === null) missing += 1;
      else if (detail.failed) failures[detail.failed] = (failures[detail.failed] || 0) + 1;
      else if (String(detail.id) !== content.tmdbId) { stopped = true; fail('TMDB', 'TMDB_ID_MISMATCH', { work: `${content.contentType}:${content.tmdbId}` }); }
      else {
        rows[index] = toFeatureRow(content, detail);
        if (!rows[index]) incomplete += 1;
      }
      done += 1;
      onProgress(done, contents.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, contents.length) }, worker));
  const failed = Object.values(failures).reduce((a, b) => a + b, 0);
  if (failed > contents.length * maxFailureRatio) fail('TMDB', 'TOO_MANY_FAILURES', { failed, total: contents.length, failureCodes: failures });
  return { rows: rows.filter(Boolean), missing, incomplete, failures };
}

const readContents = async (db) => {
  const connection = await db.getConnection();
  try {
    await connection.query('SET SESSION TRANSACTION READ ONLY');
    const [rows] = await connection.query({
      sql: `SELECT CAST(content_id AS CHAR) AS contentId, CAST(tmdb_id AS CHAR) AS tmdbId, content_type AS contentType, title
        FROM content WHERE deleted_at IS NULL AND tmdb_id IS NOT NULL AND content_type IN ('MOVIE','DRAMA')
        ORDER BY content_id LIMIT 100001`,
      timeout: 30000,
    });
    return rows.filter((r) => idOf(r.contentId) && idOf(r.tmdbId));
  } finally {
    connection.release();
  }
};

const writeAtomic = async (file, body) => {
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, body, { flag: 'wx' });
    await fs.rename(temporary, file);
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => {});
  }
};

// Writes the version, then points CURRENT.json at it; older versions beyond KEEP_VERSIONS are removed.
async function writeModel(root, artifact, features) {
  const body = JSON.stringify(artifact);
  const sha = crypto.createHash('sha256').update(body).digest('hex');
  const directory = path.join(root, 'versions', artifact.version);
  await fs.mkdir(directory, { recursive: true });
  const target = path.join(directory, 'neighbors.json');
  let existingSha = null;
  try { existingSha = crypto.createHash('sha256').update(await fs.readFile(target)).digest('hex'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  let artifactSha256 = existingSha;
  if (!existingSha) {
    await writeAtomic(target, body);
    artifactSha256 = sha;
  }
  if (features) await writeAtomic(path.join(root, 'features.json'), JSON.stringify(features));
  await writeAtomic(path.join(root, 'CURRENT.json'), `${JSON.stringify({ version: artifact.version, artifactSha256, createdAt: artifact.createdAt }, null, 2)}\n`);
  const versions = await fs.readdir(path.join(root, 'versions'), { withFileTypes: true });
  const dated = await Promise.all(versions.filter((d) => d.isDirectory() && /^[a-f0-9]{64}$/.test(d.name) && d.name !== artifact.version)
    .map(async (d) => ({ name: d.name, mtime: (await fs.stat(path.join(root, 'versions', d.name))).mtimeMs })));
  for (const old of dated.sort((a, b) => b.mtime - a.mtime).slice(KEEP_VERSIONS - 1)) {
    await fs.rm(path.join(root, 'versions', old.name), { recursive: true, force: true });
  }
  return { file: target, artifactSha256 };
}

const HINTS = {
  CONFIRM_FLAG_MISSING: 'TMDB를 호출하는 배치예요. --confirm-tmdb(모델 생성), --check(연결 확인) 또는 --from-features=<파일>을 붙이세요.',
  DB_CONFIG_MISSING: '.env의 DB 설정이 비어 있어요(빠진 변수 이름은 missing=에 표시).',
  TMDB_KEY_MISSING: '.env에 TMDB_API_KEY가 없어요. 백엔드와 같은 이름을 써요.',
  TMDB_HTTP_401: 'TMDB_API_KEY 값이 유효하지 않아요(v3 API 키인지 확인).',
  TOO_MANY_FAILURES: '재시도 후에도 실패한 작품이 5%를 넘었어요. 잠시 후 다시 실행하세요(이전 모델은 그대로예요).',
  NO_CONTENT: 'DB에 TMDB ID가 있는 활성 작품이 없어요. DB_NAME을 확인하세요.',
  FEATURES_INVALID: 'features 파일 형식이 아니에요({ rows: [...] }).',
  ER_ACCESS_DENIED_ERROR: 'DB_USER/DB_PASSWORD를 확인하세요.',
  ER_BAD_DB_ERROR: 'DB_NAME을 확인하세요.',
  ECONNREFUSED: 'DB_HOST/DB_PORT에 MySQL이 열려 있는지 확인하세요.',
  EACCES: '출력 경로에 쓸 권한이 없어요.',
};
const hintFor = (code) => HINTS[code] || (code.startsWith('NETWORK_') ? '서버에서 api.themoviedb.org로 나가는 연결(DNS·방화벽)을 확인하세요.' : null);

async function main(args = process.argv.slice(2), { env = process.env, getDb = () => require('../config/db'), fetchImpl = fetch, log = console.log } = {}) {
  const arg = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  const check = args.includes('--check');
  const fromFeatures = arg('from-features');
  if (!check && !fromFeatures && !args.includes('--confirm-tmdb')) fail('CONFIG', 'CONFIRM_FLAG_MISSING');
  const root = arg('out') ? path.resolve(arg('out')) : modelRoot(env);

  let features;
  if (fromFeatures) {
    try { features = JSON.parse(await fs.readFile(path.resolve(fromFeatures), 'utf8')); } catch { fail('INPUT', 'FEATURES_INVALID'); }
    if (!Array.isArray(features?.rows)) fail('INPUT', 'FEATURES_INVALID');
    log(`입력: ${path.resolve(fromFeatures)} (${features.rows.length}개, DB·TMDB 호출 없음)`);
  } else {
    const missingDb = ['DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME'].filter((n) => !env[n]?.trim());
    if (missingDb.length) fail('CONFIG', 'DB_CONFIG_MISSING', { names: missingDb });
    if (!env.TMDB_API_KEY?.trim()) fail('CONFIG', 'TMDB_KEY_MISSING');
    log(check ? '모드: --check (파일을 쓰지 않아요)' : `출력 폴더: ${root}`);
    const db = getDb();
    let contents;
    try {
      try { contents = await readContents(db); } catch (error) { fail('DB', safeCode(error?.code) || 'DB_QUERY_FAILED'); }
    } finally {
      await db.end().catch(() => {});
    }
    if (!contents.length) fail('DB', 'NO_CONTENT');
    const targets = check ? contents.slice(0, 3) : contents;
    log(`DB 활성 작품 ${contents.length}개${check ? ' 중 3개만' : ''} TMDB 조회 시작`);
    const result = await collectFeatures(targets, createTmdbFetcher({ apiKey: env.TMDB_API_KEY.trim(), fetchImpl }), {
      onProgress: (n, total) => { if (n % 200 === 0 || n === total) log(`진행 ${n}/${total}`); },
    });
    const failedCount = Object.values(result.failures).reduce((a, b) => a + b, 0);
    log(`TMDB: 사용 ${result.rows.length}개, TMDB에 없음 ${result.missing}개, 출연·키워드 없음 ${result.incomplete}개, 재시도 후 실패 ${failedCount}개`);
    if (check) {
      log('확인 완료: DB·TMDB 연결 정상. 파일은 쓰지 않았어요.');
      return null;
    }
    features = { generatedAt: new Date().toISOString(), contents: contents.length, rows: result.rows };
  }

  let artifact;
  try { artifact = buildModel(features.rows); } catch (error) { fail('BUILD', safeCode(error?.code) || 'BUILD_FAILED'); }
  let written;
  try {
    await fs.mkdir(root, { recursive: true });
    written = await writeModel(root, artifact, fromFeatures ? null : features);
  } catch (error) { fail('WRITE', safeCode(error?.code) || 'WRITE_FAILED'); }
  const counts = artifact.stats.neighborCounts;
  log(`완료: 작품 ${artifact.rows.length}개, 이웃 PEOPLE ${counts.PEOPLE}·STORY ${counts.STORY}·GENRE ${counts.GENRE} (기준작당 최대 ${TOP_N}개)`);
  log(`모델 버전 ${artifact.version.slice(0, 12)}… → ${written.file}`);
  log('서버를 재시작해야 반영돼요.');
  return { root, version: artifact.version, ...written };
}

if (require.main === module) {
  main().catch((error) => {
    const stage = error?.buildStage || 'UNKNOWN';
    const code = error?.buildCode || 'UNEXPECTED_ERROR';
    console.error(`TF-IDF model build failed; previous model retained. stage=${stage} code=${code}`
      + (error?.work ? ` work=${error.work}` : '') + (error?.names ? ` missing=${error.names.join(',')}` : '')
      + (error?.failureCodes ? ` failed=${error.failed}/${error.total}` : ''));
    const hint = hintFor(code);
    if (hint) console.error(hint);
    process.exitCode = 1;
  });
}

module.exports = { main, collectFeatures, toFeatureRow, writeModel, createTmdbFetcher };
