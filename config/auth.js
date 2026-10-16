const { fail } = require('../utils/authError');
const positive = (env, key, fallback, max) => {
  const value = Number(env[key] || fallback);
  if (!Number.isInteger(value) || value < 1 || value > max) fail(503, 'AUTH_CONFIG_INVALID');
  return value;
};
const getAuthConfig = (env = process.env) => {
  for (const key of ['JWT_SECRET', 'AUTH_OTP_SECRET']) {
    if (typeof env[key] !== 'string' || Buffer.byteLength(env[key]) < 32) fail(503, 'AUTH_NOT_CONFIGURED');
  }
  if (env.JWT_SECRET === env.AUTH_OTP_SECRET) fail(503, 'AUTH_CONFIG_INVALID');
  if (Number(env.AUTH_BCRYPT_COST || 12) < 10) fail(503, 'AUTH_CONFIG_INVALID');
  return {
    jwtSecret: env.JWT_SECRET, otpSecret: env.AUTH_OTP_SECRET,
    issuer: 'litcut', audience: 'litcut-android',
    accessSeconds: positive(env, 'AUTH_ACCESS_TTL_SECONDS', 900, 3600),
    refreshSeconds: positive(env, 'AUTH_REFRESH_TTL_SECONDS', 2592000, 7776000),
    otpSeconds: positive(env, 'AUTH_OTP_TTL_SECONDS', 300, 600),
    resendSeconds: positive(env, 'AUTH_OTP_RESEND_SECONDS', 60, 600),
    proofSeconds: positive(env, 'AUTH_PROOF_TTL_SECONDS', 600, 1800),
    otpAttempts: positive(env, 'AUTH_OTP_MAX_ATTEMPTS', 5, 10),
    bcryptCost: positive(env, 'AUTH_BCRYPT_COST', 12, 15),
  };
};
module.exports = { getAuthConfig };
