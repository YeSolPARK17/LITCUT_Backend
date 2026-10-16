const cors = require('cors');

const parseList = (value) => (value || '')
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean);

const isExplicitOrigin = (value) => {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol)
      && !value.includes('*') && url.origin === value;
  } catch {
    return false;
  }
};

const createCorsMiddleware = (env = process.env) => {
  const production = env.NODE_ENV === 'production';
  let origins = parseList(env.CORS_ORIGINS || (production ? '' : '*'));
  // Fail closed for the entire production allowlist, including mixed valid/invalid lists.
  // Requests without Origin (native clients) continue; this is NOT authorization.
  if (production && !origins.every(isExplicitOrigin)) origins = [];

  return cors({
    origin(origin, callback) {
      callback(null, !origin || origins.includes(origin) || (!production && origins.includes('*')));
    },
    credentials: env.CORS_CREDENTIALS === 'true',
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-Id', 'x-image-upload-key'],
    exposedHeaders: ['X-Request-Id'],
    maxAge: 600,
  });
};

const corsMiddleware = createCorsMiddleware();

const securityHeaders = (req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  next();
};

module.exports = {
  createCorsMiddleware,
  corsMiddleware,
  securityHeaders,
};
