const { OAuth2Client } = require('google-auth-library');
const { fail, AuthError } = require('../../utils/authError');
const { safeProfileImageUrl } = require('./profileImageUrl');
const { logWarning } = require('../../utils/logger');

// kakao_account.email only when Kakao says it is valid and verified; otherwise (no consent,
// no email, unverified) null. The address is never taken from the client.
const verifiedKakaoEmail = (account) => {
  if (!account || account.is_email_valid !== true || account.is_email_verified !== true || typeof account.email !== 'string') return null;
  const email = account.email.trim();
  return email.length <= 255 && /^[^\s@]+@[^\s@]+$/.test(email) ? email : null;
};
const GOOGLE_ISSUERS = ['accounts.google.com', 'https://accounts.google.com'];
// Why google-auth-library rejected an ID token, as a fixed category. Its messages contain the token
// or its payload (email included), so only the category is ever logged.
const GOOGLE_ERROR_CATEGORIES = [
  [/^Wrong recipient/, 'AUDIENCE_MISMATCH'],
  [/^Token used too late/, 'EXPIRED'],
  [/^Token used too early/, 'NOT_YET_VALID'],
  [/^Expiration time too far|^No expiration time|^No issue time|field using invalid format/, 'BAD_TIME_CLAIMS'],
  [/^Invalid token signature|^No pem found/, 'SIGNATURE'],
  [/^Invalid issuer/, 'ISSUER'],
  [/^Wrong number of segments|^Can't parse token/, 'MALFORMED'],
];
const googleErrorCategory = (error) => {
  const message = typeof error?.message === 'string' ? error.message : '';
  return GOOGLE_ERROR_CATEGORIES.find(([pattern]) => pattern.test(message))?.[1] || 'OTHER';
};
// Allowed Google ID token audiences: GOOGLE_WEB_CLIENT_ID (the web client the Android app passes as
// serverClientId) plus any in GOOGLE_ALLOWED_AUDIENCES (comma separated). Exact matches only.
const googleAudiences = (env) => [...new Set([env.GOOGLE_WEB_CLIENT_ID, ...String(env.GOOGLE_ALLOWED_AUDIENCES || '').split(',')]
  .map((value) => String(value || '').trim()).filter(Boolean))];
// The Google email only when Google marks it verified (email_verified === true); otherwise null.
const verifiedGoogleEmail = (payload) => {
  if (payload?.email_verified !== true || typeof payload.email !== 'string') return null;
  const email = payload.email.trim();
  return email.length <= 255 && /^[^\s@]+@[^\s@]+$/.test(email) ? email : null;
};
// Naver profile email (the account's contact address). Naver gives no verified flag; it is used
// as the account email and for the same-email 409 by product decision (2026-10-26).
const naverEmail = (email) => {
  if (typeof email !== 'string') return null;
  const value = email.trim();
  return value.length <= 255 && /^[^\s@]+@[^\s@]+$/.test(value) ? value : null;
};
const kakaoProfileImage = account => {
  if (!account || account.profile_image_needs_agreement === true || account.profile?.is_default_image === true) return null;
  return safeProfileImageUrl(account.profile?.profile_image_url)
    || safeProfileImageUrl(account.profile?.thumbnail_image_url);
};
// google: an OAuth2Client (injectable for tests); now: ms clock for the exp re-check.
const createProviderVerifier = ({ env = process.env, http = fetch, google = new OAuth2Client(), now = Date.now, warn = logWarning } = {}) => {
  // Google sign-in failures (2026-11-21): one error.log line with a fixed reason category, never the
  // token, its claims or the email. The response stays the same (401/503 codes below).
  const googleRejected = (status, code, reason) => {
    warn('google_id_token_rejected', { reason, code });
    fail(status, code);
  };
  const json = async (url, headers) => {
    try {
      const response = await http(url, { headers, signal: AbortSignal.timeout(5000), redirect: 'error' });
      if (!response.ok) fail(response.status >= 500 ? 503 : 401, response.status >= 500 ? 'SOCIAL_PROVIDER_UNAVAILABLE' : 'INVALID_SOCIAL_CREDENTIAL');
      return await response.json();
    } catch (error) {
      if (error instanceof AuthError) throw error;
      fail(503, 'SOCIAL_PROVIDER_UNAVAILABLE');
    }
  };
  return {
    async verify(provider, body) {
      const credential = provider === 'GOOGLE' ? body.idToken : body.accessToken;
      if (typeof credential !== 'string' || !credential || credential.length > 8192 || /\s/.test(credential)) {
        if (provider === 'GOOGLE') googleRejected(401, 'INVALID_SOCIAL_CREDENTIAL', 'MISSING_OR_MALFORMED');
        fail(401, 'INVALID_SOCIAL_CREDENTIAL');
      }
      if (provider === 'GOOGLE') {
        const audiences = googleAudiences(env);
        if (!audiences.length) googleRejected(503, 'SOCIAL_NOT_CONFIGURED', 'NOT_CONFIGURED');
        // Google's public keys (cached by the library): a download failure is Google being
        // unreachable (503), not a bad token.
        if (typeof google.getFederatedSignonCertsAsync === 'function') {
          try { await google.getFederatedSignonCertsAsync(); } catch { googleRejected(503, 'SOCIAL_PROVIDER_UNAVAILABLE', 'CERTS_UNAVAILABLE'); }
        }
        let payload;
        try {
          // Signature against Google's public keys, exp/iat and aud are checked by the library.
          payload = (await google.verifyIdToken({ idToken: credential, audience: audiences })).getPayload();
        } catch (error) { googleRejected(401, 'INVALID_SOCIAL_CREDENTIAL', googleErrorCategory(error)); }
        // Checked again here, so a misconfigured or replaced verifier cannot widen them.
        const recheck = typeof payload?.sub !== 'string' || !payload.sub ? 'NO_SUBJECT'
          : !GOOGLE_ISSUERS.includes(payload.iss) ? 'ISSUER'
            : !audiences.includes(payload.aud) ? 'AUDIENCE_MISMATCH'
              : !(Number(payload.exp) * 1000 > now()) ? 'EXPIRED' : null;
        if (recheck) googleRejected(401, 'INVALID_SOCIAL_CREDENTIAL', recheck);
        return { providerUserId: payload.sub, email: verifiedGoogleEmail(payload) };
      }
      const headers = { Authorization: `Bearer ${credential}` };
      if (provider === 'KAKAO') {
        if (!env.KAKAO_APP_ID) fail(503, 'SOCIAL_NOT_CONFIGURED');
        const info = await json('https://kapi.kakao.com/v1/user/access_token_info', headers);
        if (String(info.app_id) !== env.KAKAO_APP_ID || !(info.expires_in > 0) || !info.id) fail(401, 'INVALID_SOCIAL_CREDENTIAL');
        // secure_resource=true: profile image URLs in https (http ones are rejected by safeProfileImageUrl).
        const me = await json('https://kapi.kakao.com/v2/user/me?secure_resource=true', headers);
        if (String(me.id) !== String(info.id)) fail(401, 'INVALID_SOCIAL_CREDENTIAL');
        return { providerUserId: String(me.id), email: verifiedKakaoEmail(me.kakao_account),
          profileImageUrl: kakaoProfileImage(me.kakao_account) };
      }
      if (provider === 'NAVER') {
        // NAVER_CLIENT_ID marks Naver sign-in as set up. The profile API takes the access token
        // only, so the client secret is not needed on the server (2026-10-26).
        if (!env.NAVER_CLIENT_ID) fail(503, 'SOCIAL_NOT_CONFIGURED');
        // Profile API: an invalid/expired token is HTTP 401 resultcode 024; 5xx/network is 503.
        const me = await json('https://openapi.naver.com/v1/nid/me', headers);
        if (me?.resultcode !== '00' || typeof me.response?.id !== 'string' || !me.response.id) fail(401, 'INVALID_SOCIAL_CREDENTIAL');
        // response.id is unique per Naver application, so a token issued to another app maps to a
        // different id. The email needs the "이메일 주소" item in the app's provided information.
        return { providerUserId: me.response.id, email: naverEmail(me.response.email),
          profileImageUrl: safeProfileImageUrl(me.response.profile_image) };
      }
      fail(400, 'INVALID_PROVIDER');
    },
  };
};
module.exports = { createProviderVerifier, googleAudiences, googleErrorCategory };
