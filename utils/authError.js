class AuthError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}
const fail = (status, code) => { throw new AuthError(status, code); };
module.exports = { AuthError, fail };
