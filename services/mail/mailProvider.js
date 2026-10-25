// Email delivery for sign-in codes. Same rule as SMS: the development log provider only with
// NODE_ENV=development and AUTH_MAIL_PROVIDER=log; anything else fails closed (503
// MAIL_NOT_CONFIGURED) until a real provider is chosen and registered here.
const { fail } = require('../../utils/authError');
const { createLogMailProvider } = require('./logMailProvider');

let logProvider;
const getMailProvider = (env = process.env) => {
  if (env.NODE_ENV === 'development' && env.AUTH_MAIL_PROVIDER === 'log') {
    logProvider ||= createLogMailProvider();
    return logProvider;
  }
  // Register the real provider (SES, SMTP, ...) here after it is chosen.
  fail(503, 'MAIL_NOT_CONFIGURED');
};

module.exports = { getMailProvider };
