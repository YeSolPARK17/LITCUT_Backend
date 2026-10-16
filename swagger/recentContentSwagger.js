'use strict';

const id = { type: 'string', pattern: '^[1-9][0-9]{0,19}$', maxLength: 20, description: '내부 DB ID의 10진 문자열. TMDB ID와 구분합니다.' };
const timestamp = { type: 'string', format: 'date-time', description: '서버에서 기록한 UTC 시각' };
const json = schema => ({ content: { 'application/json': { schema } } });
const errors = {
  400: { description: '잘못된 요청(INVALID_REQUEST) 또는 limit 범위 오류(INVALID_LIMIT)' },
  401: { description: 'JWT 인증 필요 또는 비활성 사용자(AUTHENTICATION_REQUIRED, INVALID_ACCESS_TOKEN)' },
  403: { description: '요청 userId가 토큰 사용자와 다름(USER_ID_MISMATCH)' },
  500: { description: 'DB 처리 실패(DATABASE_ERROR). 내부 상세는 반환하지 않습니다.' },
  503: { description: '승인 전 기본 비활성(RECENT_CONTENT_DISABLED). RECENT_CONTENT_ENABLED=true 설정은 마이그레이션·보존 정책 승인 후에만 적용합니다.' },
};
const operation = { tags: ['최근 본 콘텐츠'], security: [{ bearerAuth: [] }], 'x-access-policy': 'AUTH_REQUIRED' };
const headers = { 'Cache-Control': { schema: { type: 'string', enum: ['no-store'] }, description: '사용자별 응답 캐시 방지' } };
module.exports = {
  paths: {
    '/api/recent-contents': { get: {
      ...operation, operationId: 'listRecentContents', summary: '최근 열람한 콘텐츠 조회',
      description: 'JWT 사용자 본인의 최근 30일 열람 이력입니다. 삭제된 콘텐츠와 탈퇴·비활성 사용자를 제외합니다. lastViewedAt 내림차순, 내부 contentId 내림차순입니다. 사용자당 최대 100개를 저장하며 조회 기본 20개·최대 50개입니다. 감상 기록 recentRecord와 별개이며 이 조회는 이력을 저장하지 않습니다.',
      parameters: [{ name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 50, default: 20 }, description: '조회 개수. 다른 조회 파라미터는 허용하지 않습니다.' }],
      responses: { ...errors, 200: { description: '최근 열람 목록 반환 성공. 이력이 없으면 contents는 []입니다.', headers,
        ...json({ type: 'object', required: ['success', 'contents'], properties: { success: { type: 'boolean' }, contents: { type: 'array', items: { type: 'object', required: ['contentId','tmdbId','contentType','title','posterUrl','lastViewedAt'], properties: {
          contentId: id, tmdbId: { type: 'string', description: 'TMDB 원본 ID의 10진 문자열' }, contentType: { type: 'string', enum: ['MOVIE','DRAMA'] }, title: { type: 'string' }, posterUrl: { type: 'string', nullable: true }, lastViewedAt: timestamp,
        } } } } }) } },
    } },
    '/api/contents/{contentId}/view-history': { put: {
      ...operation, operationId: 'recordContentView', summary: '작품 상세 열람 이력 저장',
      description: '상세 화면의 콘텐츠 표시 성공 후 내부 contentId로 호출합니다. 사용자와 열람 시각은 서버에서 정하며 TMDB ID를 대체 해석하거나 콘텐츠를 생성하지 않습니다. 같은 작품 재열람은 한 행의 시각을 갱신하고 최신순으로 이동합니다. 본문은 생략하거나 {}이며 필드·조회 파라미터는 허용하지 않습니다.',
      parameters: [{ name: 'contentId', in: 'path', required: true, schema: id }],
      requestBody: { required: false, content: { 'application/json': { schema: { type: 'object', additionalProperties: false, maxProperties: 0 } } } },
      responses: { ...errors, 404: { description: '내부 콘텐츠가 없거나 삭제됨(NOT_FOUND)' }, 200: { description: '열람 시각 저장 성공', headers,
        ...json({ type: 'object', required: ['success','contentId','lastViewedAt'], properties: { success: { type: 'boolean' }, contentId: id, lastViewedAt: timestamp } }) } },
    } },
  },
};
