// Response examples shown in /api-docs. IDs are decimal strings (BIGINT-safe).
const completedPreferencesExample = {
  preferredContentType: 'BOTH',
  interestedContentIds: ['1201', '2388'],
  genreIds: ['3', '8'],
  moodCodes: ['IMMERSIVE', 'WARM'],
  ottIds: ['2', '5'],
};
const optionsExample = {
  success: true,
  options: {
    preferredContentTypes: [
      { code: 'MOVIE', displayName: '영화' },
      { code: 'DRAMA', displayName: '드라마' },
      { code: 'BOTH', displayName: '둘 다 즐겨봐요' },
    ],
    genres: [{ id: '3', name: 'Action', displayName: '액션' }],
    moodCodes: [{ code: 'IMMERSIVE', displayName: '몰입감 있는' }],
    ottProviders: [{ id: '2', name: 'Netflix', displayName: '넷플릭스' }],
    interestedContents: {
      contents: [{ contentId: '1201', title: '작품 제목', contentType: 'MOVIE', releaseYear: 2024, posterUrl: null }],
      page: 0, size: 20, totalElements: 1, totalPages: 1, hasNext: false,
    },
  },
};
const codeLabel = { type: 'object', properties: { code: { type: 'string' }, displayName: { type: 'string' } } };
const idLabel = { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, displayName: { type: 'string' } } };

const paths = {
  '/api/onboarding': {
    get: {
      tags: ['온보딩'],
      summary: '내 온보딩 상태 및 취향 조회',
      security: [{ bearerAuth: [] }],
      responses: {
        200: { description: '온보딩 상태 반환 성공(REQUIRED, COMPLETED, LEGACY_SKIPPED)', content: { 'application/json': { schema: { $ref: '#/components/schemas/OnboardingStateResponse' }, examples: {
          REQUIRED: { value: { success: true, status: 'REQUIRED', preferences: null } },
          COMPLETED: { value: { success: true, status: 'COMPLETED', completedAt: '2026-10-16T01:00:00.000Z', preferences: completedPreferencesExample } },
          LEGACY_SKIPPED: { value: { success: true, status: 'LEGACY_SKIPPED', preferences: null } },
        } } } },
        401: { description: 'Bearer 토큰 인증 필요' },
      },
    },
    put: {
      tags: ['온보딩'],
      summary: '온보딩 취향 저장 및 수정',
      security: [{ bearerAuth: [] }],
      requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/OnboardingPreferences' } } } },
      responses: {
        200: { description: '취향 저장 성공. 동일한 요청을 반복해도 안전합니다.', content: { 'application/json': { schema: { $ref: '#/components/schemas/OnboardingCompletedResponse' }, example: { success: true, status: 'COMPLETED', completedAt: '2026-10-16T01:00:00.000Z', preferences: completedPreferencesExample } } } },
        400: { description: '선택 값 오류·중복·필수 선택 누락 또는 알 수 없는 참조 ID' },
        401: { description: 'Bearer 토큰 인증 필요' },
      },
    },
  },
  '/api/onboarding/options': {
    get: {
      tags: ['온보딩'],
      summary: '콘텐츠 유형·장르·분위기·OTT·관심 작품 선택지 조회',
      security: [{ bearerAuth: [] }],
      parameters: [
        { name: 'contentQuery', in: 'query', schema: { type: 'string', maxLength: 100 } },
        { name: 'contentType', in: 'query', schema: { type: 'string', enum: ['MOVIE', 'DRAMA'] } },
        { name: 'page', in: 'query', schema: { type: 'integer', minimum: 0, default: 0 } },
        { name: 'size', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 50, default: 20 } },
      ],
      responses: {
        200: { description: 'DB 기반 장르·OTT·작품 선택지 및 정해진 분위기 코드 반환 성공', content: { 'application/json': { schema: { $ref: '#/components/schemas/OnboardingOptionsResponse' }, example: optionsExample } } },
        400: { description: '잘못된 필터' },
        401: { description: 'Bearer 토큰 인증 필요' },
      },
    },
  },
};

const schemas = {
  OnboardingOptionsResponse: {
    type: 'object',
    properties: {
      success: { type: 'boolean' },
      options: {
        type: 'object',
        properties: {
          preferredContentTypes: { type: 'array', items: codeLabel },
          genres: { type: 'array', items: idLabel },
          moodCodes: { type: 'array', items: codeLabel },
          ottProviders: { type: 'array', items: idLabel },
          interestedContents: {
            type: 'object',
            description: 'contentQuery/contentType으로 조회한 선택 가능한 작품의 한 페이지. 삭제된 작품은 제외합니다.',
            properties: {
              contents: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    contentId: { type: 'string', pattern: '^[1-9][0-9]*$', description: 'BIGINT 정밀도를 유지하는 내부 콘텐츠 ID의 10진 문자열. interestedContentIds에 이 값을 전달합니다.' },
                    title: { type: 'string' },
                    contentType: { type: 'string', enum: ['MOVIE', 'DRAMA'] },
                    releaseYear: { type: 'integer', nullable: true },
                    posterUrl: { type: 'string', nullable: true },
                  },
                },
              },
              page: { type: 'integer', minimum: 0 },
              size: { type: 'integer', minimum: 1, maximum: 50 },
              totalElements: { type: 'integer', minimum: 0 },
              totalPages: { type: 'integer', minimum: 0 },
              hasNext: { type: 'boolean' },
            },
          },
        },
      },
    },
  },
  OnboardingPreferences: {
    type: 'object',
    additionalProperties: false,
    required: ['preferredContentType', 'interestedContentIds', 'genreIds', 'moodCodes', 'ottIds'],
    properties: {
      preferredContentType: { type: 'string', enum: ['MOVIE', 'DRAMA', 'BOTH'] },
      interestedContentIds: { type: 'array', minItems: 1, maxItems: 50, uniqueItems: true, items: { type: 'string', pattern: '^[1-9][0-9]*$' } },
      genreIds: { type: 'array', minItems: 1, maxItems: 20, uniqueItems: true, items: { type: 'string', pattern: '^[1-9][0-9]*$' } },
      moodCodes: { type: 'array', minItems: 1, maxItems: 12, uniqueItems: true, items: { type: 'string', enum: ['IMMERSIVE', 'MOVING', 'CHEERFUL', 'SUSPENSEFUL', 'CALM', 'EXCITING', 'THOUGHT_PROVOKING', 'WARM', 'SATISFYING', 'LINGERING', 'SPOOKY', 'UNPREDICTABLE'] } },
      ottIds: { type: 'array', minItems: 1, maxItems: 20, uniqueItems: true, items: { type: 'string', pattern: '^[1-9][0-9]*$' } },
    },
  },
  OnboardingStateResponse: {
    type: 'object',
    properties: {
      success: { type: 'boolean', example: true },
      status: { type: 'string', enum: ['REQUIRED', 'COMPLETED', 'LEGACY_SKIPPED'] },
      completedAt: { type: 'string', format: 'date-time', nullable: true },
      preferences: { allOf: [{ $ref: '#/components/schemas/OnboardingPreferences' }], nullable: true },
    },
  },
  OnboardingCompletedResponse: {
    type: 'object',
    properties: {
      success: { type: 'boolean', example: true },
      status: { type: 'string', enum: ['COMPLETED'] },
      completedAt: { type: 'string', format: 'date-time', nullable: true },
      preferences: { $ref: '#/components/schemas/OnboardingPreferences' },
    },
  },
};

module.exports = { paths, schemas };
