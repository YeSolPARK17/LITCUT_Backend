const cors = require('cors');

const parseList = (value) => (value || '')
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean);

const corsOrigins = parseList(process.env.CORS_ORIGINS || '*');
const corsCredentials = process.env.CORS_CREDENTIALS === 'true';

const isOriginAllowed = (origin) => {
  if (!origin) {
    return true;
  }

  return corsOrigins.includes('*') || corsOrigins.includes(origin);
};

const corsMiddleware = cors({
  origin(origin, callback) {
    callback(null, isOriginAllowed(origin));
  },
  credentials: corsCredentials,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-Id', 'x-image-upload-key'],
  exposedHeaders: ['X-Request-Id'],
  maxAge: 600,
});

const securityHeaders = (req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  next();
};

module.exports = {
  corsMiddleware,
  securityHeaders,
};
