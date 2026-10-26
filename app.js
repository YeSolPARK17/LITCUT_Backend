require('./config/env').loadEnv();

const express = require('express');
const swaggerUi = require('swagger-ui-express');
const swaggerSpec = require('./swagger/index');
const { validateEnv } = require('./config/env');
const pool = require('./config/db');
const { corsMiddleware, securityHeaders } = require('./config/security');
const contentRoutes = require('./routes/contentRoutes');
const errorResponse = require('./utils/errorResponse');
const { logException, requestLogger } = require('./utils/logger');
const { errorCode, redactText } = require('./utils/redact');
const { initializeSimilarityProvider, closeSimilarityProvider, similarityProviderHealth } = require('./services/similarByGroup');
const contentGenreLinker = require('./services/contentGenreLinker');
const { initializeMailProvider } = require('./services/mail/mailProvider');

const app = express();

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '0.0.0.0';

const describeStartupError = (error) => errorCode(error);

app.disable('x-powered-by');
app.use(securityHeaders);
app.use(corsMiddleware);
app.use(express.json());
app.use(requestLogger);

app.get('/', (req, res) => {
  const baseUrl = `${req.protocol}://${req.get('host')}`;

  const section = (title, links) => `
    <section>
      <h2>${title}</h2>
      <div class="links">
        ${links.map(([label, href, type = '']) => `<a href="${href}" class="${type}">${label}</a>`).join('\n        ')}
      </div>
    </section>`;

  res.type('html').send(`<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Binge Backend</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    :root {
      font-family: Arial, "Noto Sans KR", sans-serif;
      color: #172026;
      background: #f4f7f8;
    }
    body { margin: 0; padding: 40px 16px; }
    main { max-width: 680px; margin: 0 auto; }

    .header { margin-bottom: 32px; }
    .status {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      font-size: 14px;
      font-weight: 600;
      color: #15803d;
      background: #dcfce7;
      border-radius: 20px;
      padding: 4px 12px;
      margin-bottom: 12px;
    }
    .status::before {
      content: '';
      width: 8px; height: 8px;
      border-radius: 50%;
      background: #16a34a;
    }
    h1 { margin: 0 0 6px; font-size: 26px; }
    .base-url { margin: 0; font-size: 14px; color: #52636c; word-break: break-all; }

    section {
      background: #fff;
      border: 1px solid #d9e2e5;
      border-radius: 10px;
      padding: 20px 24px;
      margin-bottom: 16px;
    }
    h2 {
      margin: 0 0 14px;
      font-size: 13px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: .06em;
      color: #52636c;
    }
    .links { display: flex; flex-wrap: wrap; gap: 8px; }

    a {
      display: inline-flex;
      align-items: center;
      min-height: 36px;
      padding: 0 14px;
      border-radius: 6px;
      font-size: 14px;
      font-weight: 600;
      text-decoration: none;
      color: #fff;
      background: #0f766e;
    }
    a.secondary { color: #172026; background: #e8eef0; }
    a.outline {
      color: #0f766e;
      background: transparent;
      border: 1.5px solid #0f766e;
    }
  </style>
</head>
<body>
<main>
  <div class="header">
    <div class="status">서버 정상 실행 중</div>
    <h1>Binge Backend</h1>
    <p class="base-url">${baseUrl}</p>
  </div>

  ${section('API 문서', [
    ['Binge API Swagger', `${baseUrl}/api-docs`],
  ])}

  ${section('컨텐츠', [
    ['홈 (Bearer 인증 필요)', `${baseUrl}/api/home`, 'secondary'],
    ['컨텐츠 검색', `${baseUrl}/api/contents?query=기생충`, 'secondary'],
    ['자동완성', `${baseUrl}/api/contents/autocomplete?query=기생충`, 'secondary'],
    ['컨텐츠 상세', `${baseUrl}/api/contents/MOVIE/496243`, 'secondary'],
    ['컨텐츠 페이지 상세', `${baseUrl}/api/contents/MOVIE/496243/detail`, 'secondary'],
    ['트레일러', `${baseUrl}/api/videos?tmdbId=496243&contentType=MOVIE`, 'secondary'],
  ])}

  ${section('기록', [
    ['감정 목록', `${baseUrl}/api/emotions`, 'secondary'],
    ['내 기록 컨텐츠 (Bearer 인증 필요)', `${baseUrl}/api/records/contents`, 'secondary'],
    ['컨텐츠 기록 조회 (Bearer 인증 필요)', `${baseUrl}/api/contents/1/records`, 'secondary'],
    ['명장면 목록', `${baseUrl}/api/contents/1/scene-records`, 'secondary'],
    ['총평 목록', `${baseUrl}/api/contents/1/overall-reviews`, 'secondary'],
    ['회차 기록 목록', `${baseUrl}/api/contents/1/episode-records`, 'secondary'],
  ])}
</main>
</body>
</html>`);
});

app.get(['/swagger-ui.html', '/swagger-ui/index.html'], (req, res) => {
  res.redirect('/api-docs');
});

app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    message: 'LITCUT backend is running',
    // available | unavailable | disabled (record-based explore sections; the server itself is fine
    // either way). The reason is in the startup line "Similarity provider: ...".
    similarityProvider: similarityProviderHealth(),
  });
});

app.get('/api-docs.json', (req, res) => {
  res.json(swaggerSpec);
});

app.use('/api/auth', require('./routes/authRoutes'));
app.use('/api/onboarding', require('./routes/onboardingRoutes'));
app.use(['/chat','/api/chat'], require('./routes/chatRoutes'));
app.use('/api', contentRoutes);
app.use('/api-docs', swaggerUi.serveFiles(swaggerSpec), swaggerUi.setup(swaggerSpec));
app.get('/record-api-docs', (req, res) => res.redirect('/api-docs'));

app.use((req, res) => {
  errorResponse(res, 404, 'NOT_FOUND', 'The requested resource was not found.');
});

app.use((err, req, res, next) => {
  logException(err, req);
  if (err instanceof require('./utils/authError').AuthError) {
    return errorResponse(res,err.status,err.code,err.code);
  }
  if (err.type === 'entity.parse.failed') return errorResponse(res,400,'INVALID_JSON','Request body must be valid JSON.');
  if (err.type === 'entity.too.large') return errorResponse(res,413,'PAYLOAD_TOO_LARGE','Request body is too large.');
  errorResponse(res, 500, 'INTERNAL_SERVER_ERROR', 'An unexpected server error occurred.');
});

const startServer = async () => {
  try {
    validateEnv();
    await pool.query('SELECT 1');
    console.log('Database connection verified.');
    // Column counts only (no values); an empty/failed detection is also logged as a warning.
    console.log(`Content schema columns: ${await require('./controllers/contentController').getContentSchemaSummary()}`);
  } catch (error) {
    console.error(`Server startup failed: ${describeStartupError(error)}`);
    process.exitCode = 1;
    return null;
  }

  // Before listening, so no explore request reaches an unready provider. Never fails the startup:
  // a failure is logged ("Similarity provider: tfidf failed(CODE)") and the record-based sections
  // stay EMPTY until a restart.
  await initializeSimilarityProvider();
  // Genre links for contents saved from now on (background; services/contentGenreLinker.js).
  contentGenreLinker.start({ db: pool });
  // "Mail provider: smtp (ready)" / "disabled" ...; the SMTP check runs in the background (at most
  // 10 s) and never stops the startup. Credentials are never printed.
  initializeMailProvider().catch(() => {});

  const server = app.listen(PORT, HOST, () => {
    const publicBaseUrl = process.env.PUBLIC_BASE_URL || `http://localhost:${PORT}`;

    console.log(redactText(`Server listening on ${HOST}:${PORT}`));
    console.log(redactText(`API base URL: ${publicBaseUrl}/api`));
    console.log(redactText(`Swagger UI: ${publicBaseUrl}/api-docs`));
  });

  server.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
      console.error(redactText(`Server startup failed: port ${PORT} is already in use.`));
    } else {
      console.error(`Server startup failed: ${describeStartupError(error)}`);
    }
    process.exitCode = 1;
  });

  // SIGTERM/SIGINT: stop accepting, let open requests finish (at most SHUTDOWN_TIMEOUT_MS), then
  // close the similarity provider's DB pool.
  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Shutting down (${signal})`);
    const force = setTimeout(() => process.exit(process.exitCode ?? 0), SHUTDOWN_TIMEOUT_MS);
    force.unref();
    server.close(async () => {
      await closeSimilarityProvider();
      clearTimeout(force);
      process.exit(process.exitCode ?? 0);
    });
    server.closeIdleConnections?.();
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));

  return server;
};

const SHUTDOWN_TIMEOUT_MS = 1000 * 10;

if (require.main === module) {
  startServer();
}

module.exports = app;
module.exports.startServer = startServer;
