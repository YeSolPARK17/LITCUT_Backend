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
    // Email sign-in (2026-10-26): code lifetime, and failed-password lock per email.
    emailCodeSeconds: positive(env, 'AUTH_EMAIL_CODE_TTL_SECONDS', 600, 1800),
    // Code mails per address per day (all purposes), and per server per day (Gmail quota).
    emailDailySendLimit: positive(env, 'AUTH_EMAIL_DAILY_SEND_LIMIT', 10, 100),
    mailDailyLimit: positive(env, 'AUTH_MAIL_DAILY_LIMIT', 400, 2000),
    loginMaxFailures: positive(env, 'AUTH_LOGIN_MAX_FAILURES', 5, 20),
    loginFailureWindowSeconds: positive(env, 'AUTH_LOGIN_FAILURE_WINDOW_SECONDS', 900, 86400),
    // Longest nickname accepted on signup and nickname change, in Unicode code points (2026-11-21,
    // default 12). At most 100 (user.nickname is varchar(100)). Existing nicknames are not re-checked.
    nicknameMaxLength: positive(env, 'AUTH_NICKNAME_MAX_LENGTH', 12, 100),
  };
};
module.exports = { getAuthConfig };
