// S3 이미지 API Swagger 문서 (개발용)

const imageSwaggerPaths = {
  '/api/images/scene': {
    post: {
      tags: ['S3 이미지'],
      summary: '명장면 이미지 업로드',
      description:
        '개발용 API입니다. 이미지 업로드 후 S3 객체 키를 반환합니다. ' +
        'JPEG, PNG, WEBP 형식만 지원하며 최대 크기는 5MB입니다. ' +
        'Android 앱에 개발용 API 키를 포함하면 안 됩니다.',
      security: [{ ImageUploadApiKey: [] }],
      'x-access-policy': 'DEV_API_KEY',
      requestBody: {
        required: true,
        content: {
          'multipart/form-data': {
            schema: {
              type: 'object',
              required: ['image'],
              properties: {
                image: {
                  type: 'string',
                  format: 'binary',
                  description: '업로드할 이미지 (최대 5MB)',
                },
              },
            },
          },
        },
      },
      responses: {
        201: {
          description: '이미지 업로드 성공',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  success: { type: 'boolean', example: true },
                  imageKey: {
                    type: 'string',
                    example: 'scene-images/31e3749a-63da-4264-9394-8062604e6d52.png',
                  },
                },
              },
            },
          },
        },
        400: { description: '잘못된 이미지 또는 요청' },
        401: { description: 'API 키 누락' },
        403: { description: 'API 키 불일치' },
        413: { description: '이미지 크기 초과' },
        500: { description: '이미지 업로드 실패' },
        503: { description: '서버 인증 설정 누락' },
      },
    },
  },

  '/api/images/scene/url': {
    post: {
      tags: ['S3 이미지'],
      summary: 'S3 이미지 키로 임시 URL 발급',
      description:
        '개발용 API입니다. S3 이미지 키로 5분 동안 유효한 URL을 발급합니다. ' +
        '이미지 소유권 검사는 아직 구현되지 않았습니다.',
      security: [{ ImageUploadApiKey: [] }],
      'x-access-policy': 'DEV_API_KEY',
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['imageKey'],
              properties: {
                imageKey: {
                  type: 'string',
                  example: 'scene-images/31e3749a-63da-4264-9394-8062604e6d52.png',
                },
              },
            },
          },
        },
      },
      responses: {
        200: {
          description: '임시 URL 발급 성공',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/SceneImageUrlResponse' },
            },
          },
        },
        400: { description: '잘못된 이미지 키' },
        401: { description: 'API 키 누락' },
        403: { description: 'API 키 불일치' },
        500: { description: 'URL 발급 실패' },
        503: { description: '서버 인증 설정 누락' },
      },
    },
  },

  '/api/scene-records/{sceneRecordId}/image': {
    get: {
      tags: ['S3 이미지'],
      summary: '명장면 기록 ID로 이미지 URL 조회',
      description:
        '개발용 API입니다. MySQL에 저장된 명장면 이미지 키를 조회한 뒤 ' +
        '5분 동안 유효한 S3 임시 URL을 반환합니다. ' +
        '현재는 사용자별 소유권 검사가 없습니다.',
      security: [{ ImageUploadApiKey: [] }],
      'x-access-policy': 'DEV_API_KEY',
      parameters: [
        {
          name: 'sceneRecordId',
          in: 'path',
          required: true,
          description: '명장면 기록 ID',
          schema: { type: 'integer', example: 18 },
        },
      ],
      responses: {
        200: {
          description: '명장면 이미지 URL 발급 성공',
          content: {
            'application/json': {
              schema: {
                allOf: [
                  { $ref: '#/components/schemas/SceneImageUrlResponse' },
                  {
                    type: 'object',
                    properties: {
                      sceneRecordId: { type: 'integer', example: 18 },
                    },
                  },
                ],
              },
            },
          },
        },
        400: { description: '잘못된 기록 ID 또는 S3 이미지 키가 아닌 기록' },
        401: { description: 'API 키 누락' },
        403: { description: 'API 키 불일치' },
        404: { description: '명장면 기록 또는 이미지 없음' },
        500: { description: '이미지 조회 실패' },
        503: { description: '서버 인증 설정 누락' },
      },
    },
  },
};

const imageSwaggerComponents = {
  securitySchemes: {
    ImageUploadApiKey: {
      type: 'apiKey',
      in: 'header',
      name: 'x-image-upload-key',
      description: '개발용 API 키. Android 앱에 포함하지 마세요.',
    },
  },
  schemas: {
    SceneImageUrlResponse: {
      type: 'object',
      properties: {
        success: { type: 'boolean', example: true },
        imageUrl: {
          type: 'string',
          format: 'uri',
          description: '5분 동안 유효한 S3 임시 이미지 URL',
        },
        expiresIn: { type: 'integer', example: 300 },
      },
    },
  },
};

module.exports = {
  imageSwaggerPaths,
  imageSwaggerComponents,
};
