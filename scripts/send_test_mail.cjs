/*
 * Sends ONE test mail through the SMTP settings in .env, for a manual check of Gmail delivery.
 *   node scripts/send_test_mail.cjs <recipient@example.com> [SIGNUP|RESET]
 * Reads SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS, MAIL_FROM_NAME (and
 * AUTH_EMAIL_CODE_TTL_SECONDS for the validity shown). AUTH_MAIL_PROVIDER is not required here.
 * The mail is the real template with a random code. Prints only the masked recipient and the
 * result: never the account, password or code. No DB access.
 */
'use strict';

const crypto = require('node:crypto');
const { readSmtpConfig, createSmtpMailProvider } = require('../services/mail/smtpMailProvider');
const { maskEmail } = require('../services/mail/logMailProvider');
const v = require('../services/authValidation');

const main = async ({ argv = process.argv.slice(2), env = process.env, out = (line) => process.stdout.write(`${line}\n`), createProvider = createSmtpMailProvider } = {}) => {
  const [rawTo, rawPurpose = 'SIGNUP'] = argv;
  if (!rawTo) throw new Error('Usage: node scripts/send_test_mail.cjs <recipient@example.com> [SIGNUP|RESET]');
  let to;
  try { to = v.email(rawTo); } catch { throw new Error('The recipient is not a valid email address.'); }
  const purpose = String(rawPurpose).toUpperCase();
  if (!['SIGNUP', 'RESET'].includes(purpose)) throw new Error('The purpose must be SIGNUP or RESET.');

  const config = readSmtpConfig(env);
  if (!config) throw new Error('SMTP settings incomplete: set SMTP_HOST, SMTP_PORT, SMTP_USER and SMTP_PASS in .env (SMTP_SECURE true/false or empty).');
  const expiresInSeconds = Number(env.AUTH_EMAIL_CODE_TTL_SECONDS) || 600;
  const provider = createProvider({ config });
  try {
    out(`SMTP ${config.host}:${config.port} (${config.secure ? 'TLS' : 'STARTTLS'}) - checking login...`);
    await provider.verify();
    out('Login OK. Sending one test mail...');
    await provider.sendVerificationCode({ email: to, code: String(crypto.randomInt(0, 1000000)).padStart(6, '0'), purpose, expiresInSeconds });
    out(`Sent: ${purpose} mail to ${maskEmail(to)}. Check the inbox and the spam folder.`);
  } catch (error) {
    if (error?.code !== 'MAIL_DELIVERY_FAILED') throw error;
    const hint = {
      AUTH: 'login refused: check SMTP_USER and the Gmail app password (2-step verification must be on)',
      TIMEOUT: 'no answer within 10 s: check the network/firewall and SMTP_PORT',
      CONNECTION: 'could not connect: check SMTP_HOST, SMTP_PORT and SMTP_SECURE',
      REJECTED: 'the server refused the message or recipient',
      SEND: 'sending failed',
    }[error.category] || 'sending failed';
    throw new Error(`Mail failed (${error.category}${error.responseCode ? ` ${error.responseCode}` : ''}): ${hint}.`);
  } finally {
    provider.close?.();
  }
};

if (require.main === module) {
  require('../config/env').loadEnv();
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = { main };
