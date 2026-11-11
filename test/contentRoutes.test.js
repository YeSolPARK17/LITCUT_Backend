const assert = require('node:assert/strict');
const test = require('node:test');

const appPath = require.resolve('../app');
const controllerPath = require.resolve('../controllers/contentController');
const routesPath = require.resolve('../routes/contentRoutes');
const dbPath = require.resolve('../config/db');
const homeServicePath = require.resolve('../services/homeService');
const homeRepositoryPath = require.resolve('../repositories/homeRepository');
// The home adapter memoizes the onboarding repository, which captures config/db at load time.
const homeOnboardingAdapterPath = require.resolve('../services/homeOnboardingAdapter');
const onboardingRepositoryPath = require.resolve('../repositories/onboardingRepository');
const tmdbPath = require.resolve('../services/tmdbClient');
const authenticatePath = require.resolve('../middleware/authenticate');
const realAuthenticate = require('../middleware/authenticate');
const securityPath = require.resolve('../config/security');

const clearAppModules = () => {
  for (const modulePath of [appPath, controllerPath, routesPath, dbPath, homeServicePath, homeRepositoryPath, homeOnboardingAdapterPath, onboardingRepositoryPath, tmdbPath, securityPath]) {
    delete require.cache[modulePath];
  }
};

const loadApp = ({
  dbRows = [],
  totalElements = dbRows.length,
  savedDbContentId = 101,
  queryError = null,
  tmdbContents = [],
  tmdbPageDetail = null,
  overallReviewRows = [],
  sceneRecordRows = [],
  episodeRecordRows = [],
  homeUserRows = [],
  homeRecentRecordRows = [],
  homeRecommendedMovieRows = [],
  homeRecommendedDramaRows = [],
  homePopularMovieRows = [],
  homePopularDramaRows = [],
  homeNewRows = [],
  contentSchemaRows = [
    { table_name: 'content', column_name: 'content_id' },
    { table_name: 'content', column_name: 'tmdb_id' },
    { table_name: 'content', column_name: 'title' },
    { table_name: 'content', column_name: 'content_type' },
    { table_name: 'content', column_name: 'release_year' },
    { table_name: 'content', column_name: 'overview' },
    { table_name: 'content', column_name: 'poster_url' },
    { table_name: 'content', column_name: 'created_at' },
    { table_name: 'content', column_name: 'deleted_at' },
  ],
} = {}) => {
  clearAppModules();

  const queryCalls = [];
  const pool = {
    query: async (sql, params = []) => {
      queryCalls.push({ sql, params });

      if (queryError) {
        throw queryError;
      }

      if (sql.includes('information_schema.columns')) {
        return [contentSchemaRows];
      }

      if (sql.includes('COUNT(*)')) {
        return [[{ totalElements }]];
      }

      if (sql.includes('SELECT content_id') && sql.includes('tmdb_id = ?') && !sql.includes(' OR ')) {
        return [[{ content_id: savedDbContentId }]];
      }

      if (sql.includes('INSERT INTO content')) {
        return [{ insertId: savedDbContentId }];
      }

      if (sql.includes('FROM `user`')) {
        return [homeUserRows];
      }

      if (sql.includes('FROM recommendation') && params.includes('MOVIE')) {
        return [homeRecommendedMovieRows];
      }

      if (sql.includes('FROM recommendation') && params.includes('DRAMA')) {
        return [homeRecommendedDramaRows];
      }

      if (sql.includes('ORDER BY c.popularity DESC, c.vote_average DESC, c.release_year DESC') && params.includes('MOVIE')) {
        return [homePopularMovieRows];
      }

      if (sql.includes('ORDER BY c.popularity DESC, c.vote_average DESC, c.release_year DESC') && params.includes('DRAMA')) {
        return [homePopularDramaRows];
      }

      if (sql.includes('LEFT JOIN user_content_status') && params.includes('MOVIE')) {
        return [homePopularMovieRows];
      }

      if (sql.includes('LEFT JOIN user_content_status') && params.includes('DRAMA')) {
        return [homePopularDramaRows];
      }

      if (sql.includes('ORDER BY c.created_at DESC')) {
        return [homeNewRows];
      }

      if (sql.includes('UNION ALL') && sql.includes('overall_review') && sql.includes('scene_record') && sql.includes('episode_record')) {
        return [homeRecentRecordRows];
      }

      if (sql.includes('overall_review')) {
        return [overallReviewRows];
      }

      if (sql.includes('scene_record')) {
        return [sceneRecordRows];
      }

      if (sql.includes('episode_record')) {
        return [episodeRecordRows];
      }

      return [dbRows];
    },
    execute: async () => [{ insertId: 1 }],
  };

  const fakeAuthenticate = realAuthenticate.createAuthenticate(() => ({authenticate: async token => {
    if (!/^test-user-(7|1)$/.test(token)) throw Object.assign(new Error('Authentication required'),{name:'AuthError',status:401,code:'AUTHENTICATION_REQUIRED'});
    return {id:token.slice(10)};
  }}));
  fakeAuthenticate.createAuthenticate = realAuthenticate.createAuthenticate;
  require.cache[authenticatePath] = {exports:fakeAuthenticate};
  require.cache[dbPath] = { exports: pool };
  require.cache[tmdbPath] = {
    exports: {
      getContentDetailsFromTmdb: async () => ({ content: {} }),
      getContentPageDetailFromTmdb: async () => tmdbPageDetail || ({
        content: {
          contentId: 496243,
          title: 'Parasite',
          contentType: 'MOVIE',
          watchGrade: '15',
          releaseDate: '2019-05-30',
          releaseYear: 2019,
          overview: 'overview',
        },
        watchProviders: [],
        casts: [],
        videos: [],
        source: 'TMDB',
      }),
      getContentsFromTmdb: async ({ page, size }) => ({
        contents: tmdbContents,
        page,
        size,
        totalElements: tmdbContents.length,
        totalPages: tmdbContents.length > 0 ? 1 : 0,
      }),
      getVideosFromTmdb: async () => ({ videos: [], source: 'TMDB' }),
    },
  };

  return {
    app: (() => { const app=require('../app'); require.cache[authenticatePath]={exports:realAuthenticate}; return app; })(),
    queryCalls,
  };
};

const requestJson = async (app, path, options = {}) => {
  if (/\/api\/(home|contents\/(MOVIE|DRAMA)\/[^/]+\/me)/.test(path)) options = {...options,headers:{Authorization: path.includes('userId=1') ? 'Bearer test-user-1' : 'Bearer test-user-7',...options.headers}};
  const server = await new Promise((resolve) => {
    const listeningServer = app.listen(0, '127.0.0.1', () => resolve(listeningServer));
  });

  try {
    const address = server.address();
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, options);
    const body = await response.json();

    return {
      status: response.status,
      headers: response.headers,
      body,
    };
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
};

test('malformed JSON returns 400 without parser internals', async () => {
  const { app, queryCalls } = loadApp();
  const response = await requestJson(app, '/api/contents/25/user-state', {
    method:'PUT',headers:{'Content-Type':'application/json',Authorization:'Bearer test-user-7'},body:'{"secret":',
  });
  assert.equal(response.status,400);
  assert.equal(response.body.code,'INVALID_JSON');
  assert(!JSON.stringify(response.body).includes('secret'));
  assert.equal(queryCalls.length,0);
});

test('canonical OTT tables apply platform filtering to both rows and counts', async () => {
  const { app, queryCalls } = loadApp({ dbRows: [{ content_id: 1, title: 'Fixture' }], contentSchemaRows: [
    { table_name: 'content', column_name: 'content_id' },
    { table_name: 'content_ott', column_name: 'content_id' },
    { table_name: 'content_ott', column_name: 'ott_id' },
    { table_name: 'ott_provider', column_name: 'ott_id' },
    { table_name: 'ott_provider', column_name: 'ott_name' },
  ] });
  const result = await requestJson(app, '/api/contents?platform=Netflix');
  assert.equal(result.status, 200);
  const filtered = queryCalls.filter(({ sql }) => sql.includes('FROM content c'));
  assert.equal(filtered.length, 2);
  for (const { sql, params } of filtered) {
    assert.match(sql, /INNER JOIN ott_provider op ON op.ott_id = co.ott_id/);
    assert.match(sql, /op.ott_name = \?/);
    assert(params.includes('Netflix'));
  }
});

test('콘텐츠 목록을 정상 조회한다', async () => {
  const { app } = loadApp({
    dbRows: [
      {
        content_id: 1,
        tmdb_id: 496243,
        title: 'Parasite',
        content_type: 'MOVIE',
        release_year: 2019,
        overview: 'overview',
        poster_url: 'https://example.com/poster.jpg',
      },
    ],
  });

  const response = await requestJson(app, '/api/contents');

  assert.equal(response.status, 200);
  assert.equal(response.body.source, 'DB');
  assert.equal(response.body.contents.length, 1);
  assert.equal(response.body.contents[0].title, 'Parasite');
  assert.equal(response.body.page, 0);
  assert.equal(response.body.size, 20);
  assert.equal(response.body.sort, 'latest');
});

test('검색 결과가 없으면 빈 목록을 반환한다', async () => {
  const { app } = loadApp();

  const response = await requestJson(app, '/api/contents?query=notfound');

  assert.equal(response.status, 200);
  assert.deepEqual(response.body.contents, []);
  assert.equal(response.body.totalElements, 0);
  assert.equal(response.body.totalPages, 0);
});

test('페이지네이션 값을 적용한다', async () => {
  const { app, queryCalls } = loadApp({
    dbRows: [
      {
        content_id: 3,
        tmdb_id: 3,
        title: 'Third',
        content_type: 'DRAMA',
        release_year: 2024,
        overview: null,
        poster_url: null,
      },
    ],
    totalElements: 21,
  });

  const response = await requestJson(app, '/api/contents?page=2&size=10');
  const listQuery = queryCalls.find((call) => !call.sql.includes('COUNT(*)') && !call.sql.includes('information_schema.columns'));

  assert.equal(response.status, 200);
  assert.equal(response.body.page, 2);
  assert.equal(response.body.size, 10);
  assert.equal(response.body.totalPages, 3);
  assert.deepEqual(listQuery.params.slice(-2), [10, 20]);
});

test('검색어와 필터와 정렬 값을 쿼리에 적용한다', async () => {
  const { app, queryCalls } = loadApp({
    dbRows: [
      {
        content_id: 2,
        tmdb_id: 2,
        title: 'Alien',
        content_type: 'MOVIE',
        release_year: 1979,
        overview: '',
        poster_url: null,
      },
    ],
  });

  const response = await requestJson(app, '/api/contents?query=alien&contentType=MOVIE&releaseYear=1979&sort=title');
  const listQuery = queryCalls.find((call) => !call.sql.includes('COUNT(*)') && !call.sql.includes('information_schema.columns'));

  assert.equal(response.status, 200);
  assert.equal(response.body.sort, 'title');
  assert.match(listQuery.sql, /title LIKE \?/);
  assert.match(listQuery.sql, /content_type = \?/);
  assert.match(listQuery.sql, /release_year = \?/);
  assert.match(listQuery.sql, /ORDER BY c\.title ASC/);
  assert.deepEqual(listQuery.params.slice(0, 3), ['%alien%', 'MOVIE', 1979]);
});

test('콘텐츠 검색은 장르, 플랫폼, 인기순, 무한스크롤 메타를 지원한다', async () => {
  const { app, queryCalls } = loadApp({
    dbRows: [
      {
        content_id: 8,
        tmdb_id: 8,
        title: 'Popular Drama',
        content_type: 'DRAMA',
        release_date: '2024-01-01',
        release_year: 2024,
        genres: 'Drama, Mystery',
        overview: '',
        poster_url: null,
        popularity: 99.5,
        vote_average: 8.8,
      },
    ],
    totalElements: 11,
    contentSchemaRows: [
      { table_name: 'content', column_name: 'content_id' },
      { table_name: 'content', column_name: 'tmdb_id' },
      { table_name: 'content', column_name: 'title' },
      { table_name: 'content', column_name: 'content_type' },
      { table_name: 'content', column_name: 'release_date' },
      { table_name: 'content', column_name: 'release_year' },
      { table_name: 'content', column_name: 'overview' },
      { table_name: 'content', column_name: 'poster_url' },
      { table_name: 'content', column_name: 'popularity' },
      { table_name: 'content', column_name: 'vote_average' },
      { table_name: 'content', column_name: 'deleted_at' },
      { table_name: 'content', column_name: 'created_at' },
      { table_name: 'content', column_name: 'genres' },
      { table_name: 'content', column_name: 'watch_providers' },
    ],
  });

  const response = await requestJson(app, '/api/contents?query=popular&contentType=DRAMA&releaseYear=2024&genre=Drama&platform=Netflix&sort=popularity&page=1&size=10');
  const listQuery = queryCalls.find((call) => !call.sql.includes('COUNT(*)') && !call.sql.includes('information_schema.columns'));

  assert.equal(response.status, 200);
  assert.equal(response.body.contents[0].genre, 'Drama', 'genre is the representative genre (first of genres)');
  assert.equal(response.body.contents[0].genres, 'Drama, Mystery');
  assert.equal(response.body.contents[0].popularity, 99.5);
  assert.equal(response.body.contents[0].voteAverage, 8.8);
  assert.equal(response.body.hasNext, false);
  assert.equal(response.body.filters.genre, 'Drama');
  assert.equal(response.body.filters.platform, 'Netflix');
  assert.match(listQuery.sql, /c\.genres LIKE \?/);
  assert.match(listQuery.sql, /c\.watch_providers LIKE \?/);
  assert.match(listQuery.sql, /ORDER BY c\.popularity DESC/);
  assert.deepEqual(listQuery.params.slice(0, 5), ['%popular%', 'DRAMA', 2024, '%Drama%', '%Netflix%']);
});

test('콘텐츠 자동완성은 제목 제안을 반환한다', async () => {
  const { app, queryCalls } = loadApp({
    dbRows: [
      {
        content_id: 1,
        title: 'Parasite',
        content_type: 'MOVIE',
        release_year: 2019,
        poster_url: 'https://example.com/poster.jpg',
      },
    ],
  });

  const response = await requestJson(app, '/api/contents/autocomplete?query=para&contentType=MOVIE');
  const autocompleteQuery = queryCalls.find((call) => call.sql.includes('CASE WHEN title LIKE ?'));

  assert.equal(response.status, 200);
  assert.equal(response.body.query, 'para');
  assert.equal(response.body.suggestions[0].title, 'Parasite');
  assert.deepEqual(autocompleteQuery.params, ['%para%', 'MOVIE', 'para%', 10]);
});

test('잘못된 page, size, filter 값은 통일된 에러 형식으로 응답한다', async () => {
  const { app } = loadApp();

  const cases = [
    ['/api/contents?page=-1', 'INVALID_PAGE'],
    ['/api/contents?size=101', 'INVALID_SIZE'],
    ['/api/contents?contentType=ANIME', 'INVALID_FILTER'],
    ['/api/contents?releaseYear=1800', 'INVALID_FILTER'],
    ['/api/contents?sort=random', 'INVALID_SORT'],
  ];

  for (const [path, code] of cases) {
    const response = await requestJson(app, path);

    assert.equal(response.status, 400);
    assert.equal(response.body.success, false);
    assert.equal(response.body.code, code);
    assert.equal(typeof response.body.message, 'string');
  }
});

for (const contentType of ['MOVIE', 'DRAMA']) {
  for (const status of ['AVAILABLE', 'EMPTY', 'ERROR']) {
    test(`OTT integration: ${contentType} ${status} preserves public metadata policy`, async () => {
      const providers = status === 'AVAILABLE' ? [{providerId:8,name:'Synthetic',logoUrl:null,availabilityType:'flatrate',watchUrl:null,fallbackUrl:null}] : [];
      const {app} = loadApp({
        dbRows:[{content_id:25,tmdb_id:101}],
        tmdbPageDetail:{content:{contentId:101,title:'Synthetic',contentType},watchProviders:[],casts:[],videos:[],similarContents:[],source:'TMDB',ottProviders:providers,ottProvidersStatus:status},
      });
      const response = await requestJson(app, `/api/contents/${contentType}/25/detail`);
      assert.equal(response.status,200);
      assert.equal(response.body.content.contentId,25);
      assert.equal(response.body.content.tmdbId,101);
      assert.equal(response.body.content.contentType,contentType);
      assert.deepEqual(response.body.ottProviders,providers);
      assert.equal(response.body.ottProvidersStatus,status);
      assert.equal(response.body.myRecord,null);
      assert.equal(response.body.userState,null);
      for(const field of ['watchProviders','casts','videos','similarContents','source']) assert(Object.hasOwn(response.body,field));
    });
  }
}

test('detail page API returns all content page data', async () => {
  const { app } = loadApp({
    tmdbPageDetail: {
      content: {
        contentId: 496243,
        title: 'Parasite',
        contentType: 'MOVIE',
        watchGrade: '15',
        releaseDate: '2019-05-30',
        releaseYear: 2019,
        overview: 'overview',
      },
      watchProviders: [
        {
          providerId: 8,
          providerName: 'Netflix',
          logoUrl: 'https://example.com/netflix.png',
          type: 'flatrate',
        },
      ],
      casts: [
        {
          actorName: 'Song Kang-ho',
          characterName: 'Kim Ki-taek',
          profileUrl: 'https://example.com/profile.jpg',
        },
      ],
      videos: [
        {
          videoId: 'abc123',
          title: 'Official Trailer',
          type: 'Trailer',
          official: true,
          embedUrl: 'https://www.youtube.com/embed/abc123',
        },
      ],
      source: 'TMDB',
    },
  });

  const response = await requestJson(app, '/api/contents/MOVIE/496243/detail');

  assert.equal(response.status, 200);
  assert.equal(response.body.content.contentId, 101);
  assert.equal(response.body.content.tmdbId, 496243);
  assert.equal(response.body.content.title, 'Parasite');
  assert.equal(response.body.content.watchGrade, '15');
  assert.equal(response.body.watchProviders[0].providerName, 'Netflix');
  assert.equal(response.body.casts[0].actorName, 'Song Kang-ho');
  assert.equal(response.body.videos[0].embedUrl, 'https://www.youtube.com/embed/abc123');
  assert.equal(response.body.videosSource, 'TMDB');
  assert.equal(response.body.myRecord, null);
});

test('personal detail API returns authenticated user records', async () => {
  const { app, queryCalls } = loadApp({
    dbRows: [
      {
        content_id: 4,
        tmdb_id: 496243,
      },
    ],
    overallReviewRows: [
      {
        overall_review_id: 12,
        review_text: 'Great movie',
        emotion_ids: '2,3',
        updated_at: '2026-05-11T12:00:00.000Z',
      },
    ],
    sceneRecordRows: [
      {
        scene_record_id: 14,
        episode_number: null,
        scene_title: 'Ending scene',
        scene_time: 3600,
        image_url: 'https://example.com/scene.jpg',
        one_line_review: 'Best scene',
        updated_at: '2026-05-11T12:05:00.000Z',
      },
    ],
    episodeRecordRows: [
      {
        episode_record_id: 15,
        episode_number: 1,
        review_text: 'Ending',
        updated_at: '2026-05-11T12:10:00.000Z',
      },
    ],
  });

  const response = await requestJson(app, '/api/contents/MOVIE/4/me');
  const overallReviewQuery = queryCalls.find((call) => call.sql.includes('overall_review'));
  const sceneRecordQuery = queryCalls.find((call) => call.sql.includes('scene_record'));
  const episodeRecordQuery = queryCalls.find((call) => call.sql.includes('episode_record'));

  assert.equal(response.status, 200);
  assert.equal(response.body.contentId, 4);
  assert.equal(response.body.myRecord.overallReview.overallReviewId, 12);
  assert.equal(response.body.myRecord.overallReview.reviewText, 'Great movie');
  assert.deepEqual(response.body.myRecord.overallReview.emotionIds, [2, 3]);
  assert.equal(response.body.myRecord.bestScene.sceneRecordId, 14);
  assert.equal(response.body.myRecord.bestScene.sceneTitle, 'Ending scene');
  assert.equal(response.body.myRecord.bestScene.oneLineReview, 'Best scene');
  assert.equal(response.body.myRecord.latestEpisodeReview.episodeRecordId, 15);
  assert.equal(response.body.myRecord.latestEpisodeReview.reviewText, 'Ending');
  assert.deepEqual(overallReviewQuery.params, ['7', 4]);
  assert.deepEqual(sceneRecordQuery.params, ['7', 4]);
  assert.deepEqual(episodeRecordQuery.params, ['7', 4]);
});

test('detail page API returns empty arrays and null profile when optional TMDB data is missing', async () => {
  const { app } = loadApp({
    tmdbPageDetail: {
      content: {
        contentId: 76479,
        title: 'The Boys',
        contentType: 'DRAMA',
        watchGrade: null,
        releaseDate: '2019-07-25',
        releaseYear: 2019,
        overview: 'overview',
        posterUrl: null,
        backdropUrl: null,
        genres: [],
        runtime: null,
        episodeRunTime: [60],
      },
      watchProviders: [],
      casts: [
        {
          actorName: 'Karl Urban',
          characterName: 'Billy Butcher',
          profileUrl: null,
        },
      ],
      videos: [],
      source: 'TMDB',
    },
  });

  const response = await requestJson(app, '/api/contents/DRAMA/76479/detail');

  assert.equal(response.status, 200);
  assert.deepEqual(response.body.watchProviders, []);
  assert.equal(response.body.casts[0].profileUrl, null);
  assert.deepEqual(response.body.videos, []);
  assert.equal(response.body.myRecord, null);
  assert.deepEqual(response.body.content.episodeRunTime, [60]);
});

test('TMDB-ID detail route is mounted, public, and links similar contents to itself', async () => {
  const { app, queryCalls } = loadApp({
    savedDbContentId: 4,
    tmdbPageDetail: {
      content: { contentId: 94796, title: '사랑의 불시착', contentType: 'DRAMA', overview: 'overview' },
      watchProviders: [], casts: [], videos: [],
      similarContents: [{ contentId: 93447, title: '유사작', contentType: 'DRAMA' }],
      source: 'TMDB',
    },
  });

  const response = await requestJson(app, '/api/contents/tmdb/DRAMA/94796/detail');

  assert.equal(response.status, 200);
  assert.equal(response.body.content.contentId, 4);
  assert.equal(response.body.content.tmdbId, 94796);
  assert.deepEqual(response.body.similarContents[0], {
    contentId: 93447, title: '유사작', contentType: 'DRAMA', tmdbId: 93447, detailPath: '/api/contents/tmdb/DRAMA/93447/detail',
  });
  // The TMDB-ID route never looks the ID up as an internal content_id.
  assert.ok(!queryCalls.some((call) => call.sql.includes('content_id = ? OR tmdb_id = ?')));

  const invalid = await requestJson(app, '/api/contents/tmdb/DRAMA/abc/detail');
  assert.equal(invalid.status, 400);
});

test('detail page API returns null myRecord when user has no saved records', async () => {
  const { app, queryCalls } = loadApp({
    dbRows: [
      {
        content_id: 4,
        tmdb_id: 76479,
      },
    ],
    overallReviewRows: [],
    episodeRecordRows: [],
  });

  const response = await requestJson(app, '/api/contents/DRAMA/4/me');
  const overallReviewQuery = queryCalls.find((call) => call.sql.includes('overall_review'));
  const episodeRecordQuery = queryCalls.find((call) => call.sql.includes('episode_record'));

  assert.equal(response.status, 200);
  assert.equal(response.body.myRecord, null);
  assert.deepEqual(overallReviewQuery.params, ['7', 4]);
  assert.deepEqual(episodeRecordQuery.params, ['7', 4]);
});

test('detail page API rejects invalid requests', async () => {
  const { app } = loadApp();

  const cases = [
    ['/api/contents/ANIME/496243/detail', 'INVALID_FILTER'],
    ['/api/contents/MOVIE/0/detail', 'INVALID_REQUEST'],
    ['/api/contents/MOVIE/496243/me?userId=abc', 'INVALID_USER_ID'],
  ];

  for (const [path, code] of cases) {
    const response = await requestJson(app, path);

    assert.equal(response.status, 400);
    assert.equal(response.body.success, false);
    assert.equal(response.body.code, code);
  }
});

test('서버 에러도 통일된 에러 형식으로 응답한다', async () => {
  const { app } = loadApp({
    queryError: new Error('database unavailable'),
  });

  const response = await requestJson(app, '/api/contents');

  assert.equal(response.status, 500);
  assert.equal(response.body.success, false);
  assert.equal(response.body.code, 'CONTENT_LOOKUP_ERROR');
  assert.equal(response.body.message, 'The request could not be completed.');
});

test('OpenAPI JSON 문서를 제공한다', async () => {
  const { app } = loadApp();

  const response = await requestJson(app, '/api-docs.json');

  assert.equal(response.status, 200);
  assert.equal(response.body.openapi, '3.0.0');
  assert.equal(response.body.info.title, 'Binge API');
  assert.deepEqual(response.body.components.schemas.OverallReviewRecord.properties.emotionIds.type, 'array');
  assert.ok(response.body.paths['/api/overall-reviews/{overallReviewId}'].get);
  assert.deepEqual(
    response.body.components.requestBodies.OverallReviewPatch.content['application/json'].schema.required,
    undefined, // app PR #36: text is optional; omitted reviewText keeps the stored text
  );
});

test('CORS와 보안 헤더를 응답에 포함한다', async () => {
  const originalCorsOrigins = process.env.CORS_ORIGINS;
  process.env.CORS_ORIGINS = 'http://localhost:5173';

  try {
    const { app } = loadApp();
    const response = await requestJson(app, '/api/contents', {
      headers: {
        Origin: 'http://localhost:5173',
      },
    });

    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), 'http://localhost:5173');
    assert.equal(response.headers.get('access-control-expose-headers'), 'X-Request-Id');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(response.headers.get('cross-origin-opener-policy'), 'same-origin');
  } finally {
    if (originalCorsOrigins === undefined) {
      delete process.env.CORS_ORIGINS;
    } else {
      process.env.CORS_ORIGINS = originalCorsOrigins;
    }
  }
});

test('home view returns user, recent record, recommendations, and new contents', async () => {
  const { app, queryCalls } = loadApp({
    homeUserRows: [
      {
        user_id: 7,
        nickname: 'OO',
      },
    ],
    homeRecentRecordRows: [
      {
        content_id: 1,
        title: 'Name of contents',
        poster_url: 'https://example.com/poster.jpg',
        release_year: 2026,
        episode_number: 8,
        content_type: 'DRAMA',
        description: 'recent review text',
      },
    ],
    homePopularMovieRows: [
      {
        content_id: 2,
        title: 'Recommended Movie',
        poster_url: 'https://example.com/recommended-movie.jpg',
        content_type: 'MOVIE',
        release_year: 2024,
        genres: 'Action, Comedy',
      },
    ],
    homePopularDramaRows: [
      {
        content_id: 4,
        title: 'Recommended Drama',
        poster_url: 'https://example.com/recommended-drama.jpg',
        content_type: 'DRAMA',
        release_year: 2023,
        genres: 'Drama, Mystery',
      },
    ],
    homeNewRows: [
      {
        content_id: 3,
        title: 'New content',
        poster_url: 'https://example.com/new.jpg',
        content_type: 'MOVIE',
        release_year: 2025,
        genres: 'Thriller',
      },
    ],
  });

  const response = await requestJson(app, '/api/home?userId=7');

  assert.equal(response.status, 200);
  assert.equal(response.body.success, true);
  assert.deepEqual(response.body.data.user, { userId: 7, nickname: 'OO' });
  assert.equal(response.body.data.recentRecord.contentId, 1);
  assert.equal(response.body.data.recentRecord.episodeNumber, 8);
  assert.equal(response.body.data.recentRecord.description, 'recent review text');
  assert.equal(response.body.data.recentRecord.detailPath, '/api/contents/DRAMA/1/detail');
  assert.equal(response.body.data.recommendedMovies[0].contentId, 2);
  assert.equal(response.body.data.recommendedMovies[0].genre, 'Action');
  assert.equal(response.body.data.recommendedMovies[0].genres, 'Action, Comedy');
  assert.equal(response.body.data.recommendedMovies[0].detailPath, '/api/contents/MOVIE/2/detail');
  assert.equal(response.body.data.recommendedMovies[0].recommendationSource, 'POPULAR_FALLBACK');
  assert.deepEqual(response.body.data.recommendationSources, {
    recommendedMovies: 'POPULAR_FALLBACK',
    recommendedDramas: 'POPULAR_FALLBACK',
  });
  // Onboarding is mounted in this branch; the mocked DB has no profile row, so the user is REQUIRED.
  assert.equal(response.body.data.onboardingStatus, 'REQUIRED');
  assert.equal(queryCalls.some(({ sql }) => sql.includes('FROM recommendation')), false);
  assert.equal(response.body.data.recommendedDramas[0].contentId, 4);
  assert.equal(response.body.data.recommendedDramas[0].genre, 'Drama');
  assert.equal(response.body.data.recommendedDramas[0].detailPath, '/api/contents/DRAMA/4/detail');
  assert.equal(response.body.data.newContents[0].contentId, 3);
  assert.equal(response.body.data.newContents[0].genre, 'Thriller');
  assert.equal(response.body.data.newContents[0].detailPath, '/api/contents/MOVIE/3/detail');
  assert.equal(queryCalls.length, 6, 'five home queries + one schema detection (once per process)');
});

test('home view rejects invalid userId', async () => {
  const { app } = loadApp();

  const response = await requestJson(app, '/api/home?userId=abc');

  assert.equal(response.status, 400);
  assert.equal(response.body.code, 'INVALID_USER_ID');
});

test('home view returns null recentRecord and falls back to popular contents', async () => {
  const { app } = loadApp({
    homeUserRows: [
      {
        user_id: 1,
        nickname: 'OO',
      },
    ],
    homeRecentRecordRows: [],
    homeRecommendedRows: [],
    homePopularMovieRows: [
      {
        content_id: 4,
        title: 'Popular movie fallback',
        poster_url: 'https://example.com/popular.jpg',
        content_type: 'MOVIE',
        release_year: 2023,
      },
    ],
    homePopularDramaRows: [
      {
        content_id: 5,
        title: 'Popular drama fallback',
        poster_url: 'https://example.com/popular-drama.jpg',
        content_type: 'DRAMA',
        release_year: 2022,
      },
    ],
    homeNewRows: [],
  });

  const response = await requestJson(app, '/api/home?userId=1');

  assert.equal(response.status, 200);
  assert.equal(response.body.data.recentRecord, null);
  assert.equal(response.body.data.recommendedMovies[0].title, 'Popular movie fallback');
  assert.equal(response.body.data.recommendedDramas[0].title, 'Popular drama fallback');
  assert.deepEqual(response.body.data.newContents, []);
});

const ratingSchemaRows = (withVoteCount) => [
  'content_id', 'tmdb_id', 'title', 'content_type', 'release_year', 'overview', 'poster_url',
  'popularity', 'vote_average', 'created_at', 'deleted_at', ...(withVoteCount ? ['vote_count'] : []),
].map((column_name) => ({ table_name: 'content', column_name }));
const ratingRow = { content_id: 7, tmdb_id: 70, title: 'Rated', content_type: 'MOVIE', release_year: 2020, overview: null, poster_url: null, popularity: 1, vote_average: 9.1 };

test('sort=rating leaves out titles under 50 votes in both the list and the count, when vote_count exists', async () => {
  const { app, queryCalls } = loadApp({ dbRows: [ratingRow], contentSchemaRows: ratingSchemaRows(true) });
  const response = await requestJson(app, '/api/contents?sort=rating&contentType=MOVIE');
  const listQuery = queryCalls.find((call) => call.sql.includes('ORDER BY c.vote_average DESC'));
  const countQuery = queryCalls.find((call) => call.sql.includes('COUNT(*) AS totalElements'));

  assert.equal(response.status, 200);
  assert.match(listQuery.sql, /c\.vote_count >= \?/);
  assert.deepEqual(listQuery.params.slice(0, 2), ['MOVIE', 50]);
  assert.match(countQuery.sql, /c\.vote_count >= \?/);
  assert.deepEqual(countQuery.params, ['MOVIE', 50]);
});

test('other sorts (search, popularity, latest) never get the vote floor', async () => {
  for (const path of ['/api/contents?query=rated', '/api/contents?sort=popularity', '/api/contents?sort=latest', '/api/contents?sort=title']) {
    const { app, queryCalls } = loadApp({ dbRows: [ratingRow], contentSchemaRows: ratingSchemaRows(true) });
    const response = await requestJson(app, path);
    assert.equal(response.status, 200, path);
    assert.ok(queryCalls.every((call) => !call.sql.includes('vote_count >=')), path);
  }
});

test('sort=rating is unchanged before the vote_count migration', async () => {
  const { app, queryCalls } = loadApp({ dbRows: [ratingRow], contentSchemaRows: ratingSchemaRows(false) });
  const response = await requestJson(app, '/api/contents?sort=rating');
  assert.equal(response.status, 200);
  assert.ok(queryCalls.every((call) => !call.sql.includes('vote_count')));
});

test('MySQL 8 upper-case information_schema rows: rating sort, vote floor and card values work', async () => {
  const upper = ratingSchemaRows(true).map(({ table_name, column_name }) => ({ TABLE_NAME: table_name, COLUMN_NAME: column_name }));
  const { app, queryCalls } = loadApp({ dbRows: [ratingRow], contentSchemaRows: upper });
  const response = await requestJson(app, '/api/contents?sort=rating&size=10');
  const listQuery = queryCalls.find((call) => call.sql.includes('LIMIT ? OFFSET ?'));

  assert.equal(response.status, 200);
  assert.match(listQuery.sql, /ORDER BY c\.vote_average DESC/);
  assert.match(listQuery.sql, /c\.vote_count >= \?/);
  assert.match(listQuery.sql, /c\.popularity AS popularity/);
  assert.match(listQuery.sql, /c\.vote_average AS vote_average/);
  assert.equal(response.body.contents[0].voteAverage, 9.1);
});
