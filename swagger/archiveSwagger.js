// Shared by the full and record-only specifications through authorizationSwagger.
module.exports = (spec) => {
  const archive = spec.paths['/api/records/contents']?.get;
  if (archive) {
    archive.description = 'JWT 인증 사용자 본인의 기록만 조회하며 삭제된 기록·콘텐츠는 제외합니다. COMPLETED는 유효한 총평이 하나 이상 있거나 완료 시각(completedAt, PUT /api/contents/{contentId}/archive-status 또는 첫 총평)이 있는 상태, IN_PROGRESS는 그 밖에 명장면·회차 기록만 있는 상태입니다. 유효한 기록이 없으면 목록에 포함하지 않습니다. watchStatus와는 별개입니다. firstRecordAt 오름차순, contentId 오름차순으로 오래된 항목부터 반환하며, 내용·감정 수정으로 순서가 바뀌지 않습니다. 가장 오래된 기록을 삭제하면 남은 유효한 기록으로 firstRecordAt을 다시 계산합니다. sort 파라미터는 지원하지 않습니다. 필터는 페이지 나누기 전에 함께 적용하며 totalElements는 필터를 적용한 콘텐츠 수입니다.';
    const filters = [
      { name: 'archiveStatus', in: 'query', required: false, description: '시청 상태와 별개인 기록 완료 상태. 생략하면 두 상태를 모두 조회합니다.', schema: { type: 'string', enum: ['IN_PROGRESS', 'COMPLETED'] } },
      { name: 'contentType', in: 'query', required: false, schema: { type: 'string', enum: ['MOVIE', 'DRAMA'] } },
      { name: 'watchStatus', in: 'query', required: false, description: '기존 시청 상태로 조회하는 선택 필터. archiveStatus를 결정하지 않습니다.', schema: { type: 'string', enum: ['WANT_TO_WATCH', 'WATCHING', 'WATCHED', 'DROPPED', 'NOT_INTERESTED'] } },
    ];
    archive.parameters = [...(archive.parameters || []).filter(p => !filters.some(f => f.name === p.name)), ...filters];
    const properties = spec.components.schemas.RecordedContent.properties;
    properties.archiveStatus = { type: 'string', enum: ['IN_PROGRESS', 'COMPLETED'], description: '유효한 총평 또는 completedAt으로 계산하며 watchStatus로 결정하지 않습니다.' };
    properties.completedAt = { type: 'string', format: 'date-time', nullable: true, description: '총평 없이 완료한 시각 또는 첫 총평 시각. 없으면 null (2026-10-26 추가)' };
    properties.watchStatus = { type: 'string', nullable: true, enum: ['WANT_TO_WATCH', 'WATCHING', 'WATCHED', 'DROPPED', 'NOT_INTERESTED'], description: '기존 시청 상태. 유효한 상태 행이 없으면 null입니다.' };
    properties.firstRecordAt = { type: 'string', format: 'date-time', description: '남은 본인의 유효한 기록에서 MIN(created_at)로 계산한 최초 기록 시각. 아카이빙 오름차순 정렬 기준이며 기록 삭제에 따라 달라질 수 있습니다.' };
    // Same genre fields and order as GET /api/contents (repositories/genreListSql.js).
    properties.genre = { type: 'string', nullable: true, example: '판타지', description: '대표 장르 1개(genres의 첫 항목). 내부 장르가 없으면 null' };
    properties.genres = { type: 'string', nullable: true, example: '판타지, 코미디', description: '내부 장르 목록(쉼표 구분). 애니메이션이 있으면 맨 앞, 그다음 TMDB 장르 순서, 휴먼·드라마는 맨 뒤' };
    properties.latestRecordAt = { type: 'string', format: 'date-time', description: '본인의 유효한 기록에서 MAX(COALESCE(updated_at, created_at))로 계산한 최근 기록 시각. 화면 표시용이며 아카이빙 정렬 기준이 아닙니다.' };
  }
  const detail = spec.paths['/api/contents/{contentType}/{contentId}/detail']?.get;
  if (detail) detail.description = 'TMDB의 공개 콘텐츠 정보인 content.title/contentType/posterUrl/releaseDate/releaseYear/genres/overview와 출연진·영상·OTT 정보를 반환합니다. TMDB 포스터는 null일 수 있습니다. myRecord와 userState는 null이며 개인 정보는 JWT 인증이 필요한 /me에서 조회합니다. /contents/{contentId}/records에서는 종류별로 최대 5개의 기록을 조회합니다. 이 API는 기존 DB 콘텐츠를 자동으로 갱신하지 않습니다.';
  const me = spec.paths['/api/contents/{contentType}/{contentId}/me']?.get;
  if (me) {
    me.description = 'JWT 인증 사용자 본인의 기록·상태만 반환합니다. 포스터·제목·유형·장르·개봉 정보는 공개 /detail 응답과 함께 사용합니다. myRecord에는 최신 overallReview, bestScene, latestEpisodeReview가 포함되며 각 값은 null일 수 있습니다. 삭제된 기록과 다른 사용자의 기록은 제외합니다. 미리보기는 /contents/{contentId}/records, 전체 페이지는 종류별 기록 목록 API로 조회합니다. 시청 상태 userState는 archiveStatus와 별개입니다.';
    me.responses['200'] = { description: '내 최신 감상 기록 요약 및 시청 상태. 공개 콘텐츠 정보는 포함하지 않습니다.', content: { 'application/json': { schema: {
      type: 'object', properties: {
        success: { type: 'boolean' }, contentId: { type: 'integer' },
        myRecord: { type: 'object', nullable: true, properties: {
          overallReview: { type: 'object', nullable: true, properties: {
            overallReviewId: { type: 'integer' }, reviewText: { type: 'string' }, updatedAt: { type: 'string', format: 'date-time' },
            emotionIds: { type: 'array', items: { type: 'integer', minimum: 1 }, description: '총평에 저장된 감정 ID 목록. 없으면 []이며 회차 기록의 감정과 별개입니다.' },
          } },
          bestScene: { type: 'object', nullable: true, description: '삭제되지 않은 최신 명장면 요약: sceneRecordId, episodeNumber, sceneTitle, sceneTime, sceneEndTime(없으면 null), imageUrl, oneLineReview, updatedAt.' },
          latestEpisodeReview: { type: 'object', nullable: true, description: '삭제되지 않은 최신 회차 감상문 요약: episodeRecordId, episodeNumber, reviewText, updatedAt. 회차 감정은 회차 기록 목록에서 조회합니다.' },
        } },
        userState: { type: 'object', nullable: true, properties: { watchStatus: { type: 'string' }, isFavorite: { type: 'boolean' } } },
      },
    } } } };
  }
  return spec;
};
