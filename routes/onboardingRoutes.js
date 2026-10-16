const express = require('express');
const { createOnboardingController } = require('../controllers/onboardingController');
const { createAuthenticate } = require('../middleware/authenticate');
const { getAuthService } = require('../services/authRuntime');
const { createOnboardingService } = require('../services/onboardingService');

const defaultService = createOnboardingService();
const createOnboardingRouter = ({
  getService = () => defaultService,
  authenticate = createAuthenticate(getAuthService),
} = {}) => {
  const router = express.Router();
  const controller = createOnboardingController({ getService });
  router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  router.get('/options', authenticate, controller.options);
  router.get('/', authenticate, controller.get);
  router.put('/', authenticate, controller.save);
  router.use(controller.error);
  return router;
};

module.exports = createOnboardingRouter();
module.exports.createOnboardingRouter = createOnboardingRouter;
