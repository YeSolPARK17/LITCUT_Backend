const publicBaseUrl = process.env.PUBLIC_BASE_URL || '/';

const recordSwaggerSpec = {
  openapi: '3.0.0',
  info: {
    title: 'Content Record API',
    version: '1.0.0',
    description: '명장면·총평·회차 감상 기록 API 명세',
  },
  servers: [
    {
      url: publicBaseUrl,
      description: '현재 서버',
    },
  ],
  tags: [
    {
      name: '감상 기록',
    },
  ],
  paths: {
    '/api/emotions': {
      get: {
        tags: ['감상 기록'],
        summary: '감정 선택지 조회',
        description: '회차 감상 기록에서 사용하는 감정 칩 5종을 화면 순서(displayOrder)대로 반환합니다. 설레요(1), 놀랐어요(2), 화나요(4), 애매해요(3), 슬퍼요(5).',
        responses: {
          200: {
            description: '감정 선택지 목록 반환 성공',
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
          500: { description: 'DB 오류' },
        },
      },
    },
    '/api/contents/{contentId}/records': {
      get: {
        tags: ['감상 기록'],
        summary: '작품별 내 감상 기록 모아보기',
        description: '한 사용자와 작품에 대한 최신 총평·명장면·회차 기록을 종류별로 최대 5개씩 반환합니다. 작품 상세 화면의 기록 탭을 처음 표시할 때 사용합니다.',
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
            description: '종류별 감상 기록 반환 성공',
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
          400: { description: '잘못된 요청' },
          500: { description: 'DB 오류' },
        },
      },
    },
    '/api/records/contents': {
      get: {
        tags: ['감상 기록'],
        summary: '내 기록이 있는 작품 목록 조회',
        description: '사용자 본인의 기록이 하나 이상 있는 작품을 페이지별로 반환합니다. 각 작품에는 기록 수와 최근 기록 시각이 포함됩니다.',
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
            description: '기록한 작품 목록 반환 성공',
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
          400: { description: '잘못된 요청' },
          500: { description: 'DB 오류' },
        },
      },
    },
    '/api/contents/{contentId}/watch-status': {
      put: {
        tags: ['감상 기록'],
        summary: '작품 시청 상태 저장',
        description: '사용자별 작품 시청 상태를 저장합니다. 같은 사용자·작품의 상태가 이미 있으면 수정합니다.',
        parameters: [{ $ref: '#/components/parameters/contentId' }],
        requestBody: { $ref: '#/components/requestBodies/WatchStatus' },
        responses: {
          200: {
            description: '시청 상태 저장 성공',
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
          400: { description: '요청 또는 시청 상태 값 오류' },
          500: { description: 'DB 오류' },
        },
      },
    },
    '/api/contents/{contentId}/scene-records': {
      post: {
        tags: ['감상 기록'],
        summary: '명장면 기록 작성',
        parameters: [{ $ref: '#/components/parameters/contentId' }],
        requestBody: { $ref: '#/components/requestBodies/SceneRecord' },
        responses: { 201: { description: '생성 성공' }, 400: { description: '잘못된 요청' }, 500: { description: 'DB 오류' } },
      },
      get: {
        tags: ['감상 기록'],
        summary: '명장면 기록 목록 조회',
        parameters: [
          { $ref: '#/components/parameters/contentId' },
          { $ref: '#/components/parameters/userId' },
          { $ref: '#/components/parameters/page' },
          { $ref: '#/components/parameters/size' },
        ],
        responses: { 200: { description: '명장면 기록 목록 반환 성공' }, 400: { description: '잘못된 요청' }, 500: { description: 'DB 오류' } },
      },
    },
    '/api/scene-records/{sceneRecordId}': {
      patch: {
        tags: ['감상 기록'],
        summary: '명장면 기록 수정',
        parameters: [{ $ref: '#/components/parameters/sceneRecordId' }],
        requestBody: { $ref: '#/components/requestBodies/SceneRecordPatch' },
        responses: { 200: { description: '수정 성공' }, 404: { description: '대상 없음' }, 500: { description: 'DB 오류' } },
      },
      delete: {
        tags: ['감상 기록'],
        summary: '명장면 기록 삭제',
        parameters: [{ $ref: '#/components/parameters/sceneRecordId' }],
        responses: { 200: { description: '삭제 성공' }, 404: { description: '대상 없음' }, 500: { description: 'DB 오류' } },
      },
    },
    '/api/contents/{contentId}/overall-reviews': {
      post: {
        tags: ['감상 기록'],
        summary: '총평 작성',
        parameters: [{ $ref: '#/components/parameters/contentId' }],
        requestBody: { $ref: '#/components/requestBodies/OverallReview' },
        responses: {
          201: { description: '생성 성공' },
          400: { description: '잘못된 요청 또는 알 수 없는 emotionIds' },
          500: { description: 'DB 오류' },
        },
      },
      get: {
        tags: ['감상 기록'],
        summary: '총평 목록 조회',
        parameters: [
          { $ref: '#/components/parameters/contentId' },
          { $ref: '#/components/parameters/userId' },
          { $ref: '#/components/parameters/page' },
          { $ref: '#/components/parameters/size' },
        ],
        responses: {
          200: { description: '총평 목록 반환 성공. emotionIds를 포함하며 선택한 감정이 없으면 빈 배열입니다.', content: { 'application/json': { schema: { $ref: '#/components/schemas/OverallReviewListResponse' } } } },
          400: { description: '잘못된 요청' },
          500: { description: 'DB 오류' },
        },
      },
    },
    '/api/overall-reviews/{overallReviewId}': {
      get: {
        tags: ['감상 기록'],
        summary: '총평 조회',
        parameters: [{ $ref: '#/components/parameters/overallReviewId' }],
        responses: {
          200: { description: 'emotionIds를 포함한 총평 반환 성공', content: { 'application/json': { schema: { $ref: '#/components/schemas/OverallReviewDetailResponse' } } } },
          404: { description: '대상 없음' },
          500: { description: 'DB 오류' },
        },
      },
      patch: {
        tags: ['감상 기록'],
        summary: '총평 수정',
        parameters: [{ $ref: '#/components/parameters/overallReviewId' }],
        requestBody: { $ref: '#/components/requestBodies/OverallReviewPatch' },
        responses: { 200: { description: '수정 성공' }, 404: { description: '대상 없음' }, 500: { description: 'DB 오류' } },
      },
      delete: {
        tags: ['감상 기록'],
        summary: '총평 삭제',
        parameters: [{ $ref: '#/components/parameters/overallReviewId' }],
        responses: { 200: { description: '삭제 성공' }, 404: { description: '대상 없음' }, 500: { description: 'DB 오류' } },
      },
    },
    '/api/contents/{contentId}/episode-records': {
      post: {
        tags: ['감상 기록'],
        summary: '회차 감상 기록 작성',
        parameters: [{ $ref: '#/components/parameters/contentId' }],
        requestBody: { $ref: '#/components/requestBodies/EpisodeRecord' },
        responses: { 201: { description: '생성 성공' }, 400: { description: '잘못된 요청' }, 500: { description: 'DB 오류' } },
      },
      get: {
        tags: ['감상 기록'],
        summary: '회차 감상 기록 목록 조회',
        parameters: [
          { $ref: '#/components/parameters/contentId' },
          { $ref: '#/components/parameters/userId' },
          { name: 'episodeNumber', in: 'query', required: false, schema: { type: 'integer', example: 1 } },
          { $ref: '#/components/parameters/page' },
          { $ref: '#/components/parameters/size' },
        ],
        responses: { 200: { description: '회차 감상 기록 목록 반환 성공' }, 400: { description: '잘못된 요청' }, 500: { description: 'DB 오류' } },
      },
    },
    '/api/episode-records/{episodeRecordId}': {
      patch: {
        tags: ['감상 기록'],
        summary: '회차 감상 기록 수정',
        parameters: [{ $ref: '#/components/parameters/episodeRecordId' }],
        requestBody: { $ref: '#/components/requestBodies/EpisodeRecordPatch' },
        responses: { 200: { description: '수정 성공' }, 404: { description: '대상 없음' }, 500: { description: 'DB 오류' } },
      },
      delete: {
        tags: ['감상 기록'],
        summary: '회차 감상 기록 삭제',
        parameters: [{ $ref: '#/components/parameters/episodeRecordId' }],
        responses: { 200: { description: '삭제 성공' }, 404: { description: '대상 없음' }, 500: { description: 'DB 오류' } },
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
          displayOrder: { type: 'integer', example: 1, description: '화면에 놓는 순서(1부터). 목록은 이 순서로 정렬되어 온다.' },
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
          displayOrder: { type: 'integer', nullable: true, example: 0, description: '드래그 정렬 순서(0이 맨 앞). 작품의 순서를 정한 적 없으면 null, 정한 작품에 새로 만든 명장면은 MAX+1(맨 뒤)' },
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
          emotionIds: { type: 'array', items: { type: 'integer' }, example: [1, 3], description: '총평에 저장된 감정 ID 목록. 선택한 감정이 없으면 빈 배열입니다.' },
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
        description: '요청 시 보고싶어요, 보는 중, 다 봄, 하차, 관심없음도 사용할 수 있습니다.',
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
        content: { 'application/json': { schema: { type: 'object', properties: { episodeNumber: { type: 'integer', nullable: true }, sceneTitle: { type: 'string' }, sceneTime: { type: 'integer' }, imageUrl: { type: 'string', nullable: true }, oneLineReview: { type: 'string', nullable: true }, displayOrder: { type: 'integer', nullable: true, minimum: 0, description: '드래그 정렬 순서(0이 맨 앞), null이면 해제. 이것만 보내면 updatedAt 유지' } } } } },
      },
      OverallReview: {
        required: true,
        content: { 'application/json': { schema: { type: 'object', required: ['userId'], description: 'reviewText와 emotionIds 중 하나 이상 필요. reviewText를 생략하거나 ""로 보내면 빈 문자열로 저장합니다.', properties: { userId: { type: 'integer', example: 1 }, reviewText: { type: 'string', example: '전체적으로 좋았다.' }, emotionIds: { type: 'array', items: { type: 'integer', minimum: 1 }, uniqueItems: true, example: [1, 3], description: '선택 필드. 감정을 선택하지 않으면 생략하거나 []를 보냅니다.' } } } } },
      },
      OverallReviewPatch: {
        required: true,
        content: { 'application/json': { schema: { type: 'object', description: 'reviewText를 생략하면 기존 텍스트를 유지하고 ""를 보내면 비웁니다. 수정 후 텍스트와 감정이 모두 비면 400입니다. emotionIds를 생략하면 기존 감정을 유지하고 []를 보내면 모두 해제합니다.', properties: { reviewText: { type: 'string', example: '수정된 총평' }, emotionIds: { type: 'array', items: { type: 'integer', minimum: 1 }, uniqueItems: true, example: [2] } } } } },
      },
      EpisodeRecord: {
        required: true,
        content: { 'application/json': { schema: { type: 'object', required: ['userId', 'episodeNumber'], description: 'reviewText와 emotionIds 중 하나 이상 필요. reviewText를 생략하거나 ""로 보내면 빈 문자열로 저장합니다.', properties: { userId: { type: 'integer', example: 1 }, episodeNumber: { type: 'integer', example: 1 }, reviewText: { type: 'string', example: '1화 리뷰' }, emotionIds: { type: 'array', items: { type: 'integer' }, example: [1, 3] } } } } },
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
