const errorResponse = require('./errorResponse');
// Identity comes only from authenticated middleware (or isolated server demo identity).
// Keep bigint IDs as strings; never round a user ID through Number().
const getCurrentUserId = (req,res) => {
  const id = req.user?.id;
  if (!['string','number'].includes(typeof id) || !/^[1-9][0-9]{0,19}$/.test(String(id)) ||
      (typeof id === 'number' && !Number.isSafeInteger(id)) || BigInt(id) > 18446744073709551615n) {
    errorResponse(res,401,'AUTHENTICATION_REQUIRED','Authentication is required.');
    return null;
  }
  return String(id);
};
module.exports = { getCurrentUserId };
