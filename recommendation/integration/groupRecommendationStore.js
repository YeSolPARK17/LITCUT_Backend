'use strict';
// Model and user records for services/tasteScores.js (SIMILARITY_PROVIDER=tfidf).
// Production version of LITCUT_Backend_tfidf's store: the model comes from recommendation/output/tfidf
// (or TFIDF_MODEL_DIR), the user records from the app's own DB pool (config/db.js, the .env DB_* values).
// The trial-only read pool (litcut_trial account, Windows MySQL checks) is not used.
// Only SELECTs; nothing is written.
const path = require('node:path');
const { createGroupModelCache, ROOT: DEFAULT_ROOT } = require('./groupModelCache');

const modelRoot = (env = process.env) => (env.TFIDF_MODEL_DIR && env.TFIDF_MODEL_DIR.trim()
  ? path.resolve(env.TFIDF_MODEL_DIR.trim())
  : DEFAULT_ROOT);

// Active contents and the user's records, for the content IDs of one model.
// A model row counts as active only while the DB row has the same content type and TMDB ID, so a
// model built from another database never matches by accident.
const createUserContextReader = (getDb) => async (userId, model) => {
  const db = getDb();
  const [users] = await db.execute("SELECT user_id FROM `user` WHERE user_id=? AND status='ACTIVE' AND deleted_at IS NULL", [userId]);
  if (!users.length) return { anchors: [], activeContentIds: [] };
  const byId = new Map(model.rows.map((r) => [String(r.content_id), r]));
  if (!byId.size) return { anchors: [], activeContentIds: [] };
  const [contents] = await db.execute('SELECT content_id,title,content_type,tmdb_id FROM content WHERE deleted_at IS NULL');
  const active = contents.filter((r) => {
    const row = byId.get(String(r.content_id));
    return row && row.content_type === r.content_type && String(row.tmdb_id) === String(r.tmdb_id);
  });
  const [statuses] = await db.execute('SELECT content_id,watch_status FROM user_content_status WHERE user_id=? AND deleted_at IS NULL', [userId]);
  const [records] = await db.execute(
    'SELECT content_id FROM overall_review WHERE user_id=? AND deleted_at IS NULL UNION SELECT content_id FROM episode_record WHERE user_id=? AND deleted_at IS NULL UNION SELECT content_id FROM scene_record WHERE user_id=? AND deleted_at IS NULL',
    [userId, userId, userId],
  );
  const recorded = new Set(records.map((r) => String(r.content_id)));
  const states = new Map(statuses.map((r) => [String(r.content_id), r.watch_status]));
  return {
    activeContentIds: active.map((r) => String(r.content_id)),
    anchors: active.filter((r) => states.has(String(r.content_id)) || recorded.has(String(r.content_id)))
      .map((r) => ({
        userId,
        contentId: String(r.content_id),
        title: r.title,
        contentType: r.content_type,
        // A recorded content without a watch status counts as watched (as in the trial store).
        watchStatus: states.get(String(r.content_id)) || 'WATCHED',
        hasRecord: recorded.has(String(r.content_id)),
      })),
  };
};

// Startup check of the DB: one SELECT 1. A later query failure fails that request only (the
// section shows ERROR); it does not switch the provider off.
const createDbCheck = (getDb) => {
  let ready = false;
  let checkedAt = null;
  return {
    async initialize() {
      try {
        await getDb().query('SELECT 1');
        ready = true;
      } catch (error) {
        ready = false;
        throw Object.assign(new Error('TFIDF_DB_UNAVAILABLE'), { code: 'TFIDF_DB_UNAVAILABLE', cause: error });
      } finally {
        checkedAt = new Date().toISOString();
      }
    },
    status: () => ({ ready, checkedAt }),
  };
};

function combineProviderStatus(model, db) {
  const code = model.code === 'NOT_INITIALIZED' ? 'NOT_INITIALIZED'
    : model.code === 'MODEL_INVALID' ? 'MODEL_INVALID'
      : db.checkedAt && !db.ready ? 'DB_UNAVAILABLE'
        : model.code === 'MODEL_NOT_FOUND' ? 'MODEL_NOT_FOUND'
          : db.ready && model.ready ? 'READY' : 'NOT_INITIALIZED';
  return {
    ready: code === 'READY',
    code,
    modelVersion: model.modelVersion,
    lastRefreshCode: model.lastRefreshCode || null,
    checkedAt: db.checkedAt && (!model.checkedAt || db.checkedAt > model.checkedAt) ? db.checkedAt : model.checkedAt,
  };
}

// getDb: the mysql2 pool (default: config/db.js, required on first use so the stub never opens it).
const createGroupRecommendationStore = ({ root = modelRoot(), getDb = () => require('../../config/db') } = {}) => {
  const modelCache = createGroupModelCache({ root });
  const dbCheck = createDbCheck(getDb);
  let initializing = null;
  return {
    root,
    async initializeProvider() {
      if (initializing) return initializing;
      initializing = (async () => {
        await modelCache.refresh();
        await dbCheck.initialize();
      })();
      try { await initializing; } finally { initializing = null; }
    },
    loadCachedModel: () => modelCache.get(),
    loadUserContext: createUserContextReader(getDb),
    refreshModel: () => modelCache.refresh(),
    // The pool belongs to the app (config/db.js); nothing to close here.
    closeProvider: async () => {},
    getProviderStatus: () => combineProviderStatus(modelCache.status(), dbCheck.status()),
  };
};

let defaultStore = null;
const store = () => {
  if (!defaultStore) defaultStore = createGroupRecommendationStore();
  return defaultStore;
};

module.exports = {
  createGroupRecommendationStore,
  combineProviderStatus,
  modelRoot,
  initializeProvider: () => store().initializeProvider(),
  loadCachedModel: () => store().loadCachedModel(),
  loadUserContext: (userId, model) => store().loadUserContext(userId, model),
  refreshModel: () => store().refreshModel(),
  closeProvider: () => store().closeProvider(),
  getProviderStatus: () => store().getProviderStatus(),
};
