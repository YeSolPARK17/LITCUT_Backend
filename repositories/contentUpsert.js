// Upsert of TMDB contents into content, shared by the search/detail path (contentController) and the
// home/explore paths (homeRepository). Keys on uk_content_tmdb_type, so content_id is kept.
// vote_count is written when the column exists (scripts/migrations/proposed_add_content_vote_count.sql).
// Before that migration the insert fails with ER_BAD_FIELD_ERROR once and is retried without it;
// the column is then not tried again for a while.
const contentGenreLinker = require('../services/contentGenreLinker');

// Newly saved contents get their genre links in the background (services/contentGenreLinker.js).
const RETRY_VOTE_COUNT_AFTER_MS = 1000 * 60 * 10;
let voteCountMissingUntil = 0;

const BASE_COLUMNS = ['tmdb_id', 'title', 'content_type', 'release_year', 'release_date', 'overview', 'poster_url', 'popularity', 'vote_average'];
const BASE_UPDATES = ['title', 'release_year', 'release_date', 'overview', 'poster_url', 'popularity', 'vote_average'];

const toRow = (content, withVoteCount) => {
  const row = [
    content.contentId,
    content.title,
    content.contentType,
    content.releaseYear || null,
    content.releaseDate || null,
    content.overview || null,
    content.posterUrl || null,
    content.popularity ?? null,
    content.voteAverage ?? null,
  ];
  if (withVoteCount) row.push(Number.isSafeInteger(content.voteCount) && content.voteCount >= 0 ? content.voteCount : null);
  return row;
};

const buildSql = (withVoteCount) => {
  const columns = withVoteCount ? [...BASE_COLUMNS, 'vote_count'] : BASE_COLUMNS;
  const updates = BASE_UPDATES.map((column) => `${column} = VALUES(${column})`);
  // A list without vote counts must not erase a known count.
  if (withVoteCount) updates.push('vote_count = COALESCE(VALUES(vote_count), vote_count)');
  return `
    INSERT INTO content (
      ${columns.join(',\n      ')}
    )
    VALUES ?
    ON DUPLICATE KEY UPDATE
      ${[...updates, 'updated_at = CURRENT_TIMESTAMP'].join(',\n      ')}
  `;
};

const upsertTmdbContents = async (db, contents, { now = Date.now } = {}) => {
  if (!contents.length) return;
  const withVoteCount = now() >= voteCountMissingUntil;
  try {
    await db.query(buildSql(withVoteCount), [contents.map((content) => toRow(content, withVoteCount))]);
  } catch (error) {
    if (!withVoteCount || error?.code !== 'ER_BAD_FIELD_ERROR') throw error;
    voteCountMissingUntil = now() + RETRY_VOTE_COUNT_AFTER_MS;
    await db.query(buildSql(false), [contents.map((content) => toRow(content, false))]);
  }
  // List items carry genreIds (TMDB genre_ids), details carry genres ([{ id, name }]).
  contentGenreLinker.enqueue(contents.map((content) => ({
    tmdbId: content.contentId,
    contentType: content.contentType,
    tmdbGenreIds: content.genreIds ?? content.genres,
  })));
};

// Tests only.
const resetVoteCountProbe = () => { voteCountMissingUntil = 0; };

module.exports = { resetVoteCountProbe, upsertTmdbContents };
