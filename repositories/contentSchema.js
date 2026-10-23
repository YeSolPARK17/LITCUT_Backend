// Which optional tables/columns exist (search, home/explore cards, archive, onboarding genres).
// MySQL 8 returns information_schema column names in upper case (TABLE_NAME, COLUMN_NAME) unless
// they are aliased, so the query aliases them and the reader accepts both. An empty or failed
// detection is logged and not cached (retried after RETRY_MS); a good one is cached per process.
const pool = require('../config/db');
const { logWarning } = require('../utils/logger');
const { errorCode } = require('../utils/redact');

const TABLES = Object.freeze([
  'content', 'genre', 'content_genre', 'ott_provider', 'content_ott',
  'watch_provider', 'platform', 'content_watch_provider', 'content_platform',
  'tmdb_genre_mapping', 'tmdb_keyword_genre_mapping',
]);
const RETRY_MS = 1000 * 60;

const toSchema = (columnsByTable) => ({
  hasColumn: (table, column) => Boolean(columnsByTable[table]?.has(column)),
  hasTable: (table) => Boolean(columnsByTable[table]),
  contentColumns: columnsByTable.content || new Set(),
  // Column count per detected table, for the startup log (names only, no values).
  counts: Object.fromEntries(Object.entries(columnsByTable).map(([table, columns]) => [table, columns.size])),
});

const createContentSchema = ({ db = pool, now = Date.now, warn = logWarning } = {}) => {
  let cached = null;
  let retryAt = 0;
  let lastFallback = null;

  const detect = async () => {
    const [rows] = await db.query(
      `
        SELECT table_name AS table_name, column_name AS column_name
        FROM information_schema.columns
        WHERE table_schema = DATABASE()
          AND table_name IN (${TABLES.map(() => '?').join(', ')})
      `,
      [...TABLES],
    );
    const columnsByTable = {};
    for (const row of rows) {
      const table = String(row.table_name ?? row.TABLE_NAME ?? '').toLowerCase();
      const column = String(row.column_name ?? row.COLUMN_NAME ?? '').toLowerCase();
      if (!table || !column) continue;
      (columnsByTable[table] ||= new Set()).add(column);
    }
    return columnsByTable;
  };

  // Never throws: a failed detection serves an empty schema (the optional columns read as NULL).
  const get = async () => {
    if (cached) return cached;
    if (lastFallback && now() < retryAt) return lastFallback;
    try {
      const columnsByTable = await detect();
      if (!columnsByTable.content?.size) {
        warn('content_schema_detection_empty', { tables: Object.keys(columnsByTable).length });
        lastFallback = toSchema(columnsByTable);
        retryAt = now() + RETRY_MS;
        return lastFallback;
      }
      cached = toSchema(columnsByTable);
      return cached;
    } catch (error) {
      warn('content_schema_detection_failed', { code: errorCode(error), reason: error?.name || null });
      lastFallback = toSchema({});
      retryAt = now() + RETRY_MS;
      return lastFallback;
    }
  };

  // "content=14, genre=2, ..." (column counts of the detected tables).
  const summary = async () => {
    const schema = await get();
    return TABLES.filter((table) => schema.counts[table]).map((table) => `${table}=${schema.counts[table]}`).join(', ') || 'none';
  };

  return { get, summary };
};

// No shared instance: the caller creates one with its DB pool (contentController does).
module.exports = { TABLES, createContentSchema };
