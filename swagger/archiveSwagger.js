// Shared by the full and record-only specifications through authorizationSwagger.
module.exports = (spec) => {
  const archive = spec.paths['/api/records/contents']?.get;
  if (archive) {
    archive.description = 'Authenticated user records only; deleted records/content are excluded. COMPLETED means at least one active overall review; IN_PROGRESS means scene/episode records without an active overall review. No active records means no list entry. Independent of watchStatus. Ordered by firstRecordAt ASC, contentId ASC (oldest first); text/emotion edits do not reorder entries. Deleting the earliest record recalculates firstRecordAt from remaining active records. No sort parameter. Filters combine before pagination and totalElements counts filtered contents.';
    const filters = [
      { name: 'archiveStatus', in: 'query', required: false, description: 'Record completion, independent of viewing status. Omit for both states.', schema: { type: 'string', enum: ['IN_PROGRESS', 'COMPLETED'] } },
      { name: 'contentType', in: 'query', required: false, schema: { type: 'string', enum: ['MOVIE', 'DRAMA'] } },
      { name: 'watchStatus', in: 'query', required: false, description: 'Optional legacy viewing filter only; does not determine archiveStatus.', schema: { type: 'string', enum: ['WANT_TO_WATCH', 'WATCHING', 'WATCHED', 'DROPPED', 'NOT_INTERESTED'] } },
    ];
    archive.parameters = [...(archive.parameters || []).filter(p => !filters.some(f => f.name === p.name)), ...filters];
    const properties = spec.components.schemas.RecordedContent.properties;
    properties.archiveStatus = { type: 'string', enum: ['IN_PROGRESS', 'COMPLETED'], description: 'Derived from active records, never from watchStatus.' };
    properties.watchStatus = { type: 'string', nullable: true, enum: ['WANT_TO_WATCH', 'WATCHING', 'WATCHED', 'DROPPED', 'NOT_INTERESTED'], description: 'Unchanged viewing status. Null if there is no active status row.' };
    properties.firstRecordAt = { type: 'string', format: 'date-time', description: 'MIN(created_at) of remaining active own records; ascending archive order. Not an immutable first-ever timestamp.' };
    properties.latestRecordAt = { type: 'string', format: 'date-time', description: 'MAX(COALESCE(updated_at, created_at)) of active own records; retained for display, not archive ordering.' };
  }
  const detail = spec.paths['/api/contents/{contentType}/{contentId}/detail']?.get;
  if (detail) detail.description = 'Public TMDB content metadata: content.title/contentType/posterUrl/releaseDate/releaseYear/genres/overview and related casts/videos/providers. A TMDB poster may be null. myRecord and userState remain null; fetch authenticated /me for personal data and /contents/{contentId}/records for up to 5 records per kind. Existing DB content is not automatically refreshed by this endpoint.';
  const me = spec.paths['/api/contents/{contentType}/{contentId}/me']?.get;
  if (me) {
    me.description = 'Authenticated personal records/state only. Combine with public /detail for poster, title, type, genres and release information. myRecord contains latest overallReview, bestScene and latestEpisodeReview, each nullable. These summaries exclude deleted/foreign records. Use /contents/{contentId}/records for previews or per-kind list endpoints for all pages. Viewing userState is independent of archiveStatus.';
    me.responses['200'] = { description: 'Own latest record summaries and viewing state; no public content metadata.', content: { 'application/json': { schema: {
      type: 'object', properties: {
        success: { type: 'boolean' }, contentId: { type: 'integer' },
        myRecord: { type: 'object', nullable: true, properties: {
          overallReview: { type: 'object', nullable: true, properties: {
            overallReviewId: { type: 'integer' }, reviewText: { type: 'string' }, updatedAt: { type: 'string', format: 'date-time' },
            emotionIds: { type: 'array', items: { type: 'integer', minimum: 1 }, description: 'Stored overall-review emotions; [] if none. Separate from episode emotions.' },
          } },
          bestScene: { type: 'object', nullable: true, description: 'Latest active scene summary: sceneRecordId, episodeNumber, sceneTitle, sceneTime, imageUrl, oneLineReview, updatedAt.' },
          latestEpisodeReview: { type: 'object', nullable: true, description: 'Latest active text episode summary: episodeRecordId, episodeNumber, reviewText, updatedAt. Use episode record list for episode emotions.' },
        } },
        userState: { type: 'object', nullable: true, properties: { watchStatus: { type: 'string' }, isFavorite: { type: 'boolean' } } },
      },
    } } } };
  }
  return spec;
};
