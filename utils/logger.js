const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { redact, errorCode } = require('./redact');
const { AuthError } = require('./authError');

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

  const line = `${JSON.stringify(redact(logEntry))}\n`;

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
        console.error('Failed to write log:', errorCode(error));
      }
    });
  } catch (error) {
    console.error('Failed to prepare log directory:', errorCode(error));
  }
};

const isApiRequest = (req) => /^\/api(?:\/|\?|$)/.test(req.originalUrl || '');

// Route templates retain endpoint diagnostics without query values or path IDs.
const requestPath = (req) => typeof req?.route?.path === 'string'
  ? `${isApiRequest(req) ? '/api' : ''}${req.route.path}` : '[UNMATCHED_ROUTE]';

const requestLogger = (req, res, next) => {
  if (!isApiRequest(req)) {
    return next();
  }

  const startedAt = process.hrtime.bigint();
  // Do not copy arbitrary client-supplied headers into logs.
  const requestId = randomUUID();
  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);

  const originalJson = res.json.bind(res);
  res.json = (body) => {
    res.locals.logErrorCode = typeof body?.code === 'string' ? errorCode({ code: body.code }) : null;
    return originalJson(body);
  };

  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    const commonEntry = {
      level: res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
      requestId,
      method: req.method,
      path: requestPath(req),
      statusCode: res.statusCode,
      durationMs: Number(durationMs.toFixed(2)),
    };

    writeLog('api.log', {
      event: 'api_request',
      ...commonEntry,
    });

    if (res.statusCode >= 400 && !req.uncaughtRequestErrorLogged) {
      writeLog('error.log', {
        event: 'api_error_response',
        ...commonEntry,
        code: res.locals.logErrorCode || null,
        message: 'Request failed; response details omitted.',
      });
    }
  });

  return next();
};

const logException = (error, req) => {
  if (error instanceof AuthError && (error.status === 401 || error.status === 403)) {
    return false;
  }
  if (req?.uncaughtRequestErrorLogged) {
    return false;
  }
  if (req) req.uncaughtRequestErrorLogged = true;

  writeLog('error.log', {
    event: 'uncaught_request_error',
    level: 'error',
    requestId: req?.requestId || null,
    method: req?.method || null,
    path: requestPath(req),
    code: errorCode(error),
    message: 'Request exception; details omitted.',
  });
  return true;
};

// Non-fatal problems (e.g. one optional TMDB part failed); the request still succeeds.
const logWarning = (event, details = {}) => {
  writeLog('error.log', {
    event,
    level: 'warn',
    ...details,
  });
};

module.exports = {
  logException,
  logWarning,
  requestLogger,
};
