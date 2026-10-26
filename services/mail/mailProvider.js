// Email delivery for sign-in codes.
// - AUTH_MAIL_PROVIDER=log: development only (NODE_ENV=development); prints the code to the console.
// - AUTH_MAIL_PROVIDER=smtp: SMTP (Gmail) with SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS
//   (SMTP_SECURE, MAIL_FROM_NAME optional; services/mail/smtpMailProvider.js).
// Anything else, or smtp with a required value missing, fails closed: 503 MAIL_NOT_CONFIGURED.
const { fail } = require('../../utils/authError');
const { logWarning } = require('../../utils/logger');
const { createLogMailProvider } = require('./logMailProvider');
const { createSmtpMailProvider, readSmtpConfig } = require('./smtpMailProvider');

let logProvider;
// One SMTP transport per settings (the settings only change with a restart).
let smtp = null;

const smtpFor = (config, createProvider) => {
  const key = JSON.stringify(config);
  if (!smtp || smtp.key !== key) {
    smtp?.provider.close?.();
    smtp = { key, provider: createProvider({ config }) };
  }
  return smtp.provider;
};

const isDevelopmentLog = (env) => env.NODE_ENV === 'development' && env.AUTH_MAIL_PROVIDER === 'log';

const getMailProvider = (env = process.env, { createProvider = createSmtpMailProvider } = {}) => {
  if (isDevelopmentLog(env)) {
    logProvider ||= createLogMailProvider();
    return logProvider;
  }
  if (env.AUTH_MAIL_PROVIDER === 'smtp') {
    const config = readSmtpConfig(env);
    if (config) return smtpFor(config, createProvider);
  }
  fail(503, 'MAIL_NOT_CONFIGURED');
};

// One startup line (app.js); never throws, so the server starts either way. A failed SMTP check
// does not turn sending off: each send tries again and answers 503 MAIL_DELIVERY_FAILED while it
// still fails. Only the failure category is logged, never the account or password.
const initializeMailProvider = async ({
  env = process.env,
  log = (line) => console.log(line),
  warn = logWarning,
  createProvider = createSmtpMailProvider,
} = {}) => {
  if (isDevelopmentLog(env)) {
    log('Mail provider: log (development)');
    return 'log';
  }
  if (env.AUTH_MAIL_PROVIDER !== 'smtp') {
    log('Mail provider: disabled');
    return 'disabled';
  }
  const config = readSmtpConfig(env);
  if (!config) {
    log('Mail provider: disabled (smtp settings incomplete)');
    return 'disabled';
  }
  try {
    await smtpFor(config, createProvider).verify();
    log('Mail provider: smtp (ready)');
    return 'ready';
  } catch (error) {
    log(`Mail provider: smtp (verify failed: ${error.category || 'SEND'})`);
    warn('mail_provider_verify_failed', { category: error.category || 'SEND', smtpCode: error.smtpCode ?? null, responseCode: error.responseCode ?? null });
    return 'verify_failed';
  }
};

// Tests only.
const resetMailProviders = () => {
  smtp?.provider.close?.();
  smtp = null;
  logProvider = undefined;
};

module.exports = { getMailProvider, initializeMailProvider, resetMailProviders };
