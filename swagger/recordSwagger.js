const publicBaseUrl = process.env.PUBLIC_BASE_URL || '/';

const recordSwaggerSpec = {
  openapi: '3.0.0',
  info: {
    title: 'Content Record API',
    version: '1.0.0',
    description: 'APIs for scene records, overall reviews, and episode records.',
  },
  servers: [
    {
      url: publicBaseUrl,
      description: 'Current server',
    },
  ],
  tags: [
    {
      name: 'Content Records',
    },
  ],
  paths: {
    '/api/emotions': {
      get: {
        tags: ['Content Records'],
        summary: 'Get emotion options',
        description: 'Returns the fixed five emotion chip options used by episode record forms.',
        responses: {
          200: {
            description: 'Emotion option list',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    emotions: {
                      type: 'array',
                      items: { $ref: '#/components/schemas/Emotion' },
                    },
                  },
                },
              },
            },
          },
          500: { description: 'Database error' },
        },
      },
    },
    '/api/contents/{contentId}/records': {
      get: {
        tags: ['Content Records'],
        summary: 'Get all records for content',
        description: 'Returns the latest 5 overall reviews, latest 5 scene records, and latest 5 episode records for one user and content. Use this to initialize the record tab on the content detail page.',
        parameters: [
          { $ref: '#/components/parameters/contentId' },
          {
            name: 'userId',
            in: 'query',
            required: true,
            schema: { type: 'integer', example: 1 },
          },
        ],
        responses: {
          200: {
            description: 'Grouped content records',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    contentId: { type: 'integer', example: 1 },
                    userId: { type: 'integer', example: 1 },
                    overallReviews: {
                      type: 'array',
                      items: { $ref: '#/components/schemas/OverallReviewRecord' },
                    },
                    sceneRecords: {
                      type: 'array',
                      items: { $ref: '#/components/schemas/SceneRecord' },
                    },
                    episodeRecords: {
                      type: 'array',
                      items: { $ref: '#/components/schemas/EpisodeRecord' },
                    },
                  },
                },
              },
            },
          },
          400: { description: 'Invalid request' },
          500: { description: 'Database error' },
        },
      },
    },
    '/api/records/contents': {
      get: {
        tags: ['Content Records'],
        summary: 'Get my recorded contents',
        description: 'Returns paginated contents that have at least one record by the given user. Each content includes record counts and the latest record timestamp.',
        parameters: [
          {
            name: 'userId',
            in: 'query',
            required: true,
            schema: { type: 'integer', example: 1 },
          },
          { $ref: '#/components/parameters/page' },
          { $ref: '#/components/parameters/size' },
        ],
        responses: {
          200: {
            description: 'Recorded content list',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    userId: { type: 'integer', example: 1 },
                    contents: {
                      type: 'array',
                      items: { $ref: '#/components/schemas/RecordedContent' },
                    },
                    page: { type: 'integer', example: 0 },
                    size: { type: 'integer', example: 20 },
                    totalElements: { type: 'integer', example: 1 },
                  },
                },
              },
            },
          },
          400: { description: 'Invalid request' },
          500: { description: 'Database error' },
        },
      },
    },
    '/api/contents/{contentId}/watch-status': {
      put: {
        tags: ['Content Records'],
        summary: 'Set content watch status',
        description: 'Sets one user status for one content. The same user/content pair is updated when it already exists.',
        parameters: [{ $ref: '#/components/parameters/contentId' }],
        requestBody: { $ref: '#/components/requestBodies/WatchStatus' },
        responses: {
          200: {
            description: 'Watch status saved',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    userId: { type: 'integer', example: 1 },
                    contentId: { type: 'integer', example: 1 },
                    status: { $ref: '#/components/schemas/WatchStatusValue' },
                    statusLabel: { type: 'string', example: '보는 중' },
                  },
                },
              },
            },
          },
          400: { description: 'Invalid request or status' },
          500: { description: 'Database error' },
        },
      },
    },
    '/api/contents/{contentId}/scene-records': {
      post: {
        tags: ['Content Records'],
        summary: 'Create scene record',
        parameters: [{ $ref: '#/components/parameters/contentId' }],
        requestBody: { $ref: '#/components/requestBodies/SceneRecord' },
        responses: { 201: { description: 'Created' }, 400: { description: 'Invalid request' }, 500: { description: 'Database error' } },
      },
      get: {
        tags: ['Content Records'],
        summary: 'Get scene records',
        parameters: [
          { $ref: '#/components/parameters/contentId' },
          { $ref: '#/components/parameters/userId' },
          { $ref: '#/components/parameters/page' },
          { $ref: '#/components/parameters/size' },
        ],
        responses: { 200: { description: 'Scene record list' }, 400: { description: 'Invalid request' }, 500: { description: 'Database error' } },
      },
    },
    '/api/scene-records/{sceneRecordId}': {
      patch: {
        tags: ['Content Records'],
        summary: 'Update scene record',
        parameters: [{ $ref: '#/components/parameters/sceneRecordId' }],
        requestBody: { $ref: '#/components/requestBodies/SceneRecordPatch' },
        responses: { 200: { description: 'Updated' }, 404: { description: 'Not found' }, 500: { description: 'Database error' } },
      },
      delete: {
        tags: ['Content Records'],
        summary: 'Delete scene record',
        parameters: [{ $ref: '#/components/parameters/sceneRecordId' }],
        responses: { 200: { description: 'Deleted' }, 404: { description: 'Not found' }, 500: { description: 'Database error' } },
      },
    },
    '/api/contents/{contentId}/overall-reviews': {
      post: {
        tags: ['Content Records'],
        summary: 'Create overall review',
        parameters: [{ $ref: '#/components/parameters/contentId' }],
        requestBody: { $ref: '#/components/requestBodies/OverallReview' },
        responses: {
          201: { description: 'Created' },
          400: { description: 'Invalid request or unknown emotionIds' },
          500: { description: 'Database error' },
        },
      },
      get: {
        tags: ['Content Records'],
        summary: 'Get overall reviews',
        parameters: [
          { $ref: '#/components/parameters/contentId' },
          { $ref: '#/components/parameters/userId' },
          { $ref: '#/components/parameters/page' },
          { $ref: '#/components/parameters/size' },
        ],
        responses: {
          200: { description: 'Overall review list, including emotionIds (empty array when none)', content: { 'application/json': { schema: { $ref: '#/components/schemas/OverallReviewListResponse' } } } },
          400: { description: 'Invalid request' },
          500: { description: 'Database error' },
        },
      },
    },
    '/api/overall-reviews/{overallReviewId}': {
      get: {
        tags: ['Content Records'],
        summary: 'Get overall review',
        parameters: [{ $ref: '#/components/parameters/overallReviewId' }],
        responses: {
          200: { description: 'Overall review with emotionIds', content: { 'application/json': { schema: { $ref: '#/components/schemas/OverallReviewDetailResponse' } } } },
          404: { description: 'Not found' },
          500: { description: 'Database error' },
        },
      },
      patch: {
        tags: ['Content Records'],
        summary: 'Update overall review',
        parameters: [{ $ref: '#/components/parameters/overallReviewId' }],
        requestBody: { $ref: '#/components/requestBodies/OverallReviewPatch' },
        responses: { 200: { description: 'Updated' }, 404: { description: 'Not found' }, 500: { description: 'Database error' } },
      },
      delete: {
        tags: ['Content Records'],
        summary: 'Delete overall review',
        parameters: [{ $ref: '#/components/parameters/overallReviewId' }],
        responses: { 200: { description: 'Deleted' }, 404: { description: 'Not found' }, 500: { description: 'Database error' } },
      },
    },
    '/api/contents/{contentId}/episode-records': {
      post: {
        tags: ['Content Records'],
        summary: 'Create episode record',
        parameters: [{ $ref: '#/components/parameters/contentId' }],
        requestBody: { $ref: '#/components/requestBodies/EpisodeRecord' },
        responses: { 201: { description: 'Created' }, 400: { description: 'Invalid request' }, 500: { description: 'Database error' } },
      },
      get: {
        tags: ['Content Records'],
        summary: 'Get episode records',
        parameters: [
          { $ref: '#/components/parameters/contentId' },
          { $ref: '#/components/parameters/userId' },
          { name: 'episodeNumber', in: 'query', required: false, schema: { type: 'integer', example: 1 } },
          { $ref: '#/components/parameters/page' },
          { $ref: '#/components/parameters/size' },
        ],
        responses: { 200: { description: 'Episode record list' }, 400: { description: 'Invalid request' }, 500: { description: 'Database error' } },
      },
    },
    '/api/episode-records/{episodeRecordId}': {
      patch: {
        tags: ['Content Records'],
        summary: 'Update episode record',
        parameters: [{ $ref: '#/components/parameters/episodeRecordId' }],
        requestBody: { $ref: '#/components/requestBodies/EpisodeRecordPatch' },
        responses: { 200: { description: 'Updated' }, 404: { description: 'Not found' }, 500: { description: 'Database error' } },
      },
      delete: {
        tags: ['Content Records'],
        summary: 'Delete episode record',
        parameters: [{ $ref: '#/components/parameters/episodeRecordId' }],
        responses: { 200: { description: 'Deleted' }, 404: { description: 'Not found' }, 500: { description: 'Database error' } },
      },
    },
  },
  components: {
    schemas: {
      Emotion: {
        type: 'object',
        properties: {
          emotionId: { type: 'integer', example: 1 },
          emotionName: { type: 'string', example: '설레요' },
          chipImageUrl: { type: 'string', nullable: true, example: 'https://example.com/emotions/excited.png' },
        },
      },
      SceneRecord: {
        type: 'object',
        properties: {
          sceneRecordId: { type: 'integer', example: 10 },
          userId: { type: 'integer', example: 1 },
          contentId: { type: 'integer', example: 1 },
          episodeNumber: { type: 'integer', nullable: true, example: 1 },
          sceneTitle: { type: 'string', example: 'Ending scene' },
          sceneTime: { type: 'integer', example: 3600 },
          imageUrl: { type: 'string', nullable: true },
          oneLineReview: { type: 'string', nullable: true },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
        },
      },
      OverallReviewRecord: {
        type: 'object',
        properties: {
          overallReviewId: { type: 'integer', example: 5 },
          userId: { type: 'integer', example: 1 },
          contentId: { type: 'integer', example: 1 },
          reviewText: { type: 'string', example: 'Great movie' },
          emotionIds: { type: 'array', items: { type: 'integer' }, example: [1, 3], description: 'Emotion IDs attached to this overall review. Empty when no emotions are selected.' },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
        },
      },
      OverallReviewListResponse: {
        type: 'object',
        properties: {
          success: { type: 'boolean', example: true },
          overallReviews: { type: 'array', items: { $ref: '#/components/schemas/OverallReviewRecord' } },
          page: { type: 'integer', example: 0 },
          size: { type: 'integer', example: 20 },
          totalElements: { type: 'integer', example: 1 },
        },
      },
      OverallReviewDetailResponse: {
        type: 'object',
        properties: {
          success: { type: 'boolean', example: true },
          record: { $ref: '#/components/schemas/OverallReviewRecord' },
        },
      },
      EpisodeRecord: {
        type: 'object',
        properties: {
          episodeRecordId: { type: 'integer', example: 8 },
          userId: { type: 'integer', example: 1 },
          contentId: { type: 'integer', example: 1 },
          episodeNumber: { type: 'integer', example: 1 },
          reviewText: { type: 'string', example: 'Episode review' },
          emotionIds: {
            type: 'array',
            items: { type: 'integer' },
            example: [1, 6],
          },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
        },
      },
      RecordedContent: {
        type: 'object',
        properties: {
          contentId: { type: 'integer', example: 1 },
          tmdbId: { type: 'integer', example: 496243 },
          title: { type: 'string', example: 'Parasite' },
          contentType: { type: 'string', enum: ['MOVIE', 'DRAMA'] },
          releaseYear: { type: 'integer', nullable: true, example: 2019 },
          overview: { type: 'string', example: 'A poor family schemes to become employed by a wealthy family.' },
          posterUrl: { type: 'string', nullable: true },
          totalRecordCount: { type: 'integer', example: 3 },
          overallReviewCount: { type: 'integer', example: 1 },
          sceneRecordCount: { type: 'integer', example: 1 },
          episodeRecordCount: { type: 'integer', example: 1 },
          latestRecordAt: { type: 'string', format: 'date-time' },
        },
      },
      WatchStatusValue: {
        type: 'string',
        enum: ['WANT_TO_WATCH', 'WATCHING', 'WATCHED', 'DROPPED', 'NOT_INTERESTED'],
        example: 'WATCHING',
        description: '보고싶어요, 보는 중, 다 봄, 하차, 관심없음 also accepted in requests.',
      },
    },
    parameters: {
      contentId: { name: 'contentId', in: 'path', required: true, schema: { type: 'integer', example: 1 } },
      sceneRecordId: { name: 'sceneRecordId', in: 'path', required: true, schema: { type: 'integer', example: 1 } },
      overallReviewId: { name: 'overallReviewId', in: 'path', required: true, schema: { type: 'integer', example: 1 } },
      episodeRecordId: { name: 'episodeRecordId', in: 'path', required: true, schema: { type: 'integer', example: 1 } },
      userId: { name: 'userId', in: 'query', required: false, schema: { type: 'integer', example: 1 } },
      page: { name: 'page', in: 'query', required: false, schema: { type: 'integer', default: 0 } },
      size: { name: 'size', in: 'query', required: false, schema: { type: 'integer', default: 20 } },
    },
    requestBodies: {
      SceneRecord: {
        required: true,
        content: { 'application/json': { schema: { type: 'object', required: ['userId', 'sceneTitle', 'sceneTime'], properties: { userId: { type: 'integer', example: 1 }, episodeNumber: { type: 'integer', nullable: true, example: 1 }, sceneTitle: { type: 'string', example: '엔딩 장면' }, sceneTime: { type: 'integer', example: 3600 }, imageUrl: { type: 'string', nullable: true }, oneLineReview: { type: 'string', nullable: true, example: '가장 기억에 남는 장면' } } } } },
      },
      SceneRecordPatch: {
        required: true,
        content: { 'application/json': { schema: { type: 'object', properties: { episodeNumber: { type: 'integer', nullable: true }, sceneTitle: { type: 'string' }, sceneTime: { type: 'integer' }, imageUrl: { type: 'string', nullable: true }, oneLineReview: { type: 'string', nullable: true } } } } },
      },
      OverallReview: {
        required: true,
        content: { 'application/json': { schema: { type: 'object', required: ['userId', 'reviewText'], properties: { userId: { type: 'integer', example: 1 }, reviewText: { type: 'string', example: '전체적으로 좋았다.' }, emotionIds: { type: 'array', items: { type: 'integer', minimum: 1 }, uniqueItems: true, example: [1, 3], description: 'Optional. Omit or send [] for no emotions.' } } } } },
      },
      OverallReviewPatch: {
        required: true,
        content: { 'application/json': { schema: { type: 'object', required: ['reviewText'], description: 'emotionIds omitted preserves current emotions; [] clears all emotions.', properties: { reviewText: { type: 'string', example: '수정된 총평' }, emotionIds: { type: 'array', items: { type: 'integer', minimum: 1 }, uniqueItems: true, example: [2] } } } } },
      },
      EpisodeRecord: {
        required: true,
        content: { 'application/json': { schema: { type: 'object', required: ['userId', 'episodeNumber', 'reviewText'], properties: { userId: { type: 'integer', example: 1 }, episodeNumber: { type: 'integer', example: 1 }, reviewText: { type: 'string', example: '1화 리뷰' }, emotionIds: { type: 'array', items: { type: 'integer' }, example: [1, 3] } } } } },
      },
      EpisodeRecordPatch: {
        required: true,
        content: { 'application/json': { schema: { type: 'object', properties: { episodeNumber: { type: 'integer' }, reviewText: { type: 'string' }, emotionIds: { type: 'array', items: { type: 'integer' }, example: [2] } } } } },
      },
      WatchStatus: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['userId', 'status'],
              properties: {
                userId: { type: 'integer', example: 1 },
                status: {
                  oneOf: [
                    { $ref: '#/components/schemas/WatchStatusValue' },
                    {
                      type: 'string',
                      enum: ['보고싶어요', '보는 중', '다 봄', '하차', '관심없음'],
                      example: '보는 중',
                    },
                  ],
                },
              },
            },
          },
        },
      },
    },
  },
};

module.exports = require('./authorizationSwagger')(recordSwaggerSpec);
