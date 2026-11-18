'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// Default model directory (scripts/build-tfidf-model.js writes here). TFIDF_MODEL_DIR overrides it.
const ROOT = path.resolve(__dirname, '../output/tfidf');
// TMDB_ACTIVE: scripts/build-tfidf-model.js (production DB IDs). TMDB_ACTIVE_TRIAL: the trial pipeline.
const SOURCES = new Set(['TMDB_ACTIVE', 'TMDB_ACTIVE_TRIAL']);
const HEX64 = /^[a-f0-9]{64}$/;

function createGroupModelCache({ root = ROOT, files = fs.promises } = {}) {
  let current = null;
  let loading = null;
  let initialized = false;
  let code = 'NOT_INITIALIZED';
  let checkedAt = null;
  let lastRefreshCode = null;
  const stats = { hits: 0, misses: 0, reads: 0 };

  async function refresh() {
    if (loading) return loading;
    loading = (async () => {
      let pointer;
      try {
        stats.reads++;
        pointer = JSON.parse(await files.readFile(path.join(root, 'CURRENT.json'), 'utf8'));
      } catch (error) {
        if (error.code === 'ENOENT' && !current) {
          initialized = true;
          code = 'MODEL_NOT_FOUND';
          lastRefreshCode = null;
          checkedAt = new Date().toISOString();
          return null;
        }
        throw error;
      }
      if (!HEX64.test(pointer.version) || !HEX64.test(pointer.artifactSha256)) throw new Error('TFIDF_MODEL_POINTER_INVALID');
      const key = `${pointer.version}:${pointer.artifactSha256}`;
      if (current?.key === key) {
        code = 'READY';
        lastRefreshCode = null;
        checkedAt = new Date().toISOString();
        return current.model;
      }
      stats.misses++;
      stats.reads++;
      let buffer;
      try { buffer = await files.readFile(path.join(root, 'versions', pointer.version, 'neighbors.json')); }
      catch (error) {
        if (error.code === 'ENOENT' && !current) {
          initialized = true;
          code = 'MODEL_NOT_FOUND';
          lastRefreshCode = null;
          checkedAt = new Date().toISOString();
          return null;
        }
        throw error;
      }
      if (crypto.createHash('sha256').update(buffer).digest('hex') !== pointer.artifactSha256) throw new Error('TFIDF_MODEL_CHECKSUM_INVALID');
      const model = JSON.parse(buffer.toString('utf8'));
      if (model.schemaVersion !== 1 || model.version !== pointer.version || !SOURCES.has(model.source)
        || !Array.isArray(model.rows) || !Array.isArray(model.neighbors)) throw new Error('TFIDF_MODEL_INVALID');
      current = { key, model };
      initialized = true;
      code = 'READY';
      lastRefreshCode = null;
      checkedAt = new Date().toISOString();
      return model;
    })();
    try { return await loading; }
    catch (error) {
      // A validated previous version remains available after a failed refresh.
      lastRefreshCode = error.code === 'ENOENT' ? 'MODEL_NOT_FOUND' : 'MODEL_INVALID';
      code = current ? 'READY' : lastRefreshCode;
      checkedAt = new Date().toISOString();
      throw error;
    } finally { loading = null; }
  }

  function get() {
    if (!initialized) throw new Error('TFIDF_PROVIDER_NOT_READY');
    if (current) stats.hits++;
    return current?.model || null;
  }

  function status() { return { ready: !!current, code, modelVersion: current?.model.version || null, checkedAt, lastRefreshCode }; }
  return { refresh, get, status, stats: () => ({ ...stats, version: current?.model.version || null }) };
}

module.exports = { createGroupModelCache, ROOT };
