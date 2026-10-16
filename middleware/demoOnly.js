const errorResponse = require('../utils/errorResponse');
const isLoopback = value => ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(value);
const demoEnabled = (env = process.env) => env.NODE_ENV === 'development' && env.AUTH_DEMO_ENABLED === 'true' && isLoopback(env.HOST);
const createDemoOnly = (env = process.env) => (req,res,next) => {
  // Recheck each request: changing configuration cannot leave a mounted bypass active.
  // Reject proxy traffic; req.ip and forwarded headers are not identity evidence.
  if (!demoEnabled(env) || !isLoopback(req.socket?.remoteAddress) ||
      Object.keys(req.headers).some(key => key === 'forwarded' || key.startsWith('x-forwarded-')) || req.headers.authorization) {
    return errorResponse(res,404,'NOT_FOUND','The requested resource was not found.');
  }
  req.user = { id:'1',demo:true };
  next();
};
module.exports = { demoEnabled,createDemoOnly };
