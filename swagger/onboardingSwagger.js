const paths = {
  '/api/onboarding': {
    get: {
      tags: ['Onboarding'],
      summary: 'Get the authenticated user onboarding state and preferences',
      security: [{ bearerAuth: [] }],
      responses: {
        200: { description: 'REQUIRED, COMPLETED, or LEGACY_SKIPPED state', content: { 'application/json': { schema: { $ref: '#/components/schemas/OnboardingStateResponse' } } } },
        401: { description: 'Bearer authentication required' },
      },
    },
    put: {
      tags: ['Onboarding'],
      summary: 'Replace the authenticated user onboarding preferences',
      security: [{ bearerAuth: [] }],
      requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/OnboardingPreferences' } } } },
      responses: {
        200: { description: 'Preferences saved; repeated identical requests are safe', content: { 'application/json': { schema: { $ref: '#/components/schemas/OnboardingCompletedResponse' } } } },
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
        200: { description: 'DB-backed genre, OTT, and content options with fixed mood codes' },
        400: { description: 'Invalid filters' },
        401: { description: 'Bearer authentication required' },
      },
    },
  },
};

const schemas = {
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
