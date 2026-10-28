// Links newly saved contents to their genres (content_genre) in the background, with the same rules
// as the backfill (services/contentGenreLinks.js). Called after every content save path:
// repositories/contentUpsert.js (search, detail, home/explore lists), POST /api/contents and the
// TMDB favorite toggle.
// - Only contents without any link are touched; a content that already has links is left as it is.
// - The TMDB genre_ids of the saved item are used when given. Keywords (e.g. 로맨스 for TV, which has
//   no Romance genre) need one TMDB detail call; it is made only when keyword rules exist for that
//   content type, or when no genre IDs were given. If the call fails, the given genre IDs are used.
// - Never blocks or fails the request that saved the content: enqueue() returns at once, the queue
//   runs one content at a time after the response, and every failure is only logged.
// - Off until start({ db }) (app.js startServer), so tests and scripts that save contents through
//   fakes never reach it.
const tmdbClient = require('./tmdbClient');
const { hasKeywordRules, idsOf, linkGenresIfNone, loadGenreRules, planGenreLinks } = require('./contentGenreLinks');
const { logWarning } = require('../utils/logger');
const { errorCode } = require('../utils/redact');

const CONTENT_TYPES = new Set(['MOVIE', 'DRAMA']);
// Mapping rules change only with migrations.
const RULES_TTL_MS = 1000 * 60 * 10;
// A content handled (linked, already linked, or nothing to link) is not looked at again for a while:
// home/explore save the same lists often.
const RECENT_TTL_MS = 1000 * 60 * 30;
const MAX_RECENT = 5000;
// Above this many waiting contents, new ones are dropped (the backfill --only-missing-genres covers them).
const MAX_QUEUE = 500;
// Between TMDB calls (the backfill uses 250 ms).
const TMDB_GAP_MS = 250;

const keyOf = (contentType, tmdbId) => `${contentType}:${tmdbId}`;
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref?.(); });

const createContentGenreLinker = ({
  fetchIds = (args) => tmdbClient.getGenreAndKeywordIdsFromTmdb(args),
  warn = logWarning,
  now = Date.now,
  schedule = (fn) => setImmediate(fn),
  wait = sleep,
  tmdbGapMs = TMDB_GAP_MS,
  maxQueue = MAX_QUEUE,
} = {}) => {
  let db = null;
  let rules = null;
  let rulesAt = 0;
  let running = null;
  const queue = [];
  const queued = new Map();
  const recent = new Map();

  const getRules = async () => {
    if (!rules || now() - rulesAt > RULES_TTL_MS) {
      rules = await loadGenreRules(db);
      rulesAt = now();
    }
    return rules;
  };

  const remember = (key) => {
    recent.set(key, now());
    if (recent.size > MAX_RECENT) {
      for (const [oldKey, at] of recent) if (now() - at > RECENT_TTL_MS || recent.size > MAX_RECENT) recent.delete(oldKey);
    }
  };

  // Contents of one type that exist and have no genre link yet.
  const findUnlinked = async (contentType, tmdbIds) => {
    const [rows] = await db.execute(
      `SELECT c.content_id, c.tmdb_id FROM content c
       WHERE c.deleted_at IS NULL AND c.content_type = ? AND c.tmdb_id IN (${tmdbIds.map(() => '?').join(', ')})
         AND NOT EXISTS (SELECT 1 FROM content_genre cg WHERE cg.content_id = c.content_id)`,
      [contentType, ...tmdbIds],
    );
    return rows;
  };

  const linkOne = async (item, contentId, currentRules) => {
    let genreIds = item.tmdbGenreIds;
    let keywordIds = [];
    if (!genreIds.length || hasKeywordRules(currentRules, item.contentType)) {
      try {
        if (tmdbGapMs) await wait(tmdbGapMs);
        const fetched = await fetchIds({ contentType: item.contentType, tmdbId: item.tmdbId });
        genreIds = fetched.genreIds.length ? fetched.genreIds : genreIds;
        keywordIds = fetched.keywordIds;
      } catch (error) {
        warn('content_genre_link_tmdb_failed', { contentType: item.contentType, status: error?.status ?? null, code: errorCode(error) });
        if (!genreIds.length) return 0;
      }
    }
    const plan = planGenreLinks({
      contentType: item.contentType,
      tmdbGenreIds: genreIds,
      tmdbKeywordIds: keywordIds,
      genreRules: currentRules.genreRules,
      keywordRules: currentRules.keywordRules,
    });
    return linkGenresIfNone(db, { contentId, links: plan.links, sortOrderColumn: currentRules.sortOrderColumn });
  };

  const drainOnce = async () => {
    const batch = queue.splice(0, queue.length);
    batch.forEach((item) => queued.delete(item.key));
    let currentRules;
    try {
      currentRules = await getRules();
    } catch (error) {
      warn('content_genre_link_rules_failed', { code: errorCode(error) });
      return;
    }
    for (const contentType of CONTENT_TYPES) {
      const items = batch.filter((item) => item.contentType === contentType);
      if (!items.length) continue;
      let unlinked;
      try {
        unlinked = await findUnlinked(contentType, items.map((item) => item.tmdbId));
      } catch (error) {
        warn('content_genre_link_lookup_failed', { contentType, code: errorCode(error) });
        continue;
      }
      const contentIdByTmdbId = new Map(unlinked.map((row) => [String(row.tmdb_id), row.content_id]));
      for (const item of items) {
        remember(item.key);
        const contentId = contentIdByTmdbId.get(String(item.tmdbId));
        if (!contentId) continue;
        try {
          await linkOne(item, contentId, currentRules);
        } catch (error) {
          warn('content_genre_link_failed', { contentType, code: errorCode(error) });
        }
      }
    }
  };

  const drain = async () => {
    if (running) return running;
    running = (async () => {
      try {
        while (queue.length) await drainOnce();
      } finally {
        running = null;
      }
    })();
    return running;
  };

  // items: [{ tmdbId, contentType, tmdbGenreIds? }] (tmdbGenreIds: TMDB genre IDs in TMDB order,
  // or TMDB genre objects { id }). Returns at once.
  const enqueue = (items) => {
    if (!db) return;
    let added = false;
    let dropped = 0;
    for (const raw of Array.isArray(items) ? items : []) {
      const tmdbId = Number(raw?.tmdbId);
      const contentType = raw?.contentType;
      if (!CONTENT_TYPES.has(contentType) || !Number.isSafeInteger(tmdbId) || tmdbId <= 0) continue;
      const key = keyOf(contentType, tmdbId);
      if (queued.has(key)) continue;
      const seenAt = recent.get(key);
      if (seenAt !== undefined && now() - seenAt <= RECENT_TTL_MS) continue;
      if (queue.length >= maxQueue) { dropped += 1; continue; }
      const item = { key, tmdbId, contentType, tmdbGenreIds: idsOf(raw.tmdbGenreIds) };
      queue.push(item);
      queued.set(key, item);
      added = true;
    }
    if (dropped) warn('content_genre_link_queue_full', { dropped });
    if (added && !running) schedule(() => { drain().catch((error) => warn('content_genre_link_failed', { code: errorCode(error) })); });
  };

  const start = ({ db: pool }) => { db = pool; };
  const stop = () => { db = null; queue.length = 0; queued.clear(); };

  return { drain, enqueue, start, stop, pending: () => queue.length };
};

module.exports = { createContentGenreLinker, ...createContentGenreLinker() };
