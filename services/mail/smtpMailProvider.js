// SMTP mail delivery (Gmail: smtp.gmail.com:465, TLS, app password) for the sign-in codes.
// Settings come from the environment (readSmtpConfig); the account and password are never logged,
// and neither is the code or the recipient. Failures are reduced to a category for the logs.
const nodemailer = require('nodemailer');
const { buildVerificationMail } = require('./mailTemplates');

// Connect, greeting, idle socket, and the whole send: each at most this long.
const SMTP_TIMEOUT_MS = 1000 * 10;
const DEFAULT_FROM_NAME = 'LITCUT';

const text = (value) => (typeof value === 'string' ? value.trim() : '');

// null when a required value is missing or invalid (the caller answers 503 MAIL_NOT_CONFIGURED).
// Required: SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS. SMTP_SECURE: true | false, empty means
// true on port 465 (implicit TLS) and false otherwise (STARTTLS). MAIL_FROM_NAME defaults to LITCUT.
const readSmtpConfig = (env = process.env) => {
  const host = text(env.SMTP_HOST);
  const user = text(env.SMTP_USER);
  // App passwords are shown with spaces ("abcd efgh ..."); Gmail accepts them without.
  const pass = text(env.SMTP_PASS).replace(/\s+/g, '');
  const port = Number(text(env.SMTP_PORT));
  if (!host || !user || !pass || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  const secureText = text(env.SMTP_SECURE).toLowerCase();
  if (secureText && !['true', 'false'].includes(secureText)) return null;
  const secure = secureText ? secureText === 'true' : port === 465;
  const fromName = text(env.MAIL_FROM_NAME) || DEFAULT_FROM_NAME;
  return { host, port, secure, user, pass, fromName };
};

// Log-safe category of a nodemailer error: AUTH (wrong user/app password), TIMEOUT, CONNECTION,
// REJECTED (the server refused the message or recipient), or SEND.
const failureCategory = (error) => {
  const code = String(error?.code || '');
  if (code === 'EAUTH') return 'AUTH';
  if (code === 'ETIMEDOUT' || code === 'SMTP_TIMEOUT') return 'TIMEOUT';
  if (['ECONNECTION', 'ESOCKET', 'EDNS', 'ECONNREFUSED', 'ECONNRESET', 'ETLS'].includes(code)) return 'CONNECTION';
  if (code === 'EENVELOPE' || code === 'EMESSAGE') return 'REJECTED';
  return 'SEND';
};

const withTimeout = (promise, ms) => {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('SMTP_TIMEOUT'), { code: 'SMTP_TIMEOUT' })), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

// A failure with only safe fields: category, nodemailer code and SMTP response code.
const deliveryError = (error) => Object.assign(new Error('MAIL_DELIVERY_FAILED'), {
  code: 'MAIL_DELIVERY_FAILED',
  category: failureCategory(error),
  smtpCode: error?.code ? String(error.code) : null,
  responseCode: Number.isInteger(error?.responseCode) ? error.responseCode : null,
});

const createSmtpMailProvider = ({
  config,
  createTransport = (options) => nodemailer.createTransport(options),
  timeoutMs = SMTP_TIMEOUT_MS,
} = {}) => {
  const transporter = createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: { user: config.user, pass: config.pass },
    connectionTimeout: timeoutMs,
    greetingTimeout: timeoutMs,
    socketTimeout: timeoutMs,
    // Never write SMTP traffic (it contains the code and the account) to any log.
    logger: false,
    debug: false,
  });
  const from = { name: config.fromName, address: config.user };

  return {
    name: 'smtp',
    // Startup check of the connection and login. Throws a deliveryError on failure.
    async verify() {
      try {
        await withTimeout(transporter.verify(), timeoutMs);
      } catch (error) {
        throw deliveryError(error);
      }
    },
    // purpose: SIGNUP | RESET. expiresInSeconds: the code lifetime shown in the mail.
    async sendVerificationCode({ email, code, purpose, expiresInSeconds }) {
      const mail = buildVerificationMail({ purpose, code, expiresInSeconds, serviceName: config.fromName });
      try {
        await withTimeout(transporter.sendMail({ from, to: email, subject: mail.subject, text: mail.text, html: mail.html }), timeoutMs);
      } catch (error) {
        throw deliveryError(error);
      }
    },
    close() {
      transporter.close?.();
    },
  };
};

module.exports = { SMTP_TIMEOUT_MS, createSmtpMailProvider, failureCategory, readSmtpConfig };
