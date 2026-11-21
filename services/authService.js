const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const v = require('./authValidation');
const { safeProfileImageUrl } = require('./social/profileImageUrl');
const { fail } = require('../utils/authError');
const { logWarning } = require('../utils/logger');
const { errorCode } = require('../utils/redact');
const { processProfileImage } = require('./profileImageProcessor');
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const randomToken = () => crypto.randomBytes(32).toString('base64url');
const active = user => user && user.status === 'ACTIVE' && !user.deleted_at;
const publicUser = user => ({ id: String(user.user_id), nickname: user.nickname,
  profileImageUrl: safeProfileImageUrl(user.profile_image_url) });
// DATE column → 'YYYY-MM-DD'. The repository reads with timezone 'Z', so a Date is UTC midnight.
const dateOnly = value => {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null;
};
// Explicit allow-list for GET /me: never phone, password or status fields.
// email is the verified social account email (Kakao, Google), or null (added 2026-10-21).
const profileUser = user => ({
  ...publicUser(user),
  email: user.email || null,
  name: user.name ?? null,
  birthDate: dateOnly(user.birth_date),
  gender: user.gender ?? null,
});
// Providers whose verified email may not create a second account: a new identity whose email an
// active member already uses gets 409 EMAIL_ALREADY_REGISTERED (no automatic linking; the member
// signs in the existing way and links). Kakao keeps its original behaviour (email left out).
const EMAIL_CONFLICT_PROVIDERS = new Set(['GOOGLE','NAVER']);
const LOGIN_METHOD_ORDER = ['KAKAO','NAVER','GOOGLE','EMAIL','PHONE'];
// Email sign-in purposes (auth_email_challenge/auth_email_proof).
const EMAIL_PURPOSES = ['SIGNUP','RESET'];
// An email account: has a password and a verified email (phone-era password accounts are not).
const emailAccount = user => active(user) && user.email_verified_at && /^\$2[aby]\$\d\d\$/.test(user.password || '');
// Used when no storage is passed in: profile images behave like a server without S3 settings.
const noProfileImageStorage = { configured: () => false, store: async () => fail(503,'IMAGE_STORAGE_UNAVAILABLE'), remove: async () => fail(503,'IMAGE_STORAGE_UNAVAILABLE') };
const createAuthService = ({ repository: repo, config, sms, mail = () => { fail(503,'MAIL_NOT_CONFIGURED'); }, verifier, clock = () => new Date(), profileImages = noProfileImageStorage }) => {
  // A nickname being set (signup, check-nickname, a changed one on PATCH /me): length policy.
  const newNickname = nick => v.nicknameLength(nick,config.nicknameMaxLength ?? 12);
  // Always after the commit, and never fails the request: the database no longer points to the object.
  const removeStoredImage = async key => {
    if (!key) return;
    try { await profileImages.remove(key); }
    catch (error) { logWarning('profile_image_delete_failed', { imageKey:key, code:errorCode(error) }); }
  };
  const expiry = seconds => new Date(clock().getTime() + seconds * 1000);
  const otpHash = (phone, purpose, code) => crypto.createHmac('sha256', config.otpSecret).update(`${purpose}:${phone}:${code}`).digest('hex');
  const proof = async (raw, phone, purpose, db) => {
    const hash = digest(v.token(raw));
    const row = await repo.proof(hash, db);
    const purposes = Array.isArray(purpose) ? purpose : [purpose];
    if (!row || row.consumed || row.phone !== phone || !purposes.includes(row.purpose) || new Date(row.expires_at) <= clock()) fail(403, 'PHONE_VERIFICATION_REQUIRED');
    await repo.useProof(hash, db);
  };
  const grant = async (raw, db) => {
    const hash = digest(v.token(raw));
    const row = await repo.grant(hash,db);
    if (!row || row.consumed || new Date(row.expires_at) <= clock()) fail(401,'INVALID_SOCIAL_GRANT');
    await repo.useGrant(hash,db);
    return row;
  };
  // A social email is stored only when no other active user owns it; a clash leaves it null
  // instead of failing signup/login on the unique key. The address itself is never logged.
  const availableEmail = async (email, uid, db) => {
    if (!email) return null;
    const owner = await repo.userByActiveEmail(email,db);
    if (owner && String(owner.user_id) !== String(uid)) {
      logWarning('social_email_skipped', { reason: 'EMAIL_IN_USE' });
      return null;
    }
    return email;
  };
  // The caller proved ownership of this email (through the provider, or an email code), so the
  // existing account's login methods are shown to guide sign-in (never the account itself).
  const existingMethods = async (uid, db) => {
    const methods = new Set(await repo.loginMethods(uid,db));
    return LOGIN_METHOD_ORDER.filter(m => methods.has(m));
  };
  const emailConflict = async (provider, email, db) => {
    if (!EMAIL_CONFLICT_PROVIDERS.has(provider) || !email) return;
    const owner = await repo.userByActiveEmail(email,db);
    if (!owner) return;
    fail(409,'EMAIL_ALREADY_REGISTERED',{ existingLoginMethods:await existingMethods(owner.user_id,db) });
  };
  const emailCodeHash = (email, purpose, code) => crypto.createHmac('sha256', config.otpSecret).update(`email:${purpose}:${email}:${code}`).digest('hex');
  const emailProof = async (raw, purpose, db) => {
    const hash = digest(v.token(raw));
    const row = await repo.emailProof(hash, db);
    if (!row || row.consumed || row.purpose !== purpose || new Date(row.expires_at) <= clock()) fail(403, 'EMAIL_VERIFICATION_REQUIRED');
    await repo.useEmailProof(hash, db);
    return row.email;
  };
  const failureKey = email => crypto.createHmac('sha256',config.otpSecret).update(`email-login-fail:${email}`).digest('hex');
  const tokens = async (user, db, existing) => {
    const sessionId = existing?.session_id || crypto.randomUUID();
    const expires = existing?.expires_at || expiry(config.refreshSeconds);
    if (!existing) await repo.addSession(sessionId, String(user.user_id), expires, db);
    const refreshToken = randomToken();
    await repo.addRefresh(digest(refreshToken),sessionId,expires,db);
    const accessToken = jwt.sign({ sid: sessionId },config.jwtSecret, {
      algorithm:'HS256', subject:String(user.user_id), issuer:config.issuer, audience:config.audience,
      expiresIn:config.accessSeconds,
    });
    return { accessToken, refreshToken, tokenType:'Bearer', expiresIn:config.accessSeconds, user:publicUser(user) };
  };
  const service = {
    async rate(namespace, value, limit, seconds) {
      // Hash low-entropy phone/IP with a secret, so DB buckets do not reveal PII.
      const key = crypto.createHmac('sha256',config.otpSecret).update(`${namespace}:${value}`).digest('hex');
      if (!await repo.rate(key,limit,seconds,clock())) fail(429,'RATE_LIMITED');
    },
    async sendCode(body, purpose) {
      const phone = v.phone(body.phone);
      await service.rate(`otp-send-${purpose}`,phone,5,3600);
      const provider = sms(); // resolve before DB mutation; no implicit real SMS
      await repo.transaction(async db => {
        const previous = await repo.challenge(phone,purpose,db);
        if (clock() - new Date(previous.sent_at) < config.resendSeconds*1000) fail(429,'OTP_RESEND_LIMITED');
        const code = String(crypto.randomInt(0,1000000)).padStart(6,'0');
        await repo.invalidateProofs(phone,purpose,db);
        await repo.saveChallenge(phone,purpose,otpHash(phone,purpose,code),expiry(config.otpSeconds),clock(),db);
        // Send the same template for registered/unregistered reset numbers.
        // This prevents account enumeration through status/timing/delivery.
        try { await provider.sendVerification({ phone,code,purpose }); }
        catch { fail(503,'SMS_DELIVERY_FAILED'); }
      });
      return { accepted:true, expiresIn:config.otpSeconds, resendAfter:config.resendSeconds };
    },
    async verifyCode(body,purpose) {
      const phone = v.phone(body.phone);
      if (typeof body.code !== 'string' || !/^\d{6}$/.test(body.code)) fail(400,'INVALID_CODE');
      await service.rate(`otp-verify-${purpose}`,phone,20,900);
      const result = await repo.transaction(async db => {
        const row = await repo.challenge(phone,purpose,db);
        if (row.used || new Date(row.expires_at) <= clock() || row.attempts >= config.otpAttempts) return null;
        await repo.attempt(phone,purpose,db);
        const expected = Buffer.from(otpHash(phone,purpose,body.code),'hex');
        const stored = Buffer.from(row.code_hash,'hex');
        if (stored.length !== expected.length || !crypto.timingSafeEqual(stored,expected)) return null;
        await repo.useChallenge(phone,purpose,db);
        const verificationToken = randomToken();
        await repo.addProof(digest(verificationToken),phone,purpose,expiry(config.proofSeconds),db);
        return { verificationToken,expiresIn:config.proofSeconds };
      });
      // Throw after commit so unsuccessful attempts remain counted.
      if (!result) fail(400,'INVALID_OR_EXPIRED_CODE');
      return result;
    },
    async checkNickname(body) { return { available:!await repo.userByNickname(newNickname(v.nickname(body.nickname))) }; },
    async phoneLogin(body) {
      const phone = v.phone(body.phone);
      await service.rate('phone-auth-login',phone,10,900);
      return repo.transaction(async db => {
        await proof(body.verificationToken,phone,'PHONE_AUTH',db);
        const user = await repo.userByPhone(phone,db,true);
        if (user) {
          if (!active(user)) fail(401,'INVALID_LOGIN');
          return tokens(user,db);
        }
        // Never trust phone/userId at signup: the server-side grant owns the identity.
        await repo.invalidateProofs(phone,'PHONE_SIGNUP',db);
        const phoneSignupToken = randomToken();
        await repo.addProof(digest(phoneSignupToken),phone,'PHONE_SIGNUP',expiry(config.proofSeconds),db);
        return { requiresSignup:true,phoneSignupToken,expiresIn:config.proofSeconds,requiredFields:['nickname'] };
      });
    },
    async phoneSignup(body) {
      const profile = v.signupProfile(body,clock());
      newNickname(profile.nickname);
      return repo.transaction(async db => {
        const hash = digest(v.token(body.phoneSignupToken));
        const row = await repo.proof(hash,db);
        if (!row || row.consumed || row.purpose !== 'PHONE_SIGNUP' || new Date(row.expires_at) <= clock()) fail(401,'INVALID_PHONE_SIGNUP_TOKEN');
        const phone = v.phone(row.phone);
        if (await repo.userByPhone(phone,db,true)) fail(409,'PHONE_UNAVAILABLE');
        if (await repo.userByNickname(profile.nickname,db)) fail(409,'NICKNAME_UNAVAILABLE');
        await repo.useProof(hash,db);
        const user = await repo.createUser({...profile,phone},null,db);
        return tokens(user,db);
      });
    },
    async signup(body) {
      const profile = v.profile(body,clock());
      newNickname(profile.nickname);
      const password = v.password(body.password,body.passwordConfirm);
      const hash = await bcrypt.hash(password,config.bcryptCost);
      return repo.transaction(async db => {
        // Preserve legacy /signup clients that use the updated phone endpoints.
        await proof(body.verificationToken,profile.phone,['SIGNUP','PHONE_AUTH'],db);
        if (await repo.userByPhone(profile.phone,db)) fail(409,'PHONE_UNAVAILABLE');
        if (await repo.userByNickname(profile.nickname,db)) fail(409,'NICKNAME_UNAVAILABLE');
        return { user:publicUser(await repo.createUser(profile,hash,db)) };
      });
    },
    async login(body) {
      const phone = v.phone(body.phone);
      if (typeof body.password !== 'string' || Buffer.byteLength(body.password) > 72) fail(401,'INVALID_LOGIN');
      await service.rate('login-phone',phone,10,900);
      // Lock user through hash verification/session issuance, preventing reset races.
      return repo.transaction(async db => {
        const user = await repo.userByPhone(phone,db,true);
        const hash = active(user) && /^\$2[aby]\$\d\d\$/.test(user.password || '') ? user.password : null;
        // Dummy work uses a newly generated salt; no hardcoded credential/hash.
        const verified = hash ? await bcrypt.compare(body.password,hash) : (await bcrypt.hash(body.password,config.bcryptCost),false);
        if (!verified) fail(401,'INVALID_LOGIN');
        return tokens(user,db);
      });
    },
    async authenticate(raw) {
      let payload;
      try { payload = jwt.verify(raw,config.jwtSecret,{ algorithms:['HS256'],issuer:config.issuer,audience:config.audience }); }
      catch { fail(401,'INVALID_ACCESS_TOKEN'); }
      if (typeof payload.sub !== 'string' || !/^\d+$/.test(payload.sub) || typeof payload.sid !== 'string') fail(401,'INVALID_ACCESS_TOKEN');
      const session = await repo.session(payload.sid);
      const user = session && await repo.userById(payload.sub);
      if (!session || session.revoked || String(session.user_id) !== payload.sub || new Date(session.expires_at) <= clock() || !active(user)) fail(401,'INVALID_ACCESS_TOKEN');
      return { id:payload.sub,sessionId:payload.sid };
    },
    async me(current) {
      const user = await repo.userById(current.id);
      // Same outcome as authenticate() if the account was deleted/deactivated in between.
      if (!active(user)) fail(401,'INVALID_ACCESS_TOKEN');
      return { user:profileUser(user) };
    },
    async updateMe(body, current) {
      const changes = v.profileUpdate(body, clock());
      let removedKey = null;
      let result;
      try {
        result = await repo.transaction(async db => {
          const user = await repo.userById(current.id,db,true);
          if (!active(user)) fail(401,'INVALID_ACCESS_TOKEN');
          if (changes.nickname !== undefined) {
            // Only a changed nickname must meet the length policy (an unchanged one may be older and longer).
            if (changes.nickname !== user.nickname) newNickname(changes.nickname);
            const owner = await repo.userByNickname(changes.nickname,db);
            if (owner && String(owner.user_id) !== String(user.user_id)) fail(409,'NICKNAME_UNAVAILABLE');
          }
          if (Object.hasOwn(changes,'profileImageUrl')) {
            removedKey = user.profile_image_key || null;
            // Without settings the object could not be deleted: refuse rather than leave it public.
            if (removedKey && !profileImages.configured()) fail(503,'IMAGE_STORAGE_UNAVAILABLE');
          }
          await repo.updateProfile(user.user_id,changes,db);
          return { user:profileUser(await repo.userById(user.user_id,db)) };
        });
      } catch (error) {
        // A concurrent request may take the nickname between check and UPDATE (uk_user_nickname).
        if (error?.code === 'ER_DUP_ENTRY' && changes.nickname !== undefined) fail(409,'NICKNAME_UNAVAILABLE');
        throw error;
      }
      await removeStoredImage(removedKey);
      return result;
    },
    // Before the file is read, so a refused request costs no memory.
    async prepareProfileImageUpload(current) {
      if (!profileImages.configured()) fail(503,'IMAGE_STORAGE_UNAVAILABLE');
      await service.rate('profile-image-user',current.id,10,3600);
    },
    async uploadProfileImage(file, current) {
      if (!file || !Buffer.isBuffer(file.buffer) || !file.buffer.length) fail(400,'IMAGE_REQUIRED');
      const image = await processProfileImage(file.buffer);
      const stored = await profileImages.store(image);
      let previousKey = null;
      let result;
      try {
        result = await repo.transaction(async db => {
          const user = await repo.userById(current.id,db,true);
          if (!active(user)) fail(401,'INVALID_ACCESS_TOKEN');
          previousKey = user.profile_image_key || null;
          await repo.setProfileImage(user.user_id,stored.url,stored.key,db);
          return { user:profileUser(await repo.userById(user.user_id,db)) };
        });
      } catch (error) {
        await removeStoredImage(stored.key);
        throw error;
      }
      await removeStoredImage(previousKey);
      return result;
    },
    deleteProfileImage(current) {
      return service.updateMe({ profileImageUrl:null },current);
    },
    // QA policy: soft delete + PII cleared; records stay. Kakao unlink is out of scope.
    async withdraw(current) {
      let removedKey = null;
      await repo.transaction(async db => {
        const user = await repo.userById(current.id,db,true);
        if (!active(user)) fail(401,'INVALID_ACCESS_TOKEN');
        removedKey = user.profile_image_key || null;
        await repo.revokeUserRefresh(user.user_id,db);
        await repo.revokeUser(user.user_id,db);
        await repo.deleteSocial(user.user_id,db);
        const result = await repo.withdrawUser(user.user_id,db);
        if (result?.affectedRows !== 1) fail(409,'ACCOUNT_CONFLICT');
      });
      await removeStoredImage(removedKey);
      return { success:true };
    },
    async refresh(body) {
      const hash = digest(v.token(body.refreshToken));
      // Read family ID, then lock user -> session -> token consistently with reset.
      const preliminary = await repo.refresh(hash);
      const originalSession = preliminary && await repo.session(preliminary.session_id);
      if (!originalSession) fail(401,'INVALID_REFRESH_TOKEN');
      const result = await repo.transaction(async db => {
        const user = await repo.userById(originalSession.user_id,db,true);
        const session = await repo.session(preliminary.session_id,db,true);
        const row = await repo.refresh(hash,db,true);
        if (!row || !active(user) || session.revoked || new Date(session.expires_at) <= clock() || new Date(row.expires_at) <= clock()) return null;
        if (row.used) { await repo.revokeSession(row.session_id,db); return null; }
        await repo.useRefresh(hash,db);
        return tokens(user,db,session);
      });
      if (!result) fail(401,'INVALID_REFRESH_TOKEN');
      return result;
    },
    async logout(user) { await repo.revokeSession(user.sessionId); return { success:true }; },
    // Email sign-in (docs/FRONT_EMAIL_LOGIN.md). Codes go by mail; the response never says whether
    // the address is registered. SIGNUP codes go to any address, RESET codes only to email accounts.
    async emailSendCode(body, purpose) {
      if (!EMAIL_PURPOSES.includes(purpose)) fail(400,'INVALID_PURPOSE');
      const email = v.email(body.email);
      await service.rate(`email-send-${purpose}`,email,5,3600);
      // Per address per day, all purposes together (429 RATE_LIMITED); the resend interval below
      // stays per purpose. Gmail caps the account's daily sends, see the server-wide cap below.
      await service.rate('email-send-day',email,config.emailDailySendLimit,86400);
      const provider = mail(); // resolve before DB mutation: without a provider nothing is stored
      await repo.transaction(async db => {
        const previous = await repo.emailChallenge(email,purpose,db);
        if (clock() - new Date(previous.sent_at) < config.resendSeconds*1000) fail(429,'OTP_RESEND_LIMITED');
        if (purpose === 'RESET' && !emailAccount(await repo.userByEmail(email,db))) return;
        const code = String(crypto.randomInt(0,1000000)).padStart(6,'0');
        await repo.invalidateEmailProofs(email,purpose,db);
        await repo.saveEmailChallenge(email,purpose,emailCodeHash(email,purpose,code),expiry(config.emailCodeSeconds),clock(),db);
        // Server-wide mails per day, counted only for mails actually attempted (Gmail account quota).
        const globalKey = crypto.createHmac('sha256',config.otpSecret).update('email-send-global:all').digest('hex');
        if (!await repo.rate(globalKey,config.mailDailyLimit,86400,clock())) {
          logWarning('mail_daily_limit_reached', { limit: config.mailDailyLimit });
          fail(503,'MAIL_DAILY_LIMIT_REACHED');
        }
        try { await provider.sendVerificationCode({ email,code,purpose,expiresInSeconds:config.emailCodeSeconds }); }
        catch (error) {
          // Never the code, the address or the provider message: only what went wrong.
          logWarning('mail_delivery_failed', { purpose, category: error?.category || 'SEND', smtpCode: error?.smtpCode ?? null, responseCode: error?.responseCode ?? null });
          fail(503,'MAIL_DELIVERY_FAILED');
        }
      });
      return { accepted:true, expiresIn:config.emailCodeSeconds, resendAfter:config.resendSeconds };
    },
    async emailVerifyCode(body, purpose) {
      if (!EMAIL_PURPOSES.includes(purpose)) fail(400,'INVALID_PURPOSE');
      const email = v.email(body.email);
      if (typeof body.code !== 'string' || !/^\d{6}$/.test(body.code)) fail(400,'INVALID_CODE');
      await service.rate(`email-verify-${purpose}`,email,20,900);
      const result = await repo.transaction(async db => {
        const row = await repo.emailChallenge(email,purpose,db);
        if (row.used || new Date(row.expires_at) <= clock() || row.attempts >= config.otpAttempts) return null;
        await repo.emailAttempt(email,purpose,db);
        const expected = Buffer.from(emailCodeHash(email,purpose,body.code),'hex');
        const stored = Buffer.from(row.code_hash || '','hex');
        if (stored.length !== expected.length || !crypto.timingSafeEqual(stored,expected)) return null;
        await repo.useEmailChallenge(email,purpose,db);
        if (purpose === 'SIGNUP') {
          // Ownership is proven now: an address already in use gets the existing login methods.
          const owner = await repo.userByActiveEmail(email,db);
          if (owner) return { conflict:await existingMethods(owner.user_id,db) };
        }
        const verificationToken = randomToken();
        await repo.addEmailProof(digest(verificationToken),email,purpose,expiry(config.proofSeconds),db);
        return { verificationToken,expiresIn:config.proofSeconds };
      });
      // Thrown after commit so failed attempts stay counted and the used code stays used.
      if (!result) fail(400,'INVALID_OR_EXPIRED_CODE');
      if (result.conflict) fail(409,'EMAIL_ALREADY_REGISTERED',{ existingLoginMethods:result.conflict });
      return result;
    },
    async emailSignup(body) {
      const profile = v.signupProfile(body,clock());
      newNickname(profile.nickname);
      const password = v.emailPassword(body.password,body.passwordConfirm);
      const hash = await bcrypt.hash(password,config.bcryptCost);
      return repo.transaction(async db => {
        const email = await emailProof(body.verificationToken,'SIGNUP',db);
        const owner = await repo.userByActiveEmail(email,db);
        if (owner) fail(409,'EMAIL_ALREADY_REGISTERED',{ existingLoginMethods:await existingMethods(owner.user_id,db) });
        if (await repo.userByNickname(profile.nickname,db)) fail(409,'NICKNAME_UNAVAILABLE');
        const user = await repo.createEmailUser({ ...profile,email },hash,db);
        return tokens(user,db);
      });
    },
    async emailLogin(body) {
      const email = v.email(body.email);
      if (typeof body.password !== 'string' || !body.password || Buffer.byteLength(body.password) > 72) fail(401,'INVALID_LOGIN');
      // Failed passwords per address: at the limit the address is locked until the window ends,
      // whether or not it is registered (no account enumeration).
      const key = failureKey(email);
      const failures = await repo.rateState(key);
      if (failures && new Date(failures.expires_at) > clock() && failures.hits >= config.loginMaxFailures) {
        fail(429,'LOGIN_LOCKED',{ retryAfterSeconds:Math.max(1,Math.ceil((new Date(failures.expires_at) - clock())/1000)) });
      }
      const result = await repo.transaction(async db => {
        const user = await repo.userByEmail(email,db,true);
        const hash = emailAccount(user) ? user.password : null;
        // Dummy work for unknown addresses keeps the timing close (fresh salt, no fixed hash).
        const verified = hash ? await bcrypt.compare(body.password,hash) : (await bcrypt.hash(body.password,config.bcryptCost),false);
        return verified ? tokens(user,db) : null;
      });
      if (!result) {
        await repo.rate(key,config.loginMaxFailures,config.loginFailureWindowSeconds,clock());
        fail(401,'INVALID_LOGIN');
      }
      await repo.rateClear(key);
      return result;
    },
    async emailResetPassword(body) {
      const password = v.emailPassword(body.password,body.passwordConfirm);
      const hash = await bcrypt.hash(password,config.bcryptCost);
      const email = await repo.transaction(async db => {
        const address = await emailProof(body.verificationToken,'RESET',db);
        const user = await repo.userByEmail(address,db,true);
        if (emailAccount(user)) { await repo.password(user.user_id,hash,db); await repo.revokeUser(user.user_id,db); }
        await repo.invalidateEmailProofs(address,'RESET',db);
        return address;
      });
      await repo.rateClear(failureKey(email));
      return { success:true };
    },
    async resetPassword(body) {
      const phone = v.phone(body.phone);
      const password = v.password(body.password,body.passwordConfirm);
      const hash = await bcrypt.hash(password,config.bcryptCost);
      await repo.transaction(async db => {
        await proof(body.verificationToken,phone,'RESET',db);
        const user = await repo.userByPhone(phone,db,true);
        if (active(user)) { await repo.password(user.user_id,hash,db); await repo.revokeUser(user.user_id,db); }
        await repo.invalidateProofs(phone,'RESET',db);
      });
      return { success:true }; // identical response for absent users with valid proof
    },
    async social(provider,body) {
      const identity = await verifier.verify(provider,body);
      if (typeof identity.providerUserId !== 'string' || !identity.providerUserId || identity.providerUserId.length > 255 || !/^[\x21-\x7e]+$/.test(identity.providerUserId)) fail(401,'INVALID_SOCIAL_CREDENTIAL');
      return repo.transaction(async db => {
        const linked = await repo.social(provider,identity.providerUserId,db);
        if (linked) {
          const user = await repo.userById(linked.user_id,db,true);
          if (!active(user)) fail(401,'INVALID_LOGIN');
          // Existing members: fill an empty email on login, never overwrite one.
          if (!user.email) {
            const email = await availableEmail(identity.email,user.user_id,db);
            if (email) await repo.setEmailIfEmpty(user.user_id,email,db);
          }
          const image = ['KAKAO','NAVER'].includes(provider) ? safeProfileImageUrl(identity.profileImageUrl) : null;
          // Same rule as repo.updateSocialProfileImage: an empty image of unknown origin, or this provider's.
          const emptyUnknown = user.profile_image_source == null && (user.profile_image_url == null || user.profile_image_url === '');
          if (image && (emptyUnknown || user.profile_image_source === provider)) {
            await repo.updateSocialProfileImage(user.user_id,provider,image,db);
          }
          return tokens(await repo.userById(user.user_id,db),db);
        }
        await emailConflict(provider,identity.email,db);
        const socialSignupToken = randomToken();
        // The verified email travels with the short-lived grant to POST /social/signup.
        await repo.addGrant(digest(socialSignupToken),provider,identity.providerUserId,expiry(config.proofSeconds),db,
          identity.email || null,['KAKAO','NAVER'].includes(provider) ? safeProfileImageUrl(identity.profileImageUrl) : null);
        return { requiresSignup:true,socialSignupToken,expiresIn:config.proofSeconds,
          requiredFields:['nickname'] };
      });
    },
    async socialSignup(body) {
      const profile = v.signupProfile(body,clock());
      newNickname(profile.nickname);
      return repo.transaction(async db => {
        const identity = await grant(body.socialSignupToken,db);
        // The email may have been registered since the grant was issued (the grant is not consumed).
        await emailConflict(identity.provider,identity.email,db);
        if (await repo.userByNickname(profile.nickname,db)) fail(409,'NICKNAME_UNAVAILABLE');
        // Social identities remain separate; an unverified client phone is ignored.
        const email = await availableEmail(identity.email,null,db);
        const image = ['KAKAO','NAVER'].includes(identity.provider) ? safeProfileImageUrl(identity.profile_image_url) : null;
        const user = await repo.createUser({...profile,phone:null,email,
          profileImageUrl:image,profileImageSource:image ? identity.provider : null},null,db);
        await repo.addSocial(user.user_id,identity.provider,identity.provider_user_id,db);
        return tokens(user,db);
      });
    },
    async linkSocial(body,current) {
      const phone = v.phone(body.phone);
      return repo.transaction(async db => {
        const identity = await grant(body.socialSignupToken,db);
        await proof(body.verificationToken,phone,'LINK',db);
        const user = await repo.userById(current.id,db,true);
        const session = await repo.session(current.sessionId,db,true);
        if (!active(user) || user.phone !== phone || !session || session.revoked || new Date(session.expires_at) <= clock()) fail(403,'ACCOUNT_LINK_DENIED');
        if (await repo.social(identity.provider,identity.provider_user_id,db)) fail(409,'SOCIAL_ACCOUNT_UNAVAILABLE');
        await repo.addSocial(user.user_id,identity.provider,identity.provider_user_id,db);
        return { success:true };
      });
    },
  };
  return service;
};
module.exports = { createAuthService, digest };
