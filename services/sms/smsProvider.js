const { fail } = require('../../utils/authError');
const MockSmsProvider = require('./mockSmsProvider');
let mock;
const getSmsProvider = (env = process.env) => {
  if (env.NODE_ENV === 'development' && env.SMS_PROVIDER === 'mock') {
    mock ||= new MockSmsProvider();
    return mock;
  }
  // Implement and explicitly register NHN/SOLAPI/SNS adapter after selection.
  // Unknown or unconfigured providers fail closed; never silently send real SMS.
  fail(503, 'SMS_NOT_CONFIGURED');
};
module.exports = { getSmsProvider };
