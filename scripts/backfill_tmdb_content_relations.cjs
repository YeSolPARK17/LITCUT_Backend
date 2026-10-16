/*
 * PROPOSAL TOOL. Default mode is dry-run; no relation writes unless --apply.
 * Apply mode is restricted to a loopback MySQL host and requires the exact DB
 * name confirmation. Never point this at QA, staging, or production.
 * Requires the reviewed TMDB mapping tables and TMDB_API_KEY.
 */
'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const mysql = require('mysql2/promise');

const API_BASE = 'https://api.themoviedb.org/3';
const MIN_INTERVAL_MS = 250;
const EXPECTED_HOST = '127.0.0.1';
const EXPECTED_PORT = 3306;
const EXPECTED_DATABASE = 'login_db';
const EXPECTED_SERVER = 'DESKTOP-SD1P8RT';
const isApply = process.argv.includes('--apply');
const args = process.argv.slice(2);
const argValue = (name) => {
  const index = args.indexOf(name);
  return index < 0 ? null : args[index + 1] ?? null;
};

const validateEnvironment = () => {
  if (!process.env.TMDB_API_KEY) throw new Error('TMDB_API_KEY is required (value is never printed).');
  if (process.env.DB_HOST !== EXPECTED_HOST || String(process.env.DB_PORT) !== String(EXPECTED_PORT) || process.env.DB_NAME !== EXPECTED_DATABASE || !process.env.DB_USER || !process.env.DB_PASSWORD) {
    throw new Error('Backfill is restricted to 127.0.0.1:3306/login_db; environment target mismatch.');
  }
  if (isApply) {
    if (argValue('--confirm-db-name') !== process.env.DB_NAME) {
      throw new Error('Apply mode requires --confirm-db-name to exactly match DB_NAME.');
    }
  }
};

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let lastRequestAt = 0;
const tmdbGet = async (resource, report) => {
  const delay = MIN_INTERVAL_MS - (Date.now() - lastRequestAt);
  if (delay > 0) await pause(delay);
  lastRequestAt = Date.now();
  report.requests += 1;
  const url = new URL(`${API_BASE}${resource}`);
  url.searchParams.set('api_key', process.env.TMDB_API_KEY);
  url.searchParams.set('language', 'ko-KR');
  const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`TMDB_HTTP_${response.status}`);
  return response.json();
};

const mediaPath = (contentType) => {
  if (contentType === 'MOVIE') return 'movie';
  if (contentType === 'DRAMA') return 'tv';
  throw new Error(`Unsupported content type: ${contentType}`);
};

const saveReport = async (report) => {
  const reportPath = argValue('--report') || path.resolve(process.cwd(), 'artifacts', 'tmdb-content-backfill-report.json');
  await fs.mkdir(path.dirname(reportPath), { recursive: true });
  await fs.writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, { encoding: 'utf8', flag: 'w' });
};

const main = async () => {
  validateEnvironment();
  const pool = mysql.createPool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    waitForConnections: true,
    connectionLimit: 2,
    supportBigNumbers: true,
    bigNumberStrings: true,
  });
  const report = {
    mode: isApply ? 'APPLY' : 'DRY_RUN',
    database: process.env.DB_NAME,
    targetHost: process.env.DB_HOST,
    requests: 0,
    contentCount: 0,
    successful: 0,
    failed: [],
    proposedGenreLinks: 0,
    proposedOttLinks: 0,
    providerBackfillEnabled: false,
    insertedGenreLinks: 0,
    insertedOttLinks: 0,
    unmappedGenreIds: [],
    unmappedProviderIds: [],
  };

  try {
    const [identityRows] = await pool.execute('SELECT DATABASE() AS database_name, @@hostname AS hostname, @@port AS port');
    const identity = identityRows[0];
    if (!identity || identity.database_name !== EXPECTED_DATABASE || identity.hostname !== EXPECTED_SERVER || Number(identity.port) !== EXPECTED_PORT) {
      throw new Error('Connected MySQL identity mismatch; no backfill was attempted.');
    }
    const [contents] = await pool.execute(
      `SELECT content_id, tmdb_id, content_type FROM content
       WHERE deleted_at IS NULL ORDER BY content_id`,
    );
    const [genreRows] = await pool.execute(
      'SELECT content_type, tmdb_genre_id, genre_id FROM tmdb_genre_mapping',
    );
    const [providerRows] = await pool.execute(
      'SELECT region_code, tmdb_provider_id, ott_id FROM tmdb_ott_provider_mapping WHERE region_code = ?',
      ['KR'],
    );
    const genreMap = new Map();
    for (const row of genreRows) {
      const key = `${row.content_type}:${row.tmdb_genre_id}`;
      const values = genreMap.get(key) || [];
      values.push(String(row.genre_id));
      genreMap.set(key, values);
    }
    const providerMap = new Map(providerRows.map((row) => [String(row.tmdb_provider_id), String(row.ott_id)]));
    report.providerBackfillEnabled = providerMap.size > 0;
    report.contentCount = contents.length;

    for (const row of contents) {
      const key = { contentId: String(row.content_id), tmdbId: String(row.tmdb_id), contentType: row.content_type };
      try {
        const pathPrefix = mediaPath(row.content_type);
        const detail = await tmdbGet(`/${pathPrefix}/${encodeURIComponent(key.tmdbId)}`, report);
        let providers = { results: {} };
        if (report.providerBackfillEnabled) {
          providers = await tmdbGet(`/${pathPrefix}/${encodeURIComponent(key.tmdbId)}/watch/providers`, report);
        }

        const genreIds = [...new Set((detail.genres || [])
          .map((genre) => genre?.id)
          .filter((id) => Number.isSafeInteger(id) && id > 0))];
        const mappedGenreIds = genreIds.flatMap((id) => genreMap.get(`${row.content_type}:${id}`) || []);
        const missingGenreIds = genreIds.filter((id) => !genreMap.has(`${row.content_type}:${id}`));
        const kr = providers?.results?.KR || {};
        const providerIds = [...new Set((kr.flatrate || [])
          .map((provider) => provider?.provider_id)
          .filter((id) => Number.isSafeInteger(id) && id > 0))];
        const mappedProviderIds = providerIds.map((id) => providerMap.get(String(id))).filter(Boolean);
        const missingProviderIds = providerIds.filter((id) => !providerMap.has(String(id)));
        const genrePairs = [...new Set(mappedGenreIds)].map((genreId) => [key.contentId, genreId]);
        const ottPairs = [...new Set(mappedProviderIds)].map((ottId) => [key.contentId, ottId, kr.link || null]);
        report.proposedGenreLinks += genrePairs.length;
        report.proposedOttLinks += ottPairs.length;
        if (missingGenreIds.length) report.unmappedGenreIds.push({ ...key, ids: missingGenreIds });
        if (missingProviderIds.length) report.unmappedProviderIds.push({ ...key, ids: missingProviderIds });

        if (isApply) {
          const connection = await pool.getConnection();
          try {
            await connection.beginTransaction();
            for (const pair of genrePairs) {
              const [result] = await connection.execute(
                'INSERT IGNORE INTO content_genre (content_id, genre_id) VALUES (?, ?)', pair,
              );
              report.insertedGenreLinks += result.affectedRows;
            }
            for (const pair of ottPairs) {
              const [result] = await connection.execute(
                'INSERT IGNORE INTO content_ott (content_id, ott_id, watch_url) VALUES (?, ?, ?)', pair,
              );
              report.insertedOttLinks += result.affectedRows;
            }
            await connection.commit();
          } catch (error) {
            await connection.rollback();
            error.backfillStage = 'DATABASE_WRITE';
            throw error;
          } finally {
            connection.release();
          }
        }
        report.successful += 1;
      } catch (error) {
        report.failed.push({ ...key, errorCode: String(error.message || 'UNKNOWN').slice(0, 80) });
        if (error.backfillStage === 'DATABASE_WRITE') {
          await saveReport(report);
          throw new Error('Database write failed; prior per-content commits may remain. Inspect the saved report and DB before any rerun.');
        }
      }
    }

    await saveReport(report);
    process.stdout.write(`Backfill ${report.mode}: ${report.successful}/${report.contentCount} contents; report saved.\n`);
  } finally {
    await pool.end();
  }
};

main().catch((error) => {
  process.stderr.write(`Backfill stopped: ${String(error.message || 'UNKNOWN')}\n`);
  process.exitCode = 1;
});
