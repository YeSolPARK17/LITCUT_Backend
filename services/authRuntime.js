const { getAuthConfig } = require('../config/auth');
const { createAuthRepository } = require('../repositories/authRepository');
const { createAuthService } = require('./authService');
const { getSmsProvider } = require('./sms/smsProvider');
const { createProviderVerifier } = require('./social/providerVerifier');
let instance;
const getAuthService = () => {
  instance ||= createAuthService({ repository:createAuthRepository(require('../config/db')),config:getAuthConfig(),sms:getSmsProvider,verifier:createProviderVerifier() });
  return instance;
};
module.exports = { getAuthService };
