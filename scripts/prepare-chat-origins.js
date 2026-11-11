// Prepares the file legacy chat reads for Korean-first ranking (CHAT_TMDB_ORIGINS_PATH).
// Offline batch: reads active content from the DB and asks the app's TMDB client for each work's
// original language, production countries and age rating (chat-origins-v2; one request per work).
// No OpenAI calls and no DB writes.
//
// Usage (run from the repository root, e.g. ~/LITCUT_Backend):
//   node scripts/prepare-chat-origins.js --check                  DB + first 3 TMDB lookups, writes nothing
//   node scripts/prepare-chat-origins.js --confirm-tmdb           writes the file at CHAT_TMDB_ORIGINS_PATH
//   node scripts/prepare-chat-origins.js --confirm-tmdb --out=/abs/path/chat_origins.json
// Reads the repository .env (config/env.js; real environment variables win):
//   DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME, TMDB_API_KEY, CHAT_TMDB_ORIGINS_PATH
// Output path: --out, else CHAT_TMDB_ORIGINS_PATH; must end in .json. The file is replaced atomically;
// on failure the previous file stays. Restart the server afterwards (the file is read once per process).
// On failure prints the stage and a code only, never the key, DB values or TMDB response bodies.
// Load .env first, the same way app.js does: modules below (chatOrigins -> config/db) create the DB
// pool at require time and would otherwise read empty DB_* values.
// (Only when run directly, so tests that require this file do not pick up a local .env.)
if (require.main === module) require('../config/env').loadEnv();
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { validateOrigins } = require('../services/chatOrigins');

const CONCURRENCY = 2;
const REQUEST_TIMEOUT_MS = 15000;
const MAX_RETRIES = 3;
// More failed works than this share -> no file (the previous one stays).
const MAX_FAILURE_RATIO = 0.05;
// Same answer for every work: stop at once.
const FATAL = new Set(['TMDB_HTTP_401', 'TMDB_HTTP_403', 'TMDB_KEY_MISSING']);
// Intermittent under bulk requests: wait (1s, 2s, 4s) and retry.
const TRANSIENT = new Set(['NETWORK_ETIMEDOUT', 'NETWORK_ECONNRESET', 'NETWORK_EAI_AGAIN', 'NETWORK_TIMEOUT',
  'NETWORK_UND_ERR_CONNECT_TIMEOUT', 'NETWORK_UND_ERR_SOCKET', 'NETWORK_UND_ERR_HEADERS_TIMEOUT', 'NETWORK_UND_ERR_BODY_TIMEOUT']);
const isRetryable = (error, code) => error?.status === 429 || error?.status >= 500 || TRANSIENT.has(code);
const backoffMs = (error, attempt) => Math.min(error?.status === 429 && error.retryAfterMs != null ? error.retryAfterMs : 1000 * 2 ** attempt, 10000);
const fail = (stage, code, extra = {}) => {
  throw Object.assign(new Error(`${stage}:${code}`), { originStage: stage, originCode: code, ...extra });
};
const safeCode = value => (typeof value === 'string' && /^[A-Z][A-Z0-9_]{1,59}$/.test(value) ? value : null);
const tmdbCode = error => {
  if (Number.isInteger(error?.status)) return `TMDB_HTTP_${error.status}`;
  if (/TMDB_API_KEY/.test(String(error?.message))) return 'TMDB_KEY_MISSING';
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return 'NETWORK_TIMEOUT';
  const network = safeCode(error?.cause?.code) || safeCode(error?.code);
  return network ? `NETWORK_${network}` : 'TMDB_REQUEST_FAILED';
};

// A work TMDB no longer has (404) and a work still failing after retries are kept with unknown origin
// (never assumed Korean). Failed works over MAX_FAILURE_RATIO stop the batch before any file is written.
async function prepareOrigins(contents, getDetails, { concurrency = CONCURRENCY, sleep = ms => new Promise(r => setTimeout(r, ms)),
  maxFailureRatio = MAX_FAILURE_RATIO, onProgress = () => {}, onMissing = () => {}, onFailure = () => {} } = {}) {
  const output = new Array(contents.length);
  const failures = new Map();
  let next = 0; let done = 0; let stopped = false;
  const lookup = async c => {
    for (let attempt = 0; ; attempt++) {
      try { return { value: await getDetails({ contentId: c.tmdbId, contentType: c.contentType, timeoutMs: REQUEST_TIMEOUT_MS }) }; } catch (error) {
        if (error?.status === 404) return { value: null };
        const code = tmdbCode(error);
        if (FATAL.has(code)) fail('TMDB', code, { work: `${c.contentType}:${c.tmdbId}` });
        if (isRetryable(error, code) && attempt < MAX_RETRIES) { await sleep(backoffMs(error, attempt)); continue; }
        return { failed: code };
      }
    }
  };
  const unknown = c => ({ ...c, originalLanguage: null, countryCodes: [], ageRating: null });
  const worker = async () => {
    while (!stopped && next < contents.length) {
      const index = next++;
      const c = contents[index];
      let result;
      try { result = await lookup(c); } catch (error) { stopped = true; throw error; }
      if (result.failed) {
        failures.set(result.failed, (failures.get(result.failed) || 0) + 1);
        onFailure(c, result.failed);
        output[index] = unknown(c);
      } else if (result.value === null) {
        onMissing(c);
        output[index] = unknown(c);
      } else {
        const value = result.value;
        const detail = value?.content;
        if (!['TMDB', 'TMDB_CACHE'].includes(value?.source) || String(detail?.contentId) !== c.tmdbId || detail.contentType !== c.contentType) {
          stopped = true;
          fail('TMDB', 'TMDB_ORIGIN_MISMATCH', { work: `${c.contentType}:${c.tmdbId}` });
        }
        const language = typeof detail.originalLanguage === 'string' && /^[a-z]{2}$/.test(detail.originalLanguage) ? detail.originalLanguage : null;
        const countryCodes = [...new Set((detail.productionCountries || []).map(p => p?.iso_3166_1).filter(code => /^[A-Z]{2}$/.test(code || '')))];
        const ageRating = ['ALL', '12', '15', '19'].includes(detail.ageRating) ? detail.ageRating : null;
        output[index] = { ...c, originalLanguage: language, countryCodes, ageRating };
      }
      onProgress(++done, contents.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, contents.length) }, worker));
  const failed = [...failures.values()].reduce((a, b) => a + b, 0);
  if (failed > contents.length * maxFailureRatio) {
    fail('TMDB', 'TOO_MANY_FAILURES', { failed, total: contents.length, failureCodes: Object.fromEntries(failures) });
  }
  const artifact = { version: 'chat-origins-v2', generatedAt: new Date().toISOString(), contents: output };
  try { validateOrigins(artifact); } catch { fail('VALIDATE', 'ORIGIN_FILE_INVALID'); }
  return artifact;
}
const describeFailures = codes => Object.entries(codes).map(([code, n]) => `${code}×${n}`).join(', ');

const HINTS = {
  CONFIRM_FLAG_MISSING: 'TMDB를 호출하는 배치예요. --confirm-tmdb(파일 생성) 또는 --check(연결 확인)를 붙여 실행하세요.',
  OUTPUT_PATH_MISSING: '.env에 CHAT_TMDB_ORIGINS_PATH=<절대경로>.json을 넣거나 --out=<절대경로>.json을 주세요.',
  OUTPUT_PATH_NOT_JSON: '출력 경로는 .json으로 끝나야 해요.',
  DB_CONFIG_MISSING: '.env의 DB 설정이 비어 있어요(빠진 변수 이름은 missing=에 표시).',
  TMDB_KEY_MISSING: '.env에 TMDB_API_KEY가 없어요. 백엔드와 같은 이름을 써요.',
  TMDB_HTTP_401: 'TMDB_API_KEY 값이 유효하지 않아요(v3 API 키인지 확인).',
  TMDB_HTTP_429: 'TMDB 요청 한도를 넘었어요. 잠시 후 다시 실행하세요.',
  TOO_MANY_FAILURES: '재시도 후에도 실패한 작품이 5%를 넘었어요. 잠시 후 다시 실행하세요(이전 파일은 그대로예요).',
  TMDB_ORIGIN_MISMATCH: 'TMDB 응답의 ID·유형이 DB와 달라요. work=의 작품을 확인하세요.',
  NO_CONTENT: 'DB에 활성 작품이 없어요. DB_NAME을 확인하세요.',
  ER_ACCESS_DENIED_ERROR: 'DB_USER/DB_PASSWORD를 확인하세요.',
  ER_BAD_DB_ERROR: 'DB_NAME을 확인하세요.',
  ECONNREFUSED: 'DB_HOST/DB_PORT에 MySQL이 열려 있는지 확인하세요.',
  EACCES: '출력 경로에 쓸 권한이 없어요. 실행 사용자가 쓸 수 있는 경로로 바꾸세요.',
};
const hintFor = code => HINTS[code] || (code.startsWith('NETWORK_') ? '서버에서 api.themoviedb.org로 나가는 연결(DNS·방화벽)을 확인하세요.'
  : code.startsWith('TMDB_HTTP_') ? 'TMDB가 오류를 돌려줬어요. 잠시 후 다시 실행하세요.' : null);

async function main(args = process.argv.slice(2)) {
  const check = args.includes('--check');
  if (!check && !args.includes('--confirm-tmdb')) fail('CONFIG', 'CONFIRM_FLAG_MISSING');
  const out = args.find(a => a.startsWith('--out='))?.slice('--out='.length) || process.env.CHAT_TMDB_ORIGINS_PATH;
  if (!check && !out?.trim()) fail('CONFIG', 'OUTPUT_PATH_MISSING');
  if (!check && !out.trim().endsWith('.json')) fail('CONFIG', 'OUTPUT_PATH_NOT_JSON');
  const missingDb = ['DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME'].filter(name => !process.env[name]?.trim());
  if (missingDb.length) fail('CONFIG', 'DB_CONFIG_MISSING', { names: missingDb });
  if (!process.env.TMDB_API_KEY?.trim()) fail('CONFIG', 'TMDB_KEY_MISSING');
  const destination = check ? null : path.resolve(out.trim());
  console.log(check ? '모드: --check (파일을 쓰지 않아요)' : `출력 파일: ${destination}`);

  const db = require('../config/db');
  let temporary;
  try {
    let rows;
    try {
      [rows] = await db.query({ sql: `SELECT CAST(tmdb_id AS CHAR) AS tmdbId,content_type AS contentType
        FROM content WHERE deleted_at IS NULL ORDER BY content_id LIMIT 100001`, timeout: 30000 });
    } catch (error) { fail('DB', safeCode(error?.code) || 'DB_QUERY_FAILED'); }
    if (!rows.length) fail('DB', 'NO_CONTENT');
    if (rows.length > 100000) fail('DB', 'TOO_MANY_CONTENTS');
    const targets = check ? rows.slice(0, 3) : rows;
    console.log(`DB 활성 작품 ${rows.length}개${check ? ' 중 3개만' : ''} TMDB 조회 시작`);

    const { getContentOriginFromTmdb } = require('../services/tmdbClient');
    let missing = 0;
    const failureCodes = {};
    const artifact = await prepareOrigins(targets, getContentOriginFromTmdb, {
      onMissing: () => { missing++; },
      onFailure: (_c, code) => { failureCodes[code] = (failureCodes[code] || 0) + 1; },
      onProgress: (n, total) => { if (n % 200 === 0 || n === total) console.log(`진행 ${n}/${total}`); },
    });
    const korean = artifact.contents.filter(c => c.originalLanguage === 'ko').length;
    const adultOnly = artifact.contents.filter(c => c.ageRating === '19').length;
    const failed = Object.values(failureCodes).reduce((a, b) => a + b, 0);
    const failedText = failed ? `재시도 후 실패 ${failed}개(${describeFailures(failureCodes)}, 미상으로 저장)` : '재시도 후 실패 0개';
    if (check) {
      console.log(`확인 완료: DB·TMDB 연결 정상 (TMDB에 없음 ${missing}개, ${failedText}). 파일은 쓰지 않았어요.`);
      return;
    }
    const serialized = JSON.stringify(artifact);
    if (Buffer.byteLength(serialized) > 16 * 1024 * 1024) fail('WRITE', 'ORIGIN_FILE_TOO_LARGE');
    try {
      await fs.mkdir(path.dirname(destination), { recursive: true });
      temporary = `${destination}.${randomUUID()}.tmp`;
      await fs.writeFile(temporary, serialized, { mode: 0o600, flag: 'wx' });
      await fs.rename(temporary, destination);
      temporary = null;
    } catch (error) { fail('WRITE', safeCode(error?.code) || 'WRITE_FAILED'); }
    console.log(`완료: ${artifact.contents.length}개 저장 (원어 한국어 ${korean}개, 19 등급 ${adultOnly}개, TMDB에 없음 ${missing}개, ${failedText}). 서버를 재시작해야 반영돼요.`);
  } finally {
    if (temporary) await fs.rm(temporary, { force: true }).catch(() => {});
    await db.end().catch(() => {});
  }
}

if (require.main === module) {
  main().catch(error => {
    const stage = error?.originStage || 'UNKNOWN';
    const code = error?.originCode || 'UNEXPECTED_ERROR';
    console.error(`TMDB origin preparation failed; previous file retained. stage=${stage} code=${code}`
      + (error?.work ? ` work=${error.work}` : '') + (error?.names ? ` missing=${error.names.join(',')}` : '')
      + (error?.failureCodes ? ` failed=${error.failed}/${error.total} (${describeFailures(error.failureCodes)})` : ''));
    const hint = hintFor(code);
    if (hint) console.error(hint);
    process.exitCode = 1;
  });
}
module.exports = { prepareOrigins, tmdbCode, main };
