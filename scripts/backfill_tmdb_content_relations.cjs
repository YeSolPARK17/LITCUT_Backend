/*
 * Default mode is dry-run; no relation writes unless --apply.
 * Targets (same confirmation style as scripts/apply_onboarding_migration.cjs):
 *   local (default): 127.0.0.1:3306/login_db on the developer server only;
 *     --apply also requires --confirm-db-name login_db.
 *   deployment: --target deployment --confirm-host <DB_HOST> --confirm-server <@@hostname>
 *     --confirm-db login_db. Every value must match the environment and the
 *     connected server, or nothing is read or written.
 * Requires the reviewed TMDB mapping tables and TMDB_API_KEY.
 * When content.vote_count exists (proposed_add_content_vote_count.sql), the same TMDB detail also
 * fills it (UPDATE only that column; used by GET /contents?sort=rating).
 * Run from the repository root; the command line run reads .env (existing environment wins).
 * TMDB: one request per active content (detail with keywords and watch/providers appended);
 * at most 4 requests per second.
 * This script is the only writer of content_genre (docs/RECOMMENDATION_CONTRACT.md). Links come from
 * tmdb_genre_mapping (rows whose skip_if_tmdb_genre_ids matches the title are not used) and, when the
 * table exists, tmdb_keyword_genre_mapping. content_genre.sort_order (when the column exists) is the
 * position of the TMDB genre (keyword links: 100 + keyword position). Links of genres that have a
 * conditional mapping are removed when no rule supports them any more (e.g. 액션 from Adventure on a
 * family film).
 * The report counts the genre links that are not in content_genre yet (newGenreLinks,
 * contentsWithNewGenres, newGenreLinksByGenreId) and the links to remove (removedGenreLinks,
 * removedGenreLinksByGenreId), in dry-run and apply alike.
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
const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '::1'];

const parseArgs = (args) => {
  const value = (name) => {
    const inline = args.find((arg) => arg.startsWith(`${name}=`));
    if (inline) return inline.slice(name.length + 1);
    const index = args.indexOf(name);
    return index < 0 ? null : args[index + 1] ?? null;
  };
  return {
    apply: args.includes('--apply'),
    target: value('--target') || 'local',
    confirmDbName: value('--confirm-db-name'),
    confirmHost: value('--confirm-host'),
    confirmServer: value('--confirm-server'),
    confirmDatabase: value('--confirm-db'),
    report: value('--report'),
  };
};

// Returns the MySQL server identity (@@hostname) the connection must report.
const validateEnvironment = (env, options) => {
  if (!env.TMDB_API_KEY) throw new Error('TMDB_API_KEY is required (value is never printed).');
  if (options.target === 'local') {
    if (env.DB_HOST !== EXPECTED_HOST || String(env.DB_PORT) !== String(EXPECTED_PORT) || env.DB_NAME !== EXPECTED_DATABASE || !env.DB_USER || !env.DB_PASSWORD) {
      throw new Error('Backfill is restricted to 127.0.0.1:3306/login_db; environment target mismatch.');
    }
    if (options.apply && options.confirmDbName !== env.DB_NAME) {
      throw new Error('Apply mode requires --confirm-db-name to exactly match DB_NAME.');
    }
    return EXPECTED_SERVER;
  }
  if (options.target === 'deployment') {
    if (!env.DB_HOST || LOOPBACK_HOSTS.includes(env.DB_HOST) || options.confirmHost !== env.DB_HOST
      || String(env.DB_PORT) !== String(EXPECTED_PORT) || env.DB_NAME !== EXPECTED_DATABASE
      || options.confirmDatabase !== EXPECTED_DATABASE || !options.confirmServer) {
      throw new Error('Deployment target requires --confirm-host <DB_HOST>, --confirm-server <@@hostname> and --confirm-db login_db matching the environment.');
    }
    if (!env.DB_USER || !env.DB_PASSWORD) throw new Error('DB_USER and DB_PASSWORD are required.');
    return options.confirmServer;
  }
  throw new Error('Unknown --target; use local or deployment.');
};

const assertIdentity = (identity, expectedServer) => {
  if (!identity || identity.database_name !== EXPECTED_DATABASE || identity.hostname !== expectedServer || Number(identity.port) !== EXPECTED_PORT) {
    throw new Error('Connected MySQL identity mismatch; no backfill was attempted.');
  }
};

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let lastRequestAt = 0;
let tmdbApiKey = null;
const tmdbGet = async (resource, report, params = {}) => {
  const delay = MIN_INTERVAL_MS - (Date.now() - lastRequestAt);
  if (delay > 0) await pause(delay);
  lastRequestAt = Date.now();
  report.requests += 1;
  const url = new URL(`${API_BASE}${resource}`);
  url.searchParams.set('api_key', tmdbApiKey);
  url.searchParams.set('language', 'ko-KR');
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`TMDB_HTTP_${response.status}`);
  return response.json();
};

const mediaPath = (contentType) => {
  if (contentType === 'MOVIE') return 'movie';
  if (contentType === 'DRAMA') return 'tv';
  throw new Error(`Unsupported content type: ${contentType}`);
};

const KEYWORD_SORT_OFFSET = 100;

const parseIdList = (value) => String(value ?? '').split(',').map((id) => Number(id.trim())).filter((id) => Number.isSafeInteger(id) && id > 0);

// Internal genre links for one title. genreRules: [{ content_type, tmdb_genre_id, genre_id,
// skip_if_tmdb_genre_ids }], keywordRules: [{ content_type, tmdb_keyword_id, genre_id }].
// Returns links in display order with sortOrder, the genres whose links are managed by conditional
// rules (for the cleanup), and the TMDB genre IDs no rule maps.
const planGenreLinks = ({ contentType, tmdbGenreIds, tmdbKeywordIds = [], genreRules, keywordRules = [] }) => {
  const present = new Set(tmdbGenreIds);
  const links = new Map();
  const add = (genreId, sortOrder) => {
    const key = String(genreId);
    if (!links.has(key) || links.get(key) > sortOrder) links.set(key, sortOrder);
  };
  const unmapped = [];
  tmdbGenreIds.forEach((tmdbGenreId, position) => {
    const rules = genreRules.filter((rule) => rule.content_type === contentType && Number(rule.tmdb_genre_id) === tmdbGenreId);
    if (!rules.length) unmapped.push(tmdbGenreId);
    for (const rule of rules) {
      if (parseIdList(rule.skip_if_tmdb_genre_ids).some((id) => present.has(id))) continue;
      add(rule.genre_id, position);
    }
  });
  tmdbKeywordIds.forEach((keywordId, position) => {
    for (const rule of keywordRules) {
      if (rule.content_type === contentType && Number(rule.tmdb_keyword_id) === keywordId) add(rule.genre_id, KEYWORD_SORT_OFFSET + position);
    }
  });
  const conditionalGenreIds = new Set(genreRules
    .filter((rule) => rule.content_type === contentType && parseIdList(rule.skip_if_tmdb_genre_ids).length)
    .map((rule) => String(rule.genre_id)));
  return {
    links: [...links.entries()].map(([genreId, sortOrder]) => ({ genreId, sortOrder })).sort((a, b) => a.sortOrder - b.sortOrder),
    conditionalGenreIds,
    unmappedGenreIds: unmapped,
  };
};

const idsOf = (list) => [...new Set((Array.isArray(list) ? list : [])
  .map((item) => item?.id)
  .filter((id) => Number.isSafeInteger(id) && id > 0))];

const saveReport = async (report, reportOption) => {
  const reportPath = reportOption || path.resolve(process.cwd(), 'artifacts', 'tmdb-content-backfill-report.json');
  await fs.mkdir(path.dirname(reportPath), { recursive: true });
  await fs.writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, { encoding: 'utf8', flag: 'w' });
};

const main = async ({ argv = process.argv.slice(2), env = process.env, createPool = mysql.createPool } = {}) => {
  const options = parseArgs(argv);
  const isApply = options.apply;
  const expectedServer = validateEnvironment(env, options);
  tmdbApiKey = env.TMDB_API_KEY;
  const pool = createPool({
    host: env.DB_HOST,
    port: Number(env.DB_PORT || 3306),
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    database: env.DB_NAME,
    waitForConnections: true,
    connectionLimit: 2,
    supportBigNumbers: true,
    bigNumberStrings: true,
  });
  const report = {
    mode: isApply ? 'APPLY' : 'DRY_RUN',
    target: options.target,
    database: env.DB_NAME,
    targetHost: env.DB_HOST,
    requests: 0,
    contentCount: 0,
    successful: 0,
    failed: [],
    proposedGenreLinks: 0,
    proposedOttLinks: 0,
    providerBackfillEnabled: false,
    insertedGenreLinks: 0,
    newGenreLinks: 0,
    contentsWithNewGenres: 0,
    newGenreLinksByGenreId: {},
    removedGenreLinks: 0,
    contentsWithRemovedGenres: 0,
    removedGenreLinksByGenreId: {},
    deletedGenreLinks: 0,
    insertedOttLinks: 0,
    unmappedGenreIds: [],
    unmappedProviderIds: [],
    voteCountColumn: false,
    sortOrderColumn: false,
    conditionalMappings: false,
    keywordMappings: 0,
    proposedVoteCounts: 0,
    updatedVoteCounts: 0,
  };

  try {
    const [identityRows] = await pool.execute('SELECT DATABASE() AS database_name, @@hostname AS hostname, @@port AS port');
    assertIdentity(identityRows[0], expectedServer);
    const [contents] = await pool.execute(
      `SELECT content_id, tmdb_id, content_type FROM content
       WHERE deleted_at IS NULL ORDER BY content_id`,
    );
    const [schemaRows] = await pool.execute(
      `SELECT table_name AS table_name, column_name AS column_name FROM information_schema.columns
       WHERE table_schema = DATABASE()
         AND ((table_name = 'content' AND column_name = 'vote_count')
           OR (table_name = 'content_genre' AND column_name = 'sort_order')
           OR (table_name = 'tmdb_genre_mapping' AND column_name = 'skip_if_tmdb_genre_ids')
           OR table_name = 'tmdb_keyword_genre_mapping')`,
    );
    const hasSchema = (table, column) => schemaRows.some((r) => String(r.table_name ?? r.TABLE_NAME).toLowerCase() === table
      && (!column || String(r.column_name ?? r.COLUMN_NAME).toLowerCase() === column));
    report.voteCountColumn = hasSchema('content', 'vote_count');
    report.sortOrderColumn = hasSchema('content_genre', 'sort_order');
    report.conditionalMappings = hasSchema('tmdb_genre_mapping', 'skip_if_tmdb_genre_ids');
    const [genreRows] = await pool.execute(report.conditionalMappings
      ? 'SELECT content_type, tmdb_genre_id, genre_id, skip_if_tmdb_genre_ids FROM tmdb_genre_mapping'
      : 'SELECT content_type, tmdb_genre_id, genre_id FROM tmdb_genre_mapping');
    const [keywordRows] = hasSchema('tmdb_keyword_genre_mapping')
      ? await pool.execute('SELECT content_type, tmdb_keyword_id, genre_id FROM tmdb_keyword_genre_mapping')
      : [[]];
    report.keywordMappings = keywordRows.length;
    const [providerRows] = await pool.execute(
      'SELECT region_code, tmdb_provider_id, ott_id FROM tmdb_ott_provider_mapping WHERE region_code = ?',
      ['KR'],
    );
    const providerMap = new Map(providerRows.map((row) => [String(row.tmdb_provider_id), String(row.ott_id)]));
    report.providerBackfillEnabled = providerMap.size > 0;
    report.contentCount = contents.length;

    for (const row of contents) {
      const key = { contentId: String(row.content_id), tmdbId: String(row.tmdb_id), contentType: row.content_type };
      try {
        const pathPrefix = mediaPath(row.content_type);
        const detail = await tmdbGet(`/${pathPrefix}/${encodeURIComponent(key.tmdbId)}`, report, {
          append_to_response: report.providerBackfillEnabled ? 'keywords,watch/providers' : 'keywords',
        });
        const providers = detail['watch/providers'] || { results: {} };
        const plan = planGenreLinks({
          contentType: row.content_type,
          tmdbGenreIds: idsOf(detail.genres),
          // Movies: keywords.keywords, TV: keywords.results.
          tmdbKeywordIds: idsOf(detail.keywords?.keywords || detail.keywords?.results),
          genreRules: genreRows,
          keywordRules: keywordRows,
        });
        const missingGenreIds = plan.unmappedGenreIds;
        const kr = providers?.results?.KR || {};
        const providerIds = [...new Set((kr.flatrate || [])
          .map((provider) => provider?.provider_id)
          .filter((id) => Number.isSafeInteger(id) && id > 0))];
        const mappedProviderIds = providerIds.map((id) => providerMap.get(String(id))).filter(Boolean);
        const missingProviderIds = providerIds.filter((id) => !providerMap.has(String(id)));
        const genrePairs = plan.links.map((link) => [key.contentId, link.genreId, link.sortOrder]);
        const [linked] = await pool.execute('SELECT genre_id FROM content_genre WHERE content_id = ?', [key.contentId]);
        const existing = new Set(linked.map((link) => String(link.genre_id)));
        const fresh = genrePairs.filter(([, genreId]) => !existing.has(genreId));
        report.newGenreLinks += fresh.length;
        if (fresh.length) report.contentsWithNewGenres += 1;
        for (const [, genreId] of fresh) report.newGenreLinksByGenreId[genreId] = (report.newGenreLinksByGenreId[genreId] || 0) + 1;
        // Links of conditionally mapped genres that no rule supports any more.
        const wanted = new Set(plan.links.map((link) => link.genreId));
        const stale = [...existing].filter((genreId) => plan.conditionalGenreIds.has(genreId) && !wanted.has(genreId));
        report.removedGenreLinks += stale.length;
        if (stale.length) report.contentsWithRemovedGenres += 1;
        for (const genreId of stale) report.removedGenreLinksByGenreId[genreId] = (report.removedGenreLinksByGenreId[genreId] || 0) + 1;
        const ottPairs = [...new Set(mappedProviderIds)].map((ottId) => [key.contentId, ottId, kr.link || null]);
        const voteCount = report.voteCountColumn && Number.isSafeInteger(detail.vote_count) && detail.vote_count >= 0
          ? detail.vote_count : null;
        if (voteCount !== null) report.proposedVoteCounts += 1;
        report.proposedGenreLinks += genrePairs.length;
        report.proposedOttLinks += ottPairs.length;
        if (missingGenreIds.length) report.unmappedGenreIds.push({ ...key, ids: missingGenreIds });
        if (missingProviderIds.length) report.unmappedProviderIds.push({ ...key, ids: missingProviderIds });

        if (isApply) {
          const connection = await pool.getConnection();
          try {
            await connection.beginTransaction();
            for (const [contentId, genreId, sortOrder] of genrePairs) {
              const [result] = report.sortOrderColumn
                ? await connection.execute(
                  'INSERT INTO content_genre (content_id, genre_id, sort_order) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE sort_order = VALUES(sort_order)',
                  [contentId, genreId, sortOrder],
                )
                : await connection.execute('INSERT IGNORE INTO content_genre (content_id, genre_id) VALUES (?, ?)', [contentId, genreId]);
              // affectedRows: 1 inserted, 2 sort_order changed, 0 unchanged.
              if (!existing.has(genreId)) report.insertedGenreLinks += Math.min(result.affectedRows, 1);
            }
            for (const genreId of stale) {
              const [result] = await connection.execute('DELETE FROM content_genre WHERE content_id = ? AND genre_id = ?', [key.contentId, genreId]);
              report.deletedGenreLinks += result.affectedRows;
            }
            for (const pair of ottPairs) {
              const [result] = await connection.execute(
                'INSERT IGNORE INTO content_ott (content_id, ott_id, watch_url) VALUES (?, ?, ?)', pair,
              );
              report.insertedOttLinks += result.affectedRows;
            }
            if (voteCount !== null) {
              const [result] = await connection.execute(
                'UPDATE content SET vote_count = ? WHERE content_id = ?', [voteCount, key.contentId],
              );
              report.updatedVoteCounts += result.affectedRows;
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
          await saveReport(report, options.report);
          throw new Error('Database write failed; prior per-content commits may remain. Inspect the saved report and DB before any rerun.');
        }
      }
    }

    await saveReport(report, options.report);
    process.stdout.write(`Backfill ${report.mode}: ${report.successful}/${report.contentCount} contents; report saved.\n`);
  } finally {
    await pool.end();
  }
};

// Runs for `node scripts/...` and for `node -e "require('./scripts/...')"` (require.main is
// undefined there); does not run when tests require the module.
if (require.main === module || require.main === undefined) {
  require('../config/env').loadEnv();
  main().catch((error) => {
    process.stderr.write(`Backfill stopped: ${String(error.message || 'UNKNOWN')}\n`);
    process.exitCode = 1;
  });
}

module.exports = { parseArgs, validateEnvironment, assertIdentity, main, planGenreLinks, EXPECTED_SERVER };
