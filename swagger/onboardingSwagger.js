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
      tags: ['Onboarding'],
      summary: 'Get the authenticated user onboarding state and preferences',
      security: [{ bearerAuth: [] }],
      responses: {
        200: { description: 'REQUIRED, COMPLETED, or LEGACY_SKIPPED state', content: { 'application/json': { schema: { $ref: '#/components/schemas/OnboardingStateResponse' }, examples: {
          REQUIRED: { value: { success: true, status: 'REQUIRED', preferences: null } },
          COMPLETED: { value: { success: true, status: 'COMPLETED', completedAt: '2026-10-16T01:00:00.000Z', preferences: completedPreferencesExample } },
          LEGACY_SKIPPED: { value: { success: true, status: 'LEGACY_SKIPPED', preferences: null } },
        } } } },
        401: { description: 'Bearer authentication required' },
      },
    },
    put: {
      tags: ['Onboarding'],
      summary: 'Replace the authenticated user onboarding preferences',
      security: [{ bearerAuth: [] }],
      requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/OnboardingPreferences' } } } },
      responses: {
        200: { description: 'Preferences saved; repeated identical requests are safe', content: { 'application/json': { schema: { $ref: '#/components/schemas/OnboardingCompletedResponse' }, example: { success: true, status: 'COMPLETED', completedAt: '2026-10-16T01:00:00.000Z', preferences: completedPreferencesExample } } } },
        400: { description: 'Invalid selection, duplicate, missing required selection, or unknown reference ID' },
        401: { description: 'Bearer authentication required' },
      },
    },
  },
  '/api/onboarding/options': {
    get: {
      tags: ['Onboarding'],
      summary: 'List content types, genres, moods, OTT providers, and interested content options',
      security: [{ bearerAuth: [] }],
      parameters: [
        { name: 'contentQuery', in: 'query', schema: { type: 'string', maxLength: 100 } },
        { name: 'contentType', in: 'query', schema: { type: 'string', enum: ['MOVIE', 'DRAMA'] } },
        { name: 'page', in: 'query', schema: { type: 'integer', minimum: 0, default: 0 } },
        { name: 'size', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 50, default: 20 } },
      ],
      responses: {
        200: { description: 'DB-backed genre, OTT, and content options with fixed mood codes', content: { 'application/json': { schema: { $ref: '#/components/schemas/OnboardingOptionsResponse' }, example: optionsExample } } },
        400: { description: 'Invalid filters' },
        401: { description: 'Bearer authentication required' },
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
            description: 'One page of selectable contents (soft-deleted contents excluded), filtered by contentQuery/contentType.',
            properties: {
              contents: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    contentId: { type: 'string', pattern: '^[1-9][0-9]*$', description: 'Internal content ID as a decimal string (BIGINT-safe); send it in interestedContentIds.' },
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
