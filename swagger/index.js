const publicBaseUrl = process.env.PUBLIC_BASE_URL || '/';

const swaggerSpec = {
  openapi: '3.0.0',
  info: {
    title: 'Binge API',
    version: '1.0.0',
    description: 'Binge 영화/드라마 감상 기록 앱의 REST API 명세서',
  },
  servers: [{ url: publicBaseUrl, description: '현재 서버' }],
  tags: [
    { name: '홈', description: '앱 홈 화면 데이터' },
    { name: '컨텐츠', description: '영화/드라마 목록, 검색, 상세 정보' },
    { name: '영상', description: '예고편 및 트레일러' },
    { name: '시청 상태', description: '보고싶어요·보는 중·다 봄 등 시청 상태 관리' },
    { name: '감상 기록', description: '명장면·총평·회차 기록 통합 미리보기' },
    { name: '명장면 기록', description: '인상적인 장면 캡처 및 한줄 메모' },
    { name: '총평', description: '컨텐츠 전체 감상평 작성 및 관리' },
    { name: '회차 기록', description: '드라마 회차별 감상 기록 및 감정 태그' },
  ],
  paths: {
    '/api/home': {
      get: {
        tags: ['홈'],
        summary: '홈 화면 데이터 조회',
        description: [
          '앱 홈 화면에 필요한 사용자 정보, 최근 기록, 추천 영화/드라마, 신규 컨텐츠를 한 번에 반환합니다. 사용자는 Bearer 토큰으로 식별합니다.',
          '추천은 섹션(영화·드라마)마다 단계 순서대로 최대 10개를 채웁니다: RECORD(기록 기반, 기준 확정 전이라 현재 0개) → INTERESTED_SIMILAR(온보딩에서 좋아한 작품별 TMDB 추천, 한국 작품 우선, reason "좋아하신 OO와 비슷해요") → ONBOARDING_PREFERENCE(온보딩 COMPLETED 사용자의 선호 장르·OTT 일치) → POPULAR_FALLBACK(① TMDB 국내 인기작: watch_region=KR, 한국어 원작 우선, 인기순 ② TMDB 실패·부족 시 DB 인기순). 앞 단계가 다 못 채우면 다음 단계가 나머지를 채웁니다.',
          '기록·온보딩이 없는 사용자도 국내 인기작으로 채워집니다. 국내 인기작은 사용자와 무관하게 24시간 캐시되고, 콘텐츠 DB에 저장된 뒤 내부 contentId로 내려갑니다. 드라마 줄은 TMDB의 애니메이션·아동·뉴스·리얼리티·토크 장르를 제외합니다.',
          '추천 단계·최근 기록·온보딩 조회 중 일부가 실패해도 홈은 200입니다. 실패한 부분은 다음 단계로 채우거나 빈 값(null/[])이 되고, 온보딩 조회 실패는 REQUIRED가 아니라 UNAVAILABLE입니다.',
          'recommendationSources는 섹션의 첫 항목 출처이고, 결과가 없으면 EMPTY입니다. 섹션을 어떤 단계로 채웠는지는 recommendationSections를, 항목별 출처는 각 카드의 recommendationSource를 봅니다.',
          '이미 기록·찜으로 상태가 있는 콘텐츠와 온보딩에서 고른 관심 작품은 추천에서 제외합니다.',
        ].join('\n\n'),
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'userId', in: 'query', required: false, deprecated: true, description: '레거시 호환용. 보내면 토큰의 사용자와 같아야 하며, 다르면 403 USER_ID_MISMATCH입니다. 새 클라이언트는 보내지 않습니다.', schema: { type: 'string', pattern: '^[1-9][0-9]*$', example: '7' } },
        ],
        responses: {
          200: {
            description: '홈 화면 데이터 반환 성공',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    data: {
                      type: 'object',
                      properties: {
                        user: {
                          type: 'object',
                          properties: {
                            userId: { type: 'integer', example: 7 },
                            nickname: { type: 'string', nullable: true, example: 'OO' },
                          },
                        },
                        recentRecord: { $ref: '#/components/schemas/HomeRecentRecord' },
                        recommendedMovies: { type: 'array', description: '추천 영화 목록 (최대 10개)', items: { $ref: '#/components/schemas/HomeRecommendedContent' } },
                        recommendedDramas: { type: 'array', description: '추천 드라마 목록 (최대 10개)', items: { $ref: '#/components/schemas/HomeRecommendedContent' } },
                        recommendationSources: {
                          type: 'object',
                          description: '섹션별 추천 출처 (섹션 첫 항목 기준, 비어 있으면 EMPTY)',
                          properties: {
                            recommendedMovies: { $ref: '#/components/schemas/HomeRecommendationSource' },
                            recommendedDramas: { $ref: '#/components/schemas/HomeRecommendationSource' },
                          },
                        },
                        onboardingStatus: {
                          type: 'string',
                          enum: ['REQUIRED', 'COMPLETED', 'LEGACY_SKIPPED', 'UNAVAILABLE'],
                          description: '온보딩 상태. UNAVAILABLE은 온보딩 모듈·테이블을 읽을 수 없을 때이며, 이때도 인기 추천으로 응답합니다.',
                        },
                        newContents: { type: 'array', description: '새로 추가된 컨텐츠 목록', items: { $ref: '#/components/schemas/HomeContentSummary' } },
                      },
                    },
                  },
                },
                examples: {
                  ONBOARDING_PREFERENCE: { summary: '온보딩을 마친 사용자', value: { success: true, data: {
                    user: { userId: 7, nickname: 'OO' }, recentRecord: null,
                    recommendedMovies: [{ contentId: 2, title: '추천 영화', posterUrl: null, contentType: 'MOVIE', releaseYear: 2024, genre: '액션, 코미디', genres: '액션, 코미디', detailPath: '/api/contents/MOVIE/2/detail', tmdbId: 1001, releaseDate: '2024-05-01', overview: '줄거리', popularity: 87.5, voteAverage: 8.1, recommendationSource: 'ONBOARDING_PREFERENCE', reason: '선호 장르: 액션' }],
                    recommendedDramas: [],
                    recommendationSources: { recommendedMovies: 'ONBOARDING_PREFERENCE', recommendedDramas: 'EMPTY' },
                    onboardingStatus: 'COMPLETED', newContents: [],
                  } } },
                  POPULAR_FALLBACK: { summary: '온보딩 전 사용자', value: { success: true, data: {
                    user: { userId: 8, nickname: 'new' }, recentRecord: null,
                    recommendedMovies: [{ contentId: 3, title: '인기 영화', posterUrl: null, contentType: 'MOVIE', releaseYear: 2023, genre: null, genres: null, detailPath: '/api/contents/MOVIE/3/detail', tmdbId: 1002, releaseDate: '2023-01-01', overview: null, popularity: 120.3, voteAverage: 7.4, recommendationSource: 'POPULAR_FALLBACK', reason: null }],
                    recommendedDramas: [],
                    recommendationSources: { recommendedMovies: 'POPULAR_FALLBACK', recommendedDramas: 'EMPTY' },
                    onboardingStatus: 'REQUIRED', newContents: [],
                  } } },
                },
              },
            },
          },
          400: { description: '잘못된 요청 (INVALID_USER_ID: 레거시 userId 형식 오류)' },
          401: { description: 'Bearer 인증 필요 (AUTHENTICATION_REQUIRED, INVALID_ACCESS_TOKEN)' },
          403: { description: '레거시 userId가 토큰 사용자와 다름 (USER_ID_MISMATCH)' },
          500: { description: '서버 오류 (HOME_LOOKUP_ERROR)' },
        },
      },
    },
    '/api/contents': {
      get: {
        tags: ['컨텐츠'],
        summary: '컨텐츠 목록 조회 및 검색',
        description: 'DB에서 영화/드라마 목록을 조회합니다. 검색어가 있으면 TMDB에서 가져와 DB에 저장 후 반환합니다. 장르·플랫폼·정렬 필터 적용 가능.',
        parameters: [
          { name: 'query', in: 'query', required: false, description: '검색어 (제목)', schema: { type: 'string', example: '기생충' } },
          { name: 'contentType', in: 'query', required: false, description: '컨텐츠 유형 (MOVIE: 영화, DRAMA: 드라마)', schema: { type: 'string', enum: ['MOVIE', 'DRAMA'], example: 'MOVIE' } },
          { name: 'page', in: 'query', required: false, description: '페이지 번호 (0부터 시작)', schema: { type: 'integer', default: 0, minimum: 0 } },
          { name: 'size', in: 'query', required: false, description: '페이지당 항목 수', schema: { type: 'integer', default: 20, minimum: 1 } },
          { name: 'sort', in: 'query', required: false, description: '정렬 기준 (latest: 최신순, title: 제목순, popularity: 인기순, rating: 평점순, releaseYear: 출시연도순)', schema: { type: 'string', default: 'latest', enum: ['latest', 'title', 'popularity', 'rating', 'releaseYear'] } },
          { name: 'genre', in: 'query', required: false, description: '장르 필터 (예: Drama, Action)', schema: { type: 'string', example: 'Drama' } },
          { name: 'platform', in: 'query', required: false, description: '플랫폼 필터 (예: Netflix, Watcha)', schema: { type: 'string', example: 'Netflix' } },
        ],
        responses: {
          200: {
            description: '컨텐츠 목록 반환 성공',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    contents: { type: 'array', items: { $ref: '#/components/schemas/ContentSummary' } },
                    page: { type: 'integer', example: 0 },
                    size: { type: 'integer', example: 20 },
                    totalElements: { type: 'integer', example: 100 },
                  },
                },
              },
            },
          },
          400: { description: '잘못된 요청' },
          500: { description: '서버 오류' },
        },
      },
      post: {
        tags: ['컨텐츠'],
        summary: '컨텐츠 DB 등록',
        description: 'TMDB 컨텐츠를 앱 DB에 직접 등록합니다. 내부 관리용 API입니다.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['tmdbId', 'title', 'contentType'],
                properties: {
                  tmdbId: { type: 'integer', example: 496243, description: 'TMDB 컨텐츠 ID' },
                  title: { type: 'string', example: '기생충' },
                  contentType: { type: 'string', enum: ['MOVIE', 'DRAMA'], example: 'MOVIE' },
                  releaseYear: { type: 'integer', example: 2019, description: '출시 연도' },
                  releaseDate: { type: 'string', example: '2019-05-30', description: '출시일 (YYYY-MM-DD)' },
                  overview: { type: 'string', example: '가난한 기택 가족이 부유한 박사장 가족 집에 들어가며 벌어지는 이야기.' },
                  posterUrl: { type: 'string', example: 'https://image.tmdb.org/t/p/w500/poster.jpg' },
                  genres: {
                    type: 'array',
                    items: { type: 'string' },
                    example: ['드라마', '스릴러'],
                    description: '장르 목록 (content_genre 테이블에 저장)',
                  },
                  popularity: { type: 'number', example: 87.5, description: 'TMDB 인기도 점수' },
                  voteAverage: { type: 'number', example: 8.5, description: 'TMDB 평균 평점 (0~10)' },
                },
              },
            },
          },
        },
        responses: {
          201: { description: '컨텐츠 등록 성공' },
          400: { description: '잘못된 요청 (필수 파라미터 누락)' },
          500: { description: '서버 오류' },
        },
      },
    },
    '/api/contents/autocomplete': {
      get: {
        tags: ['컨텐츠'],
        summary: '검색어 자동완성',
        description: '검색창 입력 시 제목 자동완성 후보를 반환합니다. 입력한 검색어로 시작하는 컨텐츠 제목을 최대 size개 반환.',
        parameters: [
          { name: 'query', in: 'query', required: true, description: '검색어', schema: { type: 'string', example: '기생충' } },
          { name: 'contentType', in: 'query', required: false, description: '컨텐츠 유형 필터', schema: { type: 'string', enum: ['MOVIE', 'DRAMA'] } },
          { name: 'size', in: 'query', required: false, description: '최대 후보 수', schema: { type: 'integer', default: 10, minimum: 1, maximum: 20 } },
        ],
        responses: {
          200: {
            description: '자동완성 후보 반환 성공',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    suggestions: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          contentId: { type: 'integer', example: 1 },
                          title: { type: 'string', example: '기생충' },
                          contentType: { type: 'string', example: 'MOVIE' },
                          releaseYear: { type: 'integer', nullable: true, example: 2019 },
                          posterUrl: { type: 'string', nullable: true },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          400: { description: '잘못된 요청 (query 누락)' },
          500: { description: '서버 오류' },
        },
      },
    },
    '/api/contents/{contentType}/{contentId}': {
      get: {
        tags: ['컨텐츠'],
        summary: '컨텐츠 기본 상세 정보 조회',
        description: 'TMDB에서 선택한 영화 또는 드라마의 기본 상세 정보를 반환합니다. **경로와 응답의 contentId는 TMDB ID**입니다(DB를 읽지 않음). 목록 API의 내부 contentId를 넣지 말고, 응답 contentId를 기록 API에 쓰지 않습니다. 앱 상세 화면은 /detail 경로를 씁니다.',
        parameters: [
          { name: 'contentType', in: 'path', required: true, description: '컨텐츠 유형', schema: { type: 'string', enum: ['MOVIE', 'DRAMA'], example: 'MOVIE' } },
          { name: 'contentId', in: 'path', required: true, description: 'TMDB 컨텐츠 ID', schema: { type: 'integer', example: 496243 } },
        ],
        responses: {
          200: { description: '컨텐츠 상세 정보 반환 성공' },
          400: { description: '잘못된 요청' },
          502: { description: 'TMDB API 오류' },
        },
      },
    },
    '/api/contents/{contentType}/{contentId}/detail': {
      get: {
        tags: ['컨텐츠'],
        summary: '컨텐츠 페이지 전체 데이터 조회',
        description: '컨텐츠 상세 페이지에 필요한 모든 데이터를 한 번에 반환합니다. 컨텐츠 메타데이터, OTT 플랫폼 제공 정보, 출연진, 관련 영상, 유사 컨텐츠, 내 기록을 포함합니다.',
        parameters: [
          { name: 'contentType', in: 'path', required: true, description: '컨텐츠 유형', schema: { type: 'string', enum: ['MOVIE', 'DRAMA'], example: 'MOVIE' } },
          { name: 'contentId', in: 'path', required: true, description: 'TMDB 컨텐츠 ID', schema: { type: 'integer', example: 496243 } },
          { name: 'userId', in: 'query', required: false, description: '사용자 ID (입력 시 내 기록 포함)', schema: { type: 'integer', example: 1 } },
        ],
        responses: {
          200: {
            description: '컨텐츠 페이지 전체 데이터 반환 성공',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    content: { $ref: '#/components/schemas/ContentDetail' },
                    watchProviders: { type: 'array', description: '시청 가능한 OTT 플랫폼 목록', items: { type: 'object' } },
                    ottProviders: {
                      type: 'array', description: '한국(KR) 구독형 OTT 목록. 기존 watchProviders와 함께 추가로 제공합니다.',
                      items: {
                        type: 'object',
                        required: ['providerId', 'name', 'logoUrl', 'availabilityType', 'type', 'linkUrl', 'watchUrl', 'fallbackUrl'],
                        properties: {
                          providerId: { type: 'integer', description: 'TMDB 제공업체 ID. 내부 ott_id와 다릅니다.' },
                          name: { type: 'string' },
                          logoUrl: { type: 'string', format: 'uri', nullable: true },
                          availabilityType: { type: 'string', enum: ['flatrate'] },
                          type: { type: 'string', enum: ['flatrate'], description: 'availabilityType과 같은 값' },
                          linkUrl: { type: 'string', format: 'uri', nullable: true, description: 'OTT로 이동할 주소. 우선순위: 작품 제목 검색 URL → OTT 홈 → TMDB(JustWatch) 시청 정보 페이지. 셋 다 없으면 null', example: 'https://watcha.com/search?query=%EA%B8%B0%EC%83%9D%EC%B6%A9' },
                          watchUrl: { type: 'string', format: 'uri', nullable: true, description: 'linkUrl과 같은 값(기존 클라이언트 호환).' },
                          fallbackUrl: { type: 'string', format: 'uri', nullable: true, description: '검증된 TMDB 한국 시청 정보 페이지의 HTTPS 주소. OTT 직접 연결 주소가 아닙니다.' },
                        },
                      },
                    },
                    ottProvidersStatus: { type: 'string', enum: ['AVAILABLE', 'EMPTY', 'ERROR'], description: 'ERROR는 부가 정보인 OTT 데이터가 없거나 형식이 잘못된 상태이며 5분만 캐시합니다.' },
                    casts: { type: 'array', description: '출연진 목록', items: { type: 'object' } },
                    videos: { type: 'array', description: '공식 YouTube 영상(최대 8개). `GET /api/videos`와 같은 규칙·형식입니다. 공식 영상이 없으면 []이며 다른 영상으로 대체하지 않습니다.', items: { $ref: '#/components/schemas/Video' } },
                    videosSource: { $ref: '#/components/schemas/VideoListSource' },
                    similarContents: { type: 'array', description: '유사 컨텐츠 목록. contentId는 TMDB ID이므로 이동은 각 항목의 detailPath로 합니다.', items: { $ref: '#/components/schemas/SimilarContent' } },
                    myRecord: { type: 'object', nullable: true, description: '내 시청 기록 (userId 없으면 null)' },
                    source: { type: 'string', example: 'TMDB' },
                  },
                },
              },
            },
          },
          400: { description: '잘못된 요청' },
          502: { description: 'TMDB API 오류' },
        },
      },
    },
    '/api/videos': {
      get: {
        tags: ['영상'],
        summary: '예고편 및 트레일러 조회',
        description: [
          '작품의 예고편을 반환합니다. 인증이 필요 없습니다.',
          '- **contentId(내부 ID)** 를 보내면 서버가 DB에서 TMDB ID와 유형(MOVIE→movie, DRAMA→tv)을 찾아 TMDB를 조회합니다. 없는 contentId는 404입니다.',
          '- 이전 방식이 필요하면 **tmdbId + contentType** 을 함께 보냅니다(둘 다 필수). contentId와 tmdbId를 함께 보내면 400입니다.',
          '- TMDB 영상 중 site=YouTube, official=true, type이 Trailer·Teaser·Clip·Featurette, 언어가 ko 또는 en인 것만 반환합니다.',
          '- 정렬: 한국어 우선 → Trailer > Teaser > 나머지 → publishedAt 최신순. key 기준 중복 제거.',
          '- 공식 영상이 없으면 `videos: []`, `source: NONE`입니다. YouTube 검색 등 다른 영상으로 대체하지 않습니다(저작권).',
          '- contentId·tmdbId 없이 query만 보내면 `videos: []`, `source: NONE`입니다(YouTube 검색 기능 제거, 2026-10-20).',
        ].join('\n'),
        parameters: [
          { name: 'contentId', in: 'query', required: false, description: '내부 컨텐츠 ID(content.contentId). TMDB ID가 아닙니다. tmdbId와 함께 보낼 수 없습니다.', schema: { type: 'string', pattern: '^[1-9][0-9]*$', example: '285' } },
          { name: 'tmdbId', in: 'query', required: false, description: '(하위 호환) TMDB ID. contentType 필수.', schema: { type: 'string', pattern: '^[1-9][0-9]*$', example: '496243' } },
          { name: 'contentType', in: 'query', required: false, description: 'tmdbId를 쓸 때 필수. contentId와 함께 보내면 그 유형의 작품만 찾습니다(다르면 404).', schema: { type: 'string', enum: ['MOVIE', 'DRAMA'], example: 'MOVIE' } },
          { name: 'query', in: 'query', required: false, description: '(더 이상 사용하지 않음) 하위 호환을 위해 받기만 하고 검색에 쓰지 않습니다.', deprecated: true, schema: { type: 'string', example: '기생충 예고편' } },
          { name: 'maxResults', in: 'query', required: false, description: '최대 반환 영상 수', schema: { type: 'integer', default: 3, minimum: 1, maximum: 10 } },
        ],
        responses: {
          200: {
            description: '예고편 목록 반환 성공(영상이 없어도 200, `videos: []`)',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['success', 'contentId', 'tmdbId', 'contentType', 'videos', 'source'],
                  properties: {
                    success: { type: 'boolean', example: true },
                    contentId: { type: 'string', nullable: true, description: '내부 ID. tmdbId로 조회했고 DB에 없는 작품이거나 query만 보낸 경우 null', example: '285' },
                    tmdbId: { type: 'string', nullable: true, example: '1234567' },
                    contentType: { type: 'string', enum: ['MOVIE', 'DRAMA'], nullable: true, example: 'MOVIE' },
                    videos: { type: 'array', items: { $ref: '#/components/schemas/Video' } },
                    source: { $ref: '#/components/schemas/VideoListSource' },
                  },
                },
                examples: {
                  tmdb: {
                    summary: 'TMDB 영상',
                    value: { success: true, contentId: '285', tmdbId: '1234567', contentType: 'MOVIE', source: 'TMDB', videos: [
                      {
                        key: 'abcdefg1234', name: '메인 예고편', type: 'Trailer', official: true, language: 'ko', publishedAt: '2026-01-01T00:00:00.000Z',
                        webUrl: 'https://www.youtube.com/watch?v=abcdefg1234', appUrlIos: 'youtube://www.youtube.com/watch?v=abcdefg1234', appUrlAndroid: 'vnd.youtube:abcdefg1234',
                        thumbnailUrl: 'https://img.youtube.com/vi/abcdefg1234/hqdefault.jpg',
                        videoId: 'abcdefg1234', title: '메인 예고편', url: 'https://www.youtube.com/watch?v=abcdefg1234', embedUrl: 'https://www.youtube.com/embed/abcdefg1234', channelTitle: null, source: 'TMDB',
                      },
                    ] },
                  },
                  none: {
                    summary: '공식 영상 없음',
                    value: { success: true, contentId: '285', tmdbId: '1234567', contentType: 'MOVIE', source: 'NONE', videos: [] },
                  },
                },
              },
            },
          },
          400: { description: '`INVALID_REQUEST`: ID 형식 오류, contentId와 tmdbId 동시 전송, tmdbId에 contentType 누락, maxResults 범위 밖, 아무 조건 없음', content: { 'application/json': { schema: { $ref: '#/components/schemas/ApiError' } } } },
          404: { description: '`NOT_FOUND`: 없거나 삭제된 contentId(또는 contentType이 다름)', content: { 'application/json': { schema: { $ref: '#/components/schemas/ApiError' } } } },
          500: { description: '`DATABASE_ERROR`', content: { 'application/json': { schema: { $ref: '#/components/schemas/ApiError' } } } },
          502: { description: '`UPSTREAM_API_ERROR`: TMDB 조회 실패', content: { 'application/json': { schema: { $ref: '#/components/schemas/ApiError' } } } },
        },
      },
    },
    '/api/emotions': {
      get: {
        tags: ['회차 기록'],
        summary: '감정 칩 목록 조회',
        description: '회차 기록 작성 시 선택할 수 있는 감정 칩 5종 목록을 화면 순서(displayOrder)대로 반환합니다. (설레요, 놀랐어요, 화나요, 애매해요, 슬퍼요 — ID 1, 2, 4, 3, 5)',
        responses: {
          200: {
            description: '감정 목록 반환 성공',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    emotions: { type: 'array', items: { $ref: '#/components/schemas/Emotion' } },
                  },
                },
              },
            },
          },
          500: { description: '서버 오류' },
        },
      },
    },
    '/api/contents/{contentId}/watch-status': {
      put: {
        tags: ['시청 상태'],
        summary: '시청 상태 저장',
        description: '컨텐츠에 대한 사용자의 시청 상태를 저장합니다. 동일한 userId/contentId 조합이 이미 있으면 업데이트합니다. 영문/한글 상태명 모두 지원합니다.',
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
                    statusLabel: { type: 'string', description: '한글 상태명', example: '보는 중' },
                  },
                },
              },
            },
          },
          400: { description: '잘못된 요청 (유효하지 않은 시청 상태)' },
          500: { description: '서버 오류' },
        },
      },
    },
    '/api/records/contents': {
      get: {
        tags: ['감상 기록'],
        summary: '내가 기록한 컨텐츠 목록 조회',
        description: '해당 사용자가 명장면·총평·회차 기록 중 하나라도 작성한 컨텐츠 목록을 반환합니다. 각 컨텐츠별 기록 수와 최신 기록 시각을 포함합니다.',
        parameters: [
          { name: 'userId', in: 'query', required: true, description: '사용자 ID', schema: { type: 'integer', example: 1 } },
          { $ref: '#/components/parameters/page' },
          { $ref: '#/components/parameters/size' },
        ],
        responses: {
          200: {
            description: '기록한 컨텐츠 목록 반환 성공',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    userId: { type: 'integer', example: 1 },
                    contents: { type: 'array', items: { $ref: '#/components/schemas/RecordedContent' } },
                    page: { type: 'integer', example: 0 },
                    size: { type: 'integer', example: 20 },
                    totalElements: { type: 'integer', example: 5 },
                  },
                },
              },
            },
          },
          400: { description: '잘못된 요청' },
          500: { description: '서버 오류' },
        },
      },
    },
    '/api/contents/{contentId}/records': {
      get: {
        tags: ['감상 기록'],
        summary: '컨텐츠별 기록 미리보기 조회',
        description: '컨텐츠 상세 페이지의 기록 탭 초기 데이터로 사용합니다. 총평·명장면·회차 기록 각 최신 5개씩 반환합니다.',
        parameters: [
          { $ref: '#/components/parameters/contentId' },
          { name: 'userId', in: 'query', required: true, description: '사용자 ID', schema: { type: 'integer', example: 1 } },
        ],
        responses: {
          200: {
            description: '기록 미리보기 반환 성공',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    contentId: { type: 'integer', example: 1 },
                    userId: { type: 'integer', example: 1 },
                    overallReviews: { type: 'array', description: '총평 최신 5개', items: { $ref: '#/components/schemas/OverallReviewRecord' } },
                    sceneRecords: { type: 'array', description: '명장면 기록 최신 5개', items: { $ref: '#/components/schemas/SceneRecord' } },
                    episodeRecords: { type: 'array', description: '회차 기록 최신 5개', items: { $ref: '#/components/schemas/EpisodeRecord' } },
                  },
                },
              },
            },
          },
          400: { description: '잘못된 요청' },
          500: { description: '서버 오류' },
        },
      },
    },
    '/api/contents/{contentId}/scene-records': {
      post: {
        tags: ['명장면 기록'],
        summary: '명장면 기록 생성',
        description: '컨텐츠에서 인상적인 장면을 기록합니다. 장면 제목, 재생 시간(초), 이미지 URL, 한줄 감상을 저장할 수 있습니다.',
        parameters: [{ $ref: '#/components/parameters/contentId' }],
        requestBody: { $ref: '#/components/requestBodies/SceneRecord' },
        responses: {
          201: {
            description: '명장면 기록 생성 성공',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    sceneRecordId: { type: 'integer', example: 10 },
                  },
                },
              },
            },
          },
          400: { description: '잘못된 요청 (필수 파라미터 누락)' },
          500: { description: '서버 오류' },
        },
      },
      get: {
        tags: ['명장면 기록'],
        summary: '명장면 기록 목록 조회',
        description: '컨텐츠에 저장된 명장면 기록을 조회합니다. userId 입력 시 해당 사용자의 기록만 반환합니다.',
        parameters: [
          { $ref: '#/components/parameters/contentId' },
          { $ref: '#/components/parameters/userId' },
          { $ref: '#/components/parameters/page' },
          { $ref: '#/components/parameters/size' },
        ],
        responses: {
          200: {
            description: '명장면 기록 목록 반환 성공',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    sceneRecords: { type: 'array', items: { $ref: '#/components/schemas/SceneRecord' } },
                    page: { type: 'integer', example: 0 },
                    size: { type: 'integer', example: 20 },
                    totalElements: { type: 'integer', example: 3 },
                  },
                },
              },
            },
          },
          400: { description: '잘못된 요청' },
          500: { description: '서버 오류' },
        },
      },
    },
    '/api/scene-records/{sceneRecordId}': {
      patch: {
        tags: ['명장면 기록'],
        summary: '명장면 기록 수정',
        description: '기존 명장면 기록을 부분 수정합니다. 전달된 필드만 업데이트되며, 수정할 필드를 하나 이상 포함해야 합니다.',
        parameters: [{ $ref: '#/components/parameters/sceneRecordId' }],
        requestBody: { $ref: '#/components/requestBodies/SceneRecordPatch' },
        responses: {
          200: {
            description: '명장면 기록 수정 성공',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { success: { type: 'boolean', example: true }, sceneRecordId: { type: 'integer', example: 10 } } },
              },
            },
          },
          400: { description: '잘못된 요청 (수정 필드 없음)' },
          404: { description: '기록을 찾을 수 없음' },
          500: { description: '서버 오류' },
        },
      },
      delete: {
        tags: ['명장면 기록'],
        summary: '명장면 기록 삭제',
        description: '명장면 기록을 소프트 삭제합니다. (deleted_at 갱신)',
        parameters: [{ $ref: '#/components/parameters/sceneRecordId' }],
        responses: {
          200: {
            description: '명장면 기록 삭제 성공',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { success: { type: 'boolean', example: true }, sceneRecordId: { type: 'integer', example: 10 } } },
              },
            },
          },
          404: { description: '기록을 찾을 수 없음' },
          500: { description: '서버 오류' },
        },
      },
    },
    '/api/contents/{contentId}/overall-reviews': {
      post: {
        tags: ['총평'],
        summary: '총평 생성',
        description: '컨텐츠에 대한 전체 감상평을 작성합니다.',
        parameters: [{ $ref: '#/components/parameters/contentId' }],
        requestBody: { $ref: '#/components/requestBodies/OverallReview' },
        responses: {
          201: {
            description: '총평 생성 성공',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { success: { type: 'boolean', example: true }, overallReviewId: { type: 'integer', example: 5 } } },
              },
            },
          },
          400: { description: '잘못된 요청 (필수 파라미터 누락)' },
          500: { description: '서버 오류' },
        },
      },
      get: {
        tags: ['총평'],
        summary: '총평 목록 조회',
        description: '컨텐츠에 작성된 총평 목록을 조회합니다. userId 입력 시 해당 사용자의 총평만 반환합니다.',
        parameters: [
          { $ref: '#/components/parameters/contentId' },
          { $ref: '#/components/parameters/userId' },
          { $ref: '#/components/parameters/page' },
          { $ref: '#/components/parameters/size' },
        ],
        responses: {
          200: {
            description: '총평 목록 반환 성공',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    overallReviews: { type: 'array', items: { $ref: '#/components/schemas/OverallReviewRecord' } },
                    page: { type: 'integer', example: 0 },
                    size: { type: 'integer', example: 20 },
                    totalElements: { type: 'integer', example: 2 },
                  },
                },
              },
            },
          },
          400: { description: '잘못된 요청' },
          500: { description: '서버 오류' },
        },
      },
    },
    '/api/overall-reviews/{overallReviewId}': {
      get: {
        tags: ['총평'],
        summary: '총평 단건 조회',
        parameters: [{ $ref: '#/components/parameters/overallReviewId' }],
        responses: {
          200: {
            description: '감정 ID 배열을 포함한 총평',
            content: { 'application/json': { schema: { type: 'object', properties: { success: { type: 'boolean', example: true }, record: { $ref: '#/components/schemas/OverallReviewRecord' } } } } },
          },
          404: { description: '총평을 찾을 수 없음' },
          500: { description: '서버 오류' },
        },
      },
      patch: {
        tags: ['총평'],
        summary: '총평 수정',
        description: '작성한 총평의 내용을 수정합니다.',
        parameters: [{ $ref: '#/components/parameters/overallReviewId' }],
        requestBody: { $ref: '#/components/requestBodies/OverallReviewPatch' },
        responses: {
          200: {
            description: '총평 수정 성공',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { success: { type: 'boolean', example: true }, overallReviewId: { type: 'integer', example: 5 } } },
              },
            },
          },
          400: { description: '잘못된 요청 (reviewText 누락)' },
          404: { description: '총평을 찾을 수 없음' },
          500: { description: '서버 오류' },
        },
      },
      delete: {
        tags: ['총평'],
        summary: '총평 삭제',
        description: '작성한 총평을 소프트 삭제합니다. (deleted_at 갱신)',
        parameters: [{ $ref: '#/components/parameters/overallReviewId' }],
        responses: {
          200: {
            description: '총평 삭제 성공',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { success: { type: 'boolean', example: true }, overallReviewId: { type: 'integer', example: 5 } } },
              },
            },
          },
          404: { description: '총평을 찾을 수 없음' },
          500: { description: '서버 오류' },
        },
      },
    },
    '/api/contents/{contentId}/episode-records': {
      post: {
        tags: ['회차 기록'],
        summary: '회차 기록 생성',
        description: '드라마 특정 회차에 대한 감상 기록을 작성합니다. 감정 칩(emotionIds)을 함께 저장할 수 있습니다.',
        parameters: [{ $ref: '#/components/parameters/contentId' }],
        requestBody: { $ref: '#/components/requestBodies/EpisodeRecord' },
        responses: {
          201: {
            description: '회차 기록 생성 성공',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { success: { type: 'boolean', example: true }, episodeRecordId: { type: 'integer', example: 8 } } },
              },
            },
          },
          400: { description: '잘못된 요청 (필수 파라미터 누락)' },
          500: { description: '서버 오류' },
        },
      },
      get: {
        tags: ['회차 기록'],
        summary: '회차 기록 목록 조회',
        description: '컨텐츠의 회차 기록 목록을 조회합니다. userId로 내 기록만 필터링하거나, episodeNumber로 특정 회차만 조회할 수 있습니다.',
        parameters: [
          { $ref: '#/components/parameters/contentId' },
          { $ref: '#/components/parameters/userId' },
          { name: 'episodeNumber', in: 'query', required: false, description: '회차 번호 필터', schema: { type: 'integer', example: 1 } },
          { $ref: '#/components/parameters/page' },
          { $ref: '#/components/parameters/size' },
        ],
        responses: {
          200: {
            description: '회차 기록 목록 반환 성공',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    episodeRecords: { type: 'array', items: { $ref: '#/components/schemas/EpisodeRecord' } },
                    page: { type: 'integer', example: 0 },
                    size: { type: 'integer', example: 20 },
                    totalElements: { type: 'integer', example: 4 },
                  },
                },
              },
            },
          },
          400: { description: '잘못된 요청' },
          500: { description: '서버 오류' },
        },
      },
    },
    '/api/episode-records/{episodeRecordId}': {
      patch: {
        tags: ['회차 기록'],
        summary: '회차 기록 수정',
        description: '기존 회차 기록을 부분 수정합니다. emotionIds를 전달하면 기존 감정을 전부 교체합니다. (빈 배열 전달 시 감정 모두 삭제)',
        parameters: [{ $ref: '#/components/parameters/episodeRecordId' }],
        requestBody: { $ref: '#/components/requestBodies/EpisodeRecordPatch' },
        responses: {
          200: {
            description: '회차 기록 수정 성공',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { success: { type: 'boolean', example: true }, episodeRecordId: { type: 'integer', example: 8 } } },
              },
            },
          },
          400: { description: '잘못된 요청 (수정 필드 없음)' },
          404: { description: '회차 기록을 찾을 수 없음' },
          500: { description: '서버 오류' },
        },
      },
      delete: {
        tags: ['회차 기록'],
        summary: '회차 기록 삭제',
        description: '회차 기록을 소프트 삭제합니다. (deleted_at 갱신)',
        parameters: [{ $ref: '#/components/parameters/episodeRecordId' }],
        responses: {
          200: {
            description: '회차 기록 삭제 성공',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { success: { type: 'boolean', example: true }, episodeRecordId: { type: 'integer', example: 8 } } },
              },
            },
          },
          404: { description: '회차 기록을 찾을 수 없음' },
          500: { description: '서버 오류' },
        },
      },
    },
  },
  components: {
    schemas: {
      Emotion: {
        type: 'object',
        description: '회차 기록에 사용되는 감정 칩',
        properties: {
          emotionId: { type: 'integer', example: 1 },
          emotionName: { type: 'string', example: '설레요' },
          chipImageUrl: { type: 'string', nullable: true },
          displayOrder: { type: 'integer', example: 1, description: '화면에 놓는 순서(1부터). 목록은 이 순서로 정렬되어 온다.' },
        },
      },
      ContentSummary: {
        type: 'object',
        description: '컨텐츠 목록에서 사용되는 요약 정보',
        properties: {
          contentId: { type: 'integer', example: 1, description: '앱 DB 기준 컨텐츠 ID' },
          tmdbId: { type: 'integer', example: 496243, description: 'TMDB 컨텐츠 ID' },
          title: { type: 'string', example: '기생충' },
          contentType: { type: 'string', enum: ['MOVIE', 'DRAMA'], example: 'MOVIE' },
          releaseYear: { type: 'integer', nullable: true, example: 2019 },
          genre: { type: 'string', nullable: true, example: 'Comedy, Thriller' },
          genres: { type: 'string', nullable: true, example: 'Comedy, Thriller' },
          overview: { type: 'string', example: '가난한 기택 가족이 부유한 박사장 가족 집에 들어가며 벌어지는 이야기.' },
          posterUrl: { type: 'string', nullable: true },
          popularity: { type: 'number', nullable: true, example: 87.5 },
          voteAverage: { type: 'number', nullable: true, example: 8.5 },
        },
      },
      HomeContentSummary: {
        type: 'object',
        description: '홈 화면 추천 및 신규 컨텐츠 카드 요약 정보',
        properties: {
          contentId: { type: 'integer', example: 2 },
          title: { type: 'string', example: '추천 영화' },
          posterUrl: { type: 'string', nullable: true, example: 'https://example.com/recommended-movie.jpg' },
          contentType: { type: 'string', enum: ['MOVIE', 'DRAMA'], example: 'MOVIE' },
          releaseYear: { type: 'integer', nullable: true, example: 2024 },
          genre: { type: 'string', nullable: true, example: 'Action, Comedy' },
          genres: { type: 'string', nullable: true, example: 'Action, Comedy' },
          detailPath: { type: 'string', example: '/api/contents/MOVIE/2/detail' },
        },
      },
      HomeRecommendationSource: {
        type: 'string',
        enum: ['ALGORITHM', 'ONBOARDING_PREFERENCE', 'POPULAR_FALLBACK', 'EMPTY', 'RECORD', 'INTERESTED_SIMILAR'],
        description: 'ALGORITHM은 예약값(현재 미사용). RECORD는 기록 기반 추천용으로 추가된 값이며 기준 확정 전이라 현재는 오지 않습니다. INTERESTED_SIMILAR는 온보딩에서 좋아한 작품과 비슷한 작품입니다(2026-10-21 추가). 카드의 recommendationSource에는 EMPTY가 오지 않습니다. 모르는 값은 인기 추천처럼 처리합니다.',
      },
      HomeRecommendedContent: {
        description: '홈 추천 카드. HomeContentSummary에 추천 정보가 더해집니다.',
        allOf: [
          { $ref: '#/components/schemas/HomeContentSummary' },
          {
            type: 'object',
            properties: {
              tmdbId: { type: 'integer', nullable: true, example: 1001 },
              releaseDate: { type: 'string', format: 'date', nullable: true, example: '2024-05-01' },
              overview: { type: 'string', nullable: true, description: '최대 80자로 자른 줄거리' },
              popularity: { type: 'number', nullable: true, example: 87.5 },
              voteAverage: { type: 'number', nullable: true, example: 8.1 },
              recommendationSource: { type: 'string', enum: ['ALGORITHM', 'ONBOARDING_PREFERENCE', 'POPULAR_FALLBACK', 'RECORD', 'INTERESTED_SIMILAR'] },
              reason: { type: 'string', nullable: true, description: '추천 이유. 예: "좋아하신 기생충과 비슷해요", "선호 장르: 액션", "구독 중인 OTT에서 볼 수 있어요". 인기 대체는 null', example: '선호 장르: 액션' },
            },
          },
        ],
      },
      HomeRecentRecord: {
        type: 'object',
        nullable: true,
        description: '종류와 관계없이 가장 최근에 작성·수정한 유효 기록 1건 (없으면 null)',
        properties: {
          recordId: { type: 'string', description: 'BIGINT 정밀도를 위한 문자열. recordType과 함께 써야 고유합니다.', example: '18' },
          recordType: { type: 'string', enum: ['OVERALL', 'SCENE', 'EPISODE'] },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time', nullable: true },
          recentRecordAt: { type: 'string', format: 'date-time', description: 'COALESCE(updatedAt, createdAt). 선정·정렬 기준' },
          contentId: { type: 'integer', example: 1 },
          title: { type: 'string' },
          posterUrl: { type: 'string', nullable: true },
          releaseYear: { type: 'integer', nullable: true },
          episodeNumber: { type: 'integer', nullable: true },
          contentType: { type: 'string', enum: ['MOVIE', 'DRAMA'] },
          description: { type: 'string', description: '기록 내용 앞 80자' },
          detailPath: { type: 'string', example: '/api/contents/DRAMA/1/detail' },
        },
      },
      Video: {
        type: 'object',
        description: 'TMDB 공식 YouTube 영상 항목. 열기: appUrlAndroid(iOS는 appUrlIos) 실행을 시도하고 실패하면 webUrl을 엽니다.',
        required: ['key', 'name', 'type', 'official', 'language', 'publishedAt', 'webUrl', 'appUrlIos', 'appUrlAndroid', 'thumbnailUrl', 'videoId', 'title', 'url', 'embedUrl', 'channelTitle', 'source'],
        properties: {
          key: { type: 'string', description: 'YouTube 영상 ID(중복 제거 기준)', example: 'abcdefg1234' },
          name: { type: 'string', example: '메인 예고편' },
          type: { type: 'string', enum: ['Trailer', 'Teaser', 'Clip', 'Featurette'], example: 'Trailer' },
          official: { type: 'boolean', enum: [true], description: '항상 true(공식 영상만 반환)' },
          language: { type: 'string', enum: ['ko', 'en'], example: 'ko' },
          publishedAt: { type: 'string', nullable: true, example: '2026-01-01T00:00:00.000Z' },
          webUrl: { type: 'string', format: 'uri', description: 'https://www.youtube.com/watch?v={key}. App Link/Universal Link라 앱이 있으면 앱, 없으면 브라우저로 열림', example: 'https://www.youtube.com/watch?v=abcdefg1234' },
          appUrlIos: { type: 'string', example: 'youtube://www.youtube.com/watch?v=abcdefg1234' },
          appUrlAndroid: { type: 'string', example: 'vnd.youtube:abcdefg1234' },
          thumbnailUrl: { type: 'string', format: 'uri', example: 'https://img.youtube.com/vi/abcdefg1234/hqdefault.jpg' },
          videoId: { type: 'string', description: '(기존 필드) key와 같은 값', example: 'abcdefg1234' },
          title: { type: 'string', description: '(기존 필드) name과 같은 값', example: '메인 예고편' },
          url: { type: 'string', format: 'uri', description: '(기존 필드) webUrl과 같은 값', example: 'https://www.youtube.com/watch?v=abcdefg1234' },
          embedUrl: { type: 'string', format: 'uri', example: 'https://www.youtube.com/embed/abcdefg1234' },
          channelTitle: { type: 'string', nullable: true, description: '(기존 필드) 항상 null' },
          source: { type: 'string', enum: ['TMDB'] },
        },
      },
      VideoListSource: {
        type: 'string',
        enum: ['TMDB', 'NONE'],
        description: '영상 목록 출처. TMDB=공식 TMDB 영상이 1개 이상, NONE=공식 영상 없음(videos는 빈 배열). YouTube 검색 대체는 2026-10-20에 제거되어 YOUTUBE* 값은 더 이상 오지 않습니다.',
        example: 'TMDB',
      },
      ContentDetail: {
        type: 'object',
        description: '컨텐츠 상세 정보 (페이지 전체 데이터용)',
        properties: {
          contentId: { type: 'integer', description: '앱 DB 기준 컨텐츠 ID. 기록 API에서 이 ID를 사용', example: 1 },
          tmdbId: { type: 'integer', description: 'TMDB 컨텐츠 ID', example: 496243 },
          title: { type: 'string', example: '기생충' },
          contentType: { type: 'string', enum: ['MOVIE', 'DRAMA'], example: 'MOVIE' },
          watchGrade: { type: 'string', nullable: true, description: '시청 등급 원문(ageRating.raw와 같은 값). KR 우선, 없으면 US', example: '15' },
          ageRating: {
            type: 'object', nullable: true, description: '연령 등급. KR → US 순으로 찾고 둘 다 없으면 null',
            properties: {
              code: { type: 'string', enum: ['ALL', '12', '15', '19', 'UNKNOWN'], description: '내부 등급. 매핑에 없는 원문은 UNKNOWN' },
              source: { type: 'string', enum: ['KR', 'US'] },
              raw: { type: 'string', description: 'TMDB 원문 등급', example: '15' },
            },
            example: { code: '15', source: 'KR', raw: '15' },
          },
          releaseDate: { type: 'string', nullable: true, example: '2019-05-30' },
          releaseYear: { type: 'integer', nullable: true, example: 2019 },
          posterUrl: { type: 'string', nullable: true },
          backdropUrl: { type: 'string', nullable: true },
          overview: { type: 'string', nullable: true, description: '줄거리. 없으면 null' },
          popularity: { type: 'number', nullable: true },
          voteAverage: { type: 'number', nullable: true },
          voteCount: { type: 'integer', nullable: true },
          originalTitle: { type: 'string', nullable: true },
          originalLanguage: { type: 'string', nullable: true, example: 'ko' },
          productionCountries: { type: 'array', items: { type: 'object' } },
          numberOfSeasons: { type: 'integer', nullable: true, description: '드라마 전용' },
          numberOfEpisodes: { type: 'integer', nullable: true, description: '드라마 전용' },
          seasons: {
            type: 'array', description: '드라마 시즌 목록(시즌 번호순, season 0 스페셜 제외). 영화는 []',
            items: {
              type: 'object',
              properties: {
                seasonId: { type: 'integer' },
                seasonNumber: { type: 'integer', example: 1 },
                name: { type: 'string', nullable: true, example: '시즌 1' },
                episodeCount: { type: 'integer', example: 16 },
                overview: { type: 'string', nullable: true },
                airDate: { type: 'string', nullable: true },
                posterUrl: { type: 'string', nullable: true },
              },
            },
          },
          totalEpisodes: { type: 'integer', nullable: true, description: '통산 회차 수(seasons[].episodeCount 합계, seasons가 없으면 numberOfEpisodes). 회차 기록 번호는 1..totalEpisodes. 영화·정보 없음은 null', example: 16 },
          overviewLanguage: { type: 'string', enum: ['ko', 'en'], nullable: true, description: 'overview 언어. 한국어가 없어 영어로 대체되면 en, 둘 다 없으면 null' },
          genres: { type: 'array', items: { type: 'object' } },
          homepage: { type: 'string', nullable: true },
          runtime: { type: 'integer', nullable: true, description: '영화 상영 시간(분). 드라마는 null(회차별은 episodes[].runtime)' },
          episodeRunTime: { type: 'array', items: { type: 'integer' }, description: '드라마 회차당 분수(TMDB 대표값, 회차별 아님). episodes[].runtime이 null일 때 참고용' },
          episodes: {
            type: 'array',
            description: '드라마 회차 목록(통산 번호순, seasons[].episodeCount 기준이라 길이 = totalEpisodes). 통산 번호 ↔ (시즌, 화) 매핑과 회차별 러닝타임. TMDB /tv/{id}/season/{n}에서 시즌별로 가져오며(12시간 캐시, 최대 30시즌), 시즌 조회가 실패했거나 TMDB에 값이 없으면 그 회차의 runtime은 null. 영화·시즌 정보 없음은 []',
            items: {
              type: 'object',
              required: ['absoluteNumber', 'seasonNumber', 'episodeNumber', 'runtime'],
              properties: {
                absoluteNumber: { type: 'integer', description: '통산 회차 번호(회차·명장면 기록의 episodeNumber와 같은 값)', example: 21 },
                seasonNumber: { type: 'integer', example: 2 },
                episodeNumber: { type: 'integer', description: '시즌 안에서의 회차 번호', example: 5 },
                runtime: { type: 'integer', nullable: true, description: '러닝타임(분)', example: 62 },
              },
            },
          },
          status: { type: 'string', nullable: true },
          tagline: { type: 'string', nullable: true },
        },
      },
      SimilarContent: {
        type: 'object',
        description: '유사 컨텐츠 요약(TMDB /recommendations, 한국 작품 우선). contentId는 TMDB ID이므로 이동에 쓰지 말고 detailPath(TMDB ID 전용 상세 경로)로 엽니다.',
        properties: {
          contentId: { type: 'integer', description: 'TMDB 컨텐츠 ID(tmdbId와 같은 값). 내부 ID가 아니므로 이동·기록 API에 쓰지 말 것', example: 27205 },
          tmdbId: { type: 'integer', description: 'TMDB 컨텐츠 ID', example: 27205 },
          detailPath: { type: 'string', description: '이 작품을 여는 경로. GET /api/contents/tmdb/{contentType}/{tmdbId}/detail', example: '/api/contents/tmdb/MOVIE/27205/detail' },
          title: { type: 'string', example: '인셉션' },
          contentType: { type: 'string', enum: ['MOVIE', 'DRAMA'] },
          releaseDate: { type: 'string', nullable: true },
          releaseYear: { type: 'integer', nullable: true },
          posterUrl: { type: 'string', nullable: true },
          backdropUrl: { type: 'string', nullable: true },
          overview: { type: 'string' },
          popularity: { type: 'number', nullable: true },
          voteAverage: { type: 'number', nullable: true },
        },
      },
      SceneRecord: {
        type: 'object',
        description: '명장면 기록',
        properties: {
          sceneRecordId: { type: 'integer', example: 10 },
          userId: { type: 'integer', example: 1 },
          contentId: { type: 'integer', example: 1 },
          episodeNumber: { type: 'integer', nullable: true, description: '회차 번호 (드라마)', example: 1 },
          sceneTitle: { type: 'string', description: '장면 제목', example: '엔딩 장면' },
          sceneTime: { type: 'integer', description: '장면 시작 시각 (초)', example: 3600 },
          sceneEndTime: { type: 'integer', nullable: true, description: '장면 종료 시각(초). 선택, sceneTime 이상. 없으면 null (2026-10-21 추가)', example: 3690 },
          imageUrl: { type: 'string', nullable: true, description: '캡처 이미지 URL' },
          oneLineReview: { type: 'string', nullable: true, description: '한줄 감상', example: '가장 기억에 남는 장면' },
          displayOrder: { type: 'integer', nullable: true, description: '사용자가 드래그로 정한 순서(0이 맨 앞). 작품의 순서를 정한 적 없으면 null. 순서를 정한 작품에 새로 만든 명장면은 MAX+1(맨 뒤). 목록은 displayOrder 오름차순, null은 뒤에 최신순 (2026-10-26 추가)', example: 0 },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
        },
      },
      OverallReviewRecord: {
        type: 'object',
        description: '총평 기록',
        properties: {
          overallReviewId: { type: 'integer', example: 5 },
          userId: { type: 'integer', example: 1 },
          contentId: { type: 'integer', example: 1 },
          reviewText: { type: 'string', description: '감상평 내용', example: '전반적으로 몰입도가 높고 연출이 뛰어난 작품' },
          emotionIds: { type: 'array', items: { type: 'integer', minimum: 1 }, uniqueItems: true, description: '총평에 연결된 감정 ID. 감정이 없으면 빈 배열.', example: [1, 3] },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
        },
      },
      EpisodeRecord: {
        type: 'object',
        description: '회차 기록',
        properties: {
          episodeRecordId: { type: 'integer', example: 8 },
          userId: { type: 'integer', example: 1 },
          contentId: { type: 'integer', example: 1 },
          episodeNumber: { type: 'integer', description: '회차 번호', example: 3 },
          reviewText: { type: 'string', description: '회차 감상 내용', example: '3화 반전이 인상적' },
          emotionIds: { type: 'array', description: '선택된 감정 칩 ID 목록', items: { type: 'integer' }, example: [1, 3] },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
        },
      },
      RecordedContent: {
        type: 'object',
        description: '기록이 있는 컨텐츠 정보',
        properties: {
          contentId: { type: 'integer', example: 1 },
          tmdbId: { type: 'integer', example: 496243 },
          title: { type: 'string', example: '기생충' },
          contentType: { type: 'string', enum: ['MOVIE', 'DRAMA'] },
          releaseYear: { type: 'integer', nullable: true, example: 2019 },
          overview: { type: 'string' },
          posterUrl: { type: 'string', nullable: true },
          totalRecordCount: { type: 'integer', description: '전체 기록 수', example: 3 },
          overallReviewCount: { type: 'integer', description: '총평 수', example: 1 },
          sceneRecordCount: { type: 'integer', description: '명장면 기록 수', example: 1 },
          episodeRecordCount: { type: 'integer', description: '회차 기록 수', example: 1 },
          latestRecordAt: { type: 'string', format: 'date-time', description: '가장 최근 기록 시각' },
        },
      },
      WatchStatusValue: {
        type: 'string',
        description: '시청 상태 값',
        enum: ['WANT_TO_WATCH', 'WATCHING', 'WATCHED', 'DROPPED', 'NOT_INTERESTED'],
        example: 'WATCHING',
      },
    },
    parameters: {
      contentId: { name: 'contentId', in: 'path', required: true, description: '앱 DB 컨텐츠 ID', schema: { type: 'integer', example: 1 } },
      sceneRecordId: { name: 'sceneRecordId', in: 'path', required: true, description: '명장면 기록 ID', schema: { type: 'integer', example: 1 } },
      overallReviewId: { name: 'overallReviewId', in: 'path', required: true, description: '총평 ID', schema: { type: 'integer', example: 1 } },
      episodeRecordId: { name: 'episodeRecordId', in: 'path', required: true, description: '회차 기록 ID', schema: { type: 'integer', example: 1 } },
      userId: { name: 'userId', in: 'query', required: false, description: '사용자 ID (선택)', schema: { type: 'integer', example: 1 } },
      page: { name: 'page', in: 'query', required: false, description: '페이지 번호 (0부터 시작)', schema: { type: 'integer', default: 0 } },
      size: { name: 'size', in: 'query', required: false, description: '페이지당 항목 수 (최대 100)', schema: { type: 'integer', default: 20 } },
    },
    requestBodies: {
      SceneRecord: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['userId', 'sceneTitle', 'sceneTime'],
              properties: {
                userId: { type: 'integer', example: 1, description: '사용자 ID' },
                episodeNumber: { type: 'integer', nullable: true, example: 1, description: '회차 번호 (드라마, 선택)' },
                sceneTitle: { type: 'string', example: '엔딩 장면', description: '장면 제목' },
                sceneTime: { type: 'integer', example: 3600, description: '장면 시작 시각 (초)' },
                sceneEndTime: { type: 'integer', nullable: true, example: 3690, description: '장면 종료 시각(초). 선택, sceneTime 이상. 없으면 null (2026-10-21 추가). sceneTime보다 작으면 400 INVALID_REQUEST' },
                imageUrl: { type: 'string', nullable: true, description: '캡처 이미지 URL (선택)' },
                oneLineReview: { type: 'string', nullable: true, example: '가장 기억에 남는 장면', description: '한줄 감상 (선택)' },
              },
            },
          },
        },
      },
      SceneRecordPatch: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              description: '수정할 필드를 하나 이상 포함',
              properties: {
                episodeNumber: { type: 'integer', nullable: true, description: '회차 번호' },
                sceneTitle: { type: 'string', description: '장면 제목' },
                sceneTime: { type: 'integer', description: '장면 시작 시각 (초). 생략하면 기존 값 유지' },
                sceneEndTime: { type: 'integer', nullable: true, description: '장면 종료 시각(초). 생략하면 유지, null이면 삭제. 저장될 종료 시각이 시작 시각보다 작으면 400 INVALID_REQUEST(한쪽만 보내면 저장된 값과 비교)' },
                imageUrl: { type: 'string', nullable: true, description: '캡처 이미지 URL' },
                oneLineReview: { type: 'string', nullable: true, description: '한줄 감상' },
                displayOrder: { type: 'integer', nullable: true, minimum: 0, description: '드래그 정렬 순서(0이 맨 앞), null이면 해제. displayOrder만 보내면 updatedAt이 바뀌지 않아 홈 "최근 기록"에 영향이 없다. 0 이상 정수가 아니면 400 INVALID_REQUEST' },
              },
            },
          },
        },
      },
      OverallReview: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['userId', 'reviewText'],
              properties: {
                userId: { type: 'integer', example: 1, description: '사용자 ID' },
                reviewText: { type: 'string', example: '전체적으로 인상적인 작품이었습니다.', description: '총평 내용' },
                emotionIds: { type: 'array', items: { type: 'integer', minimum: 1 }, uniqueItems: true, example: [1, 3], description: '선택 항목. 생략 또는 빈 배열은 감정 없음.' },
              },
            },
          },
        },
      },
      OverallReviewPatch: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['reviewText'],
              description: 'emotionIds를 생략하면 기존 감정을 유지하고, 빈 배열을 보내면 전체 해제합니다.',
              properties: {
                reviewText: { type: 'string', example: '수정된 총평 내용입니다.', description: '수정할 총평 내용' },
                emotionIds: { type: 'array', items: { type: 'integer', minimum: 1 }, uniqueItems: true, example: [2], description: '교체할 감정 ID 목록' },
              },
            },
          },
        },
      },
      EpisodeRecord: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['userId', 'episodeNumber', 'reviewText'],
              properties: {
                userId: { type: 'integer', example: 1, description: '사용자 ID' },
                episodeNumber: { type: 'integer', example: 3, description: '회차 번호' },
                reviewText: { type: 'string', example: '3화 반전 장면이 압권', description: '회차 감상 내용' },
                emotionIds: { type: 'array', items: { type: 'integer' }, example: [1, 3], description: '감정 칩 ID 목록 (선택)' },
              },
            },
          },
        },
      },
      EpisodeRecordPatch: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              description: '수정할 필드를 하나 이상 포함. emotionIds 전달 시 기존 감정 전체 교체',
              properties: {
                episodeNumber: { type: 'integer', description: '회차 번호' },
                reviewText: { type: 'string', description: '감상 내용' },
                emotionIds: { type: 'array', items: { type: 'integer' }, example: [2], description: '감정 칩 ID 목록 (빈 배열 시 전체 삭제)' },
              },
            },
          },
        },
      },
      WatchStatus: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['userId', 'status'],
              properties: {
                userId: { type: 'integer', example: 1, description: '사용자 ID' },
                status: {
                  oneOf: [
                    { $ref: '#/components/schemas/WatchStatusValue' },
                    { type: 'string', description: '한글 시청 상태', enum: ['보고싶어요', '보는 중', '다 봄', '하차', '관심없음'], example: '보는 중' },
                  ],
                  description: '시청 상태 (영문 또는 한글 입력 가능)',
                },
              },
            },
          },
        },
      },
    },
  },
};

const auth = require('./authSwagger');
swaggerSpec.tags.push({name:'인증·회원',description:'휴대전화 인증 및 소셜 계정 인증·회원 관리'});
Object.assign(swaggerSpec.paths,auth.paths);
swaggerSpec.tags.push({name:'즐겨찾기',description:'TMDB 식별자를 사용하는 내 즐겨찾기 관리'});
Object.assign(swaggerSpec.paths,require('./favoriteSwagger'));
swaggerSpec.components ||= {};
swaggerSpec.components.schemas = {...swaggerSpec.components.schemas,...auth.schemas};
swaggerSpec.components.securitySchemes = {...swaggerSpec.components.securitySchemes,bearerAuth:{type:'http',scheme:'bearer',bearerFormat:'JWT'}};
require('./authorizationSwagger')(swaggerSpec);
const { imageSwaggerPaths, imageSwaggerComponents } = require('./imageSwagger');
swaggerSpec.tags.push({ name: 'S3 이미지', description: '개발용 명장면 이미지 API' });
Object.assign(swaggerSpec.paths, imageSwaggerPaths);
Object.assign(swaggerSpec.components.securitySchemes, imageSwaggerComponents.securitySchemes);
Object.assign(swaggerSpec.components.schemas, imageSwaggerComponents.schemas);
module.exports = swaggerSpec;
const chat = require('./chatSwagger');
swaggerSpec.tags.push({name:'챗봇',description:'JWT 인증 기반 콘텐츠 추천 대화'});
Object.assign(swaggerSpec.paths,chat.paths);
Object.assign(swaggerSpec.components.schemas,chat.schemas);
const onboarding = require('./onboardingSwagger');
swaggerSpec.tags.push({ name: '온보딩', description: '내 온보딩 취향 및 선택지 조회·관리' });
Object.assign(swaggerSpec.paths, onboarding.paths);
Object.assign(swaggerSpec.components.schemas, onboarding.schemas);

// Verified wire-contract corrections (errors, field rules, missing responses). Runs last.
require('./latestContracts')(swaggerSpec);
swaggerSpec.tags.push({ name: '최근 본 콘텐츠', description: '승인 후 활성화하는 사용자별 작품 열람 이력' });
Object.assign(swaggerSpec.paths, require('./recentContentSwagger').paths);

// Front-end guide (page header + per-operation call timing). Documentation only. Runs last.
require('./frontGuide')(swaggerSpec);
