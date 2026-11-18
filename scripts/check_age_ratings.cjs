// Read-only check: the works the chat origins file rates 19, counted by rating source (KR/US) and
// by the original rating (KR 18/19, US R, NC-17, TV-MA, ...). Writes nothing.
// Reads CHAT_TMDB_ORIGINS_PATH and asks TMDB again (release_dates / content_ratings, about one
// request per 19 work, 4 at a time) because the file keeps only the internal code.
// The classification is services/ageRating.js, the same function the server uses.
//
// Usage (repository root): node scripts/check_age_ratings.cjs
// Prints counts only, never the API key.
require('../config/env').loadEnv();
const fs = require('node:fs');
const { extractAgeRating } = require('../services/ageRating');

const CONCURRENCY = 4;
const TIMEOUT_MS = 10000;
const MAX_RETRIES = 2;

const add = (map, key) => { map[key] = (map[key] || 0) + 1; };

async function main() {
  const file = process.env.CHAT_TMDB_ORIGINS_PATH;
  const apiKey = process.env.TMDB_API_KEY;
  if (!file || !apiKey) {
    console.error('CHAT_TMDB_ORIGINS_PATH 또는 TMDB_API_KEY가 .env에 없어요.');
    process.exitCode = 1;
    return;
  }
  const { version, generatedAt, contents } = JSON.parse(fs.readFileSync(file, 'utf8'));
  const adult = contents.filter((c) => c.ageRating === '19');
  const byType = {};
  adult.forEach((c) => add(byType, c.contentType));
  console.log(`${version} (${generatedAt}) 전체 ${contents.length}개 / 19 ${adult.length}개`, byType);

  const counts = {};
  const bySource = {};
  const failures = {};
  const fetchRating = async (c) => {
    const movie = c.contentType === 'MOVIE';
    const url = `https://api.themoviedb.org/3/${movie ? 'movie' : 'tv'}/${c.tmdbId}/${movie ? 'release_dates' : 'content_ratings'}?api_key=${apiKey}`;
    for (let attempt = 0; ; attempt += 1) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
        if (res.ok) return extractAgeRating({ contentType: c.contentType, data: await res.json() });
        if ((res.status === 429 || res.status >= 500) && attempt < MAX_RETRIES) {
          await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
          continue;
        }
        throw Object.assign(new Error('HTTP'), { label: `HTTP ${res.status}` });
      } catch (error) {
        if (error.label || attempt >= MAX_RETRIES) throw error;
        await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
      }
    }
  };
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < adult.length) {
      const c = adult[next];
      next += 1;
      try {
        const r = await fetchRating(c);
        add(bySource, r ? `${r.source} -> ${r.code}` : 'NONE (지금은 등급 없음)');
        add(counts, r ? `${c.contentType}\t${r.source}\t${r.raw.toUpperCase()}\t-> ${r.code}` : `${c.contentType}\tNONE`);
      } catch (error) {
        add(failures, error.label || error.name || 'ERROR');
      }
      done += 1;
      if (done % 100 === 0) console.log(`진행 ${done}/${adult.length}`);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  console.log('\n[출처별]', bySource);
  console.log('\n[타입\t출처\t원래 등급\t-> 내부 코드]  개수');
  Object.entries(counts).sort((a, b) => b[1] - a[1]).forEach(([key, n]) => console.log(`${key}\t${n}`));
  if (Object.keys(failures).length) console.log('\n[조회 실패]', failures);
  console.log('\n파일을 만든 뒤 TMDB 등급이 바뀐 작품은 NONE이나 19가 아닌 코드로 나올 수 있어요.');
}

main().catch((error) => {
  console.error(`확인 실패: ${error?.code || error?.name || 'ERROR'}`);
  process.exitCode = 1;
});
