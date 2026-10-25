const { OAuth2Client } = require('google-auth-library');
const { fail, AuthError } = require('../../utils/authError');

// kakao_account.email only when Kakao says it is valid and verified; otherwise (no consent,
// no email, unverified) null. The address is never taken from the client.
const verifiedKakaoEmail = (account) => {
  if (!account || account.is_email_valid !== true || account.is_email_verified !== true || typeof account.email !== 'string') return null;
  const email = account.email.trim();
  return email.length <= 255 && /^[^\s@]+@[^\s@]+$/.test(email) ? email : null;
};
const createProviderVerifier = ({ env = process.env, http = fetch, google = new OAuth2Client() } = {}) => {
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
      if (typeof credential !== 'string' || !credential || credential.length > 8192 || /\s/.test(credential)) fail(401, 'INVALID_SOCIAL_CREDENTIAL');
      if (provider === 'GOOGLE') {
        if (!env.GOOGLE_WEB_CLIENT_ID) fail(503, 'SOCIAL_NOT_CONFIGURED');
        try {
          const ticket = await google.verifyIdToken({ idToken: credential, audience: env.GOOGLE_WEB_CLIENT_ID });
          const payload = ticket.getPayload();
          if (!payload?.sub || !['accounts.google.com','https://accounts.google.com'].includes(payload.iss)) fail(401, 'INVALID_SOCIAL_CREDENTIAL');
          return { providerUserId: payload.sub };
        } catch { fail(401, 'INVALID_SOCIAL_CREDENTIAL'); }
      }
      const headers = { Authorization: `Bearer ${credential}` };
      if (provider === 'KAKAO') {
        if (!env.KAKAO_APP_ID) fail(503, 'SOCIAL_NOT_CONFIGURED');
        const info = await json('https://kapi.kakao.com/v1/user/access_token_info', headers);
        if (String(info.app_id) !== env.KAKAO_APP_ID || !(info.expires_in > 0) || !info.id) fail(401, 'INVALID_SOCIAL_CREDENTIAL');
        const me = await json('https://kapi.kakao.com/v2/user/me', headers);
        if (String(me.id) !== String(info.id)) fail(401, 'INVALID_SOCIAL_CREDENTIAL');
        return { providerUserId: String(me.id), email: verifiedKakaoEmail(me.kakao_account) };
      }
      if (provider === 'NAVER') {
        if (!env.NAVER_CLIENT_ID || !env.NAVER_CLIENT_SECRET) fail(503, 'SOCIAL_NOT_CONFIGURED');
        const me = await json('https://openapi.naver.com/v1/nid/me', {
          ...headers, 'X-Naver-Client-Id': env.NAVER_CLIENT_ID, 'X-Naver-Client-Secret': env.NAVER_CLIENT_SECRET,
        });
        if (me.resultcode !== '00' || typeof me.response?.id !== 'string' || !me.response.id) fail(401, 'INVALID_SOCIAL_CREDENTIAL');
        return { providerUserId: me.response.id };
      }
      fail(400, 'INVALID_PROVIDER');
    },
  };
};
module.exports = { createProviderVerifier };
