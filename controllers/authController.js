const { AuthError } = require('../utils/authError');
const errorResponse = require('../utils/errorResponse');
const createAuthController = getService => ({
  action(method,...args) {
    return async (req,res,next) => {
      try {
        const service = getService();
        await service.rate('auth-ip',req.ip,120,900);
        if (['login','phoneLogin','social','emailLogin'].includes(method)) await service.rate('auth-login-ip',req.ip,30,900);
        if (method === 'sendCode') await service.rate('auth-otp-send-ip',req.ip,10,3600);
        if (method === 'emailSendCode') await service.rate('auth-email-send-ip',req.ip,10,3600);
        if (method === 'verifyCode') await service.rate('auth-otp-verify-ip',req.ip,50,900);
        if (method === 'emailVerifyCode') await service.rate('auth-email-verify-ip',req.ip,50,900);
        if (['signup','phoneSignup','socialSignup','resetPassword','emailSignup','emailResetPassword'].includes(method)) await service.rate('auth-expensive-ip',req.ip,20,3600);
        const input = method === 'checkNickname' ? req.query : (req.body || {});
        const result = method === 'social' ? await service.social(args[0],input) :
          method === 'logout' ? await service.logout(req.user) :
          method === 'linkSocial' ? await service.linkSocial(input,req.user) :
          method === 'updateMe' ? await service.updateMe(req.body,req.user) :
          method === 'uploadProfileImage' ? await service.uploadProfileImage(req.file,req.user) :
          method === 'deleteProfileImage' ? await service.deleteProfileImage(req.user) :
          method === 'withdraw' ? await service.withdraw(req.user) : await service[method](input,...args);
        res.setHeader('Cache-Control','no-store');
        res.status(['signup','phoneSignup','socialSignup','emailSignup'].includes(method)?201:200).json(result);
      } catch (error) { next(error); }
    };
  },
  error(error,req,res,next) {
    res.setHeader('Cache-Control','no-store');
    if (error instanceof AuthError) {
      if (error.details) return res.status(error.status).json({ success:false,code:error.code,message:error.code,...error.details });
      return errorResponse(res,error.status,error.code,error.code);
    }
    if (error.code === 'ER_DUP_ENTRY') return errorResponse(res,409,'ACCOUNT_CONFLICT','Account information is unavailable.');
    return next(error);
  },
});
module.exports = { createAuthController };
