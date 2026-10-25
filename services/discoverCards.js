// TMDB discover -> upsert into content -> card rows with internal IDs, the ID list cached per filter.
// Shared by the home genre row and the explore tab.
const memoryCache = require('./memoryCache');
const tmdbClient = require('./tmdbClient');
const homeRepository = require('../repositories/homeRepository');
const contentFacts = require('./contentFacts');

const POOL_SIZE = 20;
const CACHE_TTL_MS = 1000 * 60 * 60 * 6;

const createDiscoverCards = ({
  repository = homeRepository,
  discover = (args) => tmdbClient.discoverFromTmdb(args),
  cache = memoryCache,
  facts = contentFacts,
} = {}) => async (contentType, params) => {
  const key = `discover-cards:v1:${contentType}:${JSON.stringify(params)}`;
  let ids = cache.get(key);
  if (!ids) {
    const contents = (await discover({ contentType, params })).slice(0, POOL_SIZE);
    await repository.upsertTmdbContents(contents);
    const found = await repository.findContentIdsByTmdbIds({ contentType, tmdbIds: contents.map((content) => content.contentId) });
    const idByTmdbId = new Map(found.map((row) => [String(row.tmdb_id), String(row.content_id)]));
    ids = contents.map((content) => {
      const id = idByTmdbId.get(String(content.contentId));
      if (id) facts.remember(id, content);
      return id;
    }).filter(Boolean);
    cache.set(key, ids, CACHE_TTL_MS);
  }
  return repository.getCardsByIds(ids);
};

module.exports = { createDiscoverCards };
