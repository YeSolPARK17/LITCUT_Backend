const test = require('node:test');
const assert = require('node:assert/strict');

const loggerPath = require.resolve('../utils/logger');
const errorResponse = require('../utils/errorResponse');
const { AuthError } = require('../utils/authError');

const withCapturedLogger = (run) => {
  const previousLogger = require.cache[loggerPath];
  const previousConsoleLogging = process.env.LOG_CONSOLE_ENABLED;
  const previousFileLogging = process.env.LOG_FILE_ENABLED;
  const originalConsoleLog = console.log;
  const lines = [];

  process.env.LOG_CONSOLE_ENABLED = 'true';
  process.env.LOG_FILE_ENABLED = 'false';
  delete require.cache[loggerPath];
  console.log = (line) => lines.push(String(line));

  try {
    run(require('../utils/logger'), lines);
  } finally {
    console.log = originalConsoleLog;
    if (previousConsoleLogging === undefined) delete process.env.LOG_CONSOLE_ENABLED;
    else process.env.LOG_CONSOLE_ENABLED = previousConsoleLogging;
    if (previousFileLogging === undefined) delete process.env.LOG_FILE_ENABLED;
    else process.env.LOG_FILE_ENABLED = previousFileLogging;
    delete require.cache[loggerPath];
    if (previousLogger) require.cache[loggerPath] = previousLogger;
  }
};

const exerciseResponse = (logger, status, error) => {
  const listeners = {};
  const req = {
    method: 'GET',
    originalUrl: '/api/contents/1201/scene-records',
    route: { path: '/contents/:contentId/scene-records' },
    headers: { authorization: 'Bearer access-token-must-not-be-logged' },
  };
  const res = {
    locals: {},
    statusCode: 200,
    setHeader() {},
    on(event, callback) { listeners[event] = callback; },
    status(nextStatus) { this.statusCode = nextStatus; return this; },
    json(body) { this.body = body; return this; },
  };

  logger.requestLogger(req, res, () => {});
  const loggedException = logger.logException(error, req);
  errorResponse(res, status, error.code, error.code);
  listeners.finish();
  return { req, res, loggedException };
};

const parseLines = (lines) => lines.map((line) => JSON.parse(line));

for (const status of [401, 403]) {
  test(`AuthError ${status} logs one warning response and preserves response`, () => {
    withCapturedLogger((logger, lines) => {
      const error = new AuthError(status, status === 401 ? 'INVALID_ACCESS_TOKEN' : 'FORBIDDEN');
      error.message = 'refresh-token-secret password-secret';
      const { res, loggedException } = exerciseResponse(logger, status, error);
      const logs = parseLines(lines);
      const errorEvents = logs.filter((entry) => entry.event !== 'api_request');

      assert.equal(loggedException, false);
      assert.equal(res.statusCode, status);
      assert.deepEqual(res.body, {
        success: false,
        code: error.code,
        message: error.code,
      });
      assert.equal(errorEvents.filter((entry) => entry.event === 'api_error_response').length, 1);
      assert.equal(errorEvents[0].level, 'warn');
      assert.equal(errorEvents.some((entry) => entry.event === 'uncaught_request_error'), false);
      assert.equal(lines.join('\n').includes('access-token-must-not-be-logged'), false);
      assert.equal(lines.join('\n').includes('refresh-token-secret'), false);
      assert.equal(lines.join('\n').includes('password-secret'), false);
    });
  });
}

test('unexpected 500 remains error-level and is not duplicated in error.log', () => {
  withCapturedLogger((logger, lines) => {
    const error = new Error('database details must not be logged');
    error.code = 'ER_INTERNAL_ERROR';
    const { loggedException } = exerciseResponse(logger, 500, error);
    const logs = parseLines(lines);
    const errorEvents = logs.filter((entry) => entry.event !== 'api_request');

    assert.equal(loggedException, true);
    assert.equal(errorEvents.length, 1);
    assert.equal(errorEvents[0].event, 'uncaught_request_error');
    assert.equal(errorEvents[0].level, 'error');
    assert.equal(lines.join('\n').includes('database details'), false);
  });
});

test('generic 401-shaped errors are not classified as expected AuthError', () => {
  withCapturedLogger((logger, lines) => {
    const error = Object.assign(new Error('unexpected'), { status: 401, code: 'UNEXPECTED' });
    assert.equal(logger.logException(error, { method: 'GET', originalUrl: '/api/test' }), true);
    const errorEvents = parseLines(lines).filter((entry) => entry.event === 'uncaught_request_error');
    assert.equal(errorEvents.length, 1);
    assert.equal(errorEvents[0].level, 'error');
  });
});

test('the same unexpected exception is logged once per request', () => {
  withCapturedLogger((logger, lines) => {
    const error = new Error('unexpected');
    const req = { method: 'GET', originalUrl: '/api/test' };
    assert.equal(logger.logException(error, req), true);
    assert.equal(logger.logException(error, req), false);
    assert.equal(parseLines(lines).filter((entry) => entry.event === 'uncaught_request_error').length, 1);
  });
});
