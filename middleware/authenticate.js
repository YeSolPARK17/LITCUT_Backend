const { getAuthService } = require('../services/authRuntime');
const { fail } = require('../utils/authError');
const createAuthenticate = (getService = getAuthService) => async (req,res,next) => {
  try {
    const header = req.get('Authorization');
    if (typeof header !== 'string' || !/^Bearer [A-Za-z0-9_.-]+$/.test(header) || header.length > 4096) fail(401,'AUTHENTICATION_REQUIRED');
    req.user = await getService().authenticate(header.slice(7));
    next();
  } catch (error) { next(error); }
};
module.exports = createAuthenticate();
module.exports.createAuthenticate = createAuthenticate;
