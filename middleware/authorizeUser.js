const errorResponse = require('../utils/errorResponse');
const { getCurrentUserId } = require('../utils/currentUser');
const authorizeUser = (req,res,next) => {
  const id = getCurrentUserId(req,res);
  if (id === null) return;
  // Legacy callers may still send their own ID, but it is never an identity source.
  for (const value of [req.query?.userId,req.body?.userId,req.params?.userId]) {
    if (value === undefined) continue;
    if (!['string','number'].includes(typeof value) || !/^[1-9][0-9]{0,19}$/.test(String(value)) ||
        (typeof value === 'number' && !Number.isSafeInteger(value))) {
      return errorResponse(res,400,'INVALID_USER_ID','Legacy userId must be a valid identifier.');
    }
    if (String(value) !== id) return errorResponse(res,403,'USER_ID_MISMATCH','The requested user is not the authenticated user.');
  }
  res.setHeader('Cache-Control','no-store');
  next();
};
// There is no server-side admin permission model. Fail closed for EVERY identity.
const requireAdmin = (req,res) => errorResponse(res,403,'ADMIN_ACCESS_DISABLED','Administrative writes are disabled.');
module.exports = { authorizeUser,requireAdmin };
