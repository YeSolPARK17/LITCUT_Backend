const express = require('express');
const { createAuthController } = require('../controllers/authController');
const { getAuthService } = require('../services/authRuntime');
const { createAuthenticate } = require('../middleware/authenticate');
const { createProfileImageUpload } = require('../middleware/profileImageUpload');
const createAuthRouter = (getService = getAuthService) => {
  const router = express.Router();
  const controller = createAuthController(getService);
  const authenticate = createAuthenticate(getService);
  router.use((req,res,next) => { res.setHeader('Cache-Control','no-store'); next(); });
  router.post('/phone/send-code',controller.action('sendCode','PHONE_AUTH'));
  router.post('/phone/verify-code',controller.action('verifyCode','PHONE_AUTH'));
  router.post('/phone/login',controller.action('phoneLogin'));
  router.post('/phone/signup',controller.action('phoneSignup'));
  router.post('/signup',controller.action('signup'));
  router.get('/check-nickname',controller.action('checkNickname'));
  router.post('/login',controller.action('login'));
  router.post('/token/refresh',controller.action('refresh'));
  router.post('/logout',authenticate,controller.action('logout'));
  router.get('/me',authenticate,async (req,res,next) => {
    try { res.json(await getService().me(req.user)); } catch (error) { next(error); }
  });
  router.patch('/me',authenticate,controller.action('updateMe'));
  router.delete('/me',authenticate,controller.action('withdraw'));
  router.post('/me/profile-image',authenticate,...createProfileImageUpload(getService),controller.action('uploadProfileImage'));
  router.delete('/me/profile-image',authenticate,controller.action('deleteProfileImage'));
  router.post('/password/send-code',controller.action('sendCode','RESET'));
  router.post('/password/verify-code',controller.action('verifyCode','RESET'));
  router.post('/password/reset',controller.action('resetPassword'));
  for (const provider of ['KAKAO','NAVER','GOOGLE']) router.post(`/social/${provider.toLowerCase()}`,controller.action('social',provider));
  router.post('/social/signup',controller.action('socialSignup'));
  router.post('/social/link/send-code',authenticate,controller.action('sendCode','LINK'));
  router.post('/social/link/verify-code',authenticate,controller.action('verifyCode','LINK'));
  router.post('/social/link',authenticate,controller.action('linkSocial'));
  // Email sign-in (docs/FRONT_EMAIL_LOGIN.md).
  router.post('/email/signup/send-code',controller.action('emailSendCode','SIGNUP'));
  router.post('/email/signup/verify-code',controller.action('emailVerifyCode','SIGNUP'));
  router.post('/email/signup',controller.action('emailSignup'));
  router.post('/email/login',controller.action('emailLogin'));
  router.post('/email/password/send-code',controller.action('emailSendCode','RESET'));
  router.post('/email/password/verify-code',controller.action('emailVerifyCode','RESET'));
  router.post('/email/password/reset',controller.action('emailResetPassword'));
  router.use(controller.error);
  return router;
};
module.exports = createAuthRouter();
module.exports.createAuthRouter = createAuthRouter;
