// details: extra response fields (non-secret) merged into the error body, e.g. existingLoginMethods.
class AuthError extends Error {
  constructor(status, code, details = null) { super(code); this.status = status; this.code = code; this.details = details; }
}
const fail = (status, code, details = null) => { throw new AuthError(status, code, details); };
module.exports = { AuthError, fail };
