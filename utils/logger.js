const fs = require('fs');
const path = require('path');

const defaultLogDir = path.join(__dirname, '..', 'logs');
const logDir = process.env.LOG_DIR || defaultLogDir;
const fileLoggingEnabled = process.env.LOG_FILE_ENABLED !== 'false';
const consoleLoggingEnabled = process.env.LOG_CONSOLE_ENABLED === 'true';

const ensureLogDir = () => {
  if (!fileLoggingEnabled) {
    return;
  }

  fs.mkdirSync(logDir, { recursive: true });
};

const writeLog = (filename, entry) => {
  const logEntry = {
    timestamp: new Date().toISOString(),
    ...entry,
  };

  const line = `${JSON.stringify(logEntry)}\n`;

  if (consoleLoggingEnabled) {
    console.log(line.trim());
  }

  if (!fileLoggingEnabled) {
    return;
  }

  try {
    ensureLogDir();
    fs.appendFile(path.join(logDir, filename), line, (error) => {
      if (error) {
        console.error('Failed to write log:', error);
      }
    });
  } catch (error) {
    console.error('Failed to prepare log directory:', error);
  }
};

const getClientIp = (req) => {
  const forwardedFor = req.headers['x-forwarded-for'];

  if (typeof forwardedFor === 'string' && forwardedFor.length > 0) {
    return forwardedFor.split(',')[0].trim();
  }

  return req.ip || req.socket?.remoteAddress || null;
};

const isApiRequest = (req) => req.originalUrl === '/api' || req.originalUrl.startsWith('/api/');

const createRequestId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

const requestLogger = (req, res, next) => {
  if (!isApiRequest(req)) {
    return next();
  }

  const startedAt = process.hrtime.bigint();
  const requestId = req.headers['x-request-id'] || createRequestId();
  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);

  const originalJson = res.json.bind(res);
  res.json = (body) => {
    res.locals.responseBody = body;
    return originalJson(body);
  };

  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    const responseBody = res.locals.responseBody;
    const commonEntry = {
      level: res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
      requestId,
      method: req.method,
      path: req.originalUrl,
      statusCode: res.statusCode,
      durationMs: Number(durationMs.toFixed(2)),
      ip: getClientIp(req),
      userAgent: req.get('user-agent') || null,
    };

    writeLog('api.log', {
      event: 'api_request',
      ...commonEntry,
    });

    if (res.statusCode >= 400) {
      writeLog('error.log', {
        event: 'api_error_response',
        ...commonEntry,
        code: responseBody?.code || null,
        message: responseBody?.message || null,
      });
    }
  });

  return next();
};

const logException = (error, req) => {
  writeLog('error.log', {
    event: 'uncaught_request_error',
    level: 'error',
    requestId: req?.requestId || null,
    method: req?.method || null,
    path: req?.originalUrl || null,
    ip: req ? getClientIp(req) : null,
    userAgent: req?.get?.('user-agent') || null,
    message: error.message,
    stack: error.stack,
  });
};

module.exports = {
  logException,
  requestLogger,
};
