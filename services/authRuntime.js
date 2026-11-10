const { getAuthConfig } = require('../config/auth');
const { createAuthRepository } = require('../repositories/authRepository');
const { createAuthService } = require('./authService');
const { getSmsProvider } = require('./sms/smsProvider');
const { createProviderVerifier } = require('./social/providerVerifier');
const { getMailProvider } = require('./mail/mailProvider');
const { createProfileImageStorage } = require('./profileImageStorage');
let instance;
const getAuthService = () => {
  instance ||= createAuthService({ repository:createAuthRepository(require('../config/db')),config:getAuthConfig(),sms:getSmsProvider,mail:getMailProvider,verifier:createProviderVerifier(),profileImages:createProfileImageStorage() });
  return instance;
};
module.exports = { getAuthService };
